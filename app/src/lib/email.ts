/**
 * Resend transactional email wrapper.
 *
 * Per docs/DESIGN.md §10, the Resend module sends:
 *   - `bid_sent` (to the customer) when an operator emails a bid
 *   - `day7_email` (to the trial user) at the mid-trial health checkpoint
 *   - `day12_email` (to the trial user) 2 days before trial ends
 *   - `trial_expired` (to the trial user) when the trial runs out
 *   - `concierge_notification` (to the TidySuite team) when a trial user
 *     opens a Concierge ticket
 *
 * Auth: `RESEND_API_KEY` (wrangler secret) + `RESEND_FROM` (var).
 * Free tier: 100 emails/day, 3,000/month. Trial emails per user ~3, so
 * 100 active trials = 300 emails/month — well under 3,000.
 */
import type { Env } from './env';

const RESEND_API_BASE = 'https://api.resend.com';

export type EmailEnv = Pick<Env, 'RESEND_API_KEY' | 'RESEND_FROM' | 'BETTER_AUTH_URL'>;

export type EmailMessage = {
  to: string | string[];
  subject: string;
  html: string;
  text: string;
  /**
   * Optional per-call FROM override. Format: "Name <email@domain>"
   * or just "email@domain". When set, this overrides the env-global
   * `RESEND_FROM` for this single send. Used by the per-org email
   * system (v2): each org stores its own FROM and the route layer
   * passes it through here. When null, falls back to env.RESEND_FROM.
   *
   * The org owner is responsible for verifying their domain in
   * Resend before this can actually deliver; otherwise Resend
   * returns 422 with a clear "domain not verified" error which the
   * route surfaces to the operator.
   */
  from?: string;
  /** Optional reply-to. Defaults to RESEND_FROM (or the per-call `from` if set). */
  replyTo?: string;
  /**
   * Optional BCC list. Used by the lost-bids re-engage flow to keep
   * a copy in the operator's main inbox. Resend accepts a `bcc`
   * array alongside `to`. Each entry is a single email address
   * (no display name in BCC).
   */
  bcc?: string[];
  /** Optional tags for analytics. e.g. [{ name: 'type', value: 'bid_sent' }] */
  tags?: Array<{ name: string; value: string }>;
};

export type EmailResult = {
  id: string;
};

/**
 * Send an email via Resend. Throws on non-2xx.
 * Free-tier awareness: every send counts against the 100/day cap.
 * Trial-only templates (bid_sent, day7, day12) should only fire
 * during active trials (the cron handler is responsible for that).
 */
export async function sendEmail(
  env: EmailEnv,
  message: EmailMessage
): Promise<EmailResult> {
  const apiKey = env.RESEND_API_KEY;
  // Per-call `from` wins over the env-global RESEND_FROM. The env
  // value is still required as a fallback (so the call site can
  // always pass a non-null `from` to Resend), but in practice the
  // route layer always sets `from` from the org's config first.
  const from = message.from || env.RESEND_FROM;
  if (!apiKey) throw new Error('resend: RESEND_API_KEY not configured');
  if (!from) throw new Error('resend: no from address (set env.RESEND_FROM or pass message.from)');

  const res = await fetch(`${RESEND_API_BASE}/emails`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${apiKey}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      from,
      to: Array.isArray(message.to) ? message.to : [message.to],
      subject: message.subject,
      html: message.html,
      text: message.text,
      reply_to: message.replyTo,
      bcc: message.bcc && message.bcc.length > 0 ? message.bcc : undefined,
      tags: message.tags,
    }),
  });

  if (!res.ok) {
    const body = await res.text().catch(() => '');
    throw new Error(`resend: ${res.status} ${res.statusText} — ${body.slice(0, 500)}`);
  }
  const data = (await res.json()) as { id: string };
  return { id: data.id };
}

/**
 * Best-effort send. Catches errors and logs them — never throws.
 * Used by instrumentation hooks (e.g. fire-and-forget day-7 email).
 * Returns the Resend message id on success, null on failure.
 */
export async function trySendEmail(
  env: EmailEnv,
  message: EmailMessage
): Promise<string | null> {
  try {
    const result = await sendEmail(env, message);
    return result.id;
  } catch (err) {
    // Workers' console.error JSON-serializes via JSON.stringify, which
    // drops Error.message (and stack). Capture the message + status
    // + body explicitly so the tail log shows the real Resend error
    // (e.g. "domain not verified" 403). Bug fixed 2026-08-10:
    // prior `err: {}` made PR K's CRM ping failures look like a
    // code bug when the actual cause was a Resend 403.
    const errMsg = err instanceof Error ? err.message : String(err);
    console.error('resend: failed to send', {
      to: message.to,
      subject: message.subject,
      err: errMsg,
    });
    return null;
  }
}

// ============================================================================
// Resend domain management (multi-tenant email architecture, §10a)
// ============================================================================
//
// Per-org email FROM (Path 1) requires the operator's domain to be
// verified in Resend. We add the domain via the Resend API, fetch
// the DNS records Resend tells us to add, and poll for verification.
// The operator adds the records in their DNS provider (Cloudflare,
// Route53, etc.) — see DESIGN.md §10a.4.
//
// All helpers throw on non-2xx so the route layer can surface a
// meaningful error to the operator.

/** A DNS record the operator must add to their domain. */
export type DnsRecord = {
  /** Record name (subdomain or @ for apex). */
  name: string;
  /** Record type (TXT, CNAME, MX). */
  type: 'TXT' | 'CNAME' | 'MX';
  /** Record value. */
  value: string;
  /** TTL in seconds, optional — Resend omits for some records. */
  ttl?: string;
  /** Human label: "DKIM", "SPF (send from)", "Return-path MX", etc. */
  label?: string;
};

/** A Resend-managed domain. */
export type ResendDomain = {
  id: string;
  name: string;
  /** Resend's verification status. We surface this to the operator. */
  status: 'pending' | 'verified' | 'failed' | 'temporary_failure';
  /** The DNS records the operator must add to verify the domain. */
  records: DnsRecord[];
  /** Resend's region — informational only. */
  region: string;
  createdAt: string;
};

/**
 * Add a domain to Resend. Returns the domain with status='pending'
 * and the DNS records the operator must add. Throws on non-2xx.
 *
 * Resend validates the domain name client-side (must be a syntactically
 * valid FQDN, max 253 chars). It does NOT verify the domain at this
 * point — that happens after the operator adds the records.
 */
export async function addResendDomain(env: EmailEnv, name: string): Promise<ResendDomain> {
  const apiKey = env.RESEND_API_KEY;
  if (!apiKey) throw new Error('resend: RESEND_API_KEY not configured');
  const res = await fetch(`${RESEND_API_BASE}/domains`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${apiKey}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({ name }),
  });
  if (!res.ok) {
    const body = await res.text().catch(() => '');
    throw new Error(`resend: addDomain ${res.status} ${res.statusText} — ${body.slice(0, 500)}`);
  }
  return (await res.json()) as ResendDomain;
}

/**
 * Get a single Resend domain by id. Used to poll verification status
 * from /app/org-settings — every 30s while the page is open, the UI
 * re-fetches and flips the badge when status moves to 'verified'.
 * Throws on non-2xx.
 */
export async function getResendDomain(env: EmailEnv, id: string): Promise<ResendDomain> {
  const apiKey = env.RESEND_API_KEY;
  if (!apiKey) throw new Error('resend: RESEND_API_KEY not configured');
  const res = await fetch(`${RESEND_API_BASE}/domains/${encodeURIComponent(id)}`, {
    headers: { Authorization: `Bearer ${apiKey}` },
  });
  if (!res.ok) {
    const body = await res.text().catch(() => '');
    throw new Error(`resend: getDomain ${res.status} ${res.statusText} — ${body.slice(0, 500)}`);
  }
  return (await res.json()) as ResendDomain;
}

/**
 * List all Resend domains on this account. Used to validate a
 * pasted "domain id" or to bulk-check verification. Throws on non-2xx.
 */
export async function listResendDomains(env: EmailEnv): Promise<ResendDomain[]> {
  const apiKey = env.RESEND_API_KEY;
  if (!apiKey) throw new Error('resend: RESEND_API_KEY not configured');
  const res = await fetch(`${RESEND_API_BASE}/domains`, {
    headers: { Authorization: `Bearer ${apiKey}` },
  });
  if (!res.ok) {
    const body = await res.text().catch(() => '');
    throw new Error(`resend: listDomains ${res.status} ${res.statusText} — ${body.slice(0, 500)}`);
  }
  const data = (await res.json()) as { data: ResendDomain[] };
  return data.data;
}

/**
 * Delete a Resend domain by id. Used when the operator wants to
 * remove the per-org custom domain and fall back to the shared
 * sender. Throws on non-2xx.
 */
export async function deleteResendDomain(env: EmailEnv, id: string): Promise<void> {
  const apiKey = env.RESEND_API_KEY;
  if (!apiKey) throw new Error('resend: RESEND_API_KEY not configured');
  const res = await fetch(`${RESEND_API_BASE}/domains/${encodeURIComponent(id)}`, {
    method: 'DELETE',
    headers: { Authorization: `Bearer ${apiKey}` },
  });
  if (!res.ok) {
    const body = await res.text().catch(() => '');
    throw new Error(`resend: deleteDomain ${res.status} ${res.statusText} — ${body.slice(0, 500)}`);
  }
}
