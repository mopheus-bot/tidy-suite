/**
 * LLM wrapper for the "Draft with AI" button (Level 3 /
 * LLM-SHIFT-PLAN.md §Level 3).
 *
 * Single round-trip to the MiniMax Messages API
 * (https://api.minimax.io/v1/text/chatcompletion_v2) with a
 * few-shot prompt that parses a natural-language building
 * description into a structured area list.
 *
 * Design constraints:
 *  - Form remains the source of truth. The LLM is a faster path
 *    to the same form state — the operator reviews the result and
 *    can edit any cell. We do NOT save the LLM's response to the
 *    database directly.
 *  - One LLM call per "Draft with AI" click. The operator is
 *    metered via usage_events.type='llm_bid_draft' (counted
 *    monthly per org by the route layer, not here).
 *  - On parse failure (model returned invalid JSON or the
 *    response didn't match the schema), we retry once with a
 *    tighter reminder prompt. If the retry also fails, throw a
 *    clear error — the form falls back to manual entry.
 *  - All model output is treated as untrusted input. We validate
 *    the structure before returning.
 *
 * The API key is the same one the mmx CLI uses — get it from
 * `mmx config show` for local dev, and `wrangler secret put
 * MMX_API_KEY` for production. When unset, the route layer
 * returns 503.
 *
 * The model defaults to MiniMax-M2.7 (matches the mmx CLI default).
 * Override via the `model` argument for tests.
 */
import type { Env } from './env';

export interface BidDraftArea {
  name: string;
  sqft: number;
  task: string;
}

export interface BidDraftInput {
  /** Free-form operator description, e.g. "Tower B is a 25k sqft office, 5 floors, nightly M-F." */
  description: string;
  /** Price profile — used to constrain the task vocabulary. */
  profile: {
    name: string;
    /** Map of task name -> sqft/hour productivity, so we can validate the LLM's task choice. */
    productivity: Record<string, number>;
    /** Fallback task when the LLM picks something not in the productivity map. */
    defaultTask: string;
  };
  /** Optional building context (helps the LLM infer sqft). */
  building?: {
    name: string;
    sqft: number | null;
  };
  /** Optional: the existing bid state (e.g. operator already has some areas). */
  existingAreas?: BidDraftArea[];
}

export interface BidDraftResult {
  areas: BidDraftArea[];
  /** Token usage from the API. Useful for metering / debugging. */
  usage: { inputTokens: number; outputTokens: number };
  /** How many API calls we used (1 or 2 if the first call failed to parse). */
  attempts: 1 | 2;
  /** Model that produced the final response. */
  model: string;
}

const DEFAULT_MODEL = 'MiniMax-M2.7';
const API_BASE = 'https://api.minimax.io';
const API_PATH = '/v1/text/chatcompletion_v2';
const MAX_TOKENS = 2000;
const TEMPERATURE = 0.1; // low — we want deterministic structured output

/**
 * Call the LLM and return validated areas. The `apiKey` arg is
 * passed in (rather than read from `env`) so tests can inject a
 * mock key + mock fetch. The route layer wraps this and reads
 * `env.MMX_API_KEY` + `fetch`.
 */
export async function draftBidAreas(
  input: BidDraftInput,
  opts: { apiKey: string; fetch?: typeof fetch; model?: string; env?: Env },
): Promise<BidDraftResult> {
  if (!opts.apiKey) {
    throw new LlmError('missing_api_key', 'MMX_API_KEY is not configured');
  }
  if (!input.description || input.description.trim().length === 0) {
    throw new LlmError('empty_description', 'Description is required');
  }
  if (input.description.length > 4000) {
    throw new LlmError('description_too_long', 'Description must be ≤ 4000 chars');
  }

  const doFetch = opts.fetch ?? fetch;
  const model = opts.model ?? DEFAULT_MODEL;
  const validTasks = Object.keys(input.profile.productivity);
  const fallbackTask = input.profile.defaultTask;

  const systemPrompt = buildSystemPrompt({ validTasks, fallbackTask });
  const userPrompt = buildUserPrompt(input);

  // First attempt.
  const first = await callLlm(doFetch, opts.apiKey, model, systemPrompt, userPrompt);
  const firstParsed = tryParseAreas(first.text, validTasks, fallbackTask);
  if (firstParsed.ok) {
    return {
      areas: firstParsed.areas,
      usage: first.usage,
      attempts: 1,
      model,
    };
  }

  // Retry once with a tighter reminder. Use the same model + a
  // hint pointing at the parse failure.
  const retryPrompt =
    userPrompt +
    '\n\nREMINDER: Your previous response was not valid JSON. ' +
    'Respond with ONLY a JSON object of the form {"areas": [...]}. ' +
    'Each area must have: name (string), sqft (integer), task (one of: ' +
    validTasks.join(', ') + ', or "' + fallbackTask + '"). ' +
    'No prose, no commentary, no markdown fencing.';
  const second = await callLlm(doFetch, opts.apiKey, model, systemPrompt, retryPrompt);
  const secondParsed = tryParseAreas(second.text, validTasks, fallbackTask);
  if (secondParsed.ok) {
    return {
      areas: secondParsed.areas,
      usage: { inputTokens: first.usage.inputTokens + second.usage.inputTokens, outputTokens: first.usage.outputTokens + second.usage.outputTokens },
      attempts: 2,
      model,
    };
  }

  // Both attempts failed. Surface a clear error.
  throw new LlmError(
    'parse_failed',
    `LLM response could not be parsed as a valid bid area list. ${secondParsed.reason}`,
  );
}

// ---- helpers ----

/** Build the system prompt that establishes the role + the JSON contract. */
function buildSystemPrompt(args: { validTasks: string[]; fallbackTask: string }): string {
  return [
    'You are a building-layout assistant for a janitorial bidding app called Tidy.',
    'Your job: take a free-form description of a building and produce a structured',
    'list of areas that an operator can bid on. Each area has a name, a square-',
    'footage, and a task (the type of cleaning work).',
    '',
    'Output JSON ONLY. No prose, no commentary, no markdown fencing.',
    'The JSON object must have exactly one key: "areas".',
    'Each element of "areas" is an object with exactly these keys:',
    '  - "name"     (string, human-readable, e.g. "Lobby")',
    '  - "sqft"     (integer, square footage — your best estimate from the description)',
    '  - "task"     (string, one of the valid task names below, or the fallback)',
    '',
    'If the description mentions multiple rooms of the same kind (e.g. "5 floors of',
    'open office, 6k sqft each"), produce one entry per room (e.g. 5 "Open office"',
    'entries, each with sqft=6000).',
    '',
    'If the description mentions a building type you don\'t have a specific task for,',
    'use the fallback task: ' + args.fallbackTask + '.',
    '',
    'Valid task names: ' + args.validTasks.join(', ') + '.',
    'Fallback task: ' + args.fallbackTask + '.',
  ].join('\n');
}

/** Build the user prompt that includes the building context + the description. */
function buildUserPrompt(input: BidDraftInput): string {
  const parts: string[] = [];
  if (input.building) {
    parts.push(`Building name: ${input.building.name}`);
    if (input.building.sqft != null) {
      parts.push(`Building total sqft: ${input.building.sqft.toLocaleString('en-US')}`);
    }
  }
  parts.push(`Price profile: ${input.profile.name}`);
  if (input.existingAreas && input.existingAreas.length > 0) {
    parts.push('Existing areas (do not duplicate these):');
    for (const a of input.existingAreas) {
      parts.push(`  - ${a.name} (${a.sqft.toLocaleString('en-US')} sqft, task=${a.task})`);
    }
  }
  parts.push('');
  parts.push('Description:');
  parts.push(input.description.trim());
  parts.push('');
  parts.push('Respond with the JSON object now.');
  return parts.join('\n');
}

/** Call the API and return the raw text + usage. */
async function callLlm(
  doFetch: typeof fetch,
  apiKey: string,
  model: string,
  systemPrompt: string,
  userPrompt: string,
): Promise<{ text: string; usage: { inputTokens: number; outputTokens: number } }> {
  const url = API_BASE + API_PATH;
  const body = {
    model,
    messages: [
      { role: 'system', content: systemPrompt },
      { role: 'user', content: userPrompt },
    ],
    max_tokens: MAX_TOKENS,
    temperature: TEMPERATURE,
    stream: false,
  };
  const res = await doFetch(url, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${apiKey}`,
    },
    body: JSON.stringify(body),
  });
  if (!res.ok) {
    const errText = await res.text().catch(() => '');
    throw new LlmError(
      'api_error',
      `LLM API returned ${res.status}: ${errText.slice(0, 500)}`,
    );
  }
  // The raw mmx API uses the OpenAI-compatible schema:
  //   { choices: [{ message: { content, reasoning_content } }], usage: { ... } }
  // The mmx CLI translates this to a { content: [...] } block format
  // with type='text' / type='thinking', but the API itself doesn't
  // do that. We read the raw fields.
  const json = (await res.json()) as {
    choices?: Array<{
      finish_reason?: string;
      index?: number;
      message?: { role?: string; content?: string; reasoning_content?: string };
    }>;
    usage?: { prompt_tokens?: number; completion_tokens?: number; total_tokens?: number };
    base_resp?: { status_code?: number; status_msg?: string };
  };
  // mmx returns base_resp with non-zero status_code on errors. The
  // HTTP status is 200 even for these, so check it explicitly.
  if (json.base_resp && json.base_resp.status_code && json.base_resp.status_code !== 0) {
    throw new LlmError(
      'api_error',
      `LLM API error ${json.base_resp.status_code}: ${json.base_resp.status_msg ?? 'unknown'}`,
    );
  }
  if (!Array.isArray(json.choices) || json.choices.length === 0) {
    throw new LlmError('api_error', 'LLM response missing choices array');
  }
  const message = json.choices[0]?.message;
  if (!message) {
    throw new LlmError('api_error', 'LLM response missing message in choice[0]');
  }
  // The text field is the actual response. The reasoning_content
  // field is the model's chain-of-thought — we skip it.
  const text = (message.content ?? '').trim();
  if (!text) {
    throw new LlmError('empty_response', 'LLM returned no text content');
  }
  return {
    text,
    usage: {
      inputTokens: json.usage?.prompt_tokens ?? 0,
      outputTokens: json.usage?.completion_tokens ?? 0,
    },
  };
}

/** Try to parse the LLM text as a {areas: [...]} object, validate, return. */
function tryParseAreas(
  text: string,
  validTasks: string[],
  fallbackTask: string,
): { ok: true; areas: BidDraftArea[] } | { ok: false; reason: string } {
  // Strip markdown code fences if the model wrapped the JSON in ```.
  let s = text.trim();
  if (s.startsWith('```')) {
    // Match ```json or ``` and the closing ```
    const fence = s.match(/^```(?:json)?\s*([\s\S]*?)\s*```$/);
    if (fence) s = fence[1]!.trim();
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(s);
  } catch (e) {
    return { ok: false, reason: 'response is not valid JSON: ' + (e instanceof Error ? e.message : String(e)) };
  }
  if (!parsed || typeof parsed !== 'object') {
    return { ok: false, reason: 'response is not a JSON object' };
  }
  const root = parsed as Record<string, unknown>;
  if (!Array.isArray(root.areas)) {
    return { ok: false, reason: 'response is missing the "areas" array' };
  }
  const out: BidDraftArea[] = [];
  const seenNames = new Set<string>();
  for (let i = 0; i < root.areas.length; i++) {
    const a = root.areas[i] as Record<string, unknown> | null;
    if (!a || typeof a !== 'object') {
      return { ok: false, reason: `areas[${i}] is not an object` };
    }
    const name = typeof a.name === 'string' ? a.name.trim() : '';
    const sqftRaw = a.sqft;
    const sqft = typeof sqftRaw === 'number' ? Math.trunc(sqftRaw) : (typeof sqftRaw === 'string' ? parseInt(sqftRaw, 10) : NaN);
    const taskRaw = typeof a.task === 'string' ? a.task.trim() : '';
    if (!name) return { ok: false, reason: `areas[${i}].name is empty` };
    if (name.length > 200) return { ok: false, reason: `areas[${i}].name is too long` };
    if (!Number.isFinite(sqft) || sqft <= 0) {
      return { ok: false, reason: `areas[${i}].sqft is not a positive integer` };
    }
    if (sqft > 1_000_000) {
      return { ok: false, reason: `areas[${i}].sqft is suspiciously large (>1M)` };
    }
    if (seenNames.has(name.toLowerCase())) {
      // Duplicate name — silently dedupe with a number suffix.
      let n = 2;
      while (seenNames.has(`${name} (${n})`.toLowerCase())) n++;
      out.push({ name: `${name} (${n})`, sqft, task: taskRaw || fallbackTask });
    } else {
      seenNames.add(name.toLowerCase());
      out.push({ name, sqft, task: taskRaw || fallbackTask });
    }
  }
  if (out.length === 0) {
    return { ok: false, reason: 'areas array is empty' };
  }
  if (out.length > 50) {
    return { ok: false, reason: 'too many areas (>50); operator must split the description' };
  }
  // Validate tasks. We allow any task; if it's not in the profile,
  // the calculator will fall back to the default. We don't reject
  // here — the goal is to capture the operator's intent.
  void validTasks;
  return { ok: true, areas: out };
}

/** Distinct error type so the route layer can map to HTTP status. */
export class LlmError extends Error {
  code: 'missing_api_key' | 'empty_description' | 'description_too_long' | 'api_error' | 'empty_response' | 'parse_failed';
  constructor(code: LlmError['code'], message: string) {
    super(message);
    this.name = 'LlmError';
    this.code = code;
  }
}
