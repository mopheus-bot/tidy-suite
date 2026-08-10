/**
 * Mail-slug helpers for Path 2 of the multi-tenant email architecture
 * (DESIGN.md §10a.6).
 *
 * The flow: Tidy owns an apex domain (e.g. `tidy.app`) with wildcard
 * DKIM registered in Resend. Each org picks a slug — the FROM is
 * auto-derived as `{Org Name} <hello@{slug}.tidy.app>`. Operator
 * never touches DNS or Resend. Wildcard DKIM means EVERY subdomain
 * is verified without per-subdomain setup.
 *
 * This file owns:
 *   - Slug validation (regex, length, reserved words)
 *   - The auto-derivation of `emailFrom` from a slug
 *   - The env-var lookup for `TIDY_MAIL_DOMAIN`
 *
 * The route layer just calls `resolveOrgFrom(org, env)` and gets
 * back the FROM to use for that org. Precedence:
 *   1. org.mailSlug        (Path 2 — Tidy subdomain) — overrides
 *   2. org.emailFrom      (Path 1 — manual custom domain)
 *   3. env.RESEND_FROM    (shared Resend free-tier sender)
 */
import type { Env } from './env';

export type MailSlugResult =
  | { ok: true; slug: string }
  | { ok: false; reason: string };

/**
 * Slug rules — match the regex Cloudflare accepts for DNS labels,
 * tightened to be safe in URLs and email local parts.
 *
 * - 3-32 characters
 * - Lowercase letters, digits, and hyphens
 * - Must start and end with a letter or digit (no leading/trailing hyphen)
 * - No consecutive hyphens (looks bad in `https://acme--co.tidy.app`)
 * - No reserved words (would shadow internal subdomains)
 *
 * Returns `{ ok: true, slug }` on success, `{ ok: false, reason }` on
 * rejection. The route layer surfaces `reason` to the operator as
 * the 400 message.
 */
export function validateMailSlug(input: string): MailSlugResult {
  const slug = (input ?? '').trim().toLowerCase();
  if (slug.length === 0) return { ok: false, reason: 'Pick a slug' };
  if (slug.length < 3) return { ok: false, reason: 'Slug must be at least 3 characters' };
  if (slug.length > 32) return { ok: false, reason: 'Slug must be 32 characters or less' };
  if (!/^[a-z0-9](?:[a-z0-9-]{1,30}[a-z0-9])?$/.test(slug)) {
    return {
      ok: false,
      reason: 'Slug must be lowercase letters, digits, and hyphens (no leading/trailing hyphen)',
    };
  }
  if (slug.includes('--')) {
    return { ok: false, reason: 'Slug cannot contain consecutive hyphens' };
  }
  if (RESERVED_SLUGS.has(slug)) {
    return { ok: false, reason: 'That slug is reserved — pick a different one' };
  }
  return { ok: true, slug };
}

/**
 * Reserved subdomains. These are blocked because Tidy (or future
 * products on the same apex) will use them. Add to this set as we
 * add features (e.g. `api`, `docs`, `blog`).
 */
const RESERVED_SLUGS: Set<string> = new Set([
  'www', 'api', 'admin', 'tidy', 'support', 'help', 'docs', 'blog',
  'mail', 'email', 'send', 'smtp', 'imap', 'webmail',
  'test', 'staging', 'dev', 'qa', 'debug', 'admin-panel',
  'app', 'login', 'signin', 'signup', 'auth', 'account',
  'static', 'assets', 'cdn', 'media', 'images', 'img',
  'status', 'health', 'api-docs', 'swagger',
  'root', 'postmaster', 'hostmaster', 'abuse', 'noreply',
  'no-reply', 'donotreply', 'unsubscribe',
]);

/**
 * Build the email FROM string for a Path 2 org.
 *
 *   buildMailFromSlug('moescleaning', 'Moes Cleaning Co', 'tidy.app')
 *     → 'Moes Cleaning Co <hello@moescleaning.tidy.app>'
 *
 *   buildMailFromSlug('acme', 'Acme, Inc.', 'tidy.app')
 *     → 'Acme, Inc. <hello@acme.tidy.app>'
 *
 * The display name is the org's name (or 'Tidy' fallback). The
 * local part defaults to `hello@` and is configurable via
 * `TIDY_MAIL_FROM_PREFIX` for orgs that want a different address
 * (`contact@`, `team@`, etc.). Resend requires sender domains to
 * be verified, which the apex TIDY_MAIL_DOMAIN is (wildcard DKIM
 * covers every subdomain).
 */
export function buildMailFromSlug(
  slug: string,
  orgName: string | null | undefined,
  mailDomain: string,
  fromPrefix: string = 'hello',
): string {
  // Org name: use the actual name, fall back to a slug-derived
  // title case if the org hasn't set one yet.
  const displayName = (orgName && orgName.trim().length > 0)
    ? orgName.trim()
    : toTitleCase(slug);
  // Display names with commas, colons, etc. need quoting per RFC 5322.
  // Resend accepts either quoted or unquoted; we just sanitize the
  // characters that break unquoted form (<, >, :, ;)
  const safeDisplay = displayName
    .replace(/[<>;:]/g, '')
    .replace(/^\s+|\s+$/g, '');
  return `${safeDisplay} <${fromPrefix}@${slug}.${mailDomain}>`;
}

function toTitleCase(slug: string): string {
  return slug
    .split('-')
    .map((w) => (w.length > 0 ? w.charAt(0).toUpperCase() + w.slice(1) : w))
    .join(' ');
}

/**
 * Resolve the email FROM for an org. Precedence:
 *   1. Path 2 (mailSlug)  — auto-derived `{Org} <hello@{slug}.{TIDY_MAIL_DOMAIN}>`
 *   2. Path 1 (emailFrom) — operator's manual setting
 *   3. env.RESEND_FROM    — shared fallback
 *
 * Returns `null` only when nothing is configured (which means
 * the route layer should return 500 — email isn't set up at all).
 *
 * `mailDomainEnabled` is `true` when `TIDY_MAIL_DOMAIN` is set in
 * the env. When false, Path 2 is unavailable and we skip the
 * mailSlug branch even if it's set (defensive — the org shouldn't
 * have a mailSlug if the env wasn't set when it was set, but
 * better safe).
 */
export type ResolvedFrom = {
  from: string;
  source: 'path2_subdomain' | 'path1_manual' | 'env_default';
};

export function resolveOrgFrom(
  org: { mailSlug?: string | null; emailFrom?: string | null; name?: string | null },
  env: { RESEND_FROM?: string; TIDY_MAIL_DOMAIN?: string; TIDY_MAIL_FROM_PREFIX?: string } | Env,
): ResolvedFrom | null {
  const mailDomain = (env as { TIDY_MAIL_DOMAIN?: string }).TIDY_MAIL_DOMAIN;
  const fromPrefix = (env as { TIDY_MAIL_FROM_PREFIX?: string }).TIDY_MAIL_FROM_PREFIX ?? 'hello';
  if (org.mailSlug && mailDomain) {
    return {
      from: buildMailFromSlug(org.mailSlug, org.name, mailDomain, fromPrefix),
      source: 'path2_subdomain',
    };
  }
  if (org.emailFrom) {
    return { from: org.emailFrom, source: 'path1_manual' };
  }
  if ((env as { RESEND_FROM?: string }).RESEND_FROM) {
    return { from: (env as { RESEND_FROM?: string }).RESEND_FROM!, source: 'env_default' };
  }
  return null;
}
