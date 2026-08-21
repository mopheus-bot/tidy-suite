/**
 * Email templates for Resend.
 *
 * Each template returns `{ subject, html, text }`. Inline CSS for
 * Gmail/Outlook compatibility. Brand-locked (purple primary,
 * Fraunces title, Inter body, cream paper, deep ink). The same palette
 * as the /app UI so the email looks like it came from the same product.
 *
 * Recipients are real people cleaning offices. The voice is direct,
 * not corporate. "Here's what you've built, here's what's left."
 */
import type { TrialHealth } from './usage-events';

const FROM_NAME = 'TidySuite';

// Palette mirrors src/lib/page.ts (v0.9 — dark purple ink + brighter amber).
const COLORS = {
  ink: '#241538',
  ink2: '#2e1a45',
  paper: '#F5EFE6',
  paper2: '#D4CABA',
  paper3: '#8B7E70',
  primary: '#663399',
  primaryDeep: '#4F2670',
  amber: '#E8B847',
  success: '#6B9E6E',
  danger: '#C75A3C',
};

/**
 * Shared CSS for all email templates. Inline-style (not <style>) for
 * max Gmail/Outlook compatibility.
 */
function baseStyles() {
  return `
    font-family: 'Inter', -apple-system, 'Segoe UI', Roboto, sans-serif;
    background: ${COLORS.ink};
    color: ${COLORS.paper};
    margin: 0;
    padding: 0;
    line-height: 1.55;
  `;
}

function escapeHtml(s: string): string {
  return s.replace(/[&<>"']/g, (c) =>
    ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c] ?? c
  );
}

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

/**
 * Manual date format ("Aug 21") that doesn't depend on Node ICU data.
 * Cloudflare Workers ship full ICU, so toLocaleDateString works in prod,
 * but local Vitest in some environments may not have it. Using manual
 * format keeps tests deterministic.
 */
function formatShortDate(d: Date): string {
  return `${MONTHS[d.getUTCMonth()]} ${d.getUTCDate()}`;
}

function money(cents: number): string {
  const sign = cents < 0 ? '-' : '';
  const abs = Math.abs(cents);
  const d = Math.floor(abs / 100);
  const c = abs - d * 100;
  return `${sign}$${d.toLocaleString('en-US')}.${(c < 10 ? '0' : '') + c}`;
}

export type BidSentInput = {
  customerName: string;
  bidTitle: string;
  totalCents: number;
  visitsPerMonth: number;
  shareUrl: string;
  fromOperatorName: string;
  fromOrgName: string;
};

export function bidSent(input: BidSentInput): { subject: string; html: string; text: string } {
  const subject = `Your proposal from ${input.fromOrgName} is ready`;
  const visitLine = input.visitsPerMonth > 1
    ? `${money(input.totalCents)} / visit · ${money(input.totalCents * input.visitsPerMonth)} / month (${input.visitsPerMonth} visits)`
    : `${money(input.totalCents)} one-time`;

  const html = `<!doctype html>
<html><head><meta charset="utf-8"><title>${escapeHtml(subject)}</title></head>
<body style="${baseStyles()}">
  <div style="max-width:560px;margin:0 auto;padding:32px 24px;">
    <div style="background:${COLORS.primary};border-radius:8px;padding:18px 22px;margin-bottom:28px;">
      <div style="font-family:'Fraunces',Georgia,serif;font-size:22px;color:${COLORS.paper};font-weight:500;letter-spacing:-0.02em;">${FROM_NAME}</div>
    </div>
    <h1 style="font-family:'Fraunces',Georgia,serif;font-weight:500;font-size:30px;line-height:1.15;color:${COLORS.paper};margin:0 0 16px;letter-spacing:-0.02em;">${escapeHtml(input.bidTitle)}</h1>
    <p style="font-size:16px;color:${COLORS.paper2};margin:0 0 12px;">Hi ${escapeHtml(input.customerName)},</p>
    <p style="font-size:16px;color:${COLORS.paper2};margin:0 0 24px;">${escapeHtml(input.fromOperatorName)} put together a proposal for you. The total is below, and you can open the full PDF anytime:</p>
    <div style="background:${COLORS.ink2};border:1px solid ${COLORS.primary};border-radius:12px;padding:20px 24px;margin:0 0 24px;">
      <div style="font-family:ui-monospace,'JetBrains Mono',monospace;font-size:11px;letter-spacing:0.14em;text-transform:uppercase;color:${COLORS.paper3};margin-bottom:6px;">Per visit</div>
      <div style="font-family:'Fraunces',Georgia,serif;font-size:32px;color:${COLORS.paper};letter-spacing:-0.01em;">${money(input.totalCents)}</div>
      <div style="font-size:13px;color:${COLORS.paper2};margin-top:6px;">${escapeHtml(visitLine)}</div>
    </div>
    <p style="text-align:center;margin:0 0 24px;">
      <a href="${escapeHtml(input.shareUrl)}" style="display:inline-block;background:${COLORS.primary};color:${COLORS.paper};padding:14px 28px;border-radius:8px;text-decoration:none;font-weight:600;font-size:15px;">Open your proposal</a>
    </p>
    <p style="font-size:14px;color:${COLORS.paper3};margin:24px 0 0;">The link is good for 30 days. Questions? Just reply to this email — ${escapeHtml(input.fromOperatorName)} will get back to you.</p>
    <div style="margin-top:32px;padding-top:16px;border-top:1px solid ${COLORS.ink2};font-size:12px;color:${COLORS.paper3};">
      Sent via ${FROM_NAME} · ${escapeHtml(input.fromOrgName)}
    </div>
  </div>
</body></html>`;

  const text = `${input.bidTitle}

Hi ${input.customerName},

${input.fromOperatorName} put together a proposal for you.

Per visit: ${money(input.totalCents)}
${visitLine}

Open the full PDF: ${input.shareUrl}

The link is good for 30 days. Questions? Just reply to this email.

— ${input.fromOperatorName}
${input.fromOrgName}
Sent via ${FROM_NAME}`;

  return { subject, html, text };
}

// ----------------------------------------------------------------------------
// Stale-bid follow-up (v0.12.23, §22.6) — days 3, 7, 14 after bid sent
// ----------------------------------------------------------------------------
//
// Fired by the cron in `src/cron.ts` for bids still in 'sent' or 'viewed'
// state. The cron uses the `bids_followups` table to ensure each (bid,
// day_bucket) pair only fires once. Three buckets (3, 7, 14) share one
// template — the copy just shifts tone. Idempotency lives in D1; this
// function is pure: same input → same output.
//
// Recipients are the bid's customer contact (NOT the operator). The
// operator is the "from" — they already wrote the bid, the customer
// is the one who needs to look at it. Voice: friendly reminder, not
// sales pressure. The whole point of Tidy is that the operator
// doesn't have to babysit the bid — this email keeps the conversation
// warm without nagging.

export type BidFollowupInput = {
  firstName: string;
  bidTitle: string;
  totalCents: number;
  visitsPerMonth: number;
  shareUrl: string;
  /** Cadence bucket — '3' | '7' | '14'. Drives the copy. */
  bucket: '3' | '7' | '14';
  /** Days since the bid was sent (drives the subject line). */
  daysSince: number;
  fromOperatorName: string;
  fromOrgName: string;
};

export function bidFollowup(input: BidFollowupInput): { subject: string; html: string; text: string } {
  const subject = (() => {
    switch (input.bucket) {
      case '3':  return `Quick follow-up on the proposal from ${input.fromOrgName}`;
      case '7':  return `Following up — proposal from ${input.fromOrgName}`;
      case '14': return `Last note on the proposal from ${input.fromOrgName}`;
    }
  })();
  const headline = (() => {
    switch (input.bucket) {
      case '3':  return `Hi ${input.firstName}, just checking in.`;
      case '7':  return `Hi ${input.firstName}, still interested?`;
      case '14': return `${input.firstName}, last note on this.`;
    }
  })();
  const leadParagraph = (() => {
    switch (input.bucket) {
      case '3':
        return `${input.fromOperatorName} sent you a proposal ${input.daysSince} days ago and wanted to make sure it landed in your inbox. The link below opens the full PDF — no login, no signup.`;
      case '7':
        return `It's been a week since ${input.fromOperatorName} sent over the proposal. If you have questions about the scope, the price, or the schedule, just hit reply — they read every email personally.`;
      case '14':
        return `${input.fromOperatorName} has been holding this proposal open for you, but we don't want to keep nudging if the timing's off. The link below stays good for another two weeks — use it when you're ready, or hit reply to talk it through.`;
    }
  })();
  const ctaLabel = (() => {
    switch (input.bucket) {
      case '3':  return 'Open the proposal';
      case '7':  return 'Reopen the proposal';
      case '14': return 'View the proposal';
    }
  })();

  const visitLine = input.visitsPerMonth > 1
    ? `${money(input.totalCents)} / visit · ${money(input.totalCents * input.visitsPerMonth)} / month (${input.visitsPerMonth} visits)`
    : `${money(input.totalCents)} one-time`;

  const html = `<!doctype html>
<html><head><meta charset="utf-8"><title>${escapeHtml(subject)}</title></head>
<body style="${baseStyles()}">
  <div style="max-width:560px;margin:0 auto;padding:32px 24px;">
    <div style="background:${COLORS.primary};border-radius:8px;padding:18px 22px;margin-bottom:28px;">
      <div style="font-family:'Fraunces',Georgia,serif;font-size:22px;color:${COLORS.paper};font-weight:500;letter-spacing:-0.02em;">${FROM_NAME}</div>
    </div>
    <h1 style="font-family:'Fraunces',Georgia,serif;font-weight:500;font-size:26px;line-height:1.2;color:${COLORS.paper};margin:0 0 16px;letter-spacing:-0.02em;">${headline}</h1>
    <p style="font-size:16px;color:${COLORS.paper2};margin:0 0 16px;">${escapeHtml(input.bidTitle)}</p>
    <p style="font-size:16px;color:${COLORS.paper2};margin:0 0 24px;">${leadParagraph}</p>
    <div style="background:${COLORS.ink2};border:1px solid ${COLORS.ink2};border-radius:12px;padding:18px 22px;margin:0 0 24px;">
      <div style="font-family:ui-monospace,'JetBrains Mono',monospace;font-size:11px;letter-spacing:0.14em;text-transform:uppercase;color:${COLORS.paper3};margin-bottom:6px;">Proposal total</div>
      <div style="font-family:'Fraunces',Georgia,serif;font-size:28px;color:${COLORS.paper};letter-spacing:-0.01em;">${escapeHtml(visitLine)}</div>
    </div>
    <p style="text-align:center;margin:0 0 24px;">
      <a href="${escapeHtml(input.shareUrl)}" style="display:inline-block;background:${COLORS.primary};color:${COLORS.paper};padding:14px 28px;border-radius:8px;text-decoration:none;font-weight:600;font-size:15px;">${escapeHtml(ctaLabel)}</a>
    </p>
    <p style="font-size:14px;color:${COLORS.paper3};margin:24px 0 0;">Questions? Just reply to this email — ${escapeHtml(input.fromOperatorName)} will get back to you personally.</p>
    <div style="margin-top:32px;padding-top:16px;border-top:1px solid ${COLORS.ink2};font-size:12px;color:${COLORS.paper3};">
      Sent by ${escapeHtml(input.fromOperatorName)} · ${escapeHtml(input.fromOrgName)} via ${FROM_NAME}
    </div>
  </div>
</body></html>`;

  const text = `${headline.replace(/<[^>]+>/g, '')}

${input.bidTitle}

${leadParagraph.replace(/<[^>]+>/g, '')}

Proposal total: ${visitLine}

Open the proposal: ${input.shareUrl}

Questions? Just reply to this email.

— ${input.fromOperatorName}
${input.fromOrgName}
Sent via ${FROM_NAME}`;

  return { subject, html, text };
}

export type TrialHealthInput = {
  firstName: string;
  orgName: string;
  health: TrialHealth;
  trialEndsAt: Date;
  daysRemaining: number;
  /** URL to /app/admin or concierge for the user to take action. */
  appUrl: string;
};

export function day7Email(input: TrialHealthInput): { subject: string; html: string; text: string } {
  const subject = `Your Tidy trial — 1 week in`;
  const { health, trialEndsAt, daysRemaining } = input;
  const bucketLabel = health.bucket === 'at_risk' ? 'just getting started' : health.bucket === 'engaged' ? 'making progress' : 'on a roll';
  const totalEvents = Object.values(health.counts).reduce((a, b) => a + b, 0);

  const html = `<!doctype html>
<html><head><meta charset="utf-8"><title>${escapeHtml(subject)}</title></head>
<body style="${baseStyles()}">
  <div style="max-width:560px;margin:0 auto;padding:32px 24px;">
    <div style="background:${COLORS.primary};border-radius:8px;padding:18px 22px;margin-bottom:28px;">
      <div style="font-family:'Fraunces',Georgia,serif;font-size:22px;color:${COLORS.paper};font-weight:500;letter-spacing:-0.02em;">${FROM_NAME}</div>
    </div>
    <h1 style="font-family:'Fraunces',Georgia,serif;font-weight:500;font-size:28px;line-height:1.15;color:${COLORS.paper};margin:0 0 16px;letter-spacing:-0.02em;">One week in, ${escapeHtml(input.firstName)}.</h1>
    <p style="font-size:16px;color:${COLORS.paper2};margin:0 0 16px;">You're ${bucketLabel} — ${health.score}/100 on the trial health score.</p>
    <div style="background:${COLORS.ink2};border:1px solid ${COLORS.ink2};border-radius:12px;padding:18px 22px;margin:0 0 20px;">
      <div style="font-family:ui-monospace,'JetBrains Mono',monospace;font-size:11px;letter-spacing:0.14em;text-transform:uppercase;color:${COLORS.paper3};margin-bottom:10px;">What you've done</div>
      ${Object.keys(health.counts).length === 0 ? `<div style="color:${COLORS.paper2};font-size:14px;">Nothing yet — start with a price profile to tune the calculator to your numbers.</div>` : Object.entries(health.counts).map(([k, v]) => `<div style="display:flex;justify-content:space-between;font-size:14px;padding:4px 0;color:${COLORS.paper};"><span>${escapeHtml(k.replace(/_/g, ' '))}</span><span style="font-family:ui-monospace,'JetBrains Mono',monospace;color:${COLORS.amber};">${v}</span></div>`).join('')}
    </div>
    <p style="font-size:15px;color:${COLORS.paper2};margin:0 0 16px;">Your trial ends <strong style="color:${COLORS.paper};">${formatShortDate(trialEndsAt)}</strong> (${daysRemaining} day${daysRemaining === 1 ? '' : 's'} from now). After that, ${input.orgName} falls back to the free tier unless you convert.</p>
    <p style="text-align:center;margin:0 0 24px;">
      <a href="${escapeHtml(input.appUrl)}" style="display:inline-block;background:${COLORS.primary};color:${COLORS.paper};padding:14px 28px;border-radius:8px;text-decoration:none;font-weight:600;font-size:15px;">Open Tidy</a>
    </p>
    <p style="font-size:14px;color:${COLORS.paper3};margin:24px 0 0;">Hit a wall? <a href="${escapeHtml(input.appUrl + '/concierge')}" style="color:${COLORS.amber};">Send the team a Concierge ticket</a> — we'll fix it.</p>
    <div style="margin-top:32px;padding-top:16px;border-top:1px solid ${COLORS.ink2};font-size:12px;color:${COLORS.paper3};">
      Sent via ${FROM_NAME}
    </div>
  </div>
</body></html>`;

  const text = `One week in, ${input.firstName}.

You're ${bucketLabel} — ${health.score}/100 on the trial health score.

What you've done (${totalEvents} total events):
${Object.entries(health.counts).map(([k, v]) => `  - ${k.replace(/_/g, ' ')}: ${v}`).join('\n') || '  Nothing yet — start with a price profile to tune the calculator to your numbers.'}

Your trial ends ${formatShortDate(trialEndsAt)} (${daysRemaining} day${daysRemaining === 1 ? '' : 's'} from now). After that, ${input.orgName} falls back to the free tier unless you convert.

Open Tidy: ${input.appUrl}

Hit a wall? Send the team a Concierge ticket: ${input.appUrl}/concierge

— ${FROM_NAME}`;

  return { subject, html, text };
}

export function day12Email(input: TrialHealthInput): { subject: string; html: string; text: string } {
  const subject = `2 days left on your Tidy trial`;
  const { health, trialEndsAt } = input;

  const html = `<!doctype html>
<html><head><meta charset="utf-8"><title>${escapeHtml(subject)}</title></head>
<body style="${baseStyles()}">
  <div style="max-width:560px;margin:0 auto;padding:32px 24px;">
    <div style="background:${COLORS.primary};border-radius:8px;padding:18px 22px;margin-bottom:28px;">
      <div style="font-family:'Fraunces',Georgia,serif;font-size:22px;color:${COLORS.paper};font-weight:500;letter-spacing:-0.02em;">${FROM_NAME}</div>
    </div>
    <h1 style="font-family:'Fraunces',Georgia,serif;font-weight:500;font-size:28px;line-height:1.15;color:${COLORS.paper};margin:0 0 16px;letter-spacing:-0.02em;">2 days left, ${escapeHtml(input.firstName)}.</h1>
    <p style="font-size:16px;color:${COLORS.paper2};margin:0 0 20px;">Your trial ends <strong style="color:${COLORS.paper};">${formatShortDate(trialEndsAt)}</strong>. After that, ${input.orgName} drops to the free tier — no share links, no PDF tracking, no concierge support.</p>
    ${health.bucket === 'convert_ready' ? `<p style="font-size:16px;color:${COLORS.amber};margin:0 0 20px;">You're at <strong>${health.score}/100</strong> — clearly getting value. Want to keep it going?</p>` : ''}
    <p style="text-align:center;margin:0 0 24px;">
      <a href="${escapeHtml(input.appUrl)}" style="display:inline-block;background:${COLORS.primary};color:${COLORS.paper};padding:14px 28px;border-radius:8px;text-decoration:none;font-weight:600;font-size:15px;">Open Tidy</a>
    </p>
    <p style="font-size:14px;color:${COLORS.paper3};margin:24px 0 0;">Anything broken or awkward? <a href="${escapeHtml(input.appUrl + '/concierge')}" style="color:${COLORS.amber};">Send a Concierge ticket</a> — we'll fix it before the trial ends.</p>
    <div style="margin-top:32px;padding-top:16px;border-top:1px solid ${COLORS.ink2};font-size:12px;color:${COLORS.paper3};">
      Sent via ${FROM_NAME}
    </div>
  </div>
</body></html>`;

  const text = `2 days left, ${input.firstName}.

Your trial ends ${formatShortDate(trialEndsAt)}. After that, ${input.orgName} drops to the free tier — no share links, no PDF tracking, no concierge support.

${health.bucket === 'convert_ready' ? `You're at ${health.score}/100 — clearly getting value. Want to keep it going?` : ''}

Open Tidy: ${input.appUrl}

Anything broken or awkward? Send a Concierge ticket: ${input.appUrl}/concierge
We'll fix it before the trial ends.

— ${FROM_NAME}`;

  return { subject, html, text };
}

export function trialExpired(input: {
  firstName: string;
  orgName: string;
  appUrl: string;
}): { subject: string; html: string; text: string } {
  const subject = `Your Tidy trial ended — here's what you built`;
  const html = `<!doctype html>
<html><head><meta charset="utf-8"><title>${escapeHtml(subject)}</title></head>
<body style="${baseStyles()}">
  <div style="max-width:560px;margin:0 auto;padding:32px 24px;">
    <div style="background:${COLORS.primary};border-radius:8px;padding:18px 22px;margin-bottom:28px;">
      <div style="font-family:'Fraunces',Georgia,serif;font-size:22px;color:${COLORS.paper};font-weight:500;letter-spacing:-0.02em;">${FROM_NAME}</div>
    </div>
    <h1 style="font-family:'Fraunces',Georgia,serif;font-weight:500;font-size:28px;line-height:1.15;color:${COLORS.paper};margin:0 0 16px;letter-spacing:-0.02em;">Trial's over, ${escapeHtml(input.firstName)}.</h1>
    <p style="font-size:16px;color:${COLORS.paper2};margin:0 0 20px;">${input.orgName} is now on the free tier. Your bids, customers, and buildings are all still there — you just lost the share links, view tracking, and concierge support.</p>
    <p style="font-size:16px;color:${COLORS.paper2};margin:0 0 20px;">If Tidy earned its keep this week, <a href="${escapeHtml(input.appUrl + '/admin')}" style="color:${COLORS.amber};">upgrade to Business</a> and keep going. If it didn't, I'd genuinely like to know why — <a href="${escapeHtml(input.appUrl + '/concierge')}" style="color:${COLORS.amber};">send a Concierge ticket</a> with what's broken and I'll see what we can do.</p>
    <p style="text-align:center;margin:0 0 24px;">
      <a href="${escapeHtml(input.appUrl)}" style="display:inline-block;background:${COLORS.primary};color:${COLORS.paper};padding:14px 28px;border-radius:8px;text-decoration:none;font-weight:600;font-size:15px;">Open Tidy</a>
    </p>
    <div style="margin-top:32px;padding-top:16px;border-top:1px solid ${COLORS.ink2};font-size:12px;color:${COLORS.paper3};">
      Sent via ${FROM_NAME}
    </div>
  </div>
</body></html>`;

  const text = `Trial's over, ${input.firstName}.

${input.orgName} is now on the free tier. Your bids, customers, and buildings are all still there — you just lost the share links, view tracking, and concierge support.

If Tidy earned its keep this week, upgrade to Business: ${input.appUrl}/admin
If it didn't, I'd genuinely like to know why — send a Concierge ticket: ${input.appUrl}/concierge

— ${FROM_NAME}`;

  return { subject, html, text };
}
// ----------------------------------------------------------------------------
// Welcome email (v0.9.1, §17.1 PR A)
// ----------------------------------------------------------------------------

export type WelcomeEmailInput = {
  firstName: string;
  orgName: string;
  /** When the trial ends. Drives the "X days to land your first bid" line. */
  trialEndsAt: Date;
  /** URL to /app/dashboard. Where the CTA points. */
  appUrl: string;
};

export type VerifyEmailInput = {
  firstName: string;
  /** The branded /app/verify-email?token=... URL. The token IS the
   *  auth — clicking the link in the email verifies the address
   *  AND signs the user in (per `autoSignInAfterVerification: true`
   *  in lib/auth.ts). */
  verifyUrl: string;
  /** How many hours the link is valid for (24h by default per
   *  better-auth's emailVerification plugin default). */
  expiresInHours: number;
};

/**
 * v2 M2+ H1b (2026-08-15) — email verification email.
 *
 * Sent by better-auth's emailVerification plugin on sign-up (and
 * on email change). The user clicks the link in the email, lands
 * on /app/verify-email?token=... which calls
 * `auth.api.verifyEmail({ query: { token } })`. On success, the
 * user is signed in + redirected to /app with an "Email verified"
 * toast. On failure (expired token), the page shows a friendly
 * "send a new one" link.
 *
 * Per Q1.2 (locked 2026-08-15): the verification gate is a
 * dismissible toast for the first 7 days, then a blocking modal.
 * This email is the friendly "click here to verify" — no
 * deadline pressure in the first 7 days.
 */
export function verifyEmail(input: VerifyEmailInput): { subject: string; html: string; text: string } {
  const subject = 'Verify your TidySuite email';
  const html = `<!doctype html>
<html><head><meta charset="utf-8"><title>${escapeHtml(subject)}</title></head>
<body style="${baseStyles()}">
  <div style="max-width:560px;margin:0 auto;padding:32px 24px;">
    <div style="background:${COLORS.primary};border-radius:8px;padding:18px 22px;margin-bottom:28px;">
      <div style="font-family:'Fraunces',Georgia,serif;font-size:22px;color:${COLORS.paper};font-weight:500;letter-spacing:-0.02em;">${FROM_NAME}</div>
    </div>
    <h1 style="font-family:'Fraunces',Georgia,serif;font-weight:500;font-size:30px;line-height:1.15;color:${COLORS.paper};margin:0 0 16px;letter-spacing:-0.02em;">One tap to confirm.</h1>
    <p style="font-size:16px;color:${COLORS.paper2};margin:0 0 16px;">Hi ${escapeHtml(input.firstName)} — click the button below to verify your email and unlock the full TidySuite dashboard. The link works once and signs you in automatically.</p>
    <p style="text-align:center;margin:0 0 24px;">
      <a href="${escapeHtml(input.verifyUrl)}" style="display:inline-block;background:${COLORS.primary};color:${COLORS.paper};padding:14px 28px;border-radius:8px;text-decoration:none;font-weight:600;font-size:15px;">Verify my email</a>
    </p>
    <p style="font-size:14px;color:${COLORS.paper3};margin:24px 0 0;">The link expires in ${input.expiresInHours} hours. If you didn't sign up for TidySuite, you can ignore this email — nothing happens on your end.</p>
    <p style="font-size:14px;color:${COLORS.paper3};margin:8px 0 0;">If the button doesn't work, paste this URL into your browser:<br><span style="word-break:break-all;color:${COLORS.paper2};">${escapeHtml(input.verifyUrl)}</span></p>
    <div style="margin-top:32px;padding-top:16px;border-top:1px solid ${COLORS.ink2};font-size:12px;color:${COLORS.paper3};">
      Sent via ${FROM_NAME}
    </div>
  </div>
</body></html>`;

  const text = `One tap to confirm.

Hi ${input.firstName} — click the button below to verify your email and unlock the full TidySuite dashboard. The link works once and signs you in automatically.

Verify my email: ${input.verifyUrl}

The link expires in ${input.expiresInHours} hours. If you didn't sign up for TidySuite, you can ignore this email — nothing happens on your end.

If the button doesn't work, paste this URL into your browser:
${input.verifyUrl}

Sent via ${FROM_NAME}
`;
  return { subject, html, text };
}

/**
 * v2 M2+ H1c (2026-08-15) — MFA backup codes regenerated.
 *
 * Per DB-HARDEN.md §1.12 + the "10 backup codes" rule: every
 * time the user regenerates their recovery codes (from
 * /app/settings/security), we email them a heads-up. The user
 * always knows how many codes they have outstanding (the
 * emails are a paper trail, not the storage).
 *
 * What this email does NOT do:
 *   - It does NOT include the new codes. The codes are
 *     shown ONCE on the security settings page right after
 *     generation. The email is a "you just did this; your
 *     old codes are now invalid" heads-up.
 *   - It does NOT include a link to disable 2FA. If a bad
 *     actor triggered this, they'd already be in the user's
 *     session; a disable link in the email would just give
 *     them a second path.
 *
 * Per project rule: the only email on a the authoring agent public
 * surface is `morgan@tidyhq.app`. The email-tables are
 * internal-facing. So the FROM here is just FROM_NAME (which
 * is whatever the org's emailFrom is set to — see
 * `lib/email.ts`). No the authoring agent surface is touched.
 */
export function mfaBackupCodesRegenerated(input: {
  firstName: string;
  /** ISO 8601 timestamp of when the codes were regenerated. */
  regeneratedAt: string;
}): { subject: string; html: string; text: string } {
  const subject = 'Your TidySuite backup codes were regenerated';
  const friendlyTime = new Date(input.regeneratedAt).toUTCString();
  const html = `<!doctype html>
<html><head><meta charset="utf-8"><title>${escapeHtml(subject)}</title></head>
<body style="${baseStyles()}">
  <div style="max-width:560px;margin:0 auto;padding:32px 24px;">
    <div style="background:${COLORS.primary};border-radius:8px;padding:18px 22px;margin-bottom:28px;">
      <div style="font-family:'Fraunces',Georgia,serif;font-size:22px;color:${COLORS.paper};font-weight:500;letter-spacing:-0.02em;">${FROM_NAME}</div>
    </div>
    <h1 style="font-family:'Fraunces',Georgia,serif;font-weight:500;font-size:30px;line-height:1.15;color:${COLORS.paper};margin:0 0 16px;letter-spacing:-0.02em;">New recovery codes.</h1>
    <p style="font-size:16px;color:${COLORS.paper2};margin:0 0 16px;">Hi ${escapeHtml(input.firstName)} — your two-factor authentication backup codes were regenerated ${escapeHtml(friendlyTime)}. Your 10 old codes no longer work; if you saved any of them, delete them now.</p>
    <p style="font-size:16px;color:${COLORS.paper2};margin:0 0 16px;">If you didn't trigger this, sign in to <a href="https://tidyhq.app/app/settings/security" style="color:${COLORS.primary};">your security settings</a> and disable 2FA, then re-enable it. Someone may have accessed your account.</p>
    <div style="margin-top:32px;padding-top:16px;border-top:1px solid ${COLORS.ink2};font-size:12px;color:${COLORS.paper3};">
      Sent via ${FROM_NAME}
    </div>
  </div>
</body></html>`;

  const text = `New recovery codes.

Hi ${input.firstName} — your two-factor authentication backup codes were regenerated ${friendlyTime}. Your 10 old codes no longer work; if you saved any of them, delete them now.

If you didn't trigger this, sign in to https://tidyhq.app/app/settings/security and disable 2FA, then re-enable it. Someone may have accessed your account.

Sent via ${FROM_NAME}
`;
  return { subject, html, text };
}

/**
 * Day-0 welcome email. Sent immediately after the org is auto-created
 * by `databaseHooks.user.create.after` in `lib/auth.ts`. Confirms the
 * 14-day Business trial is live and points the operator at the
 * dashboard.
 *
 * Per §17.1, this is the foundation of the onboarding cadence:
 *   - Day 0 (now)  → welcome (this template)
 *   - Day 7        → day7Email (health recap)
 *   - Day 12       → day12Email (2 days left)
 *   - Day 14+      → trialExpired (demote to free)
 *
 * The BCC for the day-7/12/expired emails is wired separately in cron.ts
 * using `users.forwardingEmail` — the welcome email here doesn't BCC
 * because the user has just signed up, so their `forwardingEmail` is
 * likely empty (they haven't gone to /app/profile to set it yet).
 */
export function welcomeEmail(input: WelcomeEmailInput): { subject: string; html: string; text: string } {
  const subject = `Welcome to TidySuite — your 14-day trial is live`;
  const daysToFirstBid = 14;
  const trialEndShort = formatShortDate(input.trialEndsAt);

  const html = `<!doctype html>
<html><head><meta charset="utf-8"><title>${escapeHtml(subject)}</title></head>
<body style="${baseStyles()}">
  <div style="max-width:560px;margin:0 auto;padding:32px 24px;">
    <div style="background:${COLORS.primary};border-radius:8px;padding:18px 22px;margin-bottom:28px;">
      <div style="font-family:'Fraunces',Georgia,serif;font-size:22px;color:${COLORS.paper};font-weight:500;letter-spacing:-0.02em;">${FROM_NAME}</div>
    </div>
    <h1 style="font-family:'Fraunces',Georgia,serif;font-weight:500;font-size:30px;line-height:1.15;color:${COLORS.paper};margin:0 0 16px;letter-spacing:-0.02em;">Welcome, ${escapeHtml(input.firstName)}.</h1>
    <p style="font-size:16px;color:${COLORS.paper2};margin:0 0 16px;"><strong style="color:${COLORS.paper};">${escapeHtml(input.orgName)}</strong> is live with a 14-day Business trial — no credit card, no "request a demo" gate. You get the full product (bid pipeline, share links, native e-sign, concierge support) until <strong style="color:${COLORS.paper};">${escapeHtml(trialEndShort)}</strong>.</p>
    <p style="font-size:16px;color:${COLORS.paper2};margin:0 0 24px;">Three steps to land your first bid:</p>
    <div style="background:${COLORS.ink2};border:1px solid ${COLORS.ink2};border-radius:12px;padding:20px 24px;margin:0 0 24px;">
      <div style="display:flex;align-items:flex-start;gap:12px;padding:8px 0;color:${COLORS.paper};font-size:15px;">
        <span style="font-family:ui-monospace,'JetBrains Mono',monospace;font-size:11px;letter-spacing:0.14em;color:${COLORS.amber};min-width:20px;padding-top:2px;">01</span>
        <span><strong style="color:${COLORS.paper};">Add your first customer.</strong> Just a name + email is enough to start.</span>
      </div>
      <div style="display:flex;align-items:flex-start;gap:12px;padding:8px 0;color:${COLORS.paper};font-size:15px;">
        <span style="font-family:ui-monospace,'JetBrains Mono',monospace;font-size:11px;letter-spacing:0.14em;color:${COLORS.amber};min-width:20px;padding-top:2px;">02</span>
        <span><strong style="color:${COLORS.paper};">Build a bid.</strong> The default price profile is tuned for daytime commercial — adjust in <em>Profiles</em> if your work is different.</span>
      </div>
      <div style="display:flex;align-items:flex-start;gap:12px;padding:8px 0;color:${COLORS.paper};font-size:15px;">
        <span style="font-family:ui-monospace,'JetBrains Mono',monospace;font-size:11px;letter-spacing:0.14em;color:${COLORS.amber};min-width:20px;padding-top:2px;">03</span>
        <span><strong style="color:${COLORS.paper};">Send the PDF.</strong> Click "Send" on the bid — we'll email the customer a branded proposal with view tracking.</span>
      </div>
    </div>
    <p style="text-align:center;margin:0 0 24px;">
      <a href="${escapeHtml(input.appUrl)}" style="display:inline-block;background:${COLORS.primary};color:${COLORS.paper};padding:14px 28px;border-radius:8px;text-decoration:none;font-weight:600;font-size:15px;">Open your dashboard</a>
    </p>
    <p style="font-size:14px;color:${COLORS.paper3};margin:24px 0 0;">${daysToFirstBid} days is plenty of runway for the first bid to land. Hit a wall? <a href="${escapeHtml(input.appUrl + '/concierge')}" style="color:${COLORS.amber};">Send a Concierge ticket</a> — the team fixes things in hours, not days.</p>
    <div style="margin-top:32px;padding-top:16px;border-top:1px solid ${COLORS.ink2};font-size:12px;color:${COLORS.paper3};">
      Sent via ${FROM_NAME} · ${escapeHtml(input.orgName)}
    </div>
  </div>
</body></html>`;

  const text = `Welcome, ${input.firstName}.

${input.orgName} is live with a 14-day Business trial — no credit card, no "request a demo" gate. You get the full product (bid pipeline, share links, native e-sign, concierge support) until ${trialEndShort}.

Three steps to land your first bid:

  01  Add your first customer. Just a name + email is enough to start.
  02  Build a bid. The default price profile is tuned for daytime commercial — adjust in Profiles if your work is different.
  03  Send the PDF. Click "Send" on the bid — we'll email the customer a branded proposal with view tracking.

Open your dashboard: ${input.appUrl}

${daysToFirstBid} days is plenty of runway for the first bid to land. Hit a wall? Send a Concierge ticket: ${input.appUrl}/concierge
The team fixes things in hours, not days.

— ${FROM_NAME} · ${input.orgName}`;

  return { subject, html, text };
}

// ----------------------------------------------------------------------------
// Onboarding cadence (v0.9.1, §22.2 PR J)
// ----------------------------------------------------------------------------
//
// Day 3 + day 7 onboarding emails go to ALL orgs (Free / Solo / Pro /
// Business). Day 14 is a Business-only trial recap (§22.2). The cron
// (`src/cron.ts`) drives all three — this file just provides the
// template bodies. Idempotency lives in `organizations.onboardingState`.
//
// The day 3 template branches on the org's current state:
//   - If `customersCount === 0`, day 3 is a "add your first customer"
//     reminder.
//   - If `customersCount > 0 && bidsCount === 0`, day 3 is a
//     "build your first bid" tip.
//   - If `bidsCount > 0`, day 3 congratulates and nudges the share link.
// The cron computes the right branch from the current org state and
// passes the matching strings in.

export type OnboardingDay3Input = {
  firstName: string;
  orgName: string;
  appUrl: string;
  /**
   * Current org stats. The template branches on these — the
   * 'state' field is the precomputed narrative the cron picked
   * based on the org's actual customer / bid counts.
   */
  customersCount: number;
  bidsCount: number;
  /**
   * The narrative the cron picked. One of:
   *   - 'no_customers'  : 0 customers → remind to add one
   *   - 'no_bids'        : customers but no bids → build the first bid
   *   - 'first_bid_sent' : at least one bid sent → celebrate, nudge share
   */
  state: 'no_customers' | 'no_bids' | 'first_bid_sent';
};

export function onboardingDay3(input: OnboardingDay3Input): { subject: string; html: string; text: string } {
  // Subject shifts with the state — most relevant to what the
  // operator needs to do next. Same template body, three flavors.
  const subject = (() => {
    switch (input.state) {
      case 'no_customers':   return 'Your first customer is 3 minutes away';
      case 'no_bids':        return 'The math part is the hardest. We can help.';
      case 'first_bid_sent': return "You're ahead of 90% of operators";
    }
  })();
  const headline = (() => {
    switch (input.state) {
      case 'no_customers':   return `No customers yet, ${input.firstName}?`;
      case 'no_bids':        return 'Customers are in. Now for the math.';
      case 'first_bid_sent': return `You sent a bid, ${input.firstName}.`;
    }
  })();
  const leadParagraph = (() => {
    switch (input.state) {
      case 'no_customers':
        return `Every bid starts with a customer. Add one with just a name + email — Tidy stores it and you'll never type it twice. From there, the calculator handles the rest.`;
      case 'no_bids':
        return `You've got ${input.customersCount} customer${input.customersCount === 1 ? '' : 's'} in Tidy. The next step is a bid — open one, drop in the building's square footage, and the price profile does the workloading math.`;
      case 'first_bid_sent':
        return `${input.bidsCount} bid${input.bidsCount === 1 ? '' : 's'} sent — that's the hard part. The share link already went out; you'll get a view-tracking email the moment the customer opens it.`;
    }
  })();
  const ctaLabel = (() => {
    switch (input.state) {
      case 'no_customers':   return 'Add your first customer';
      case 'no_bids':        return 'Build your first bid';
      case 'first_bid_sent': return 'Open your dashboard';
    }
  })();

  const html = `<!doctype html>
<html><head><meta charset="utf-8"><title>${escapeHtml(subject)}</title></head>
<body style="${baseStyles()}">
  <div style="max-width:560px;margin:0 auto;padding:32px 24px;">
    <div style="background:${COLORS.primary};border-radius:8px;padding:18px 22px;margin-bottom:28px;">
      <div style="font-family:'Fraunces',Georgia,serif;font-size:22px;color:${COLORS.paper};font-weight:500;letter-spacing:-0.02em;">${FROM_NAME}</div>
    </div>
    <h1 style="font-family:'Fraunces',Georgia,serif;font-weight:500;font-size:28px;line-height:1.15;color:${COLORS.paper};margin:0 0 16px;letter-spacing:-0.02em;">${headline}</h1>
    <p style="font-size:16px;color:${COLORS.paper2};margin:0 0 24px;">${leadParagraph}</p>
    <p style="text-align:center;margin:0 0 24px;">
      <a href="${escapeHtml(input.appUrl)}" style="display:inline-block;background:${COLORS.primary};color:${COLORS.paper};padding:14px 28px;border-radius:8px;text-decoration:none;font-weight:600;font-size:15px;">${escapeHtml(ctaLabel)}</a>
    </p>
    <p style="font-size:14px;color:${COLORS.paper3};margin:24px 0 0;">Hit a wall? <a href="${escapeHtml(input.appUrl + '/concierge')}" style="color:${COLORS.amber};">Send a Concierge ticket</a> — we'll fix it.</p>
    <div style="margin-top:32px;padding-top:16px;border-top:1px solid ${COLORS.ink2};font-size:12px;color:${COLORS.paper3};">
      Sent via ${FROM_NAME} · ${escapeHtml(input.orgName)}
    </div>
  </div>
</body></html>`;

  const text = `${headline.replace(/<[^>]+>/g, '')}

${leadParagraph.replace(/<[^>]+>/g, '')}

${ctaLabel}: ${input.appUrl}

Hit a wall? Send a Concierge ticket: ${input.appUrl}/concierge

— ${FROM_NAME} · ${input.orgName}`;

  return { subject, html, text };
}

export type OnboardingDay7Input = {
  firstName: string;
  orgName: string;
  /** Free tier has no share link — we tell them about print-and-sign. */
  tier: 'free' | 'solo' | 'pro' | 'business' | 'corporate';
  bidsCount: number;
  appUrl: string;
};

export function onboardingDay7(input: OnboardingDay7Input): { subject: string; html: string; text: string } {
  const subject = input.tier === 'free'
    ? 'How to win a bid for free'
    : 'Share your bid like a pro';

  const headline = input.tier === 'free'
    ? `One week in, ${input.firstName}.`
    : `Share links + native e-sign, ${input.firstName}.`;

  const leadParagraph = input.tier === 'free'
    ? `You're on the free tier — view-tracked share links are a paid-tier feature, but you can still close work. Print the PDF and bring it to the walk-through. The customer signs; you scan the page; you have a paper contract. Sounds old-school, but it's how the legacy tools closed every deal for 30 years.`
    : `Every bid in Tidy ships with a branded share link — the customer opens it, sees the PDF, and you see when they open it. For the "actually sign" step, click "Send" on the bid and the customer gets a native e-sign link. No "let me email you a PDF, you print it, you sign it, you scan it" dance.`;

  const ctaLabel = input.tier === 'free' ? 'Open your dashboard' : 'Send your next bid';
  const ctaUrl = input.tier === 'free' ? input.appUrl : input.appUrl + '/app/pipeline/bids';

  const html = `<!doctype html>
<html><head><meta charset="utf-8"><title>${escapeHtml(subject)}</title></head>
<body style="${baseStyles()}">
  <div style="max-width:560px;margin:0 auto;padding:32px 24px;">
    <div style="background:${COLORS.primary};border-radius:8px;padding:18px 22px;margin-bottom:28px;">
      <div style="font-family:'Fraunces',Georgia,serif;font-size:22px;color:${COLORS.paper};font-weight:500;letter-spacing:-0.02em;">${FROM_NAME}</div>
    </div>
    <h1 style="font-family:'Fraunces',Georgia,serif;font-weight:500;font-size:28px;line-height:1.15;color:${COLORS.paper};margin:0 0 16px;letter-spacing:-0.02em;">${headline}</h1>
    <p style="font-size:16px;color:${COLORS.paper2};margin:0 0 24px;">${leadParagraph}</p>
    <p style="text-align:center;margin:0 0 24px;">
      <a href="${escapeHtml(ctaUrl)}" style="display:inline-block;background:${COLORS.primary};color:${COLORS.paper};padding:14px 28px;border-radius:8px;text-decoration:none;font-weight:600;font-size:15px;">${escapeHtml(ctaLabel)}</a>
    </p>
    <p style="font-size:14px;color:${COLORS.paper3};margin:24px 0 0;">${input.bidsCount} bid${input.bidsCount === 1 ? '' : 's'} so far. Questions about share links or e-sign? <a href="${escapeHtml(input.appUrl + '/concierge')}" style="color:${COLORS.amber};">Send a Concierge ticket</a>.</p>
    <div style="margin-top:32px;padding-top:16px;border-top:1px solid ${COLORS.ink2};font-size:12px;color:${COLORS.paper3};">
      Sent via ${FROM_NAME} · ${escapeHtml(input.orgName)}
    </div>
  </div>
</body></html>`;

  const text = `${headline}

${leadParagraph}

${ctaLabel}: ${ctaUrl}

${input.bidsCount} bid${input.bidsCount === 1 ? '' : 's'} so far. Questions about share links or e-sign? Send a Concierge ticket: ${input.appUrl}/concierge

— ${FROM_NAME} · ${input.orgName}`;

  return { subject, html, text };
}

/**
 * Day 14 trial recap (Business only, §22.2). Sent on the day the
 * Business trial ends, alongside the `trialExpired` email (which
 * demotes the org to free). The recap celebrates what the operator
 * built, then nudges to convert. The expired email is the operational
 * "your access ends now" message; this one is the human "look what
 * you did, want to keep going" message.
 */
export type TrialRecapInput = {
  firstName: string;
  orgName: string;
  bidsCount: number;
  customersCount: number;
  /** URL to /app/admin for the operator to convert (Stripe lands in PR C). */
  appUrl: string;
};

export function trialRecap(input: TrialRecapInput): { subject: string; html: string; text: string } {
  const subject = `Two weeks in — here's what you built`;
  const html = `<!doctype html>
<html><head><meta charset="utf-8"><title>${escapeHtml(subject)}</title></head>
<body style="${baseStyles()}">
  <div style="max-width:560px;margin:0 auto;padding:32px 24px;">
    <div style="background:${COLORS.primary};border-radius:8px;padding:18px 22px;margin-bottom:28px;">
      <div style="font-family:'Fraunces',Georgia,serif;font-size:22px;color:${COLORS.paper};font-weight:500;letter-spacing:-0.02em;">${FROM_NAME}</div>
    </div>
    <h1 style="font-family:'Fraunces',Georgia,serif;font-weight:500;font-size:28px;line-height:1.15;color:${COLORS.paper};margin:0 0 16px;letter-spacing:-0.02em;">Two weeks, ${escapeHtml(input.firstName)}.</h1>
    <p style="font-size:16px;color:${COLORS.paper2};margin:0 0 20px;">Your ${escapeHtml(input.orgName)} trial ends today. Here's what you did with it:</p>
    <div style="background:${COLORS.ink2};border:1px solid ${COLORS.ink2};border-radius:12px;padding:18px 22px;margin:0 0 24px;">
      <div style="display:flex;justify-content:space-between;font-size:15px;padding:6px 0;color:${COLORS.paper};">
        <span>Bids sent</span><strong style="font-family:ui-monospace,'JetBrains Mono',monospace;color:${COLORS.amber};">${input.bidsCount}</strong>
      </div>
      <div style="display:flex;justify-content:space-between;font-size:15px;padding:6px 0;color:${COLORS.paper};">
        <span>Customers in the pipeline</span><strong style="font-family:ui-monospace,'JetBrains Mono',monospace;color:${COLORS.amber};">${input.customersCount}</strong>
      </div>
    </div>
    <p style="font-size:16px;color:${COLORS.paper2};margin:0 0 20px;">If Tidy earned its keep — and the data above suggests it did — <a href="${escapeHtml(input.appUrl + '/admin')}" style="color:${COLORS.amber};">convert to Business</a> and keep the share links, native e-sign, and concierge support. If it didn't, the next email tells you what to do next.</p>
    <p style="text-align:center;margin:0 0 24px;">
      <a href="${escapeHtml(input.appUrl)}" style="display:inline-block;background:${COLORS.primary};color:${COLORS.paper};padding:14px 28px;border-radius:8px;text-decoration:none;font-weight:600;font-size:15px;">Open Tidy</a>
    </p>
    <div style="margin-top:32px;padding-top:16px;border-top:1px solid ${COLORS.ink2};font-size:12px;color:${COLORS.paper3};">
      Sent via ${FROM_NAME} · ${escapeHtml(input.orgName)}
    </div>
  </div>
</body></html>`;

  const text = `Two weeks, ${input.firstName}.

Your ${input.orgName} trial ends today. Here's what you did with it:

  Bids sent:                  ${input.bidsCount}
  Customers in the pipeline:  ${input.customersCount}

If Tidy earned its keep — and the data above suggests it did — convert to Business: ${input.appUrl}/admin
and keep the share links, native e-sign, and concierge support. If it didn't, the next email tells you what to do next.

Open Tidy: ${input.appUrl}

— ${FROM_NAME} · ${input.orgName}`;

  return { subject, html, text };
}

/**
 * PR C (§16) — fired on `customer.subscription.created` (the
 * moment a paid tier kicks in). Replaces the trialEnded narrative
 * with "you're a paying customer now." Brief — just confirms the
 * tier + monthly amount + where to manage it.
 *
 * Why this matters: the trialExpired email is the demote signal.
 * This is the upgrade counterpart. Without it, a new paying
 * customer gets no "you converted, here's what changed" email.
 *
 * Tone: same as the rest of the Tidy voice doc — first-name
 * casual, no marketing fluff, no "leverage" / "seamless" / etc.
 */
export type SubscriptionConfirmedInput = {
  firstName: string;
  orgName: string;
  /** The tier they subscribed to. 'solo' | 'pro' | 'business'. */
  tier: 'solo' | 'pro' | 'business' | 'corporate';
  /** Display string for the monthly amount, e.g. "$24.00/mo" or "$99.00/mo". */
  monthlyAmount: string;
  /** URL to /app/billing where they can switch tiers / cancel. */
  appUrl: string;
};

export function subscriptionConfirmed(input: SubscriptionConfirmedInput): { subject: string; html: string; text: string } {
  const tierLabel = input.tier === 'solo' ? 'Solo'
    : input.tier === 'pro' ? 'Pro'
    : input.tier === 'corporate' ? 'Corporate'
    : 'Business';
  const subject = `You're on ${tierLabel} — let's keep building`;
  const html = `<!doctype html>
<html><head><meta charset="utf-8"><title>${escapeHtml(subject)}</title></head>
<body style="${baseStyles()}">
  <div style="max-width:560px;margin:0 auto;padding:32px 24px;">
    <div style="background:${COLORS.primary};border-radius:8px;padding:18px 22px;margin-bottom:28px;">
      <div style="font-family:'Fraunces',Georgia,serif;font-size:22px;color:${COLORS.paper};font-weight:500;letter-spacing:-0.02em;">${FROM_NAME}</div>
    </div>
    <h1 style="font-family:'Fraunces',Georgia,serif;font-weight:500;font-size:28px;line-height:1.15;color:${COLORS.paper};margin:0 0 16px;letter-spacing:-0.02em;">You're on ${escapeHtml(tierLabel)}, ${escapeHtml(input.firstName)}.</h1>
    <p style="font-size:16px;color:${COLORS.paper2};margin:0 0 16px;">Your <strong style="color:${COLORS.paper};">${escapeHtml(input.orgName)}</strong> subscription is active at <strong style="color:${COLORS.paper};">${escapeHtml(input.monthlyAmount)}</strong>. From now on, that's the bill — cancel anytime in Stripe, no questions asked.</p>
    <p style="font-size:16px;color:${COLORS.paper2};margin:0 0 24px;">A few things that change with ${escapeHtml(tierLabel)}:</p>
    <ul style="font-size:15px;color:${COLORS.paper2};margin:0 0 24px;padding-left:20px;line-height:1.6;">
      <li>Your trial countdown is gone — you're a paying customer now.</li>
      <li>Concierge support is on (24h response, M-F). Open a ticket from any page.</li>
      <li>Bid-send email + native e-sign are live. Click "Send" on a draft bid to fire one.</li>
    </ul>
    <p style="text-align:center;margin:0 0 24px;">
      <a href="${escapeHtml(input.appUrl + '/app/billing')}" style="display:inline-block;background:${COLORS.primary};color:${COLORS.paper};padding:14px 28px;border-radius:8px;text-decoration:none;font-weight:600;font-size:15px;">Manage your subscription</a>
    </p>
    <p style="font-size:14px;color:${COLORS.paper3};margin:24px 0 0;">Need to switch tiers or cancel? The billing page has both. Questions? <a href="${escapeHtml(input.appUrl + '/concierge')}" style="color:${COLORS.amber};">Send a Concierge ticket</a>.</p>
    <div style="margin-top:32px;padding-top:16px;border-top:1px solid ${COLORS.ink2};font-size:12px;color:${COLORS.paper3};">
      Sent via ${FROM_NAME} · ${escapeHtml(input.orgName)}
    </div>
  </div>
</body></html>`;

  const text = `You're on ${tierLabel}, ${input.firstName}.

Your ${input.orgName} subscription is active at ${input.monthlyAmount}. From now on, that's the bill — cancel anytime in Stripe, no questions asked.

A few things that change with ${tierLabel}:
- Your trial countdown is gone — you're a paying customer now.
- Concierge support is on (24h response, M-F). Open a ticket from any page.
- Bid-send email + native e-sign are live. Click "Send" on a draft bid to fire one.

Manage your subscription: ${input.appUrl}/app/billing

Need to switch tiers or cancel? The billing page has both. Questions? Send a Concierge ticket: ${input.appUrl}/concierge

— ${FROM_NAME} · ${input.orgName}`;

  return { subject, html, text };
}

export type ConciergeNotificationInput = {
  orgName: string;
  firstName: string;
  ticketSubject: string;
  ticketBody: string;
  ticketId: string;
  adminUrl: string;
};

export function conciergeNotification(input: ConciergeNotificationInput): {
  subject: string;
  html: string;
  text: string;
} {
  const subject = `Concierge ticket: ${input.ticketSubject} — ${input.orgName}`;
  const html = `<!doctype html>
<html><head><meta charset="utf-8"><title>${escapeHtml(subject)}</title></head>
<body style="${baseStyles()}">
  <div style="max-width:560px;margin:0 auto;padding:32px 24px;">
    <div style="background:${COLORS.amber};border-radius:8px;padding:18px 22px;margin-bottom:28px;">
      <div style="font-family:'Fraunces',Georgia,serif;font-size:22px;color:${COLORS.ink};font-weight:500;letter-spacing:-0.02em;">Concierge</div>
    </div>
    <h1 style="font-family:'Fraunces',Georgia,serif;font-weight:500;font-size:24px;line-height:1.2;color:${COLORS.paper};margin:0 0 8px;letter-spacing:-0.02em;">${escapeHtml(input.ticketSubject)}</h1>
    <p style="font-family:ui-monospace,'JetBrains Mono',monospace;font-size:12px;color:${COLORS.paper3};margin:0 0 20px;">${escapeHtml(input.orgName)} · ${escapeHtml(input.firstName)} · <a href="${escapeHtml(input.adminUrl + '/' + input.ticketId)}" style="color:${COLORS.amber};">ticket #${escapeHtml(input.ticketId.slice(0, 8))}</a></p>
    <div style="background:${COLORS.ink2};border:1px solid ${COLORS.ink2};border-radius:12px;padding:18px 22px;margin:0 0 24px;white-space:pre-wrap;font-size:15px;color:${COLORS.paper};">${escapeHtml(input.ticketBody)}</div>
    <p style="text-align:center;margin:0 0 24px;">
      <a href="${escapeHtml(input.adminUrl + '/' + input.ticketId)}" style="display:inline-block;background:${COLORS.primary};color:${COLORS.paper};padding:14px 28px;border-radius:8px;text-decoration:none;font-weight:600;font-size:15px;">Reply in Tidy admin</a>
    </p>
    <div style="margin-top:32px;padding-top:16px;border-top:1px solid ${COLORS.ink2};font-size:12px;color:${COLORS.paper3};">
      Sent automatically by the Tidy Concierge system
    </div>
  </div>
</body></html>`;

  const text = `Concierge ticket: ${input.ticketSubject}

From: ${input.firstName} (${input.orgName})
Ticket: ${input.ticketId}

${input.ticketBody}

Reply in Tidy admin: ${input.adminUrl}/${input.ticketId}

— Sent automatically by the Tidy Concierge system`;

  return { subject, html, text };
}

/**
 * Team invite email. Sent when an owner/admin invites a teammate to
 * their org via POST /api/orgs/:id/invites. The recipient clicks the
 * /invite/:token link, lands on a public preview, and either signs up
 * or signs in to accept.
 *
 * The token is unguessable (256 bits of base64url entropy), so the
 * link is safe to email. The invite expires after 14 days (configured
 * in auth-middleware.ts as INVITE_TTL_DAYS).
 */
export function teamInvite(input: {
  inviterName: string;
  orgName: string;
  role: 'admin' | 'manager' | 'accountant' | 'member' | 'crew' | 'viewer';
  acceptUrl: string;
  /** Days until the invite expires. Shown so the recipient knows to act. */
  expiresInDays: number;
}): { subject: string; html: string; text: string } {
  const roleLabel = input.role;
  const subject = `${input.inviterName} invited you to ${input.orgName} on Tidy`;
  const html = `<!doctype html>
<html><head><meta charset="utf-8"><title>${escapeHtml(subject)}</title></head>
<body style="${baseStyles()}">
  <div style="max-width:560px;margin:0 auto;padding:32px 24px;">
    <div style="background:${COLORS.primary};border-radius:8px;padding:18px 22px;margin-bottom:28px;">
      <div style="font-family:'Fraunces',Georgia,serif;font-size:22px;color:${COLORS.paper};font-weight:500;letter-spacing:-0.02em;">${FROM_NAME}</div>
    </div>
    <h1 style="font-family:'Fraunces',Georgia,serif;font-weight:500;font-size:28px;line-height:1.15;color:${COLORS.paper};margin:0 0 16px;letter-spacing:-0.02em;">${escapeHtml(input.inviterName)} added you to ${escapeHtml(input.orgName)}.</h1>
    <p style="font-size:16px;color:${COLORS.paper2};margin:0 0 20px;">You'll join as a <strong style="color:${COLORS.paper};">${roleLabel}</strong>. Admins can manage team members and create bids; members can build bids and view customer history.</p>
    <p style="text-align:center;margin:0 0 24px;">
      <a href="${escapeHtml(input.acceptUrl)}" style="display:inline-block;background:${COLORS.primary};color:${COLORS.paper};padding:14px 28px;border-radius:8px;text-decoration:none;font-weight:600;font-size:15px;">Accept invite</a>
    </p>
    <p style="font-size:13px;color:${COLORS.paper3};margin:0 0 8px;">Or paste this link into your browser:</p>
    <p style="font-size:12px;color:${COLORS.paper3};word-break:break-all;background:${COLORS.ink2};padding:10px 12px;border-radius:6px;font-family:ui-monospace,monospace;">${escapeHtml(input.acceptUrl)}</p>
    <p style="font-size:13px;color:${COLORS.paper3};margin:24px 0 0;">This invite expires in ${input.expiresInDays} days. If you weren't expecting this, you can safely ignore the email.</p>
    <div style="margin-top:32px;padding-top:16px;border-top:1px solid ${COLORS.ink2};font-size:12px;color:${COLORS.paper3};">
      Sent via ${FROM_NAME}
    </div>
  </div>
</body></html>`;

  const text = `${input.inviterName} added you to ${input.orgName} on Tidy.

You'll join as a ${roleLabel}. Admins can manage team members and create bids; members can build bids and view customer history.

Accept the invite: ${input.acceptUrl}

This invite expires in ${input.expiresInDays} days. If you weren't expecting this, you can safely ignore the email.

— ${FROM_NAME}`;

  return { subject, html, text };
}

// ----------------------------------------------------------------------------
// Crew invite (M3 — archive/V2-M3-SCHEDULING-TIMEKEEPING.md)
// ----------------------------------------------------------------------------
//
// One-time magic link sent when an office owner/admin invites a crew
// member. The crew member doesn't have a password; they click the
// link, get signed in via better-auth's magic-link plugin, and land
// on /app/crew.
//
// Voice: same as the operator-facing Tidy voice (first name casual,
// direct, no marketing fluff). The crew member is the person doing
// the cleaning — they're not technical, they're not buying software.
// "Here's your sign-in link. Click it. You're done."
//
// Token TTL: 24 hours (configured in lib/auth.ts magicLink plugin,
// expiresIn: 86400). Crew check email on their phone, possibly in
// a parking lot before a shift — 5 minutes (the better-auth default)
// is too tight.

/**
 * Magic-link crew sign-in. One-time, 24h TTL. The "Create a
 * password" line is intentional: most email clients will not show
 * the link prominently, so we tell the crew member to click the
 * big button (and not try to type a password on Tidy's sign-in
 * page, which doesn't exist for crew).
 */
export function crewInvite(input: {
  inviterName: string;
  orgName: string;
  signInUrl: string;
  /** Hours until the magic link expires. */
  expiresInHours: number;
}): { subject: string; html: string; text: string } {
  const subject = `Your sign-in link to ${input.orgName} on Tidy Crew`;
  const html = `<!doctype html>
<html><head><meta charset="utf-8"><title>${escapeHtml(subject)}</title></head>
<body style="${baseStyles()}">
  <div style="max-width:560px;margin:0 auto;padding:32px 24px;">
    <div style="background:${COLORS.primary};border-radius:8px;padding:18px 22px;margin-bottom:28px;">
      <div style="font-family:'Fraunces',Georgia,serif;font-size:22px;color:${COLORS.paper};font-weight:500;letter-spacing:-0.02em;">${FROM_NAME} <span style="font-family:'JetBrains Mono',ui-monospace,monospace;font-size:12px;letter-spacing:0.12em;color:${COLORS.amber};margin-left:6px;">CREW</span></div>
    </div>
    <h1 style="font-family:'Fraunces',Georgia,serif;font-weight:500;font-size:28px;line-height:1.15;color:${COLORS.paper};margin:0 0 16px;letter-spacing:-0.02em;">You're on the crew at ${escapeHtml(input.orgName)}.</h1>
    <p style="font-size:16px;color:${COLORS.paper2};margin:0 0 20px;">${escapeHtml(input.inviterName)} added you to the crew. Tap the button below to sign in — no password needed, this link is your sign-in.</p>
    <p style="text-align:center;margin:0 0 24px;">
      <a href="${escapeHtml(input.signInUrl)}" style="display:inline-block;background:${COLORS.primary};color:${COLORS.paper};padding:14px 28px;border-radius:8px;text-decoration:none;font-weight:600;font-size:15px;">Sign in to Tidy Crew</a>
    </p>
    <p style="font-size:13px;color:${COLORS.paper3};margin:0 0 8px;">Or paste this link into your browser:</p>
    <p style="font-size:12px;color:${COLORS.paper3};word-break:break-all;background:${COLORS.ink2};padding:10px 12px;border-radius:6px;font-family:ui-monospace,monospace;">${escapeHtml(input.signInUrl)}</p>
    <p style="font-size:13px;color:${COLORS.paper3};margin:24px 0 0;">This link expires in ${input.expiresInHours} hours. If you weren't expecting this, you can safely ignore the email.</p>
    <p style="font-size:13px;color:${COLORS.paper3};margin:12px 0 0;">Need a fresh link? Ask ${escapeHtml(input.inviterName)} to resend, or open the Tidy Crew app on your phone and tap "Send me a sign-in link".</p>
    <div style="margin-top:32px;padding-top:16px;border-top:1px solid ${COLORS.ink2};font-size:12px;color:${COLORS.paper3};">
      Sent via ${FROM_NAME}
    </div>
  </div>
</body></html>`;

  const text = `You're on the crew at ${input.orgName}.

${input.inviterName} added you to the crew. Tap the button to sign in — no password needed, this link is your sign-in.

Sign in: ${input.signInUrl}

This link expires in ${input.expiresInHours} hours. If you weren't expecting this, you can safely ignore the email.

Need a fresh link? Ask ${input.inviterName} to resend, or open the Tidy Crew app on your phone and tap "Send me a sign-in link".

— ${FROM_NAME}`;

  return { subject, html, text };
}

// ----------------------------------------------------------------------------
// White-glove (v0.9.1, §22.3 PR K)
// ----------------------------------------------------------------------------
//
// Two distinct templates, two distinct audiences:
//
//   1. `whiteGloveSignupInternal` — internal ping. Sent to
//      `tidy-test-account@proton.me` on day 0 (signup or tier-up).
//      Subject and body are TidySuite-facing, not operator-facing.
//      Carries the signup email, the org's name + id, and the
//      first 24 hours of dashboard activity so the team has
//      context before the setup call.
//
//   2. `whiteGloveCheckin` — operator-facing. Sent on day 7 and
//      day 30 to orgs that started in Business. Subject/body are
//      first-name casual, no marketing fluff. The 7-day version
//      is "how's it going, did the first signed bid come in?";
//      the 30-day is "trial's almost over, want to talk
//      conversion or extension?" The two bodies differ in copy,
//      not in structure — same template, two flavors.

/**
 * Internal ping to the TidySuite team inbox on a new Business signup.
 *
 * Goes to `tidy-test-account@proton.me` (the canonical the authoring agent
 * contact address — see brand spec). The team replies within 24
 * hours to schedule the 1-2 hour setup call (§22.3).
 *
 * Body deliberately avoids the operator-facing Tidy voice: this
 * is internal CRM context, not customer copy. Operator-facing
 * check-ins use the `whiteGloveCheckin` template below.
 */
export type WhiteGloveSignupInternalInput = {
  orgId: string;
  orgName: string;
  /** Operator's signup email. */
  signupEmail: string;
  /** Optional — operator's main inbox, set on /app/profile. */
  forwardingEmail: string | null;
  /** Operator's first name (for the salutation). */
  firstName: string;
  /** Any meaningful dashboard activity in the first 24h. Pre-computed by the cron. */
  dashboardActivity: {
    customersCount: number;
    bidsCount: number;
    sentBidsCount: number;
    /** Customer names they've added (top 3). */
    customerNames: string[];
  };
  /** When the trial ends. For the "you have N days to call" line. */
  trialEndsAt: Date;
};

export function whiteGloveSignupInternal(input: WhiteGloveSignupInternalInput): { subject: string; html: string; text: string } {
  const subject = `[Tidy white-glove] new Business signup: ${input.orgName} ${input.orgId}`;
  const trialEndShort = formatShortDate(input.trialEndsAt);
  const daysToCall = 1; // §22.3: respond within 24 hours.

  const activity = input.dashboardActivity;
  const activityLine = (() => {
    if (activity.customersCount === 0 && activity.sentBidsCount === 0) {
      return `Activity: no customers, no sent bids yet (just signed up).`;
    }
    const parts: string[] = [];
    if (activity.customersCount > 0) {
      parts.push(`${activity.customersCount} customer${activity.customersCount === 1 ? '' : 's'}`);
    }
    if (activity.sentBidsCount > 0) {
      parts.push(`${activity.sentBidsCount} sent bid${activity.sentBidsCount === 1 ? '' : 's'}`);
    } else if (activity.bidsCount > 0) {
      parts.push(`${activity.bidsCount} draft bid${activity.bidsCount === 1 ? '' : 's'} (none sent)`);
    }
    return `Activity: ${parts.join(', ')}.`;
  })();

  const customerLine = activity.customerNames.length > 0
    ? `Names so far: ${activity.customerNames.slice(0, 3).join(', ')}${activity.customerNames.length > 3 ? `, +${activity.customerNames.length - 3} more` : ''}.`
    : '';

  const html = `<!doctype html>
<html><head><meta charset="utf-8"><title>${escapeHtml(subject)}</title></head>
<body style="${baseStyles()}">
  <div style="max-width:600px;margin:0 auto;padding:32px 24px;">
    <div style="background:${COLORS.primary};border-radius:8px;padding:18px 22px;margin-bottom:28px;">
      <div style="font-family:'Fraunces',Georgia,serif;font-size:22px;color:${COLORS.paper};font-weight:500;letter-spacing:-0.02em;">Tidy · TidySuite internal</div>
    </div>
    <h1 style="font-family:'Fraunces',Georgia,serif;font-weight:500;font-size:24px;line-height:1.2;color:${COLORS.paper};margin:0 0 16px;letter-spacing:-0.02em;">New Business signup</h1>
    <div style="background:${COLORS.ink2};border:1px solid ${COLORS.ink2};border-radius:12px;padding:18px 22px;margin:0 0 20px;font-family:ui-monospace,'JetBrains Mono',monospace;font-size:13px;color:${COLORS.paper2};">
      <div style="padding:3px 0;"><strong style="color:${COLORS.paper};">Org:</strong> ${escapeHtml(input.orgName)} (${escapeHtml(input.orgId)})</div>
      <div style="padding:3px 0;"><strong style="color:${COLORS.paper};">Operator:</strong> ${escapeHtml(input.firstName)} &lt;${escapeHtml(input.signupEmail)}&gt;</div>
      ${input.forwardingEmail ? `<div style="padding:3px 0;"><strong style="color:${COLORS.paper};">Forwarding:</strong> ${escapeHtml(input.forwardingEmail)}</div>` : ''}
      <div style="padding:3px 0;"><strong style="color:${COLORS.paper};">Trial ends:</strong> ${escapeHtml(trialEndShort)} (${daysToCall}d to call)</div>
    </div>
    <p style="font-size:15px;color:${COLORS.paper2};margin:0 0 8px;">${escapeHtml(activityLine)}</p>
    ${customerLine ? `<p style="font-size:15px;color:${COLORS.paper2};margin:0 0 20px;">${escapeHtml(customerLine)}</p>` : '<div style="height:12px;"></div>'}
    <p style="font-size:14px;color:${COLORS.paper3};margin:24px 0 0;">Reply within 24 hours to schedule the 1-2h setup call (§22.3 agenda: walk through their workflow, import first 5 customers, build first bid together, set up email branding, wire up e-sign if Path 1).</p>
    <div style="margin-top:32px;padding-top:16px;border-top:1px solid ${COLORS.ink2};font-size:12px;color:${COLORS.paper3};">
      Sent automatically by the Tidy white-glove pipeline (PR K)
    </div>
  </div>
</body></html>`;

  const text = `[Tidy white-glove] new Business signup: ${input.orgName} ${input.orgId}

Org:        ${input.orgName} (${input.orgId})
Operator:   ${input.firstName} <${input.signupEmail}>
${input.forwardingEmail ? `Forwarding: ${input.forwardingEmail}\n` : ''}Trial ends:  ${trialEndShort} (${daysToCall}d to call)

${activityLine}${customerLine ? '\n' + customerLine : ''}

Reply within 24 hours to schedule the 1-2h setup call (§22.3 agenda:
walk through their workflow, import first 5 customers, build first
bid together, set up email branding, wire up e-sign if Path 1).

— Sent automatically by the Tidy white-glove pipeline (PR K)`;

  return { subject, html, text };
}

/**
 * Operator-facing check-in. Sent on day 7 and day 30 to orgs that
 * started in Business. Same template, two flavors — the day
 * shifts the headline and the CTA. No tier-gating in the
 * template: the cron only fires for Business orgs, so the
 * template can assume paid-tier.
 */
export type WhiteGloveCheckinInput = {
  firstName: string;
  orgName: string;
  /**
   * Which check-in is this? Drives the headline + CTA copy.
   *   - 7:  "did the first signed bid come in?"
   *   - 30: "trial's almost over, want to convert or extend?"
   */
  whenDays: 7 | 30;
  /** Current tier, for the "if you convert" line. */
  currentTier: 'business' | 'corporate';
  appUrl: string;
};

export function whiteGloveCheckin(input: WhiteGloveCheckinInput): { subject: string; html: string; text: string } {
  const is30 = input.whenDays === 30;
  const subject = is30
    ? `Your TidySuite trial ends in 4 days — what next?`
    : `One week in, ${input.firstName}. How's it going?`;

  const headline = is30
    ? `Trial's almost over, ${input.firstName}.`
    : `One week in, ${input.firstName}.`;

  const leadParagraph = is30
    ? `It's been 30 days since the white-glove setup call. Your Business trial ends in 4 days, and the team wants to know what next. Two paths: <strong style="color:${COLORS.paper};">convert to Business</strong> at $99/mo and keep the share links, native e-sign, and concierge support — or <a href="${escapeHtml(input.appUrl + '/concierge')}" style="color:${COLORS.amber};">send a Concierge ticket</a> if you need a custom arrangement.`
    : `It's been a week since we set you up on Business. The TidySuite team is checking in — did the first signed bid come in? Anything broken? Anything you wish Tidy did differently? Hit reply and let us know.`;

  const ctaLabel = is30 ? 'Open Tidy' : 'Send a Concierge ticket';
  const ctaUrl = is30 ? input.appUrl : input.appUrl + '/concierge';

  const html = `<!doctype html>
<html><head><meta charset="utf-8"><title>${escapeHtml(subject)}</title></head>
<body style="${baseStyles()}">
  <div style="max-width:560px;margin:0 auto;padding:32px 24px;">
    <div style="background:${COLORS.primary};border-radius:8px;padding:18px 22px;margin-bottom:28px;">
      <div style="font-family:'Fraunces',Georgia,serif;font-size:22px;color:${COLORS.paper};font-weight:500;letter-spacing:-0.02em;">${FROM_NAME}</div>
    </div>
    <h1 style="font-family:'Fraunces',Georgia,serif;font-weight:500;font-size:28px;line-height:1.15;color:${COLORS.paper};margin:0 0 16px;letter-spacing:-0.02em;">${headline}</h1>
    <p style="font-size:16px;color:${COLORS.paper2};margin:0 0 24px;">${leadParagraph}</p>
    <p style="text-align:center;margin:0 0 24px;">
      <a href="${escapeHtml(ctaUrl)}" style="display:inline-block;background:${COLORS.primary};color:${COLORS.paper};padding:14px 28px;border-radius:8px;text-decoration:none;font-weight:600;font-size:15px;">${escapeHtml(ctaLabel)}</a>
    </p>
    <p style="font-size:14px;color:${COLORS.paper3};margin:24px 0 0;">${is30 ? 'Questions about the conversion or pricing? Just reply to this email.' : 'Quick reply, even just "all good," keeps us in the loop.'}</p>
    <div style="margin-top:32px;padding-top:16px;border-top:1px solid ${COLORS.ink2};font-size:12px;color:${COLORS.paper3};">
      Sent via ${FROM_NAME} · ${escapeHtml(input.orgName)}
    </div>
  </div>
</body></html>`;

  const text = `${headline}

${leadParagraph.replace(/<[^>]+>/g, '')}

${ctaLabel}: ${ctaUrl}

${is30 ? 'Questions about the conversion or pricing? Just reply to this email.' : 'Quick reply, even just "all good," keeps us in the loop.'}

— ${FROM_NAME} · ${input.orgName}`;

  return { subject, html, text };
}

// ----------------------------------------------------------------------------
// Late-invoice reminders (v0.8, week 10)
// ----------------------------------------------------------------------------

export type InvoiceReminderInput = {
  /** The customer's first name ("Hi Maria,"). */
  firstName: string;
  /** Operator-visible invoice number ("INV-0042"). */
  invoiceNumber: string;
  /** Cents — formatted as $X,XXX.XX. */
  totalCents: number;
  /** When the invoice was originally due. */
  dueDate: Date;
  /** Days past due (positive integer). */
  daysPast: number;
  /** Cadence bucket — '1' | '7' | '30' | '60'. Drives the copy. */
  bucket: '1' | '7' | '30' | '60';
  /** Public pay-by-link URL (the existing /pay/:invoiceId route). */
  payUrl: string;
  /** Operator's org name for the signoff line. */
  fromOrgName: string;
};

/**
 * Subject + body for a late-invoice reminder. Four buckets (1, 7, 30,
 * 60) all share the same template — the copy just shifts tone as
 * the invoice gets older. Idempotency is the cron's job (see
 * `src/lib/late-invoices.ts` and `src/cron.ts`); this template is
 * pure: same input → same output.
 */
export function invoiceReminder(input: InvoiceReminderInput): { subject: string; html: string; text: string } {
  const subj = (() => {
    switch (input.bucket) {
      case '1':  return `Quick reminder — ${input.invoiceNumber} is ${input.daysPast} day past due`;
      case '7':  return `Following up — ${input.invoiceNumber} is ${input.daysPast} days past due`;
      case '30': return `${input.invoiceNumber} is ${input.daysPast} days past due — please review`;
      case '60': return `Final notice — ${input.invoiceNumber} is ${input.daysPast} days past due`;
    }
  })();
  const subject = subj;

  // Tone shifts with the bucket. Day 1 is friendly. Day 60 is direct.
  const headline = (() => {
    switch (input.bucket) {
      case '1':  return `Quick reminder, ${input.firstName}.`;
      case '7':  return `Following up, ${input.firstName}.`;
      case '30': return `${input.firstName}, this one's getting stale.`;
      case '60': return `${input.firstName}, final notice.`;
    }
  })();
  const leadParagraph = (() => {
    switch (input.bucket) {
      case '1':
        return `Just a heads-up — invoice <strong style="color:${COLORS.paper};">${escapeHtml(input.invoiceNumber)}</strong> was due on ${escapeHtml(formatShortDate(input.dueDate))} and hasn't been paid yet.`;
      case '7':
        return `Invoice <strong style="color:${COLORS.paper};">${escapeHtml(input.invoiceNumber)}</strong> is now a week past its ${escapeHtml(formatShortDate(input.dueDate))} due date. If you have any questions about the charge, just reply to this email.`;
      case '30':
        return `Invoice <strong style="color:${COLORS.paper};">${escapeHtml(input.invoiceNumber)}</strong> is a month past due. Could you take a look this week? If there's an issue with the work, we'd rather hear about it than let it sit.`;
      case '60':
        return `Invoice <strong style="color:${COLORS.paper};">${escapeHtml(input.invoiceNumber)}</strong> is 60 days past its due date. We need to settle this — pay the invoice below, or reply and tell us what's going on.`;
    }
  })();

  const html = `<!doctype html>
<html><head><meta charset="utf-8"><title>${escapeHtml(subject)}</title></head>
<body style="${baseStyles()}">
  <div style="max-width:560px;margin:0 auto;padding:32px 24px;">
    <div style="background:${COLORS.primary};border-radius:8px;padding:18px 22px;margin-bottom:28px;">
      <div style="font-family:'Fraunces',Georgia,serif;font-size:22px;color:${COLORS.paper};font-weight:500;letter-spacing:-0.02em;">${FROM_NAME}</div>
    </div>
    <h1 style="font-family:'Fraunces',Georgia,serif;font-weight:500;font-size:26px;line-height:1.2;color:${COLORS.paper};margin:0 0 16px;letter-spacing:-0.02em;">${headline}</h1>
    <p style="font-size:16px;color:${COLORS.paper2};margin:0 0 16px;">${leadParagraph}</p>
    <div style="background:${COLORS.ink2};border:1px solid ${COLORS.ink2};border-radius:12px;padding:18px 22px;margin:0 0 24px;">
      <div style="font-family:ui-monospace,'JetBrains Mono',monospace;font-size:11px;letter-spacing:0.14em;text-transform:uppercase;color:${COLORS.paper3};margin-bottom:6px;">Amount due</div>
      <div style="font-family:'Fraunces',Georgia,serif;font-size:32px;color:${COLORS.paper};letter-spacing:-0.01em;">${money(input.totalCents)}</div>
      <div style="font-size:13px;color:${COLORS.paper2};margin-top:6px;">Due ${escapeHtml(formatShortDate(input.dueDate))} · ${input.daysPast} days ago</div>
    </div>
    <p style="text-align:center;margin:0 0 24px;">
      <a href="${escapeHtml(input.payUrl)}" style="display:inline-block;background:${COLORS.primary};color:${COLORS.paper};padding:14px 28px;border-radius:8px;text-decoration:none;font-weight:600;font-size:15px;">Pay invoice</a>
    </p>
    <p style="font-size:14px;color:${COLORS.paper3};margin:24px 0 0;">No login required. Card payments only — no checks, no wire transfers, no accounts. Questions? Just reply to this email.</p>
    <div style="margin-top:32px;padding-top:16px;border-top:1px solid ${COLORS.ink2};font-size:12px;color:${COLORS.paper3};">
      Sent by ${escapeHtml(input.fromOrgName)} via ${FROM_NAME}
    </div>
  </div>
</body></html>`;

  const text = `${headline.replace(/<[^>]+>/g, '')}

${leadParagraph.replace(/<[^>]+>/g, '')}

Amount due: ${money(input.totalCents)}
Due ${formatShortDate(input.dueDate)} · ${input.daysPast} days ago

Pay online (no login): ${input.payUrl}

Questions? Just reply to this email.

— ${input.fromOrgName}`;

  return { subject, html, text };
}

// ----------------------------------------------------------------------------
// Password reset (v0.9.1, §18 PR E)
// ----------------------------------------------------------------------------
//
// Fired by better-auth's `emailAndPassword.sendResetPassword`
// callback. The user clicked "Forgot password?" on /app, typed
// their email, and the form POST'd /api/auth/forget-password.
// better-auth generates the token, looks up the user, and calls
// our callback with { user, url, token }. We compose the email
// using our brand and link to /app/reset-password?token=...
// (not better-auth's default reset page — see DESIGN.md §18.6).
//
// Tone: short, direct, no marketing. The user is in distress
// (they can't sign in). The email's job is to give them a
// working link in 5 seconds.

export type PasswordResetInput = {
  firstName: string;
  /** Full reset URL, including the token. `${BETTER_AUTH_URL}/app/reset-password?token=${token}` */
  resetUrl: string;
  /** When the link expires. Drives the "X minutes" copy. */
  expiresInMinutes: number;
};

export function passwordReset(input: PasswordResetInput): { subject: string; html: string; text: string } {
  const subject = 'Reset your TidySuite password';
  const expiresLabel = input.expiresInMinutes >= 60
    ? `${Math.round(input.expiresInMinutes / 60)} hour${input.expiresInMinutes === 60 ? '' : 's'}`
    : `${input.expiresInMinutes} minutes`;

  const html = `<!doctype html>
<html><head><meta charset="utf-8"><title>${escapeHtml(subject)}</title></head>
<body style="${baseStyles()}">
  <div style="max-width:560px;margin:0 auto;padding:32px 24px;">
    <div style="background:${COLORS.primary};border-radius:8px;padding:18px 22px;margin-bottom:28px;">
      <div style="font-family:'Fraunces',Georgia,serif;font-size:22px;color:${COLORS.paper};font-weight:500;letter-spacing:-0.02em;">${FROM_NAME}</div>
    </div>
    <h1 style="font-family:'Fraunces',Georgia,serif;font-weight:500;font-size:28px;line-height:1.15;color:${COLORS.paper};margin:0 0 16px;letter-spacing:-0.02em;">Reset your password, ${escapeHtml(input.firstName)}.</h1>
    <p style="font-size:16px;color:${COLORS.paper2};margin:0 0 24px;">Click the link below to set a new password. The link expires in <strong style="color:${COLORS.paper};">${escapeHtml(expiresLabel)}</strong>.</p>
    <p style="text-align:center;margin:0 0 24px;">
      <a href="${escapeHtml(input.resetUrl)}" style="display:inline-block;background:${COLORS.primary};color:${COLORS.paper};padding:14px 28px;border-radius:8px;text-decoration:none;font-weight:600;font-size:15px;">Set a new password</a>
    </p>
    <p style="font-size:13px;color:${COLORS.paper3};margin:0 0 8px;">Or paste this link into your browser:</p>
    <p style="font-size:12px;color:${COLORS.paper3};word-break:break-all;background:${COLORS.ink2};padding:10px 12px;border-radius:6px;font-family:ui-monospace,monospace;">${escapeHtml(input.resetUrl)}</p>
    <p style="font-size:14px;color:${COLORS.paper3};margin:24px 0 0;">If you didn't request this, you can safely ignore the email — your password will stay the same.</p>
    <div style="margin-top:32px;padding-top:16px;border-top:1px solid ${COLORS.ink2};font-size:12px;color:${COLORS.paper3};">
      Sent via ${FROM_NAME}
    </div>
  </div>
</body></html>`;

  const text = `Reset your password, ${input.firstName}.

Click the link below to set a new password. The link expires in ${expiresLabel}.

Set a new password: ${input.resetUrl}

If you didn't request this, you can safely ignore the email — your password will stay the same.

— ${FROM_NAME}`;

  return { subject, html, text };
}

// ----------------------------------------------------------------------------
// Service Provider (v2 M2+ H2c, 2026-08-16)
// ----------------------------------------------------------------------------
//
// v2 M2+ H2c — SP invite email. Sent by the org admin's
// "Invite service provider" flow (`POST /api/service-providers/invite`).
// The recipient is an external party (cleaner, plumber,
// electrician, etc.) who is NOT a Tidy user yet. The link
// takes them to /app/sp-onboard?token=... where they set
// their password + finish the onboarding.
//
// Voice: same TidySuite brand as the rest of the system.
// First-name casual. One button. No marketing fluff.
// The "what is this?" framing is the second paragraph —
// the SP didn't sign up, they were invited by a cleaning
// company they (presumably) work with, so the context
// is "this is what Tidy is + why they got this email."
//
// The 7-day TTL matches the `SP_INVITE_TTL_DAYS` constant
// in `service-provider-auth.ts`. The onboarding page
// checks `expires_at` and shows a "this link has expired,
// ask your org admin to resend" message if the user
// clicks after the window.

/**
 * v2 M2+ H2c — Service Provider invite email.
 *
 * Sent to the SP's email when an org admin invites them
 * via `POST /api/service-providers/invite`. The link in
 * the body is the per-invite URL (single-use, 7-day TTL).
 *
 * The orgName + inviterName come from the route handler
 * (the invite row stores them implicitly via the SP's
 * org_id + the inviting user's id).
 */
export function spInvite(input: {
  /** The SP's first name (we send to one person at a time). */
  firstName: string;
  /** The org's display name. */
  orgName: string;
  /** The inviter's display name (the org admin who clicked "Invite SP"). */
  inviterName: string;
  /** Full URL: `${baseUrl}/app/sp-onboard?token=${token}`. */
  onboardUrl: string;
  /** Days until the invite expires (always 7 per H2a spec). */
  expiresInDays: number;
}): { subject: string; html: string; text: string } {
  const subject = `${input.inviterName} added you to ${input.orgName} on TidySuite`;
  const html = `<!doctype html>
<html><head><meta charset="utf-8"><title>${escapeHtml(subject)}</title></head>
<body style="${baseStyles()}">
  <div style="max-width:560px;margin:0 auto;padding:32px 24px;">
    <div style="background:${COLORS.primary};border-radius:8px;padding:18px 22px;margin-bottom:28px;">
      <div style="font-family:'Fraunces',Georgia,serif;font-size:22px;color:${COLORS.paper};font-weight:500;letter-spacing:-0.02em;">${FROM_NAME}</div>
    </div>
    <h1 style="font-family:'Fraunces',Georgia,serif;font-weight:500;font-size:28px;line-height:1.15;color:${COLORS.paper};margin:0 0 16px;letter-spacing:-0.02em;">You've been added as a service provider at ${escapeHtml(input.orgName)}.</h1>
    <p style="font-size:16px;color:${COLORS.paper2};margin:0 0 16px;">Hi ${escapeHtml(input.firstName)} — ${escapeHtml(input.inviterName)} added you to ${escapeHtml(input.orgName)} on TidySuite so you can see your assigned jobs, clock in, and upload photos from the field.</p>
    <p style="font-size:16px;color:${COLORS.paper2};margin:0 0 20px;">Tap the button below to set your password and get started. The link is yours alone — it expires in ${input.expiresInDays} days.</p>
    <p style="text-align:center;margin:0 0 24px;">
      <a href="${escapeHtml(input.onboardUrl)}" style="display:inline-block;background:${COLORS.primary};color:${COLORS.paper};padding:14px 28px;border-radius:8px;text-decoration:none;font-weight:600;font-size:15px;">Set your password</a>
    </p>
    <p style="font-size:13px;color:${COLORS.paper3};margin:0 0 8px;">Or paste this link into your browser:</p>
    <p style="font-size:12px;color:${COLORS.paper3};word-break:break-all;background:${COLORS.ink2};padding:10px 12px;border-radius:6px;font-family:ui-monospace,monospace;">${escapeHtml(input.onboardUrl)}</p>
    <p style="font-size:14px;color:${COLORS.paper3};margin:24px 0 0;">If you weren't expecting this, please ignore the email — no account will be created until you click the link and set a password.</p>
    <p style="font-size:13px;color:${COLORS.paper3};margin:16px 0 0;">Need help? Reply to this email and we'll route it to ${escapeHtml(input.inviterName)}.</p>
    <div style="margin-top:32px;padding-top:16px;border-top:1px solid ${COLORS.ink2};font-size:12px;color:${COLORS.paper3};">
      Sent via ${FROM_NAME}
    </div>
  </div>
</body></html>`;

  const text = `You've been added as a service provider at ${input.orgName}.

Hi ${input.firstName} — ${input.inviterName} added you to ${input.orgName} on TidySuite so you can see your assigned jobs, clock in, and upload photos from the field.

Set your password: ${input.onboardUrl}

The link is yours alone — it expires in ${input.expiresInDays} days.

If you weren't expecting this, please ignore the email — no account will be created until you click the link and set a password.

Need help? Reply to this email and we'll route it to ${input.inviterName}.

— ${FROM_NAME}`;

  return { subject, html, text };
}

/**
 * v2 M2+ H7b (2026-08-16) — Customer magic-link email.
 *
 * Per DB-HARDEN.md §7.2 (H7b plan) + CUSTOMER-PORTAL.md
 * Phase 3: the customer asks for a sign-in link via
 * /api/customer/magic-link/request; the system inserts
 * a customer_invites row + fires this email. The customer
 * clicks the link → /api/customer/magic-link/verify →
 * session created.
 *
 * Tone: friendly, brief, reassuring. The customer might
 * be opening this on a different device (their phone vs
 * their laptop vs the operator's tablet at a meeting).
 * The "what is this?" framing matters.
 *
 * Why a separate template from the org-admin-initiated
 * "your portal access is enabled" email (H7c):
 *   - This email is the customer ASKING for a link (they
 *     know who they are; they want to sign in).
 *   - The H7c email is the org admin TELLING the customer
 *     they have access (the customer might not know Tidy
 *     has a portal yet).
 *   Different intent, different framing, different CTAs.
 *
 * Always-true properties (the test suite pins these):
 *   - The subject names TidySuite (so the customer
 *     recognizes the sender in their inbox).
 *   - The body includes the per-request magic-link URL.
 *   - The body explains what happens when they click.
 *   - The body has the TTL (15 min) so the customer
 *     knows when to ask for a new one.
 *   - The body is HTML-escaped (the test pins
 *     XSS-resistance — even if the customer name
 *     contains `<script>`, the rendered email is safe).
 */
export function customerMagicLink(input: {
  /** The customer's name (from the customers table). */
  customerName: string;
  /** The org's display name. */
  orgName: string;
  /** Full URL: `${baseUrl}/portal/verify?token=${token}`. */
  magicLinkUrl: string;
  /** Minutes until the link expires (always 15 per H7b spec). */
  expiresInMinutes: number;
}): { subject: string; html: string; text: string } {
  const subject = `Your Tidy sign-in link`;
  const html = `<!doctype html>
<html><head><meta charset="utf-8"><title>${escapeHtml(subject)}</title></head>
<body style="${baseStyles()}">
  <div style="max-width:560px;margin:0 auto;padding:32px 24px;">
    <div style="background:${COLORS.primary};border-radius:8px;padding:18px 22px;margin-bottom:28px;">
      <div style="font-family:'Fraunces',Georgia,serif;font-size:22px;color:${COLORS.paper};font-weight:500;letter-spacing:-0.02em;">${FROM_NAME}</div>
    </div>
    <h1 style="font-family:'Fraunces',Georgia,serif;font-weight:500;font-size:28px;line-height:1.15;color:${COLORS.paper};margin:0 0 16px;letter-spacing:-0.02em;">Hi ${escapeHtml(input.customerName)} — here's your sign-in link.</h1>
    <p style="font-size:16px;color:${COLORS.paper2};margin:0 0 16px;">Tap the button below to sign in to your ${escapeHtml(input.orgName)} portal. The link expires in ${input.expiresInMinutes} minutes and can be used once.</p>
    <p style="text-align:center;margin:0 0 24px;">
      <a href="${escapeHtml(input.magicLinkUrl)}" style="display:inline-block;background:${COLORS.primary};color:${COLORS.paper};padding:14px 28px;border-radius:8px;text-decoration:none;font-weight:600;font-size:15px;">Sign in to your portal</a>
    </p>
    <p style="font-size:13px;color:${COLORS.paper3};margin:0 0 8px;">Or paste this link into your browser:</p>
    <p style="font-size:12px;color:${COLORS.paper3};word-break:break-all;background:${COLORS.ink2};padding:10px 12px;border-radius:6px;font-family:ui-monospace,monospace;">${escapeHtml(input.magicLinkUrl)}</p>
    <p style="font-size:14px;color:${COLORS.paper3};margin:24px 0 0;">If you didn't request this, you can safely ignore the email. The link won't work after ${input.expiresInMinutes} minutes, and you can always request a new one from the sign-in page.</p>
    <p style="font-size:13px;color:${COLORS.paper3};margin:16px 0 0;">Need help? Reply to this email and we'll route it to ${escapeHtml(input.orgName)}.</p>
    <div style="margin-top:32px;padding-top:16px;border-top:1px solid ${COLORS.ink2};font-size:12px;color:${COLORS.paper3};">
      Sent via ${FROM_NAME}
    </div>
  </div>
</body></html>`;

  const text = `Hi ${input.customerName} — here's your sign-in link.

Tap the button to sign in to your ${input.orgName} portal. The link expires in ${input.expiresInMinutes} minutes and can be used once.

Sign in: ${input.magicLinkUrl}

If you didn't request this, you can safely ignore the email. The link won't work after ${input.expiresInMinutes} minutes, and you can always request a new one from the sign-in page.

Need help? Reply to this email and we'll route it to ${input.orgName}.

— ${FROM_NAME}`;

  return { subject, html, text };
}

/**
 * v2 M2+ H7c.3a (2026-08-16) — Customer invite email
 * (the org-admin-initiated variant).
 *
 * Per DB-HARDEN.md §7.3 (H7c closeout) + CUSTOMER-PORTAL.md
 * Phase 3 + RBAC.md §6.3:
 *   When the operator clicks "Enable portal access" on a
 *   customer, we fire this email. It's separate from
 *   `customerMagicLink` because the intent is different:
 *     - `customerMagicLink` (H7b) — the customer ASKED for
 *       a link (they know who they are; they want to sign
 *       in). The "what is this?" framing.
 *     - `customerInvite` (H7c.3a) — the operator TOLD the
 *       customer they have access (the customer might not
 *       know Tidy has a portal yet). The "you've been
 *       invited" framing.
 *   Different intent, different framing, different CTAs.
 *
 * Why the operator is "from" instead of "Tidy":
 *   The customer doesn't have a direct relationship with
 *   Tidy — they have a relationship with the operator. So
 *   the "from" voice is the operator's, even though the
 *   email is signed by Tidy. The first line is
 *   "Hi {customerName} — {orgName} has set you up…".
 *
 * The subject is "Your {orgName} portal is ready" (not
 * "Tidy" — the customer doesn't know the Tidy brand at
 * this point; they know their operator). The link is the
 * SAME verify-link pattern as `customerMagicLink` (the
 * customer clicks → /portal/verify → session set). The
 * link expires in 15 min (the H7b magic-link TTL).
 *
 * Always-true properties (the test suite pins these):
 *   - The subject names the org (so the customer
 *     recognizes the sender in their inbox).
 *   - The body includes the per-request magic-link URL.
 *   - The body explains what portal access is + how to use
 *     the link.
 *   - The body has the TTL (15 min) so the customer knows
 *     when to ask for a new one.
 *   - The body is HTML-escaped (the test pins
 *     XSS-resistance — even if the customer name
 *     contains `<script>`, the rendered email is safe).
 */
export function customerInvite(input: {
  /** The customer's name (from the customers table). */
  customerName: string;
  /** The org's display name. Shown in the subject + body. */
  orgName: string;
  /** Full URL: `${baseUrl}/portal/verify?token=${token}`. */
  magicLinkUrl: string;
  /** Minutes until the link expires (always 15 per H7b spec). */
  expiresInMinutes: number;
  /**
   * Optional: the operator's display name (so the email
   * can sign off with the operator's name instead of the
   * generic Tidy footer). If omitted, signs as "the team
   * at {orgName}".
   */
  operatorName?: string;
}): { subject: string; html: string; text: string } {
  const subject = `Your ${input.orgName} portal is ready`;
  const signoff = input.operatorName
    ? `${input.operatorName} (via ${input.orgName})`
    : `the team at ${input.orgName}`;

  const html = `<!doctype html>
<html><head><meta charset="utf-8"><title>${escapeHtml(subject)}</title></head>
<body style="${baseStyles()}">
  <div style="max-width:560px;margin:0 auto;padding:32px 24px;">
    <div style="background:${COLORS.primary};border-radius:8px;padding:18px 22px;margin-bottom:28px;">
      <div style="font-family:'Fraunces',Georgia,serif;font-size:22px;color:${COLORS.paper};font-weight:500;letter-spacing:-0.02em;">${FROM_NAME}</div>
    </div>
    <h1 style="font-family:'Fraunces',Georgia,serif;font-weight:500;font-size:28px;line-height:1.15;color:${COLORS.paper};margin:0 0 16px;letter-spacing:-0.02em;">Hi ${escapeHtml(input.customerName)} — ${escapeHtml(input.orgName)} has set you up with a customer portal.</h1>
    <p style="font-size:16px;color:${COLORS.paper2};margin:0 0 16px;">${escapeHtml(input.orgName)} uses Tidy to manage your service, bids, invoices, and schedule. You've been invited to view everything in one place — no more digging through email threads.</p>
    <p style="font-size:16px;color:${COLORS.paper2};margin:0 0 16px;">Tap the button below to sign in. The link expires in ${input.expiresInMinutes} minutes and can be used once.</p>
    <p style="text-align:center;margin:0 0 24px;">
      <a href="${escapeHtml(input.magicLinkUrl)}" style="display:inline-block;background:${COLORS.primary};color:${COLORS.paper};padding:14px 28px;border-radius:8px;text-decoration:none;font-weight:600;font-size:15px;">Sign in to your portal</a>
    </p>
    <p style="font-size:13px;color:${COLORS.paper3};margin:0 0 8px;">Or paste this link into your browser:</p>
    <p style="font-size:12px;color:${COLORS.paper3};word-break:break-all;background:${COLORS.ink2};padding:10px 12px;border-radius:6px;font-family:ui-monospace,monospace;">${escapeHtml(input.magicLinkUrl)}</p>
    <p style="font-size:14px;color:${COLORS.paper3};margin:24px 0 0;">You can sign in with the email address this message was sent to. After your first sign-in, you can set a password for faster access on future visits.</p>
    <p style="font-size:14px;color:${COLORS.paper3};margin:16px 0 0;">If you didn't expect this, or if you have questions about what ${escapeHtml(input.orgName)} has shared with you, just reply to this email and we'll route it to them.</p>
    <div style="margin-top:32px;padding-top:16px;border-top:1px solid ${COLORS.ink2};font-size:12px;color:${COLORS.paper3};">
      Sent by ${escapeHtml(signoff)} via ${FROM_NAME}
    </div>
  </div>
</body></html>`;

  const text = `Hi ${input.customerName} — ${input.orgName} has set you up with a customer portal.

${input.orgName} uses Tidy to manage your service, bids, invoices, and schedule. You've been invited to view everything in one place — no more digging through email threads.

Tap the button to sign in. The link expires in ${input.expiresInMinutes} minutes and can be used once.

Sign in: ${input.magicLinkUrl}

You can sign in with the email address this message was sent to. After your first sign-in, you can set a password for faster access on future visits.

If you didn't expect this, or if you have questions about what ${input.orgName} has shared with you, just reply to this email and we'll route it to them.

Sent by ${signoff} via ${FROM_NAME}`;

  return { subject, html, text };
}

/**
 * v2 M2+ H6.1 (2026-08-17) — Audit log anomaly email.
 *
 * Per DB-HARDEN.md §6.6 (H6.1 spec — Audit log anomaly detector + nightly
 * cron wire): when the anomaly detector finds suspicious activity, it
 * emails the user (the tidy-test-account@proton.me inbox per the the authoring agent
 * brand spec). The email lists every finding with pattern, key, org
 * count, and sample org ids. The recipient can drill in via the run id.
 *
 * Voice: this is a security event. Direct, factual, no marketing. The
 * operator needs to see WHAT was detected + WHEN + the run id for the
 * full findings JSON in the database.
 */
export function auditLogAnomaly(input: {
  /** The unique run id from the detector (for cross-referencing the
   *  full findings JSON in the anomaly_detector_runs table). */
  runId: string;
  /** The lookback window in hours. */
  windowHours: number;
  /** All findings. */
  findings: Array<{
    pattern: string;
    table: string;
    key: string;
    orgCount: number;
    sampleOrgIds: string[];
    sampleAction?: string;
  }>;
  /** Epoch ms when the detector started. */
  startedAt: number;
  /** Epoch ms when the detector finished. */
  finishedAt: number;
}): { subject: string; html: string; text: string } {
  const n = input.findings.length;
  const subject = `Tidy security: ${n} anomal${n === 1 ? 'y' : 'ies'} detected in the last ${input.windowHours}h`;

  // Build the findings table rows. Escape every interpolated value.
  const findingRowsHtml = input.findings
    .map((f) => {
      const sampleIds = f.sampleOrgIds.slice(0, 5).join(', ') || '(none)';
      return `<tr>
        <td style="padding:8px 10px;border-bottom:1px solid ${COLORS.ink2};font-family:ui-monospace,monospace;font-size:12px;color:${COLORS.paper};">${escapeHtml(f.pattern)}</td>
        <td style="padding:8px 10px;border-bottom:1px solid ${COLORS.ink2};font-family:ui-monospace,monospace;font-size:12px;color:${COLORS.paper};">${escapeHtml(f.table)}</td>
        <td style="padding:8px 10px;border-bottom:1px solid ${COLORS.ink2};font-family:ui-monospace,monospace;font-size:12px;color:${COLORS.paper};word-break:break-all;">${escapeHtml(f.key)}</td>
        <td style="padding:8px 10px;border-bottom:1px solid ${COLORS.ink2};font-size:13px;color:${COLORS.paper};text-align:right;">${f.orgCount}</td>
        <td style="padding:8px 10px;border-bottom:1px solid ${COLORS.ink2};font-family:ui-monospace,monospace;font-size:11px;color:${COLORS.paper3};word-break:break-all;">${escapeHtml(sampleIds)}</td>
      </tr>`;
    })
    .join('');

  const findingRowsText = input.findings
    .map((f) => {
      const sampleIds = f.sampleOrgIds.slice(0, 5).join(', ') || '(none)';
      return `  ${f.pattern} | ${f.table} | ${f.key} | orgs=${f.orgCount} | sample=[${sampleIds}]`;
    })
    .join('\n');

  const startedAtStr = new Date(input.startedAt).toISOString();
  const finishedAtStr = new Date(input.finishedAt).toISOString();
  const durationMs = input.finishedAt - input.startedAt;

  const html = `<!doctype html>
<html><head><meta charset="utf-8"><title>${escapeHtml(subject)}</title></head>
<body style="${baseStyles()}">
  <div style="max-width:720px;margin:0 auto;padding:32px 24px;">
    <div style="background:${COLORS.danger};border-radius:8px;padding:18px 22px;margin-bottom:28px;">
      <div style="font-family:'Fraunces',Georgia,serif;font-size:22px;color:${COLORS.paper};font-weight:500;letter-spacing:-0.02em;">${FROM_NAME} — Security Alert</div>
    </div>
    <h1 style="font-family:'Fraunces',Georgia,serif;font-weight:500;font-size:26px;line-height:1.15;color:${COLORS.paper};margin:0 0 16px;letter-spacing:-0.02em;">${n} anomal${n === 1 ? 'y' : 'ies'} detected</h1>
    <p style="font-size:15px;color:${COLORS.paper2};margin:0 0 8px;">The audit log anomaly detector found <strong style="color:${COLORS.paper};">${n} finding${n === 1 ? '' : 's'}</strong> in the last ${input.windowHours}h.</p>
    <p style="font-size:13px;color:${COLORS.paper3};margin:0 0 24px;">
      Run id: <code style="background:${COLORS.ink2};padding:2px 6px;border-radius:3px;font-family:ui-monospace,monospace;">${escapeHtml(input.runId)}</code><br>
      Window: ${input.windowHours}h &middot; Started: ${escapeHtml(startedAtStr)} &middot; Finished: ${escapeHtml(finishedAtStr)} &middot; Duration: ${durationMs}ms
    </p>
    <table style="width:100%;border-collapse:collapse;margin:0 0 24px;">
      <thead>
        <tr style="background:${COLORS.ink2};">
          <th style="padding:10px;text-align:left;font-size:11px;text-transform:uppercase;letter-spacing:0.05em;color:${COLORS.paper3};font-weight:600;">Pattern</th>
          <th style="padding:10px;text-align:left;font-size:11px;text-transform:uppercase;letter-spacing:0.05em;color:${COLORS.paper3};font-weight:600;">Table</th>
          <th style="padding:10px;text-align:left;font-size:11px;text-transform:uppercase;letter-spacing:0.05em;color:${COLORS.paper3};font-weight:600;">Key</th>
          <th style="padding:10px;text-align:right;font-size:11px;text-transform:uppercase;letter-spacing:0.05em;color:${COLORS.paper3};font-weight:600;">Orgs</th>
          <th style="padding:10px;text-align:left;font-size:11px;text-transform:uppercase;letter-spacing:0.05em;color:${COLORS.paper3};font-weight:600;">Sample</th>
        </tr>
      </thead>
      <tbody>${findingRowsHtml}</tbody>
    </table>
    <p style="font-size:14px;color:${COLORS.paper2};margin:0 0 8px;">The full findings JSON is in the <code style="background:${COLORS.ink2};padding:2px 6px;border-radius:3px;font-family:ui-monospace,monospace;">anomaly_detector_runs</code> table on the run id above.</p>
    <p style="font-size:14px;color:${COLORS.paper2};margin:0 0 8px;">Next steps:</p>
    <ol style="font-size:14px;color:${COLORS.paper2};margin:0 0 16px;padding-left:20px;">
      <li>Check the run id in the <code style="background:${COLORS.ink2};padding:2px 6px;border-radius:3px;font-family:ui-monospace,monospace;">anomaly_detector_runs</code> table for the full findings JSON.</li>
      <li>If the findings are legit (e.g. a support engineer hitting 20+ orgs), no action needed.</li>
      <li>If the findings are suspicious, check the per-org access logs in the <code style="background:${COLORS.ink2};padding:2px 6px;border-radius:3px;font-family:ui-monospace,monospace;">audit_log</code> + <code style="background:${COLORS.ink2};padding:2px 6px;border-radius:3px;font-family:ui-monospace,monospace;">usage_events</code> tables for the key actors / IPs.</li>
    </ol>
    <div style="margin-top:32px;padding-top:16px;border-top:1px solid ${COLORS.ink2};font-size:12px;color:${COLORS.paper3};">
      Sent by the Tidy anomaly detector (cron, daily at 14:00 UTC).
    </div>
  </div>
</body></html>`;

  const text = `Tidy security: ${n} anomal${n === 1 ? 'y' : 'ies'} detected in the last ${input.windowHours}h

The audit log anomaly detector found ${n} finding${n === 1 ? '' : 's'} in the last ${input.windowHours}h.

Run id: ${input.runId}
Window: ${input.windowHours}h | Started: ${startedAtStr} | Finished: ${finishedAtStr} | Duration: ${durationMs}ms

Findings:
${findingRowsText || '  (none)'}

The full findings JSON is in the anomaly_detector_runs table on the run id above.

Next steps:
1. Check the run id in the anomaly_detector_runs table for the full findings JSON.
2. If the findings are legit (e.g. a support engineer hitting 20+ orgs), no action needed.
3. If the findings are suspicious, check the per-org access logs in the audit_log + usage_events tables for the key actors / IPs.

Sent by the Tidy anomaly detector (cron, daily at 14:00 UTC).`;

  return { subject, html, text };
}

// =============================================================================
// lostBidReengage (H8.3.x polish — 2026-08-17)
// =============================================================================
//
// v2 M2+ H8.3.x polish — the lost-bid re-engagement email template.
// Moved here from `routes/lost-bids-api.ts` (was a local reEngageSubject +
// reEngageBody + escapeHtml triplet) so it can be registered in the
// shared TEMPLATE_REGISTRY (`lib/outbound-actions.ts`) and composed
// via the H8 preview flow.
//
// Per DB-HARDEN.md §7.10 (H8.3.x polish — metadata column + post-send
// hooks):
//   The lost-bid re-engagement is the 4th H8.3 call site. The
//   call site composes a draft with `metadata.bcc` (the
//   per-operator forwarding email) + `metadata.__postSend`
//   (the post-send hook that writes the email_log row). The
//   H8 preview page's send handler reads both fields + fires
//   the hook after the email is sent.
//
//   The template itself is identical to the v1 inline builder
//   (same subject + same body). The only changes are:
//     - Lives in email-templates.ts (the canonical location).
//     - Returns `{ subject, html, text }` (the standard shape).
//     - The HTML is derived from the text via a simple
//       paragraph split (same as the v1 inline builder).
//
// Why a function (not a constant):
//   The body depends on `bidTitle` + `daysWaiting`. A function
//   is the right shape; the registry wraps it.

export interface LostBidReengageInput {
  bidTitle: string;
  daysWaiting: number | null;
  /** Optional operator name for the sign-off. */
  operatorName?: string;
}

export function lostBidReengage(input: LostBidReengageInput): { subject: string; html: string; text: string } {
  const { bidTitle, daysWaiting, operatorName } = input;

  // Subject — kept identical to the v1 inline builder so the
  // existing bid-detail + mailto-link previews (which expect
  // "Following up — {title}") keep working unchanged.
  const subject = `Following up — ${bidTitle}`;

  // Text body — same copy as the v1 inline builder. The
  // sign-off defaults to "—" (no name) if the operator
  // didn't pass one.
  const intro =
    daysWaiting !== null && daysWaiting > 0
      ? `It's been about ${daysWaiting} days since we sent over the proposal for ${bidTitle}.`
      : `I wanted to follow up on the proposal for ${bidTitle}.`;
  const signoff = operatorName ? operatorName : '—';
  const text = `${intro}

No pressure — I know timing isn't always right. If anything on the scope or pricing stood out as a blocker, I'd love a quick call to see if there's a way I can make it work.

If now's just not the time, that's a fair answer too. Either way, I'd rather hear back than have this sit in your inbox.

When's a good time to talk this week?

— ${signoff}`;

  // HTML — simple paragraph wrap. Same as the v1 inline
  // builder (max-width: 560px, 14px font, Apple system stack).
  // The minimal escape is enough — the text is built from
  // template strings, not user input.
  const escapeHtml = (s: string): string =>
    s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  const html =
    '<div style="font-family:-apple-system,BlinkMacSystemFont,sans-serif;font-size:14px;line-height:1.55;color:#222;max-width:560px;">' +
    text.split('\n\n').map((p) => '<p style="margin:0 0 14px;">' + escapeHtml(p) + '</p>').join('') +
    '</div>';

  return { subject, html, text };
}
