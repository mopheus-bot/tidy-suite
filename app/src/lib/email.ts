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
  /** Optional reply-to. Defaults to RESEND_FROM. */
  replyTo?: string;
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
  const from = env.RESEND_FROM;
  if (!apiKey) throw new Error('resend: RESEND_API_KEY not configured');
  if (!from) throw new Error('resend: RESEND_FROM not configured');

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
    console.error('resend: failed to send', { to: message.to, subject: message.subject, err });
    return null;
  }
}
