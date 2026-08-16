/**
 * v2 M2+ H1a — Cloudflare Turnstile siteverify helper.
 *
 * Per DB-HARDEN.md §1.3 + §1.4 (locked 2026-08-15, H1a scope):
 * the captcha challenge on signup + login + reset. The server
 * validates the token against Cloudflare's siteverify endpoint
 * before letting better-auth's handler run.
 *
 * Why Turnstile, not reCAPTCHA:
 *   - Turnstile is Cloudflare's free product (no quotas, no
 *     PII to Google).
 *   - The widget is a lightweight managed challenge (~1KB JS)
 *     vs. reCAPTCHA's ~50KB. Fits the brand "premium product
 *     feel" — no visible CAPTCHA puzzle, just a "verify you are
 *     human" badge.
 *   - Same vendor as the rest of Tidy (CF Pages, CF D1, CF
 *     Workers, CF Email Service) — no new account, no new
 *     billing relationship.
 *
 * Env vars (set via `wrangler secret put` for prod):
 *   - TURNSTILE_SITE_KEY    (public; can also live in wrangler.toml [vars])
 *   - TURNSTILE_SECRET_KEY  (secret; via `wrangler secret put`)
 *
 * When EITHER is unset, the middleware is a no-op (Turnstile
 * skipped). This lets the dev environment run without the
 * challenge and lets prod roll it out by setting the env vars.
 *
 * Verification flow:
 *   1. Browser loads the Turnstile widget (CF JS bundle, async)
 *   2. Widget auto-renders and produces a token in the form
 *      field `cf-turnstile-response`
 *   3. Form submit POSTs the token to /api/auth/sign-in/email
 *      (or sign-up/forget)
 *   4. Server POSTs to https://challenges.cloudflare.com/turnstile/v0/siteverify
 *      with { secret, response: <token>, remoteip: <cf-ip> }
 *   5. siteverify returns { success: true/false, "error-codes": [...] }
 *   6. Middleware rejects the auth request if success=false
 */
import type { Env } from './env';

const SITEVERIFY_URL = 'https://challenges.cloudflare.com/turnstile/v0/siteverify';

export interface TurnstileVerifyResult {
  success: boolean;
  /** Cloudflare's error codes (e.g. ['timeout-or-duplicate']). */
  errorCodes: string[];
  /** The hostname where the token was issued, for audit. */
  hostname: string | null;
  /** Whether the verification was skipped because Turnstile is unconfigured. */
  skipped: boolean;
}

/**
 * Verify a Turnstile token against Cloudflare's siteverify.
 * Returns success=true if Turnstile is unconfigured (skipped)
 * OR if the token is valid.
 */
export async function verifyTurnstile(
  env: Env,
  token: string | null,
  remoteIp: string | null
): Promise<TurnstileVerifyResult> {
  const secret = env.TURNSTILE_SECRET_KEY;
  // If unconfigured, skip. Better-auth proceeds normally.
  if (!secret) {
    return { success: true, errorCodes: [], hostname: null, skipped: true };
  }
  if (!token) {
    // Secret is set but the form has no token — reject.
    return { success: false, errorCodes: ['missing-input-response'], hostname: null, skipped: false };
  }
  const formData = new FormData();
  formData.append('secret', secret);
  formData.append('response', token);
  if (remoteIp) formData.append('remoteip', remoteIp);

  try {
    const res = await fetch(SITEVERIFY_URL, { method: 'POST', body: formData });
    if (!res.ok) {
      return {
        success: false,
        errorCodes: ['siteverify-non-200'],
        hostname: null,
        skipped: false,
      };
    }
    const data = (await res.json()) as {
      success: boolean;
      'error-codes'?: string[];
      hostname?: string;
    };
    return {
      success: Boolean(data.success),
      errorCodes: data['error-codes'] ?? [],
      hostname: data.hostname ?? null,
      skipped: false,
    };
  } catch (err) {
    // siteverify is unreachable. Reject the request — better to
    // block than to let a bot through during a CF outage.
    console.error('Turnstile siteverify fetch failed', err);
    return { success: false, errorCodes: ['siteverify-network-error'], hostname: null, skipped: false };
  }
}

/**
 * Return the public site key for client-side rendering. Returns
 * null when Turnstile is unconfigured (the widget should NOT
 * render in this case).
 */
export function turnstileSiteKey(env: Env): string | null {
  return env.TURNSTILE_SITE_KEY ?? null;
}
