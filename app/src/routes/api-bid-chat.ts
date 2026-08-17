/**
 * /api/bids/chat/step — Step endpoint for the Bid Generator chat
 * (PR 3, 2026-08-13).
 *
 * The "Build with chat" entry point walks the operator through 11
 * questions one at a time. Each Next button POSTs to this endpoint
 * with { step, answer }; we validate, persist to `chat_sessions`,
 * and return the next step (or the redirect URL on the last step).
 *
 * The endpoint is session-resumable: on the first call, it creates
 * a new `chat_sessions` row. On subsequent calls, it looks up the
 * most-recent in-progress session for (orgId, userId) and updates
 * that row. The operator can close the tab mid-chat and pick up
 * from where they left off (per docs/BID-GENERATOR.md Q5).
 *
 * PR 3 ships the programmatic (no-LLM) mode. The 11 questions +
 * their answer types are defined in `QUESTIONS` below — the spec
 * is in docs/BID-GENERATOR.md §Q5 "The chat flow (programmatic,
 * locked order)".
 *
 * The endpoint does NOT meter LLM usage. PR 4 (LLM mode) will
 * add `usageEvents.llm_bid_draft` rows on the LLM path.
 *
 * Auth: requireAuth. The session is keyed by (orgId, userId); no
 * cross-org cross-user bleed.
 *
 * Mount: registered in src/index.ts at
 *   app.route('/api/bids/chat/step', apiBidChatStep)
 * which MUST be registered BEFORE `app.route('/api/bids', bids)`
 * (the latter would otherwise match `chat` as a bid id).
 */
import { Hono } from 'hono';
import { and, desc, eq, isNull } from 'drizzle-orm';
import { getDb } from '../db/client';
import * as schema from '../db/schema';
import { calculateBid, type AreaInput } from '../lib/bidding/calculator';
import { computeBidTotals } from '../lib/bid-tax';
import {
  generateId,
  parseJson,
  requireAuth,
  type AppContext,
} from '../lib/auth-middleware';

const apiBidChatStep = new Hono<AppContext>();
apiBidChatStep.use('*', requireAuth);

/**
 * The 11 questions (per docs/BID-GENERATOR.md §Q5 "The chat flow,
 * programmatic, locked order"). Each step has:
 *   - `key`: the answersJson field name
 *   - `prompt`: the question rendered on the page
 *   - `helper`: optional subtext
 *   - `kind`: input type ('text' | 'number' | 'select' | 'radio' |
 *           'multiselect' | 'popup' — popup is reserved for PR 3+)
 *   - `options`: for select/radio/multiselect
 *   - `validate`: server-side answer validator
 *
 * Step 0 is reserved for "Resume previous chat?" (out of scope for
 * PR 3 — the page handles resume by re-rendering the saved
 * `currentStep` on load).
 *
 * The first 10 steps collect input; step 10 is the "Review" step
 * (the operator clicks "Create the bid draft" to commit the chat
 * answers to a bid row + redirect to the workspace).
 */
type StepKind = 'text' | 'number' | 'select' | 'radio' | 'multiselect';

type Step = {
  key: string;
  prompt: string;
  helper?: string;
  kind: StepKind;
  options?: { value: string; label: string }[];
  /** Returns null on success, or an error message. */
  validate: (raw: unknown) => string | null;
  /** Coerce the validated answer into the stored JSON shape. */
  coerce: (raw: unknown) => unknown;
};

const SEGMENT_OPTIONS = [
  { value: 'commercial', label: 'Commercial' },
  { value: 'residential', label: 'Residential' },
];

const ADDON_OPTIONS = [
  { value: 'carpet', label: 'Carpet cleaning' },
  { value: 'window', label: 'Window cleaning' },
  { value: 'post_construction', label: 'Post-construction cleanup' },
  { value: 'disinfecting', label: 'Disinfecting / sanitizing' },
];

const QUESTIONS: Step[] = [
  {
    key: 'title',
    prompt: "What's the bid for?",
    helper: 'A short label so you can find this bid later (e.g. "Tower B — Q3 nightly").',
    kind: 'text',
    validate: (raw) => {
      if (typeof raw !== 'string') return 'Answer must be text.';
      if (raw.trim().length === 0) return 'A title is required.';
      if (raw.length > 200) return 'Title must be 200 characters or fewer.';
      return null;
    },
    coerce: (raw) => (typeof raw === 'string' ? raw.trim() : ''),
  },
  {
    key: 'customerId',
    prompt: 'Who is the customer?',
    helper: 'Pick from your existing customers. (You can add a new customer first via the Customers page.)',
    kind: 'text',
    validate: (raw) => {
      if (typeof raw !== 'string' || raw.length === 0) return 'Pick a customer.';
      return null;
    },
    coerce: (raw) => (typeof raw === 'string' ? raw : ''),
  },
  {
    key: 'buildingId',
    prompt: "Where's the building?",
    helper: 'Pick the building this bid is for. Filtered to the customer you selected.',
    kind: 'text',
    validate: (raw) => {
      if (typeof raw !== 'string' || raw.length === 0) return 'Pick a building.';
      return null;
    },
    coerce: (raw) => (typeof raw === 'string' ? raw : ''),
  },
  {
    key: 'sqft',
    prompt: 'How big is it?',
    helper: 'Total square footage of the building.',
    kind: 'number',
    validate: (raw) => {
      const n = Number(raw);
      if (!Number.isFinite(n)) return 'Square footage must be a number.';
      if (n < 1) return 'Square footage must be at least 1.';
      if (n > 10_000_000) return 'Square footage looks too high.';
      return null;
    },
    coerce: (raw) => Number(raw),
  },
  {
    key: 'numRooms',
    prompt: 'How many rooms?',
    helper: 'Rough count — refined in the workspace later.',
    kind: 'number',
    validate: (raw) => {
      const n = Number(raw);
      if (!Number.isInteger(n)) return 'Number of rooms must be a whole number.';
      if (n < 0) return 'Number of rooms cannot be negative.';
      if (n > 100_000) return 'Number of rooms looks too high.';
      return null;
    },
    coerce: (raw) => Number(raw),
  },
  {
    key: 'segment',
    prompt: 'What kind of cleaning?',
    kind: 'radio',
    options: SEGMENT_OPTIONS,
    validate: (raw) => {
      if (typeof raw !== 'string') return 'Pick a cleaning type.';
      if (!SEGMENT_OPTIONS.some((o) => o.value === raw)) return 'Pick a valid cleaning type.';
      return null;
    },
    coerce: (raw) => (typeof raw === 'string' ? raw : ''),
  },
  {
    key: 'visitsPerMonth',
    prompt: 'How often?',
    helper: 'Visits per month. 22 = nightly Mon–Fri, 1 = one-time deep clean, 4 = weekly.',
    kind: 'number',
    validate: (raw) => {
      const n = Number(raw);
      if (!Number.isInteger(n)) return 'Visits per month must be a whole number.';
      if (n < 1) return 'Visits per month must be at least 1.';
      if (n > 366) return 'Visits per month cannot exceed 366.';
      return null;
    },
    coerce: (raw) => Number(raw),
  },
  {
    key: 'profileId',
    prompt: 'Which price profile?',
    helper: 'The rates for this bid. The default profile is preselected on the workspace.',
    kind: 'text',
    validate: (raw) => {
      if (typeof raw !== 'string' || raw.length === 0) return 'Pick a price profile.';
      return null;
    },
    coerce: (raw) => (typeof raw === 'string' ? raw : ''),
  },
  {
    key: 'addOnServices',
    prompt: 'Any add-on services?',
    helper: 'Check all that apply. You can refine the line items in the workspace.',
    kind: 'multiselect',
    options: ADDON_OPTIONS,
    validate: (raw) => {
      if (raw === null || raw === undefined) return null;
      if (!Array.isArray(raw)) return 'Answer must be a list.';
      for (const v of raw) {
        if (typeof v !== 'string') return 'Each add-on must be a string.';
        if (!ADDON_OPTIONS.some((o) => o.value === v)) return `Unknown add-on: ${v}`;
      }
      return null;
    },
    coerce: (raw) => (Array.isArray(raw) ? raw.filter((v) => typeof v === 'string') : []),
  },
  {
    key: 'notes',
    prompt: 'Anything else?',
    helper: 'Special requirements, scope notes, customer preferences. Optional.',
    kind: 'text',
    validate: () => null,
    coerce: (raw) => (typeof raw === 'string' ? raw.trim() : ''),
  },
  {
    key: '__review__',
    prompt: 'Review the bid',
    helper: "When you're ready, click Create the draft. You can edit everything in the workspace.",
    kind: 'text',
    validate: () => null,
    coerce: () => null,
  },
];

const TOTAL_STEPS = QUESTIONS.length; // 11
const LAST_INPUT_STEP = TOTAL_STEPS - 2; // index 9 = the "notes" step. The "review" step is index 10.
const REVIEW_STEP = TOTAL_STEPS - 1; // index 10

type Answers = {
  title?: string;
  customerId?: string;
  buildingId?: string;
  sqft?: number;
  numRooms?: number;
  segment?: 'commercial' | 'residential';
  visitsPerMonth?: number;
  profileId?: string;
  addOnServices?: string[];
  notes?: string;
};

/** Find or create the active chat session for this (org, user). */
async function getOrCreateSession(
  db: ReturnType<typeof getDb>,
  orgId: string,
  userId: string
): Promise<{ id: string; currentStep: number; answersJson: string; createdBidId: string | null }> {
  const existing = await db
    .select()
    .from(schema.chatSessions)
    .where(
      and(
        eq(schema.chatSessions.orgId, orgId),
        eq(schema.chatSessions.userId, userId),
        // "Active" = no bid created yet. Once the chat commits to a
        // bid, the session is closed; a fresh chat starts a new row.
        isNull(schema.chatSessions.createdBidId)
      )
    )
    .orderBy(desc(schema.chatSessions.updatedAt))
    .limit(1);
  if (existing.length > 0) {
    const row = existing[0]!;
    return {
      id: row.id,
      currentStep: row.currentStep,
      answersJson: row.answersJson,
      createdBidId: row.createdBidId,
    };
  }
  const id = generateId();
  const now = new Date();
  await db.insert(schema.chatSessions).values({
    id,
    orgId,
    userId,
    currentStep: 0,
    mode: 'programmatic',
    answersJson: '{}',
    createdBidId: null,
    createdAt: now,
    updatedAt: now,
  });
  return { id, currentStep: 0, answersJson: '{}', createdBidId: null };
}

/** Commit the chat's answers into a new bid row + line items. */
async function commitChatToBid(
  db: ReturnType<typeof getDb>,
  orgId: string,
  answers: Answers
): Promise<{ bidId: string }> {
  if (!answers.title || !answers.profileId) {
    throw new Error('Cannot commit: title and profileId are required.');
  }
  // Resolve the profile.
  const profileRows = await db
    .select()
    .from(schema.priceProfiles)
    .where(
      and(
        eq(schema.priceProfiles.id, answers.profileId),
        eq(schema.priceProfiles.orgId, orgId)
      )
    )
    .limit(1);
  if (profileRows.length === 0) {
    throw new Error(`Price profile ${answers.profileId} not found.`);
  }
  const p = profileRows[0]!;

  // Verify customer + building belong to the org (if provided).
  if (answers.customerId) {
    const c = await db
      .select({ id: schema.customers.id })
      .from(schema.customers)
      .where(
        and(eq(schema.customers.id, answers.customerId), eq(schema.customers.orgId, orgId))
      )
      .limit(1);
    if (c.length === 0) throw new Error(`Customer ${answers.customerId} not found.`);
  }
  if (answers.buildingId) {
    const b = await db
      .select({ id: schema.buildings.id })
      .from(schema.buildings)
      .where(
        and(eq(schema.buildings.id, answers.buildingId), eq(schema.buildings.orgId, orgId))
      )
      .limit(1);
    if (b.length === 0) throw new Error(`Building ${answers.buildingId} not found.`);
  }

  // The chat captures the building-level shape (sqft, numRooms, segment)
  // but not the per-area line items. Those get refined in the
  // workspace. For now, we save the bid with a single placeholder area
  // (the "main" area) so the calculator has something to work with
  // and the PDF renders. The operator can add/remove areas in the
  // workspace.
  const mainSqft = answers.sqft ?? 0;
  const areas: AreaInput[] = mainSqft > 0
    ? [{ name: 'Main area', sqft: mainSqft, task: 'general' }]
    : [];

  const visitsPerMonth = Math.max(1, Math.min(366, answers.visitsPerMonth ?? 1));
  const calc = calculateBid({
    profile: {
      wagePerHourCents: p.wagePerHourCents,
      overheadPct: p.overheadPct,
      profitPct: p.profitPct,
      productivity: p.productivity,
      consumablesPerSqftCents: p.consumablesPerSqftCents,
    },
    areas,
    visitsPerMonth,
  });

  const bidId = generateId();
  const now = new Date();

  // Cover subtitle: just the add-on labels. Notes go to bids.notes
  // separately (the workspace has its own notes textarea, the
  // cover is for customer-facing copy).
  let coverSubtitle: string | null = null;
  if (answers.addOnServices && answers.addOnServices.length > 0) {
    const labels = answers.addOnServices
      .map((v) => ADDON_OPTIONS.find((o) => o.value === v)?.label)
      .filter((l): l is string => !!l);
    if (labels.length > 0) coverSubtitle = `Add-ons: ${labels.join(', ')}.`;
  }

  // H7d.10 (2026-08-16) — stamp the org's default tax rate at create.
  const orgTaxRows = await db
    .select({ defaultTaxRateBps: schema.organizations.defaultTaxRateBps })
    .from(schema.organizations)
    .where(eq(schema.organizations.id, orgId))
    .limit(1);
  const initialTaxRateBps = orgTaxRows[0]?.defaultTaxRateBps ?? 0;
  const totals = computeBidTotals(calc.subtotals.perVisitCents, initialTaxRateBps);

  // Chat-captured numRooms + segment. The workspace pre-fills
  // these from the bid row (migration 0032, 2026-08-13).
  // Validate segment against the enum at the application
  // layer — the chat's coerce step (question 6) only allows
  // 'commercial' | 'residential' so the runtime type is
  // narrowed, but Drizzle's insert type widens to string.
  // If we ever see a value outside the enum, log it so we
  // know the front-end validation is being bypassed
  // (e.g. a direct API call, a future chat refactor, or a
  // prompt-injection sneaking a 3rd value past the radio).
  // Coerce to null in that case — the workspace UI's
  // segment radio will land in the "no selection" state,
  // which is the safe fallback.
  let segment: 'commercial' | 'residential' | null = null;
  if (answers.segment === 'commercial' || answers.segment === 'residential') {
    segment = answers.segment;
  } else if (answers.segment != null) {
    console.warn('[api-bid-chat] commitChatToBid: unexpected segment value, coercing to null', {
      bidId,
      orgId,
      raw: answers.segment,
      type: typeof answers.segment,
    });
  }

  await db.insert(schema.bids).values({
    id: bidId,
    orgId,
    customerId: answers.customerId ?? null,
    prospectId: null,
    buildingId: answers.buildingId ?? null,
    priceProfileId: p.id,
    title: answers.title,
    coverSubtitle,
    notes: answers.notes ?? null,
    numRooms: typeof answers.numRooms === 'number' ? answers.numRooms : null,
    segment,
    visitsPerMonth,
    status: 'draft',
    totalCents: totals.totalCents,
    subtotalCents: totals.subtotalCents,
    taxCents: totals.taxCents,
    taxRateBps: totals.taxCents > 0 ? initialTaxRateBps : 0,
    followUpCount: 0,
    createdAt: now,
    updatedAt: now,
  });

  if (calc.lineItems.length > 0) {
    const lineItemValues = calc.lineItems.map((li) => ({
      id: generateId(),
      bidId,
      areaId: null,
      description: li.description,
      task: li.task,
      sqft: li.sqft,
      hoursX100: li.hoursX100,
      rateCentsPerHour: li.rateCentsPerHour,
      totalCents: li.totalCents,
      sortOrder: li.sortOrder,
    }));
    await db.insert(schema.bidLineItems).values(lineItemValues);
  }

  return { bidId };
}

apiBidChatStep.post('/', async (c) => {
  const org = c.get('org');
  const user = c.get('user');
  if (!org || !user) return c.json({ error: 'unauthorized' }, 401);

  // Special action: "rewind" — decrement currentStep by 1, no
  // validation, keep all existing answers. Used by the Back button
  // on the chat page. The page re-renders with the previous
  // question (its saved answer pre-fills the form).
  const rawBody = (await c.req.json().catch(() => ({}))) as Record<string, unknown>;
  if (rawBody && rawBody.action === 'rewind') {
    const db = getDb(c.env.DB);
    const session = await getOrCreateSession(db, org.id, user.id);
    const nextStep = Math.max(0, session.currentStep - 1);
    await db
      .update(schema.chatSessions)
      .set({ currentStep: nextStep, updatedAt: new Date() })
      .where(eq(schema.chatSessions.id, session.id));
    return c.json({
      sessionId: session.id,
      step: nextStep,
      isLast: nextStep === REVIEW_STEP,
      totalSteps: TOTAL_STEPS,
    });
  }

  const parsed = await parseJson<{ step: number; answer: unknown }>(c, (raw) => {
    const r = raw as Record<string, unknown>;
    if (typeof r.step !== 'number' || !Number.isInteger(r.step) || r.step < 0 || r.step >= TOTAL_STEPS) {
      return { error: `step must be an integer in [0, ${TOTAL_STEPS - 1}].` };
    }
    return { step: r.step, answer: r.answer };
  });
  if (!parsed.ok) return parsed.response;

  const step = parsed.data.step;
  const answer = parsed.data.answer;
  const question = QUESTIONS[step];
  if (!question) {
    return c.json({ error: 'invalid_step', message: `No question at step ${step}.` }, 400);
  }

  // Validate the answer. Skip validation on the review step (no
  // answer to validate).
  if (step !== REVIEW_STEP) {
    const err = question.validate(answer);
    if (err) {
      return c.json({ error: 'validation_failed', message: err, step }, 400);
    }
  }

  const db = getDb(c.env.DB);
  const session = await getOrCreateSession(db, org.id, user.id);

  // Update the session with the new answer.
  const previousAnswers = JSON.parse(session.answersJson || '{}') as Answers;
  const nextAnswers: Answers =
    step === REVIEW_STEP
      ? previousAnswers
      : { ...previousAnswers, [question.key]: question.coerce(answer) };

  let createdBidId: string | null = session.createdBidId;
  let redirectTo: string | null = null;

  if (step === REVIEW_STEP) {
    // Commit the answers to a bid row. The operator has already
    // validated every step on its own POST; we just need to create
    // the bid and set createdBidId on the session.
    const { bidId } = await commitChatToBid(db, org.id, nextAnswers);
    createdBidId = bidId;
    redirectTo = `/app/pipeline/bids/workspace?from=${bidId}`;
  }

  const nextStep = step === REVIEW_STEP ? REVIEW_STEP : step + 1;
  const now = new Date();
  await db
    .update(schema.chatSessions)
    .set({
      currentStep: nextStep,
      answersJson: JSON.stringify(nextAnswers),
      createdBidId,
      updatedAt: now,
    })
    .where(eq(schema.chatSessions.id, session.id));

  return c.json({
    sessionId: session.id,
    step: nextStep,
    isLast: step === REVIEW_STEP,
    redirectTo,
    totalSteps: TOTAL_STEPS,
  });
});

/** GET returns the active session (for page render). */
apiBidChatStep.get('/', async (c) => {
  const org = c.get('org');
  const user = c.get('user');
  if (!org || !user) return c.json({ error: 'unauthorized' }, 401);

  const db = getDb(c.env.DB);
  const session = await getOrCreateSession(db, org.id, user.id);
  return c.json({
    sessionId: session.id,
    step: session.currentStep,
    totalSteps: TOTAL_STEPS,
    answers: JSON.parse(session.answersJson || '{}'),
    questions: QUESTIONS.map((q, i) => ({
      step: i,
      key: q.key,
      prompt: q.prompt,
      helper: q.helper,
      kind: q.kind,
      options: q.options ?? null,
    })),
  });
});

/** DELETE the active session (start over). */
apiBidChatStep.delete('/', async (c) => {
  const org = c.get('org');
  const user = c.get('user');
  if (!org || !user) return c.json({ error: 'unauthorized' }, 401);

  const db = getDb(c.env.DB);
  await db
    .delete(schema.chatSessions)
    .where(
      and(
        eq(schema.chatSessions.orgId, org.id),
        eq(schema.chatSessions.userId, user.id),
        isNull(schema.chatSessions.createdBidId)
      )
    );
  return c.json({ ok: true });
});

export default apiBidChatStep;
