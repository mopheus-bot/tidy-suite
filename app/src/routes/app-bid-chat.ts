/**
 * /app/pipeline/bids/chat — The Bid Generator chat (PR 3, 2026-08-13).
 *
 * "Build with chat" entry point. Walks the operator through 11
 * questions one at a time, building a bid draft. On the last step
 * ("Review") the operator commits the chat to a bid row, and the
 * page redirects to the workspace pre-filled.
 *
 * PR 3 ships the programmatic (no-LLM) mode. The questions +
 * their answer types are defined in `docs/BID-GENERATOR.md §Q5`
 * and re-stated in the QUESTIONS array in `api-bid-chat.ts`.
 *
 * Tier gate: Solo+ (programmatic mode is cheaper than LLM, so all
 * paid tiers get it). Free tier is upsold to Solo. The chooser
 * page (`app-bid-generator.ts`) already gates the v3 card by tier
 * (Solo+); this route enforces the same gate as a defense in depth.
 *
 * Session resumability: the API (`api-bid-chat.ts`) stores
 * `currentStep` in the `chat_sessions` row. If the operator
 * closes the tab mid-chat, the next visit loads the saved step.
 * The page renders the saved step on every GET.
 *
 * Mount: registered in src/index.ts at
 *   app.route('/app/pipeline/bids/chat', appBidChat)
 * which is registered AFTER the workspace route — order matters
 * because `/app/pipeline/bids/:id` would otherwise match
 * `chat` as a bid id. Hono's pattern matching is greedy.
 */
import { Hono } from 'hono';
import { and, asc, desc, eq, isNull } from 'drizzle-orm';
import { getDb } from '../db/client';
import * as schema from '../db/schema';
import { createAuth } from '../lib/auth';
import type { Env } from '../lib/env';
import {
  getTrialState,
  hasTierAtLeast,
  loadUserOrgs,
  type Tier,
} from '../lib/auth-middleware';
import {
  APP_TOPNAV,
  PIPELINE_SUBNAV,
  TIER_DISPLAY_NAME,
  escape,
  renderShell,
  type OrgSummary,
  type SessionUser,
} from '../lib/page';

type Question = {
  step: number;
  key: string;
  prompt: string;
  helper?: string;
  kind: 'text' | 'number' | 'select' | 'radio' | 'multiselect';
  options?: { value: string; label: string }[];
};

/** Mirror of the QUESTIONS array in api-bid-chat.ts — kept in sync
 *  by hand. The page only needs the prompt/kind/options shape; the
 *  validation + coercion logic lives in the API. If the API gains
 *  new questions, this list must be updated too. */
const PAGE_QUESTIONS: Question[] = [
  {
    step: 0,
    key: 'title',
    prompt: "What's the bid for?",
    helper: 'A short label so you can find this bid later (e.g. "Tower B — Q3 nightly").',
    kind: 'text',
  },
  {
    step: 1,
    key: 'customerId',
    prompt: 'Who is the customer?',
    helper: 'Pick from your existing customers.',
    kind: 'select',
  },
  {
    step: 2,
    key: 'buildingId',
    prompt: "Where's the building?",
    helper: 'Pick the building this bid is for. (Filtered to the customer you selected.)',
    kind: 'select',
  },
  {
    step: 3,
    key: 'sqft',
    prompt: 'How big is it?',
    helper: 'Total square footage of the building.',
    kind: 'number',
  },
  {
    step: 4,
    key: 'numRooms',
    prompt: 'How many rooms?',
    helper: 'Rough count — refined in the workspace later.',
    kind: 'number',
  },
  {
    step: 5,
    key: 'segment',
    prompt: 'What kind of cleaning?',
    kind: 'radio',
    options: [
      { value: 'commercial', label: 'Commercial' },
      { value: 'residential', label: 'Residential' },
    ],
  },
  {
    step: 6,
    key: 'visitsPerMonth',
    prompt: 'How often?',
    helper: 'Visits per month. 22 = nightly Mon–Fri, 1 = one-time deep clean, 4 = weekly.',
    kind: 'number',
  },
  {
    step: 7,
    key: 'profileId',
    prompt: 'Which price profile?',
    helper: 'The rates for this bid.',
    kind: 'select',
  },
  {
    step: 8,
    key: 'addOnServices',
    prompt: 'Any add-on services?',
    helper: 'Check all that apply. You can refine the line items in the workspace.',
    kind: 'multiselect',
    options: [
      { value: 'carpet', label: 'Carpet cleaning' },
      { value: 'window', label: 'Window cleaning' },
      { value: 'post_construction', label: 'Post-construction cleanup' },
      { value: 'disinfecting', label: 'Disinfecting / sanitizing' },
    ],
  },
  {
    step: 9,
    key: 'notes',
    prompt: 'Anything else?',
    helper: 'Special requirements, scope notes, customer preferences. Optional.',
    kind: 'text',
  },
  {
    step: 10,
    key: '__review__',
    prompt: 'Review the bid',
    helper: "When you're ready, click Create the draft. You can edit everything in the workspace.",
    kind: 'text',
  },
];

const TOTAL_STEPS = PAGE_QUESTIONS.length;
const REVIEW_STEP = TOTAL_STEPS - 1;

const appBidChat = new Hono<{
  Bindings: Env;
  Variables: { user: SessionUser | null };
}>();

appBidChat.use('*', async (c, next) => {
  try {
    const ba = createAuth(c.env);
    const session = await ba.api.getSession({ headers: c.req.raw.headers });
    c.set('user', (session?.user as SessionUser) ?? null);
  } catch {
    c.set('user', null);
  }
  await next();
});

type Customer = { id: string; name: string };
type Building = { id: string; name: string; customerId: string | null; sqft: number | null };
type Profile = { id: string; name: string; isDefault: boolean };

/** Render the input for a single question. */
function renderInput(
  q: Question,
  savedAnswer: unknown
): string {
  const saved = savedAnswer ?? '';
  const inputName = 'answer';
  const inputId = `chat-answer-${q.step}`;

  switch (q.kind) {
    case 'text':
      // Step 10 (Review) renders as static text.
      if (q.step === REVIEW_STEP) {
        return `<p class="bid-chat-review-note">${escape(q.helper ?? '')}</p>`;
      }
      const textVal = typeof saved === 'string' ? saved : '';
      return `<textarea
        id="${inputId}"
        name="${inputName}"
        class="form-textarea"
        rows="3"
        maxlength="2000"
        placeholder="Type here…"
      >${escape(textVal)}</textarea>`;

    case 'number':
      const numVal = typeof saved === 'number' ? String(saved) : '';
      return `<input
        id="${inputId}"
        name="${inputName}"
        type="number"
        class="form-input"
        min="0"
        step="1"
        value="${escape(numVal)}"
        inputmode="numeric"
        autocomplete="off"
      />`;

    case 'radio':
      const radioOpts = q.options ?? [];
      return `<div class="bid-chat-radio-row" role="radiogroup" aria-labelledby="${inputId}-label">
        ${radioOpts
          .map(
            (o) => `<label class="bid-chat-radio">
              <input type="radio" name="${inputName}" value="${escape(o.value)}"${saved === o.value ? ' checked' : ''} />
              <span>${escape(o.label)}</span>
            </label>`
          )
          .join('')}
      </div>`;

    case 'multiselect':
      const multiOpts = q.options ?? [];
      const savedArr = Array.isArray(saved) ? saved : [];
      return `<div class="bid-chat-multiselect" role="group" aria-labelledby="${inputId}-label">
        ${multiOpts
          .map(
            (o) => `<label class="bid-chat-check">
              <input type="checkbox" name="${inputName}" value="${escape(o.value)}"${savedArr.includes(o.value) ? ' checked' : ''} />
              <span>${escape(o.label)}</span>
            </label>`
          )
          .join('')}
      </div>
      <p class="bid-chat-helper">No add-ons? Skip — just hit Next.</p>`;

    case 'select':
      // The select options are populated per-question (customer,
      // building, profile) by the page render. The 'select' kind
      // here is a generic placeholder; the actual <option> list
      // is rendered outside this function and dropped into a
      // wrapping <select>. So for 'select' we just emit a marker
      // that the caller replaces with the right <select>.
      return `<select id="${inputId}" name="${inputName}" class="form-select" data-step="${q.step}">
        <option value="">Loading…</option>
      </select>`;

    default:
      return '';
  }
}

appBidChat.get('/', async (c) => {
  const user = c.get('user');
  if (!user) return c.redirect('/app');

  const db = getDb(c.env.DB);
  const { orgs: userOrgs } = await loadUserOrgs(c, user);
  if (userOrgs.length === 0) return c.redirect('/app');
  const orgId = userOrgs.find((o) => o.isActive)?.id ?? userOrgs[0]!.id;

  // Tier gate: Solo+ for programmatic chat. Free tier is upsold.
  const trial = await getTrialState(c, orgId);
  const currentTier: Tier = trial.tier;
  if (!hasTierAtLeast(currentTier, 'solo')) {
    const tierName = TIER_DISPLAY_NAME['solo'] ?? 'Solo';
    return c.html(
      renderShell({
        title: 'Build with chat · Tidy',
        body: `
          <div class="shell">
            <div class="page-head">
              <div>
                <span class="eyebrow">Bid Generator</span>
                <h1>Build with chat</h1>
                <p class="page-sub">Guided chat is a paid-tier feature.</p>
              </div>
            </div>
            ${PIPELINE_SUBNAV(c.req.path)}
            <div class="cream-section">
              <div class="cream-card">
                <h2 class="card-title">Upgrade to ${escape(tierName)}</h2>
                <p class="card-body">
                  Programmatic chat is included in ${escape(tierName)} and up.
                  Free operators can use the v1 manual workspace — every field
                  is yours, the PDF updates as you type.
                </p>
                <p>
                  <a class="btn btn-cta" href="/app/billing?from=bid-chat">
                    Upgrade to ${escape(tierName)} →
                  </a>
                  &nbsp;
                  <a class="btn" href="/app/pipeline/bids/generator">
                    Back to the chooser
                  </a>
                </p>
              </div>
            </div>
          </div>
        `,
        env: 'signed-in',
        user,
        orgs: userOrgs as OrgSummary[],
        topnav: APP_TOPNAV,
        currentPath: c.req.path,
        trial,
      }),
      200,
      { 'Cache-Control': 'no-store' }
    );
  }

  // Find or create the active session.
  const existing = await db
    .select()
    .from(schema.chatSessions)
    .where(
      and(
        eq(schema.chatSessions.orgId, orgId),
        eq(schema.chatSessions.userId, user.id),
        isNull(schema.chatSessions.createdBidId)
      )
    )
    .orderBy(desc(schema.chatSessions.updatedAt))
    .limit(1);
  let sessionRow = existing[0];
  if (!sessionRow) {
    const id = crypto.randomUUID().replace(/-/g, '');
    const now = new Date();
    await db.insert(schema.chatSessions).values({
      id,
      orgId,
      userId: user.id,
      currentStep: 0,
      mode: 'programmatic',
      answersJson: '{}',
      createdBidId: null,
      createdAt: now,
      updatedAt: now,
    });
    const inserted = await db
      .select()
      .from(schema.chatSessions)
      .where(eq(schema.chatSessions.id, id))
      .limit(1);
    sessionRow = inserted[0]!;
  }

  const currentStep = sessionRow.currentStep;
  const answers = JSON.parse(sessionRow.answersJson || '{}') as Record<string, unknown>;

  // Load dropdown data for the select-kind questions.
  const customers: Customer[] = await db
    .select({ id: schema.customers.id, name: schema.customers.name })
    .from(schema.customers)
    .where(eq(schema.customers.orgId, orgId))
    .orderBy(asc(schema.customers.name));
  const buildings: Building[] = await db
    .select({
      id: schema.buildings.id,
      name: schema.buildings.name,
      customerId: schema.buildings.customerId,
      sqft: schema.buildings.sqft,
    })
    .from(schema.buildings)
    .where(eq(schema.buildings.orgId, orgId))
    .orderBy(asc(schema.buildings.name));
  const profiles: Profile[] = await db
    .select({
      id: schema.priceProfiles.id,
      name: schema.priceProfiles.name,
      isDefault: schema.priceProfiles.isDefault,
    })
    .from(schema.priceProfiles)
    .where(eq(schema.priceProfiles.orgId, orgId))
    .orderBy(asc(schema.priceProfiles.name));

  // Build a JSON payload of the dropdown data so the JS can
  // client-side filter the building list when the customer changes.
  const dropdownData = JSON.stringify({ customers, buildings, profiles });

  const q = PAGE_QUESTIONS[currentStep];
  if (!q) {
    // Defensive: if currentStep is out of bounds, restart.
    await db
      .update(schema.chatSessions)
      .set({ currentStep: 0, answersJson: '{}', updatedAt: new Date() })
      .where(eq(schema.chatSessions.id, sessionRow.id));
    return c.redirect('/app/pipeline/bids/chat');
  }

  // Build the dropdown HTML for select-kind questions.
  let selectHtml = '';
  if (q.kind === 'select') {
    if (q.key === 'customerId') {
      const opts = customers.length === 0
        ? '<option value="">— no customers yet —</option>'
        : `<option value="">— pick a customer —</option>` +
          customers.map((c) => `<option value="${escape(c.id)}"${answers.customerId === c.id ? ' selected' : ''}>${escape(c.name)}</option>`).join('');
      selectHtml = `<select id="chat-answer-${q.step}" name="answer" class="form-select" data-key="customerId">
        ${opts}
      </select>`;
      if (customers.length === 0) {
        selectHtml += `<p class="bid-chat-helper">No customers yet. <a href="/app/pipeline/customers">Add one first →</a></p>`;
      }
    } else if (q.key === 'buildingId') {
      const savedCustomerId = typeof answers.customerId === 'string' ? answers.customerId : '';
      const filtered = savedCustomerId
        ? buildings.filter((b) => b.customerId === savedCustomerId)
        : buildings;
      const opts = filtered.length === 0
        ? `<option value="">${savedCustomerId ? '— no buildings for that customer —' : '— pick a customer first —'}</option>`
        : `<option value="">— pick a building —</option>` +
          filtered.map((b) => `<option value="${escape(b.id)}" data-customer-id="${escape(b.customerId ?? '')}" data-sqft="${b.sqft ?? 0}"${answers.buildingId === b.id ? ' selected' : ''}>${escape(b.name)}${b.sqft ? ` · ${b.sqft.toLocaleString()} sqft` : ''}</option>`).join('');
      selectHtml = `<select id="chat-answer-${q.step}" name="answer" class="form-select" data-key="buildingId" data-customer-id="${escape(savedCustomerId)}">
        ${opts}
      </select>`;
      if (buildings.length === 0) {
        selectHtml += `<p class="bid-chat-helper">No buildings yet. <a href="/app/pipeline/customers">Add one first →</a></p>`;
      }
    } else if (q.key === 'profileId') {
      const defaultId = profiles.find((p) => p.isDefault)?.id ?? profiles[0]?.id ?? '';
      const opts = profiles.length === 0
        ? '<option value="">— no profiles yet —</option>'
        : profiles.map((p) => `<option value="${escape(p.id)}"${(answers.profileId ?? defaultId) === p.id ? ' selected' : ''}>${escape(p.name)}${p.isDefault ? ' · default' : ''}</option>`).join('');
      selectHtml = `<select id="chat-answer-${q.step}" name="answer" class="form-select" data-key="profileId">
        ${opts}
      </select>`;
      if (profiles.length === 0) {
        selectHtml += `<p class="bid-chat-helper">No profiles yet. <a href="/app/pipeline/profiles">Add one first →</a></p>`;
      }
    }
  }

  const inputHtml = q.kind === 'select' ? selectHtml : renderInput(q, answers[q.key]);

  // Pre-fill the sqft input with the building's sqft if the
  // operator picked a building in step 2.
  let sqftPrefill = '';
  if (q.key === 'sqft' && typeof answers.buildingId === 'string' && answers.buildingId) {
    const b = buildings.find((x) => x.id === answers.buildingId);
    if (b && b.sqft && !answers.sqft) {
      sqftPrefill = `<p class="bid-chat-helper">From the building: ${b.sqft.toLocaleString()} sqft. Confirm or change.</p>`;
    }
  }

  const progress = currentStep + 1;
  const isFirst = currentStep === 0;
  const isLast = currentStep === REVIEW_STEP;
  const ctaLabel = isLast ? 'Create the draft' : 'Next →';

  // Review step: show a summary of the answers.
  let reviewSummary = '';
  if (isLast) {
    const reviewRows: { label: string; value: string }[] = [];
    reviewRows.push({ label: 'Title', value: typeof answers.title === 'string' ? answers.title : '—' });
    const cust = customers.find((x) => x.id === answers.customerId);
    reviewRows.push({ label: 'Customer', value: cust?.name ?? '—' });
    const bld = buildings.find((x) => x.id === answers.buildingId);
    reviewRows.push({ label: 'Building', value: bld?.name ?? '—' });
    reviewRows.push({ label: 'Sqft', value: typeof answers.sqft === 'number' ? answers.sqft.toLocaleString() : '—' });
    reviewRows.push({ label: 'Rooms', value: typeof answers.numRooms === 'number' ? String(answers.numRooms) : '—' });
    reviewRows.push({ label: 'Segment', value: typeof answers.segment === 'string' ? (answers.segment === 'commercial' ? 'Commercial' : 'Residential') : '—' });
    reviewRows.push({ label: 'Visits / month', value: typeof answers.visitsPerMonth === 'number' ? String(answers.visitsPerMonth) : '—' });
    const prof = profiles.find((x) => x.id === answers.profileId);
    reviewRows.push({ label: 'Price profile', value: prof?.name ?? '—' });
    if (Array.isArray(answers.addOnServices) && answers.addOnServices.length > 0) {
      const labels = (answers.addOnServices as string[])
        .map((v) => PAGE_QUESTIONS[8]?.options?.find((o) => o.value === v)?.label)
        .filter((l): l is string => !!l);
      reviewRows.push({ label: 'Add-ons', value: labels.join(', ') });
    }
    if (typeof answers.notes === 'string' && answers.notes) {
      reviewRows.push({ label: 'Notes', value: answers.notes });
    }
    reviewSummary = `<dl class="bid-chat-review">
      ${reviewRows
        .map(
          (r) => `<div class="bid-chat-review-row">
            <dt>${escape(r.label)}</dt>
            <dd>${escape(r.value)}</dd>
          </div>`
        )
        .join('')}
    </dl>`;
  }

  const body = `
    <div class="shell bid-chat-shell">
      <div class="page-head">
        <div>
          <span class="eyebrow">Bid Generator · Chat</span>
          <h1>Build with chat</h1>
          <p class="page-sub">${escape(String(progress))} of ${TOTAL_STEPS} · ${escape(q.prompt)}</p>
        </div>
        <div class="bid-chat-head-actions">
          <a class="btn" href="/app/pipeline/bids/generator">Back to chooser</a>
        </div>
      </div>

      ${PIPELINE_SUBNAV(c.req.path)}

      <div class="cream-section bid-chat-cream">
        <div class="cream-card bid-chat-card" data-step="${currentStep}" data-key="${escape(q.key)}">
          <div class="bid-chat-progress" aria-label="Step ${progress} of ${TOTAL_STEPS}">
            ${PAGE_QUESTIONS.map(
              (_, i) => `<div class="bid-chat-progress-dot${i < currentStep ? ' bid-chat-progress-dot--done' : ''}${i === currentStep ? ' bid-chat-progress-dot--current' : ''}"></div>`
            ).join('')}
          </div>

          <h2 class="bid-chat-prompt">${escape(q.prompt)}</h2>
          ${q.helper ? `<p class="bid-chat-helper bid-chat-helper--lead">${escape(q.helper)}</p>` : ''}

          <form
            id="bid-chat-form"
            method="post"
            action="/api/bids/chat/step"
            class="bid-chat-form"
            data-current-step="${currentStep}"
            data-total-steps="${TOTAL_STEPS}"
          >
            <input type="hidden" name="step" value="${currentStep}" />
            <div class="bid-chat-input-wrap">
              ${inputHtml}
              ${sqftPrefill}
            </div>

            ${reviewSummary}

            <div class="bid-chat-actions">
              ${!isFirst ? `<button type="button" class="btn" data-action="chat-back" data-step="${currentStep}">← Back</button>` : ''}
              <button type="submit" class="btn btn-cta" ${q.kind === 'select' && q.key === 'customerId' && customers.length === 0 ? ' disabled' : ''}>${escape(ctaLabel)}</button>
            </div>
          </form>
        </div>
      </div>
    </div>

    <script>
      (function() {
        var DROPDOWNS = ${dropdownData};
        // Building dropdown filters client-side when the customer
        // changes (so the operator can rewind the chat without
        // re-picking the customer). We re-render the option list
        // in place.
        var buildingSelect = document.querySelector('select[data-key="buildingId"]');
        var customerSelect = document.querySelector('select[data-key="customerId"]');
        if (buildingSelect && customerSelect) {
          customerSelect.addEventListener('change', function() {
            var cid = customerSelect.value;
            var filtered = DROPDOWNS.buildings.filter(function(b) {
              return !cid || b.customerId === cid;
            });
            var opts = '<option value="">' + (cid ? '— pick a building —' : '— pick a customer first —') + '</option>';
            for (var i = 0; i < filtered.length; i++) {
              var b = filtered[i];
              var sqft = b.sqft ? ' · ' + b.sqft.toLocaleString() + ' sqft' : '';
              opts += '<option value="' + b.id + '" data-customer-id="' + (b.customerId || '') + '" data-sqft="' + (b.sqft || 0) + '">' + b.name + sqft + '</option>';
            }
            buildingSelect.innerHTML = opts;
          });
        }
        // Back button: rewind one step by POSTing the previous step
        // with a no-op answer. Simpler than a dedicated /back route.
        var backBtn = document.querySelector('[data-action="chat-back"]');
        if (backBtn) {
          backBtn.addEventListener('click', function() {
            var step = parseInt(backBtn.getAttribute('data-step'), 10);
            fetch('/api/bids/chat/step', {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({ step: step - 1, answer: null })
            }).then(function(r) { return r.json(); }).then(function() {
              window.location.reload();
            }).catch(function() {
              window.location.reload();
            });
          });
        }
        // Form submit: serialize the right answer shape per kind.
        var form = document.getElementById('bid-chat-form');
        if (form) {
          form.addEventListener('submit', function(e) {
            e.preventDefault();
            var stepInput = form.querySelector('input[name="step"]');
            var step = parseInt(stepInput.value, 10);
            var answer;
            if (step === ${REVIEW_STEP}) {
              answer = null;
            } else {
              // Find the right input by kind.
              var kind = form.getAttribute('data-current-step') && (${JSON.stringify(PAGE_QUESTIONS.map((q) => q.kind))})[step];
              if (kind === 'multiselect') {
                var boxes = form.querySelectorAll('input[type="checkbox"]:checked');
                answer = Array.prototype.slice.call(boxes).map(function(b) { return b.value; });
              } else if (kind === 'radio') {
                var radio = form.querySelector('input[type="radio"]:checked');
                answer = radio ? radio.value : '';
              } else {
                var single = form.querySelector('select[name="answer"], textarea[name="answer"], input[name="answer"]');
                answer = single ? single.value : '';
              }
            }
            fetch('/api/bids/chat/step', {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({ step: step, answer: answer })
            }).then(function(r) { return r.json(); }).then(function(data) {
              if (data.redirectTo) {
                window.location.href = data.redirectTo;
              } else {
                window.location.reload();
              }
            }).catch(function(err) {
              alert('Could not save this step: ' + (err.message || 'unknown error'));
            });
          });
        }
      })();
    </script>
  `;

  const { orgs } = await loadUserOrgs(c, user);
  return c.html(
    renderShell({
      title: `Build with chat · ${progress}/${TOTAL_STEPS} · Tidy`,
      body,
      env: 'signed-in',
      user,
      orgs: orgs as OrgSummary[],
      topnav: APP_TOPNAV,
      currentPath: c.req.path,
      trial,
    }),
    200,
    { 'Cache-Control': 'no-store' }
  );
});

export default appBidChat;
