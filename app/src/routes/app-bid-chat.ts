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
import { TIER_DISPLAY_NAME, escape, renderShell, type OrgSummary, type SessionUser,  } from '../lib/page';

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

type Customer = { id: string; name: string; address: string | null; contactName: string | null };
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
    .select({
      id: schema.customers.id,
      name: schema.customers.name,
      address: schema.customers.address,
      contactName: schema.customers.contactName,
    })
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
    return c.redirect('/app/prospects/bids/chat');
  }

  // Build the picker card HTML for select-kind questions (customer /
  // building / profile). Uses the v1 workspace picker-trigger pattern:
  // a "current value" trigger (the clickable button with "— pick a X
  // —" placeholder or the picked entity's name + › chevron) + a
  // separate "+ New" button. The answer (id) lives in a hidden field.
  let pickerHtml = '';
  if (q.kind === 'select') {
    type PickerKind = 'customer' | 'building' | 'profile';
    let kind: PickerKind;
    let kindLabel: string;
    let kindPlural: string;
    let currentId = '';
    let currentName: string | null = null;
    let emptyHint: string;

    if (q.key === 'customerId') {
      kind = 'customer'; kindLabel = 'customer'; kindPlural = 'customers';
      currentId = typeof answers.customerId === 'string' ? answers.customerId : '';
      currentName = customers.find((c) => c.id === currentId)?.name ?? null;
      emptyHint = customers.length === 0
        ? `You don't have any ${kindPlural} yet.`
        : 'No customer selected yet.';
    } else if (q.key === 'buildingId') {
      kind = 'building'; kindLabel = 'building'; kindPlural = 'buildings';
      currentId = typeof answers.buildingId === 'string' ? answers.buildingId : '';
      currentName = buildings.find((b) => b.id === currentId)?.name ?? null;
      const hasCustomer = typeof answers.customerId === 'string' && answers.customerId;
      const customerName = hasCustomer ? customers.find((c) => c.id === answers.customerId)?.name : null;
      emptyHint = !hasCustomer
        ? 'Pick a customer first to see their buildings.'
        : buildings.filter((b) => b.customerId === answers.customerId).length === 0
          ? `${customerName ?? 'This customer'} has no buildings yet.`
          : 'No building selected yet.';
    } else {
      kind = 'profile'; kindLabel = 'price profile'; kindPlural = 'profiles';
      const defaultId = profiles.find((p) => p.isDefault)?.id ?? profiles[0]?.id ?? '';
      currentId = typeof answers.profileId === 'string' ? answers.profileId : (defaultId || '');
      currentName = profiles.find((p) => p.id === currentId)?.name ?? null;
      emptyHint = profiles.length === 0
        ? `You don't have any ${kindPlural} yet.`
        : 'No price profile selected yet.';
    }

    // v1 picker pattern: picker-trigger button (left, flex: 1) +
    // separate "+ New" button (right). Trigger label is "— pick a X —"
    // placeholder until picked, then the entity's name. The › chevron
    // is a single ::after character (NOT a custom SVG that tiles
    // across the row — that was the bug in the v3 page that the user
    // flagged in the screenshot).
    const isPicked = currentName != null;
    const triggerLabel = isPicked
      ? escape(currentName!)
      : `— pick a ${escape(kindLabel)} —`;
    const detailLine =
      kind === 'customer' && isPicked
        ? customers.find((c) => c.id === currentId)?.address ?? ''
        : kind === 'building' && isPicked
          ? (() => {
              const b = buildings.find((x) => x.id === currentId);
              if (!b) return '';
              const customer = customers.find((c) => c.id === b.customerId);
              const parts = [];
              if (b.sqft) parts.push(b.sqft.toLocaleString() + ' sqft');
              if (customer) parts.push(customer.name);
              return parts.join(' · ');
            })()
          : kind === 'profile' && isPicked && profiles.find((p) => p.id === currentId)?.isDefault
            ? 'default profile'
            : '';

    pickerHtml = `
      <div class="bid-chat-picker" data-picker-kind="${escape(kind)}" data-picker-key="${escape(q.key)}">
        <div class="picker-row">
          <button
            type="button"
            class="picker-trigger"
            id="bid-chat-${escape(kind)}-trigger"
            data-picker-for="${escape(q.key)}"
            data-action="open-picker"
            data-picker="${escape(kind)}"
            aria-haspopup="dialog"
            data-picked="${isPicked ? '1' : '0'}"
          >
            <span class="picker-selected-label">${triggerLabel}</span>
            ${detailLine ? `<span class="picker-selected-detail">${escape(detailLine)}</span>` : ''}
          </button>
          <button
            type="button"
            class="btn btn-sm btn-primary"
            data-action="open-new"
            data-entity="${escape(kind)}"
          >+ New</button>
        </div>
        <input type="hidden" name="answer" value="${escape(currentId)}" data-picker-input />
        ${!isPicked && emptyHint ? `<p class="bid-chat-picker-empty-hint">${escape(emptyHint)}</p>` : ''}
      </div>`;
  }

  const inputHtml = q.kind === 'select' ? pickerHtml : renderInput(q, answers[q.key]);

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
          <a class="btn bid-chat-back" href="/app/pipeline">← Pipeline</a>
          <a class="btn btn-primary bid-chat-skip" href="/app/pipeline/bids/workspace">Skip to manual builder →</a>
        </div>
      </div>
      <div class="cream-card bid-chat-card" data-step="${currentStep}" data-key="${escape(q.key)}">
          <div class="bid-chat-progress" role="progressbar" aria-valuenow="${progress}" aria-valuemin="1" aria-valuemax="${TOTAL_STEPS}" aria-label="Step ${progress} of ${TOTAL_STEPS}">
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
            data-current-customer="${escape(typeof answers.customerId === 'string' ? answers.customerId : '')}"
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

      <!-- =================================================================
           PICKER DIALOGS (customer / building / profile) — opens when
           the user clicks "Pick existing X" on a picker-kind question.
           Each dialog has a search input + a list of items + a Cancel
           button. The building list filters by the chat's currently-
           picked customer (via the form's data-current-customer).
           ================================================================= -->
      <dialog id="customer-picker-dialog" class="picker-dialog" data-picker-dialog="customer">
        <form method="dialog" class="picker-form">
          <div class="picker-head">
            <h3>Pick a customer</h3>
            <p class="muted">${customers.length} ${customers.length === 1 ? 'customer' : 'customers'}</p>
          </div>
          <input class="picker-search" type="search" placeholder="Search customers…" data-search-target="customer-picker-list" />
          <ul class="picker-list" id="customer-picker-list">
            ${customers.map((c) => `
              <li class="bid-chat-pick-row" data-pick-id="${escape(c.id)}" data-pick-name="${escape(c.name)}" data-pick-kind="customer" data-search-text="${escape(c.name.toLowerCase())}${c.address ? ' ' + escape(c.address.toLowerCase()) : ''}">
                <div class="picker-row-info">
                  <div class="picker-row-name">${escape(c.name)}</div>
                  ${c.address ? `<div class="picker-row-detail">${escape(c.address)}</div>` : ''}
                </div>
                <button type="button" class="btn btn-sm btn-primary" data-action="pick">Pick</button>
              </li>
            `).join('')}
          </ul>
          ${customers.length === 0 ? `<div class="picker-list-empty">No customers yet. Use + New customer to create one.</div>` : ''}
          <div class="picker-foot">
            <button type="button" class="btn btn-sm btn-ghost" data-action="close-dialog" data-entity="customer">Cancel</button>
          </div>
        </form>
      </dialog>

      <dialog id="building-picker-dialog" class="picker-dialog" data-picker-dialog="building">
        <form method="dialog" class="picker-form">
          <div class="picker-head">
            <h3>Pick a building</h3>
            <p class="muted">${buildings.length} ${buildings.length === 1 ? 'building' : 'buildings'} · filtered by customer</p>
          </div>
          <input class="picker-search" type="search" placeholder="Search buildings…" data-search-target="building-picker-list" />
          <ul class="picker-list" id="building-picker-list">
            ${buildings.map((b) => `
              <li class="bid-chat-pick-row" data-pick-id="${escape(b.id)}" data-pick-name="${escape(b.name)}${b.sqft ? ` · ${b.sqft.toLocaleString()} sqft` : ''}" data-pick-kind="building" data-pick-customer="${escape(b.customerId ?? '')}" data-search-text="${escape(b.name.toLowerCase())}${b.sqft ? ' ' + escape(b.sqft.toString()) : ''}">
                <div class="picker-row-info">
                  <div class="picker-row-name">${escape(b.name)}${b.sqft ? ` <span style="font-weight:400;color: #4a4458;">· ${b.sqft.toLocaleString()} sqft</span>` : ''}</div>
                  <div class="picker-row-detail">${customers.find((c) => c.id === b.customerId)?.name ?? '—'}</div>
                </div>
                <button type="button" class="btn btn-sm btn-primary" data-action="pick">Pick</button>
              </li>
            `).join('')}
          </ul>
          ${buildings.length === 0 ? `<div class="picker-list-empty">No buildings yet. Use + New building to create one.</div>` : ''}
          <div class="picker-foot">
            <button type="button" class="btn btn-sm btn-ghost" data-action="close-dialog" data-entity="building">Cancel</button>
          </div>
        </form>
      </dialog>

      <dialog id="profile-picker-dialog" class="picker-dialog" data-picker-dialog="profile">
        <form method="dialog" class="picker-form">
          <div class="picker-head">
            <h3>Pick a price profile</h3>
            <p class="muted">${profiles.length} ${profiles.length === 1 ? 'profile' : 'profiles'}</p>
          </div>
          <input class="picker-search" type="search" placeholder="Search profiles…" data-search-target="profile-picker-list" />
          <ul class="picker-list" id="profile-picker-list">
            ${profiles.map((p) => `
              <li class="bid-chat-pick-row" data-pick-id="${escape(p.id)}" data-pick-name="${escape(p.name)}" data-pick-kind="profile" data-pick-default="${p.isDefault ? '1' : '0'}" data-search-text="${escape(p.name.toLowerCase())}">
                <div class="picker-row-info">
                  <div class="picker-row-name">${escape(p.name)}${p.isDefault ? ' <span class="bid-chat-picker-default">DEFAULT</span>' : ''}</div>
                </div>
                <button type="button" class="btn btn-sm btn-primary" data-action="pick">Pick</button>
              </li>
            `).join('')}
          </ul>
          ${profiles.length === 0 ? `<div class="picker-list-empty">No profiles yet. Use + New profile to create one.</div>` : ''}
          <div class="picker-foot">
            <button type="button" class="btn btn-sm btn-ghost" data-action="close-dialog" data-entity="profile">Cancel</button>
          </div>
        </form>
      </dialog>

      <!-- =================================================================
           QUICK-CREATE DIALOGS (+ New customer / building / profile) —
           opens when the user clicks "+ New X" on a picker-kind
           question. Each dialog has a small form (just the must-have
           fields) that POSTs to the existing /api/* endpoint. On
           success, the dialog closes, the form's hidden answer field
           updates with the new id, the displayed current-value
           refreshes.
           ================================================================= -->
      <dialog id="customer-new-dialog" class="quick-create-dialog" data-quick-create="customer">
        <form class="quick-create-form" id="new-customer-form">
          <div class="picker-head">
            <h3>New customer</h3>
            <p class="muted">Quick create — fill the rest on the customer page</p>
          </div>
          <div class="field"><label>Name *</label><input name="name" required maxlength="200" placeholder="e.g. Acme Property Mgmt" /></div>
          <div class="field"><label>Address</label><input name="address" maxlength="500" placeholder="456 Oak Ave, City" /></div>
          <div class="quick-create-grid">
            <div class="field"><label>Contact name</label><input name="contactName" maxlength="200" placeholder="e.g. Jane Doe" /></div>
            <div class="field"><label>Contact email</label><input name="contactEmail" type="email" maxlength="200" placeholder="jane@example.com" /></div>
          </div>
          <div class="field"><label>Contact phone</label><input name="contactPhone" maxlength="50" placeholder="(555) 123-4567" /></div>
          <div class="quick-create-error" id="new-customer-error" hidden></div>
          <div class="picker-foot">
            <button type="submit" class="btn btn-sm btn-primary">Create customer</button>
            <button type="button" class="btn btn-sm btn-ghost" data-action="close-dialog" data-entity="customer">Cancel</button>
          </div>
        </form>
      </dialog>

      <dialog id="building-new-dialog" class="quick-create-dialog" data-quick-create="building">
        <form class="quick-create-form" id="new-building-form">
          <div class="picker-head">
            <h3>New building</h3>
            <p class="muted">Quick create — fill the rest on the building page</p>
          </div>
          <div class="field"><label>Name *</label><input name="name" required maxlength="200" placeholder="e.g. Tower B" /></div>
          <div class="field"><label>Address</label><input name="address" maxlength="500" placeholder="123 Main St, City" /></div>
          <div class="field"><label>Customer</label>
            <select id="new-building-customer" name="customerId" required>
              <option value="">— pick a customer —</option>
              ${customers.map((c) => `<option value="${escape(c.id)}"${typeof answers.customerId === 'string' && answers.customerId === c.id ? ' selected' : ''}>${escape(c.name)}</option>`).join('')}
            </select>
          </div>
          <div class="quick-create-grid">
            <div class="field"><label>Total sqft</label><input name="sqft" type="number" min="0" step="1" placeholder="e.g. 5000" /></div>
            <div class="field"><label>Type</label>
              <select name="segment">
                <option value="commercial" selected>Commercial</option>
                <option value="residential">Residential</option>
              </select>
            </div>
          </div>
          <div class="quick-create-error" id="new-building-error" hidden></div>
          <div class="picker-foot">
            <button type="submit" class="btn btn-sm btn-primary">Create building</button>
            <button type="button" class="btn btn-sm btn-ghost" data-action="close-dialog" data-entity="building">Cancel</button>
          </div>
        </form>
      </dialog>

      <dialog id="profile-new-dialog" class="quick-create-dialog" data-quick-create="profile">
        <form class="quick-create-form" id="new-profile-form">
          <div class="picker-head">
            <h3>New price profile</h3>
            <p class="muted">Quick create — tune the productivity tasks on the profile page</p>
          </div>
          <div class="field"><label>Name *</label><input name="name" required maxlength="200" placeholder="e.g. Daytime commercials" /></div>
          <div class="quick-create-grid">
            <div class="field"><label>Wage ($/hr, cents)</label><input name="wagePerHourCents" type="number" min="0" step="1" value="2250" /></div>
            <div class="field"><label>Overhead (%)</label><input name="overheadPct" type="number" min="0" max="100" step="1" value="20" /></div>
          </div>
          <div class="quick-create-grid">
            <div class="field"><label>Profit (%)</label><input name="profitPct" type="number" min="0" max="100" step="1" value="15" /></div>
            <div class="field"><label>Consumables (¢/sqft)</label><input name="consumablesPerSqftCents" type="number" min="0" step="1" value="2" /></div>
          </div>
          <div class="quick-create-error" id="new-profile-error" hidden></div>
          <div class="picker-foot">
            <button type="submit" class="btn btn-sm btn-primary">Create profile</button>
            <button type="button" class="btn btn-sm btn-ghost" data-action="close-dialog" data-entity="profile">Cancel</button>
          </div>
        </form>
      </dialog>
    </div>

    <style>
      /* ====================================================================
         CHAT PAGE STYLES (inline so the chat is self-contained).
         The picker dialog styles match the v1 workspace pattern so the
         UX is consistent between the chat and the manual builder.
         ==================================================================== */

      /* Page-head actions: ghost back button (left) + primary skip (right).
         Both are .btn, so they share the pill shape / font / padding. The
         ghost variant drops the bg/glow so the primary skip leads. */
      .bid-chat-head-actions {
        display: flex;
        align-items: center;
        gap: 12px;
      }

      /* Card + progress + prompt */
      .bid-chat-card { padding: 36px 40px 32px; max-width: 640px; margin: 0 auto; }
      .bid-chat-progress { display: flex; gap: 6px; margin-bottom: 28px; }
      .bid-chat-progress-dot {
        flex: 1; height: 4px; border-radius: 2px;
        background: rgba(36, 21, 56, 0.12);
        transition: background 200ms ease;
      }
      .bid-chat-progress-dot--done { background: var(--primary); }
      .bid-chat-progress-dot--current { background: var(--primary); opacity: 0.55; }
      .bid-chat-prompt {
        font-family: 'Fraunces', Georgia, serif;
        font-size: 28px; font-weight: 600; line-height: 1.2;
        margin: 0 0 8px; color: var(--ink);
      }
      .bid-chat-helper {
        color: rgba(36, 21, 56, 0.72); font-size: 14px;
        margin: 0 0 20px;
      }
      .bid-chat-helper--lead { font-size: 15px; margin-bottom: 24px; }
      .bid-chat-actions {
        display: flex; gap: 10px; align-items: center; margin-top: 28px;
        padding-top: 20px; border-top: 1px solid rgba(36, 21, 56, 0.08);
      }
      .bid-chat-actions .btn-cta { margin-left: auto; }
      .bid-chat-actions .btn:disabled,
      .bid-chat-actions .btn[disabled] { opacity: 0.4; cursor: not-allowed; }

      /* Review summary on step 10 */
      .bid-chat-review {
        margin: 20px 0 0; padding: 16px 18px;
        background: rgba(255, 255, 255, 0.55);
        border: 1px solid rgba(36, 21, 56, 0.10);
        border-radius: 12px;
      }
      .bid-chat-review-row {
        display: grid; grid-template-columns: 120px 1fr;
        gap: 12px; padding: 6px 0;
        font-size: 14px; line-height: 1.4;
      }
      /* v0.10.29 (2026-08-21, PR-2 desktop-refinement) — collapse
       * the 120px sidebar into the main column at the 769-880px
       * seam. Above 880px the 120px label column has plenty of
       * room; at narrow desktop the 120px eats too much of the
       * available width and the value column wraps awkwardly.
       * Mirrors the app-bid-workspace.ts .bid-workspace-header +
       * .bid-workspace-header-grid 880px collapse pattern. */
      @media (max-width: 880px) {
        .bid-chat-review-row { grid-template-columns: 1fr; }
      }
      .bid-chat-review-row dt { color: rgba(36, 21, 56, 0.6); font-weight: 500; margin: 0; }
      .bid-chat-review-row dd { color: var(--ink); font-weight: 500; margin: 0; }

      /* ====================================================================
         PICKER CARD (v1 picker-trigger pattern, matches the workspace)
         The "— pick a X —" line is a clickable <button class="picker-trigger">
         that opens the picker dialog on click. The standalone "Pick…" button
         is gone — the trigger IS the picker. The "+ New" button stays
         separate on the right for the inline-create flow.

         The › chevron is a single CSS ::after character (NOT a custom SVG
         that tiles across the row — that was the bug in the v3 page that
         the user flagged in the screenshot).
         ==================================================================== */
      .bid-chat-picker {
        background: transparent;
        border: 0;
        border-radius: 0;
        padding: 0;
      }
      .bid-chat-picker .picker-row {
        display: flex;
        gap: 8px;
        align-items: stretch;
      }
      .bid-chat-picker .picker-trigger {
        flex: 1;
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 12px;
        min-height: 48px;
        padding: 13px 16px;
        background: rgba(255, 255, 255, 0.75);
        border: 1px solid rgba(36, 21, 56, 0.18);
        border-radius: 10px;
        color: var(--ink);
        font-family: inherit;
        font-size: 14px;
        text-align: left;
        cursor: pointer;
        outline: none;
        transition: background 150ms ease, border-color 150ms ease, box-shadow 150ms ease;
      }
      .bid-chat-picker .picker-trigger:hover {
        background: #fff;
        border-color: var(--primary);
      }
      .bid-chat-picker .picker-trigger:focus-visible {
        background: #fff;
        border-color: var(--primary);
        box-shadow: 0 0 0 3px color-mix(in srgb, var(--primary) 22%, transparent);
      }
      .bid-chat-picker .picker-trigger .picker-selected-label {
        color: #4a4458;
        font-weight: 500;
        font-family: ui-monospace, 'JetBrains Mono', monospace;
        font-size: 13px;
        letter-spacing: 0.02em;
        flex: 1 1 auto;
        min-width: 0;
        overflow: hidden;
        text-overflow: ellipsis;
        white-space: nowrap;
      }
      .bid-chat-picker .picker-trigger[data-picked="1"] .picker-selected-label {
        color: var(--ink);
        font-weight: 600;
        font-family: inherit;
        font-size: 15px;
        letter-spacing: 0;
      }
      .bid-chat-picker .picker-trigger .picker-selected-detail {
        color: #4a4458;
        font-size: 12px;
        margin-left: 8px;
        flex: 0 1 auto;
        min-width: 0;
        overflow: hidden;
        text-overflow: ellipsis;
        white-space: nowrap;
      }
      .bid-chat-picker .picker-trigger::after {
        content: '›';
        color: #4a4458;
        font-size: 22px;
        font-weight: 400;
        line-height: 1;
        margin-left: auto;
        flex: 0 0 auto;
        transition: color 150ms ease;
      }
      .bid-chat-picker .picker-trigger:hover::after,
      .bid-chat-picker .picker-trigger:focus-visible::after {
        color: var(--primary);
      }
      .bid-chat-picker .picker-row .btn-sm {
        align-self: stretch;
      }
      .bid-chat-picker-empty-hint {
        color: rgba(36, 21, 56, 0.72);
        font-size: 12px;
        margin: 8px 4px 0;
      }

      /* Picker dialog (matches v1 workspace pattern) */
      .picker-dialog {
        border: 0; border-radius: 18px; padding: 24px;
        max-width: 648px; width: 92vw;
        background: transparent; color: var(--ink);
        box-shadow: none;
      }
      .picker-dialog > .picker-form {
        border-radius: 18px;
        background: var(--paper);
        box-shadow: 0 32px 80px rgba(0, 0, 0, 0.55), 0 2px 8px rgba(0, 0, 0, 0.25);
      }
      .picker-dialog::backdrop {
        background: rgba(0, 0, 0, 0.55);
        backdrop-filter: blur(3px);
      }
      .picker-form { padding: 26px 26px 22px; }
      .picker-head { margin-bottom: 16px; }
      .picker-form h3 {
        font-family: 'Fraunces', Georgia, serif;
        font-size: 24px; font-weight: 600;
        margin: 0 0 4px; color: var(--ink) !important;
        line-height: 1.2;
      }
      .picker-form h3 .muted,
      .picker-head .muted { color: #4a4458 !important; font-size: 12px; margin: 0; }
      .picker-search {
        width: 100%; padding: 12px 16px;
        font-size: 14px; font-family: inherit; color: var(--ink);
        background: #fff;
        border: 1px solid rgba(36, 21, 56, 0.18);
        border-radius: 10px; outline: none;
        margin-bottom: 12px;
      }
      .picker-search:focus {
        border-color: var(--primary);
        box-shadow: 0 0 0 3px color-mix(in srgb, var(--primary) 18%, transparent);
      }
      .picker-list {
        list-style: none; padding: 0; margin: 0 0 14px;
        max-height: 50vh; overflow-y: auto;
        border: 1px solid rgba(36, 21, 56, 0.12);
        border-radius: 12px; background: #fff;
      }
      .picker-list li {
        display: flex; align-items: center; justify-content: space-between;
        gap: 12px; padding: 14px 16px;
        border-bottom: 1px solid rgba(36, 21, 56, 0.06);
        cursor: pointer; transition: background 120ms ease;
      }
      .picker-list li:hover { background: color-mix(in srgb, var(--primary) 4%, transparent); }
      .picker-list li:last-of-type { border-bottom: 0; }
      .picker-row-info { flex: 1 1 auto; min-width: 0; }
      .picker-row-name { font-weight: 600; color: var(--ink); font-size: 15px; }
      .picker-row-detail {
        font-size: 12px; color: #4a4458;
        margin-top: 2px; overflow: hidden;
        text-overflow: ellipsis; white-space: nowrap;
      }
      .picker-list-empty {
        padding: 28px 16px; text-align: center;
        color: #4a4458; font-size: 13px;
      }
      .picker-foot {
        display: flex; justify-content: flex-end; gap: 8px;
        align-items: center; margin-top: 4px;
      }
      .picker-foot > .btn-ghost { margin-right: auto; }

      /* Quick-create dialog (matches v1) */
      .quick-create-dialog {
        border: 0; border-radius: 18px; padding: 24px;
        max-width: 588px; width: 92vw;
        background: transparent; color: var(--ink);
        box-shadow: none;
      }
      .quick-create-dialog > .quick-create-form {
        border-radius: 18px;
        background: var(--paper);
        box-shadow: 0 32px 80px rgba(0, 0, 0, 0.55), 0 2px 8px rgba(0, 0, 0, 0.25);
      }
      .quick-create-dialog::backdrop {
        background: rgba(0, 0, 0, 0.55);
        backdrop-filter: blur(3px);
      }
      .quick-create-form { padding: 26px 26px 20px; }
      .quick-create-form .picker-head { margin-bottom: 16px; }
      .quick-create-form .picker-head h3 {
        font-family: 'Fraunces', Georgia, serif;
        font-size: 24px; font-weight: 600;
        margin: 0 0 4px; color: var(--ink) !important;
      }
      .quick-create-form .field { margin-bottom: 14px; }
      .quick-create-form .field:last-of-type { margin-bottom: 0; }
      .quick-create-form .picker-foot { margin-top: 18px; }
      .quick-create-form .picker-foot > .btn-primary { margin-right: auto; }
      .quick-create-dialog .field input,
      .quick-create-dialog .field select,
      .quick-create-dialog .field textarea {
        background: rgba(255, 255, 255, 0.7) !important;
        color: var(--ink) !important;
        border: 1px solid rgba(36, 21, 56, 0.18) !important;
      }
      .quick-create-dialog .field input:focus,
      .quick-create-dialog .field select:focus,
      .quick-create-dialog .field textarea:focus {
        background: #fff !important;
        border-color: var(--primary) !important;
      }
      .quick-create-dialog .field input::placeholder,
      .quick-create-dialog .field textarea::placeholder {
        color: rgba(36, 21, 56, 0.4) !important;
      }
      .quick-create-grid {
        display: grid; grid-template-columns: 1fr 1fr;
        gap: 12px;
      }
      /* v0.10.29 (2026-08-21, PR-2 desktop-refinement) — collapse
       * the 2-col input pairs to a single column at <=880px so
       * the form fields always have the full available width.
       * Mirrors the app-bid-workspace.ts 880px collapse pattern. */
      @media (max-width: 880px) {
        .quick-create-grid { grid-template-columns: 1fr; }
      }
      .quick-create-error {
        margin: 12px 0 0; padding: 10px 14px;
        background: rgba(199, 90, 60, 0.10);
        border: 1px solid rgba(199, 90, 60, 0.35);
        color: #7a3520; border-radius: 8px; font-size: 13px;
      }
      .quick-create-error[hidden] { display: none; }
      .bid-chat-pick-row[data-pick-default="1"] .picker-row-name::after {
        content: ' · DEFAULT';
        font-size: 9px; font-weight: 700; letter-spacing: 0.1em;
        text-transform: uppercase; color: var(--primary);
        margin-left: 6px;
      }
    </style>

    <script>
      (function() {
        var DROPDOWNS = ${dropdownData};

        // =================================================================
        // V1 PICKER-TRIGGER PATTERN (matches the workspace at
        // app-bid-workspace.ts:935-1000). The "— pick a X —" line IS
        // the button that opens the picker dialog. The "+ New" button
        // is a separate sibling. When a row is picked, the trigger
        // label + data-picked attribute update so the trigger
        // switches from the monospace placeholder to the entity's
        // name. The › chevron is a single CSS ::after character.
        // =================================================================
        function openDialog(id) {
          var dlg = document.getElementById(id);
          if (dlg && typeof dlg.showModal === 'function') dlg.showModal();
        }
        function closeDialog(id) {
          var dlg = document.getElementById(id);
          if (dlg && dlg.open) dlg.close();
        }
        function escapeHtml(s) {
          return String(s == null ? '' : s)
            .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
            .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
        }
        // The map from picker "kind" (customer / building / profile)
        // to its chat question's hidden input. The hidden input lives
        // INSIDE the picker card div (data-picker-kind="<kind>"). The
        // data-picker-key is on the parent div, not the input.
        function findPickerInput(kind) {
          var picker = document.querySelector('.bid-chat-picker[data-picker-kind="' + kind + '"]');
          return picker ? picker.querySelector('input[name="answer"]') : null;
        }
        function findTrigger(kind) {
          return document.querySelector('.bid-chat-picker .picker-trigger[data-picker="' + kind + '"]');
        }
        // Update the picker trigger's label + data-picked attribute.
        function setTriggerValue(kind, name, detail) {
          var trigger = findTrigger(kind);
          if (!trigger) return;
          var label = trigger.querySelector('.picker-selected-label');
          if (label) label.textContent = name;
          trigger.setAttribute('data-picked', '1');
          // Detail line (e.g. "Tower B · 5000 sqft · Acme" for buildings).
          var existingDetail = trigger.querySelector('.picker-selected-detail');
          if (existingDetail) existingDetail.remove();
          if (detail) {
            var span = document.createElement('span');
            span.className = 'picker-selected-detail';
            span.textContent = detail;
            trigger.insertBefore(span, label.nextSibling);
          }
          // Remove the empty-state hint if it was there.
          var picker = document.querySelector('.bid-chat-picker[data-picker-kind="' + kind + '"]');
          if (picker) {
            var hint = picker.querySelector('.bid-chat-picker-empty-hint');
            if (hint) hint.remove();
          }
        }
        // Open the picker dialog when the trigger is clicked.
        document.querySelectorAll('[data-action="open-picker"]').forEach(function(btn) {
          btn.addEventListener('click', function() {
            openDialog(btn.getAttribute('data-picker') + '-picker-dialog');
          });
        });
        // Open the quick-create dialog when "+ New" is clicked.
        document.querySelectorAll('[data-action="open-new"]').forEach(function(btn) {
          btn.addEventListener('click', function() {
            openDialog(btn.getAttribute('data-entity') + '-new-dialog');
            // Pre-fill the building's customerId from the chat's
            // currently-picked customer. The chat session's
            // customerId is stored in the form's data-current-customer
            // attribute (set on first render + after a quick-create
            // customer succeeds).
            if (btn.getAttribute('data-entity') === 'building') {
              var chatForm = document.getElementById('bid-chat-form');
              if (chatForm) {
                var prevCustomer = chatForm.getAttribute('data-current-customer') || '';
                if (prevCustomer) {
                  var f = document.getElementById('new-building-customer');
                  if (f) f.value = prevCustomer;
                }
              }
            }
          });
        });
        // Click a row in the picker list → set the hidden field,
        // update the trigger label, close the dialog.
        document.querySelectorAll('.bid-chat-pick-row').forEach(function(row) {
          row.addEventListener('click', function() {
            var id = row.getAttribute('data-pick-id');
            var name = row.getAttribute('data-pick-name');
            var kind = row.getAttribute('data-pick-kind');
            var isDefault = row.getAttribute('data-pick-default') === '1';
            var input = findPickerInput(kind);
            if (input) input.value = id;
            // For the trigger label, prefer the plain name (no sqft /
            // address suffix from data-pick-name). Build a clean label
            // + detail from the row's structured data.
            var label = name;
            var detail = '';
            if (kind === 'building') {
              // data-pick-name is "Building Name · 5000 sqft" — split
              // off the name + use the rest as detail (combined with
              // the customer name from the row's .picker-row-detail).
              var parts = name.split(' · ');
              label = parts[0];
              var sqftPart = parts.slice(1).join(' · ');
              var customerName = row.querySelector('.picker-row-detail')?.textContent || '';
              var detailParts = [];
              if (sqftPart) detailParts.push(sqftPart);
              if (customerName && customerName !== '—') detailParts.push(customerName);
              detail = detailParts.join(' · ');
            } else if (kind === 'customer') {
              var addr = row.querySelector('.picker-row-detail')?.textContent || '';
              if (addr) detail = addr;
            } else if (kind === 'profile') {
              if (isDefault) detail = 'default profile';
            }
            setTriggerValue(kind, label, detail);
            // If we picked a customer, the building picker (if the
            // user goes back) needs to be re-filtered. The form's
            // data-current-customer drives the building filter on
            // next render.
            if (kind === 'customer') {
              var chatForm = document.getElementById('bid-chat-form');
              if (chatForm) chatForm.setAttribute('data-current-customer', id);
            }
            closeDialog(kind + '-picker-dialog');
          });
        });
        // Filter the building picker list by the picked customer.
        var filterPicker = function() {
          var list = document.getElementById('building-picker-list');
          if (!list) return;
          var custInput = document.querySelector('[data-picker-input][name="answer"][data-picker-key="customerId"]');
          // The current chat's customerId might live on the customer
          // picker card (if we got here via back) or on the form's
          // data attr. Just use the form's data-current-customer.
          var form = document.getElementById('bid-chat-form');
          var cid = form ? form.getAttribute('data-current-customer') : '';
          list.querySelectorAll('li.bid-chat-pick-row').forEach(function(li) {
            var rowCust = li.getAttribute('data-pick-customer') || '';
            var show = !cid || rowCust === cid;
            li.style.display = show ? '' : 'none';
          });
          var empty = document.getElementById('building-picker-empty');
          if (empty) {
            var visible = list.querySelectorAll('li.bid-chat-pick-row:not([style*="display: none"])').length;
            empty.style.display = visible === 0 ? '' : 'none';
          }
        };
        // =================================================================
        // QUICK-CREATE DIALOGS (+ New customer / building / profile)
        // =================================================================
        function showError(id, msg) {
          var el = document.getElementById(id);
          if (!el) return;
          el.textContent = msg;
          el.hidden = false;
        }
        function hideError(id) {
          var el = document.getElementById(id);
          if (el) el.hidden = true;
        }
        function quickCreate(opts) {
          var form = document.getElementById(opts.formId);
          if (!form) return;
          form.addEventListener('submit', function(e) {
            e.preventDefault();
            hideError(opts.errorId);
            var body = {};
            new FormData(form).forEach(function(v, k) { body[k] = v; });
            fetch(opts.endpoint, {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify(body)
            }).then(function(r) { return r.json().then(function(j) { return { ok: r.ok, body: j }; }); })
              .then(function(res) {
                if (!res.ok) {
                  showError(opts.errorId, (res.body && (res.body.message || res.body.error)) || 'Could not create.');
                  return;
                }
                var newId = res.body.id || (res.body.data && res.body.data.id) || '';
                var newName = res.body.name || (res.body.data && res.body.data.name) || '(new)';
                var kind = opts.kind;
                // Update the chat's hidden field + trigger label.
                var input = findPickerInput(kind);
                if (input) input.value = newId;
                // For the trigger detail line, mirror the v1 workspace
                // row format (address for customers, sqft+customer for
                // buildings, default for profiles).
                var detail = '';
                if (kind === 'customer') {
                  detail = body.address || '';
                } else if (kind === 'building') {
                  var parts = [];
                  if (body.sqft) parts.push(Number(body.sqft).toLocaleString() + ' sqft');
                  var custSel = document.getElementById('new-building-customer');
                  if (custSel && custSel.selectedOptions[0]) {
                    parts.push(custSel.selectedOptions[0].textContent);
                  }
                  detail = parts.join(' · ');
                } else if (kind === 'profile') {
                  detail = body.isDefault ? 'default profile' : '';
                }
                setTriggerValue(kind, newName, detail);
                // Persist the new id in the form's data-current-* so
                // the building picker re-filters correctly.
                if (kind === 'customer') {
                  var chatForm = document.getElementById('bid-chat-form');
                  if (chatForm) chatForm.setAttribute('data-current-customer', newId);
                }
                closeDialog(opts.dialogId);
                form.reset();
              })
              .catch(function(err) {
                showError(opts.errorId, 'Network error: ' + (err.message || 'unknown'));
              });
          });
        }
        quickCreate({
          kind: 'customer',
          dialogId: 'customer-new-dialog',
          formId: 'new-customer-form',
          errorId: 'new-customer-error',
          endpoint: '/api/customers'
        });
        quickCreate({
          kind: 'building',
          dialogId: 'building-new-dialog',
          formId: 'new-building-form',
          errorId: 'new-building-error',
          endpoint: '/api/buildings'
        });
        quickCreate({
          kind: 'profile',
          dialogId: 'profile-new-dialog',
          formId: 'new-profile-form',
          errorId: 'new-profile-error',
          endpoint: '/api/profiles'
        });
        // Initial filter on the building picker (in case the user
        // backed into the building step with a customer already picked).
        filterPicker();

        // =================================================================
        // SEARCH FILTERS (filter the picker list as the user types)
        // =================================================================
        document.querySelectorAll('.picker-search').forEach(function(input) {
          input.addEventListener('input', function() {
            var targetId = input.getAttribute('data-search-target');
            var list = document.getElementById(targetId);
            if (!list) return;
            var q = input.value.toLowerCase().trim();
            var visibleCount = 0;
            list.querySelectorAll('li.bid-chat-pick-row').forEach(function(li) {
              var text = li.getAttribute('data-search-text') || '';
              var show = !q || text.indexOf(q) !== -1;
              li.style.display = show ? '' : 'none';
              if (show) visibleCount++;
            });
            // Update the muted "N matching" text if it exists.
            var picker = list.closest('.picker-form');
            if (picker) {
              var muted = picker.querySelector('.picker-head .muted');
              if (muted && muted.getAttribute('data-dynamic-count') === '1') {
                muted.textContent = visibleCount + ' matching';
              }
            }
          });
        });

        // =================================================================
        // CLOSE DIALOG (Cancel buttons in the picker / quick-create)
        // =================================================================
        document.querySelectorAll('[data-action="close-dialog"]').forEach(function(btn) {
          btn.addEventListener('click', function() {
            var entity = btn.getAttribute('data-entity') || '';
            closeDialog(entity + '-picker-dialog');
            closeDialog(entity + '-new-dialog');
          });
        });
        // Click outside the dialog (backdrop click) also closes.
        document.querySelectorAll('.picker-dialog, .quick-create-dialog').forEach(function(dlg) {
          dlg.addEventListener('click', function(ev) {
            // The padding-ring trick: clicking the dialog itself (not a
            // descendant) closes it. See entity-popup.ts for context.
            if (ev.target === dlg) dlg.close();
          });
        });

        // =================================================================
        // ENABLE / DISABLE THE NEXT BUTTON based on picker state
        // =================================================================
        // If the current question is a picker (customer/building/profile)
        // and the hidden field is empty, the Next button is disabled.
        // The button is re-enabled as soon as a value is picked or a new
        // entity is created.
        var form = document.getElementById('bid-chat-form');
        var submitBtn = form ? form.querySelector('button[type="submit"]') : null;
        var pickerCard = document.querySelector('.bid-chat-picker');
        function syncSubmitState() {
          if (!submitBtn || !pickerCard) return;
          var input = pickerCard.querySelector('input[name="answer"]');
          var hasValue = input && input.value && input.value.length > 0;
          if (hasValue) {
            submitBtn.disabled = false;
            submitBtn.removeAttribute('disabled');
          } else {
            submitBtn.disabled = true;
            submitBtn.setAttribute('disabled', '1');
          }
        }
        // Watch the hidden field for changes (initial check + after pick).
        syncSubmitState();
        var hiddenInput = pickerCard ? pickerCard.querySelector('input[name="answer"]') : null;
        if (hiddenInput) {
          new MutationObserver(syncSubmitState).observe(hiddenInput, { attributes: true });
        }

        // Back button: POST {action: "rewind"} — the API decrements
        // currentStep without validating. The page re-renders with
        // the previous question (its saved answer pre-fills).
        var backBtn = document.querySelector('[data-action="chat-back"]');
        // Back button: POST {action: "rewind"} — the API decrements
        // currentStep without validating. The page re-renders with
        // the previous question (its saved answer pre-fills).
        var backBtn = document.querySelector('[data-action="chat-back"]');
        if (backBtn) {
          backBtn.addEventListener('click', function() {
            fetch('/api/bids/chat/step', {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({ action: 'rewind' })
            }).then(function(r) {
              if (!r.ok) throw new Error('rewind failed');
              return r.json();
            }).then(function() {
              window.location.reload();
            }).catch(function() {
              alert('Could not go back. Please try again.');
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
      currentPath: c.req.path,
      trial,
    }),
    200,
    { 'Cache-Control': 'no-store' }
  );
});

export default appBidChat;
