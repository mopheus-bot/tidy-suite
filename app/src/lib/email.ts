/**
 * Transactional email wrapper (PR Cloudflare Email, 2026-08-12).
 *
 * PR Cloudflare Email rewires the sending path from Resend to the
 * Cloudflare Email Service Worker binding. The binding is the
 * preferred path because:
 *
 *   - It's free (no Resend subscription needed; Email Service is
 *     bundled with the Workers plan we're already on)
 *   - No API token round-trip — the call is internal to Cloudflare
 *   - No egress cost, no auth boundary
 *   - DKIM + SPF are auto-managed by Cloudflare for the onboarded
 *     domain (tidyhq.app, tidyhq.app)
 *
 * Resend is kept wired as a fallback for two cases:
 *   1. Per-org custom emailFrom (the org's `emailFrom` is set to a
 *      third-party domain we don't control in our zone). Cloudflare
 *      Email Service can only send from onboarded domains, so
 *      third-party domains MUST go through Resend.
 *   2. Hard fallback if the binding throws — we'd rather Resend
 *      deliver than drop a bid-sent email.
 *
 * Routing logic in `sendEmail()`:
 *   - Parse the from address → extract domain
 *   - If the domain is `tidyhq.app` or `tidyhq.app` → use Cloudflare
 *   - Otherwise (per-org custom) → use Resend
 *
 * The per-org domain management API (addResendDomain etc.) stays
 * live because the per-org feature still routes through Resend.
 * Operators who want their own custom domain verify it in Resend,
 * the route layer stores the from address on the org, and the
 * Resend path is taken automatically.
 */
import type { Env } from './env';

const RESEND_API_BASE = 'https://api.resend.com';
/** Domains we control in our Cloudflare zone — eligible for the
 *  Cloudflare Email Service binding. Other domains (per-org custom)
 *  fall back to Resend. */
const CLOUDFLARE_EMAIL_DOMAINS = new Set<string>(['tidyhq.app', 'tidyhq.app']);

export type EmailEnv = Pick<Env, 'RESEND_API_KEY' | 'RESEND_FROM' | 'BETTER_AUTH_URL' | 'EMAIL'>;

export type EmailMessage = {
  to: string | string[];
  subject: string;
  html: string;
  text: string;
  /**
   * Per-call FROM override. Format: "Name <email@domain>" or
   * "email@domain". Wins over the env-global `RESEND_FROM`. The
   * route layer uses this for per-org custom senders; the
   * `sendEmail` dispatcher inspects the domain to decide whether
   * to use Cloudflare Email Service or fall back to Resend.
   */
  from?: string;
  /** Optional reply-to. Defaults to the from address. */
  replyTo?: string;
  /**
   * Optional BCC list. Each entry is a single email address (no
   * display name). Used by the lost-bids re-engage flow to keep a
   * copy in the operator's main inbox.
   */
  bcc?: string[];
  /** Optional tags for analytics. */
  tags?: Array<{ name: string; value: string }>;
};

export type EmailResult = {
  /** Provider message id. Cloudflare returns the send id; Resend
   *  returns its own id. Both are opaque strings the route layer
   *  stores on the email_log row. */
  id: string;
  /** Which provider actually sent the email. "cloudflare" or
   *  "resend". Useful for debugging delivery issues. */
  provider: 'cloudflare' | 'resend';
};

/**
 * Extract the email address from a From header. Resend and our
 * internal call sites both use the format "Name <email@domain>"
 * or just "email@domain". Returns the bare address (lowercased).
 * Returns null when the input is empty.
 */
function extractAddress(from: string): string | null {
  const trimmed = from.trim();
  if (!trimmed) return null;
  const angleMatch = /<([^>]+)>/.exec(trimmed);
  if (angleMatch) return angleMatch[1]!.trim().toLowerCase();
  // No angle brackets — assume the whole string is the address.
  return trimmed.toLowerCase();
}

/** Returns true if the from address is on a Cloudflare-onboarded
 *  domain (the binding is eligible to send from it). */
function isCloudflareDomain(from: string): boolean {
  const addr = extractAddress(from);
  if (!addr) return false;
  const at = addr.lastIndexOf('@');
  if (at < 0) return false;
  const domain = addr.slice(at + 1);
  return CLOUDFLARE_EMAIL_DOMAINS.has(domain);
}

/** Parse "Name <email>" into an EmailAddress-like object. */
function parseFromAddress(from: string): { email: string; name?: string } {
  const angleMatch = /^\s*"?([^"<]*?)"?\s*<([^>]+)>\s*$/.exec(from);
  if (angleMatch) {
    const name = angleMatch[1]!.trim();
    const email = angleMatch[2]!.trim().toLowerCase();
    return name ? { email, name } : { email };
  }
  return { email: from.trim().toLowerCase() };
}

/**
 * Send via Cloudflare Email Service. Throws on binding errors.
 * Used as the primary path for senders on tidyhq.app / tidyhq.app.
 */
async function sendViaCloudflare(
  env: EmailEnv,
  from: string,
  message: EmailMessage
): Promise<EmailResult> {
  if (!env.EMAIL) {
    throw new Error('cloudflare-email: EMAIL binding not configured on this Worker');
  }
  const { email: fromEmail, name: fromName } = parseFromAddress(from);
  const toList = Array.isArray(message.to) ? message.to : [message.to];
  // Cloudflare's EmailAddress type wants `{ email, name? }`. We
  // build the recipients list with only `email` (no display name
  // — Tidy emails are operator-to-customer, not operator+cc'd).
  const result = await env.EMAIL.send({
    from: fromName ? { email: fromEmail, name: fromName } : fromEmail,
    to: toList,
    subject: message.subject,
    html: message.html,
    text: message.text,
    replyTo: message.replyTo,
    bcc: message.bcc && message.bcc.length > 0 ? message.bcc : undefined,
  });
  // Cloudflare returns either `{ messageId }` or similar; the
  // `EmailSendResult` type's exact shape varies by SDK version.
  // We defensively read `messageId` || `id` || `''`.
  const anyResult = result as { messageId?: string; id?: string };
  return { id: anyResult.messageId ?? anyResult.id ?? '', provider: 'cloudflare' };
}

/**
 * Send via Resend. Kept as the fallback for per-org custom domains
 * (third-party domains not in our Cloudflare zone). Throws on
 * non-2xx.
 */
async function sendViaResend(
  env: EmailEnv,
  from: string,
  message: EmailMessage
): Promise<EmailResult> {
  const apiKey = env.RESEND_API_KEY;
  if (!apiKey) throw new Error('resend: RESEND_API_KEY not configured');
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
  return { id: data.id, provider: 'resend' };
}

/**
 * Send a transactional email. The dispatcher picks Cloudflare
 * Email Service or Resend based on the from address's domain.
 * Throws on non-2xx from either provider. Callers can wrap with
 * `trySendEmail` for fire-and-forget.
 */
export async function sendEmail(
  env: EmailEnv,
  message: EmailMessage
): Promise<EmailResult> {
  const from = message.from || env.RESEND_FROM;
  if (!from) throw new Error('email: no from address (set env.RESEND_FROM or pass message.from)');

  // Decide the provider. Cloudflare takes the primary path when
  // the from address is on an onboarded domain. If the binding
  // throws (e.g. domain disabled, transient), we fall back to
  // Resend so a single failed call doesn't drop a bid-sent
  // notification. The error is logged so we can see when this
  // happens.
  if (isCloudflareDomain(from)) {
    try {
      return await sendViaCloudflare(env, from, message);
    } catch (cfErr) {
      const errMsg = cfErr instanceof Error ? cfErr.message : String(cfErr);
      console.error('cloudflare-email: failed, falling back to Resend', {
        from,
        to: message.to,
        subject: message.subject,
        err: errMsg,
      });
      // Fall through to Resend.
    }
  }
  return await sendViaResend(env, from, message);
}

/**
 * Best-effort send. Catches errors and logs them — never throws.
 * Returns `{ id, provider }` on success, null on failure. The
 * route layer stores the provider on the email_log row for
 * future debugging (we want to know which provider actually
 * delivered).
 */
export async function trySendEmail(
  env: EmailEnv,
  message: EmailMessage
): Promise<EmailResult | null> {
  try {
    return await sendEmail(env, message);
  } catch (err) {
    const errMsg = err instanceof Error ? err.message : String(err);
    console.error('email: failed to send', {
      to: message.to,
      subject: message.subject,
      err: errMsg,
    });
    return null;
  }
}

// ============================================================================
// Resend domain management (per-org custom email — multi-tenant architecture)
// ============================================================================
//
// Per-org custom emailFrom (Path 1 of §10a) requires the operator's
// domain to be verified in Resend. The dispatcher in `sendEmail`
// detects third-party domains and falls back to Resend automatically
// — that's how the per-org custom sender continues to work after the
// Cloudflare Email migration.
//
// All helpers below throw on non-2xx so the route layer can
// surface a meaningful error to the operator.

/** A DNS record the operator must add to their domain. */
export type DnsRecord = {
  /** Record name (subdomain or @ for apex). */
  name: string;
  /** Record type (TXT, CNAME, MX). */
  type: 'TXT' | 'CNAME' | 'MX';
  /** Record value. */
  value: string;
  /** TTL in seconds, optional. */
  ttl?: string;
  /** Human label: "DKIM", "SPF (send from)", "Return-path MX", etc. */
  label?: string;
};

/** A Resend-managed domain. */
export type ResendDomain = {
  id: string;
  name: string;
  /** Resend's verification status. */
  status: 'pending' | 'verified' | 'failed' | 'temporary_failure';
  /** DNS records the operator must add to verify the domain. */
  records: DnsRecord[];
  /** Resend's region — informational. */
  region: string;
  createdAt: string;
};

/**
 * Add a domain to Resend. Returns the domain with status='pending'
 * + the DNS records the operator must add. Throws on non-2xx.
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

/** Get a single Resend domain by id. Polled by the org-settings
 *  page to flip the badge when status moves to 'verified'. */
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

/** List all Resend domains on this account. */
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

/** Delete a Resend domain by id. */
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
