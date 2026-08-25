/**
 * Environment bindings.
 * Single source of truth for what bindings + secrets the Worker expects.
 * Anything you add here must also be referenced in wrangler.toml or .dev.vars.
 */
import type { OrgRealtimeDO } from '../durable-objects/org-realtime';

export interface Env {
  /** D1 database binding. Required. */
  DB: D1Database;

  // ============================================================================
  // v2 M2+ H5.1 (2026-08-17) — Durable Object for realtime SSE fanout.
  // One DO per org, keyed `org-{orgId}` via idFromName. The DO holds
  // the SSE connections + broadcasts published events. See
  // DB-HARDEN.md §5.10 + `src/durable-objects/org-realtime.ts` for
  // the full design.
  // ============================================================================
  ORG_REALTIME: DurableObjectNamespace<OrgRealtimeDO>;
  /** Environment name for logs. */
  ENVIRONMENT?: 'development' | 'staging' | 'production';

  // ============================================================================
  // Auth (better-auth)
  // ============================================================================

  /** Secret for signing sessions. Required in production. */
  AUTH_SECRET: string;
  /** Public base URL. Used for OAuth callback URLs and cookie domains. */
  BETTER_AUTH_URL?: string;
  /** Google OAuth client id. Optional — Google signin is enabled if both are set. */
  GOOGLE_CLIENT_ID?: string;
  /** Google OAuth client secret. */
  GOOGLE_CLIENT_SECRET?: string;

  // v2 M2+ H1d (2026-08-15) — additional OAuth providers.
  // Per DB-HARDEN.md §1.3 (locked 2026-08-15, H1d scope): GitHub
  // and Microsoft Entra ID ship in H1d. Apple is deferred to
  // H1.1 per Q1.3 ($99/yr Apple Developer account + consumer-
  // market focus that's not relevant for B2B SaaS today).
  // Each provider is enabled IFF both client id + secret are set
  // (matching the existing GOOGLE_CLIENT_ID/GOOGLE_CLIENT_SECRET
  // pattern). Public client IDs (e.g. GITHUB_CLIENT_ID) are
  // safe in wrangler.toml [vars]; the secrets are set via
  // `wrangler secret put <NAME>`.

  /** GitHub OAuth App client id. */
  GITHUB_CLIENT_ID?: string;
  /** GitHub OAuth App client secret. */
  GITHUB_CLIENT_SECRET?: string;
  /** Microsoft Entra ID OAuth client id. */
  MICROSOFT_CLIENT_ID?: string;
  /** Microsoft Entra ID OAuth client secret. */
  MICROSOFT_CLIENT_SECRET?: string;

  // ============================================================================
  // v2 M2+ H6.1 (2026-08-17) — Static token for the internal anomaly
  // detector endpoint (/api/_internal/anomaly-detector/run). Set via
  // `wrangler secret put ANOMALY_DETECTOR_TOKEN`. The token is checked
  // via the X-Anomaly-Detector-Token header. When unset, the endpoint
  // returns 503. See routes/api-cron-anomaly-detector.ts for the
  // matching check + the live-verify (scripts/verify-h6-1-anomaly-detector.cjs)
  // for the expected wire.
  // ============================================================================
  ANOMALY_DETECTOR_TOKEN?: string;

  // ============================================================================
  // v2 M2+ H1a — Cloudflare Turnstile (DB-HARDEN.md §1.3, 2026-08-15)
  // ============================================================================

  /**
   * Cloudflare Turnstile site key (public, used by the widget JS).
   * Set via `wrangler secret put TURNSTILE_SITE_KEY`. When unset,
   * the Turnstile widget is hidden in the sign-in / sign-up / forgot
   * forms AND the server-side siteverify check is a no-op (the
   * auth endpoints skip the captcha). This lets the dev environment
   * run without a Turnstile account.
   *
   * Public var (site keys are not sensitive) — could also live in
   * wrangler.toml [vars]. Kept as a secret-by-default for the
   * "no widget until you opt in" UX.
   */
  TURNSTILE_SITE_KEY?: string;
  /**
   * Cloudflare Turnstile secret key (server-side siteverify).
   * Set via `wrangler secret put TURNSTILE_SECRET_KEY`. When unset
   * alongside TURNSTILE_SITE_KEY, the captcha is fully bypassed.
   * When set, every sign-in / sign-up / forget-password POST must
   * include a valid `cf-turnstile-response` token.
   */
  TURNSTILE_SECRET_KEY?: string;

  // ============================================================================
  // Future bindings (v0.1: not bound, kept here for the schema reference)
  // ============================================================================

  /** R2 bucket for binary assets: generated bid PDFs, future logos, photos. Bound in wrangler.toml as TIDY_ASSETS. */
  TIDY_ASSETS?: R2Bucket;

  /**
   * v2 M3.5 Task #6 (2026-08-20) — dedicated R2 bucket for
   * job_photos. Separate from TIDY_ASSETS so the 7-year photo
   * lifecycle policy can be set independently (per M3.5-FIELD-OPS
   * §1.4 "Retention: 7 years"). Bound in wrangler.toml as
   * TIDY_JOB_PHOTOS.
   */
  TIDY_JOB_PHOTOS?: R2Bucket;

  /**
   * v2 M4 iOS Scanner Session 1 (2026-08-23) — dedicated R2
   * bucket for building scans. Holds .usdz RoomPlan files +
   * the reference photos the crew snaps during a scan. Separate
   * from TIDY_JOB_PHOTOS because (a) .usdz files are 5-50MB
   * each (multi-room scans) vs 1-3MB job photos, (b) scans are
   * read by the office + customer (3D model in proposals) while
   * job photos are office + crew only. Same 7-year lifecycle
   * policy as job photos. Bound in wrangler.toml as TIDY_SCANS.
   */
  TIDY_SCANS?: R2Bucket;

  /**
   * Cloudflare Email Service binding (PR Cloudflare Email, 2026-08-12).
   * The Worker calls `env.EMAIL.send({...})` to send transactional
   * email from a verified domain (currently tidyhq.app + tidyhq.app).
   * See wrangler.toml [[send_email]] block.
   */
  EMAIL?: SendEmail;
  /**
   * Cloudflare Workers Assets binding for the marketing site (public/).
   * Bound in wrangler.toml [assets] as ASSETS. Fetch the URL of the
   * asset you want; the runtime returns the file or a 404.
   */
  ASSETS: Fetcher;
  // Resend API key for transactional email.
  // RESEND_API_KEY?: string;
  // Stripe secret key.
  // STRIPE_SECRET_KEY?: string;
  // Stripe webhook signing secret.
  // STRIPE_WEBHOOK_SECRET?: string;

  // ============================================================================
  // LLM (Level 3 / LLM-SHIFT-PLAN.md)
  // ============================================================================

  /**
   * MiniMax API key for the "Draft with AI" button on the bid form.
   * The mmx CLI uses the same key (see `mmx config show` for the
   * local dev value). Set via `wrangler secret put MMX_API_KEY`.
   *
   * When unset, the "Draft with AI" endpoint returns 503 and the
   * UI hides the button. Tidy continues to work as a calculator
   * + template product without LLM.
   */
  MMX_API_KEY?: string;

  // ============================================================================
  // Growth infra (v0.8 — week 7)
  // ============================================================================

  /** HubSpot Personal Access Key (legacy `hapikey` format). Set via `wrangler secret put HUBSPOT_API_KEY`. */
  HUBSPOT_API_KEY?: string;
  /** HubSpot portal ID. Public; safe in wrangler.toml as a var. */
  HUBSPOT_PORTAL_ID?: string;
  /** Apollo.io API key. Set via `wrangler secret put APOLLO_API_KEY`. Use the `X-Api-Key` header (not URL params — deprecated). */
  APOLLO_API_KEY?: string;
  /** Resend API key. Set via `wrangler secret put RESEND_API_KEY`. */
  RESEND_API_KEY?: string;
  /** "From" address for Resend transactional email. e.g. `"Tidy <[email protected]>"`. */
  RESEND_FROM?: string;
  /**
   * Path 2 of the multi-tenant email architecture (DESIGN.md §10a.6).
   * The apex domain Tidy owns for wildcard-subdomain FROM addresses.
   * When set, operators can pick a slug in /app/org-settings and
   * Tidy auto-derives `{Org Name} <hello@{slug}.{TIDY_MAIL_DOMAIN}>`.
   * When unset, the Path 2 option is hidden in the UI.
   *
   * Infrastructure required (one-time, manual setup):
   *   1. Buy the apex domain (e.g. `tidy.app`)
   *   2. Add it to Resend as a domain with wildcard DKIM
   *   3. Verify the domain in Resend (add the returned DNS records)
   *   4. Set this env var
   */
  TIDY_MAIL_DOMAIN?: string;
  /**
   * Optional: override the local part of the Path 2 FROM address.
   * Default is `hello` → `{slug}.tidy.app` sends from `hello@{slug}.tidy.app`.
   * Set to `team` or `contact` etc. for a different address.
   */
  TIDY_MAIL_FROM_PREFIX?: string;

  // ============================================================================
  // Path 3 — per-tenant Cloudflare (DESIGN.md §10a.5)
  // ============================================================================

  /**
   * 32-byte AES-GCM key (base64-encoded) for encrypting per-tenant
   * secrets at rest — currently the CF API token in
   * `organizations.cf_api_token_encrypted`. Generate locally with
   *   `openssl rand -base64 32`
   * and set via `wrangler secret put TIDY_TENANT_SECRET_ENCRYPTION_KEY`
   * in prod. The same key is used for every tenant; losing it means
   * losing access to every encrypted token (operators would have to
   * reconnect Path 3). When unset, Path 3's connect endpoint refuses
   * to accept new tokens and the UI shows "Path 3 disabled."
   *
   * In local dev, a static dev key lives in .dev.vars (NOT .dev.vars.example).
   */
  TIDY_TENANT_SECRET_ENCRYPTION_KEY?: string;

  // ============================================================================
  // Stripe (v0.8 — week 9)
  // ============================================================================

  /**
   * Stripe secret key (sk_test_... or sk_live_...). Set via
   * `wrangler secret put STRIPE_SECRET_KEY`.
   */
  STRIPE_SECRET_KEY?: string;
  /**
   * Stripe webhook signing secret (whsec_...). Set via
   * `wrangler secret put STRIPE_WEBHOOK_SECRET`. The webhook handler
   * refuses events whose signature header doesn't validate against this.
   */
  STRIPE_WEBHOOK_SECRET?: string;
  /**
   * Public base URL for Stripe Checkout success/cancel redirects. e.g.
   * "https://tidyhq.app". Defaults to BETTER_AUTH_URL if unset.
   */
  STRIPE_PUBLIC_URL?: string;
  /**
   * Stripe Price ID for the Solo subscription tier ($24/mo). v0.9.1 PR C.
   * Public var (not secret) — Stripe price IDs are not sensitive. Set
   * in wrangler.toml [vars]. When unset, /api/billing/checkout for
   * tier='solo' returns 503.
   */
  STRIPE_PRICE_SOLO?: string;
  /**
   * Stripe Price ID for the Pro subscription tier ($59/mo). v0.9.1 PR C.
   */
  STRIPE_PRICE_PRO?: string;
  /**
   * Stripe Price ID for the Business subscription tier ($99/mo). v0.9.1 PR C.
   */
  STRIPE_PRICE_BUSINESS?: string;
  /**
   * Stripe Price ID for the Corporate subscription tier ($229/mo).
   * Pricing-V2 plan, deployed 2026-08-10. Operator creates the price
   * in the Stripe dashboard, then `wrangler secret put STRIPE_PRICE_CORPORATE`.
   * When unset, /api/billing/checkout for tier='corporate' returns 503
   * with `price_not_configured`.
   */
  STRIPE_PRICE_CORPORATE?: string;
  /**
   * v4.1 PR-B (PRICING-V4.md §11.4, 2026-08-21) — Stripe metered
   * Price ID for the $1.99/seat overage (the universal per-seat
   * rate across Pro/Business/Corporate). Created in the Stripe
   * dashboard as a "metered" Price with `recurring.usage_type=metered`
   * and `recurring.metered_aggregation=sum`. The price ID is wired
   * into a subscription item on the org's Stripe subscription on
   * `customer.subscription.created`. Public var (not secret) —
   * Stripe price IDs are not sensitive. Set in wrangler.toml [vars].
   * When unset, the v4 per-seat overage path returns 503
   * `seat_overage_price_not_configured`.
   */
  STRIPE_PRICE_PER_SEAT?: string;
  /**
   * v4.1 PR-B — the canonical price of the per-seat metered item in
   * cents (so the UI can render "$X.YZ/seat" without trusting the
   * Stripe dashboard). Defaults to 199 (= $1.99) per PRICING-V4.md
   * §2.3. Used by `getUpcomingInvoice` + the /app/billing page to
   * render the projected overage line.
   */
  STRIPE_PER_SEAT_PRICE_CENTS?: string;

  // ============================================================================
  // M3.5 geocode-backfill cron (2026-08-20) — see M3.5-FIELD-OPS.md
  // §1.6 / §3.3 / §6 Task #2. The cron's source of truth for the
  // provider chain configuration. Provider order is configurable via
  // GEOCODE_PROVIDER_PRIMARY + GEOCODE_PROVIDER_FALLBACK ('mapbox'
  // | 'nominatim'). The default chain is Mapbox → Nominatim.
  // ============================================================================

  /**
   * Mapbox Geocoding API token. Primary provider — better US address
   * coverage than Nominatim. Free tier is 100k req/month (way over
   * Tidy's 212 buildings × once-a-month cadence).
   *
   * Set via `wrangler secret put MAPBOX_TOKEN` per docs/CLOUDFLARE.md.
   * When unset, the cron's provider chain skips Mapbox entirely and
   * uses Nominatim as the only provider (still safe — the chain
   * gracefully degrades to one provider when the other is missing).
   */
  MAPBOX_TOKEN?: string;
  /**
   * Geocode provider chain order. The cron tries the PRIMARY
   * provider first (Mapbox if MAPBOX_TOKEN is set, else Nominatim),
   * then falls through to the FALLBACK if the primary fails. Both
   * values must be 'mapbox' or 'nominatim'. Defaults are
   * GEOCODE_PROVIDER_PRIMARY='mapbox' and
   * GEOCODE_PROVIDER_FALLBACK='nominatim'.
   */
  GEOCODE_PROVIDER_PRIMARY?: string;
  GEOCODE_PROVIDER_FALLBACK?: string;
  /**
   * Nominatim (OpenStreetMap) base URL. Default
   * 'https://nominatim.openstreetmap.org'. Override for self-hosted
   * Nominatim or for the test mock server.
   */
  GEOCODE_NOMINATIM_BASE_URL?: string;
  /**
   * Nominatim TOS-required contact identifier (used as the
   * User-Agent string). Default 'operator@example.com'. Nominatim actively
   * blocks requests with default UAs.
   */
  GEOCODE_NOMINATIM_CONTACT_EMAIL?: string;

  // ============================================================================
  // DocuSeal (PR DocuSeal, 2026-08-12)
  // ============================================================================

  /**
   * DocuSeal X-Auth-Token. The TidySuite team account; the key lives
   * in docs/tokens.txt. When unset, the "Send for signature" button
   * on bid detail is hidden (the page renders an "Outbound signature
   * not configured" notice instead).
   */
  DOCUSEAL_API_KEY?: string;
  /**
   * DocuSeal template ID to use for bid signatures. The template
   * defines the PDF (a default bid proposal) + the single signer
   * field layout. Operator uploads the template once in the
   * DocuSeal dashboard, then pastes the ID here.
   */
  DOCUSEAL_TEMPLATE_ID?: string;
  /**
   * DocuSeal API base URL. Default https://api.docuseal.com (the
   * hosted cloud). Set to the self-hosted URL when running an
   * on-prem DocuSeal.
   */
  DOCUSEAL_BASE_URL?: string;
  /**
   * Webhook signing secret. DocuSeal sends X-DocuSeal-Signature
   * (HMAC-SHA256 of the body keyed by this secret) on every event.
   * Unset = dev mode, the signature check is bypassed.
   */
  DOCUSEAL_WEBHOOK_SECRET?: string;

  // ============================================================================
  // Marketing intake (v0.8 — week 8)
  // ============================================================================

  /**
   * Shared secret the marketing site posts with to /api/intake/prospect.
   * The endpoint refuses the request if the token is missing or wrong, so a
   * leaked marketing site form URL alone can't dump prospects into the DB.
   * Set via `wrangler secret put INTAKE_TOKEN` (any random 32+ char string).
   */
  INTAKE_TOKEN?: string;
  /**
   * The org ID that public marketing-site intake lands in. In v1 this is
   * the TidySuite org (the studio's own org, where sales leads go). Set via
   * `wrangler secret put INTAKE_ORG_ID` or as a public var in wrangler.toml.
   */
  INTAKE_ORG_ID?: string;

  // ============================================================================
  // Admin operations (v0.9.1)
  // ============================================================================

  /**
   * Shared secret for admin operations that need to run outside a user
   * session — currently `POST /admin/cron/trigger` to force-run the
   * daily cron tick (rollups, trial emails, late-invoice reminders).
   * The caller passes it as the `X-Admin-Token` header. The endpoint
   * refuses with 401 if the token is missing or doesn't match.
   *
   * Set via `wrangler secret put CRON_TRIGGER_SECRET` (any random
   * 32+ char string). When unset, the endpoint refuses ALL requests —
   * a safe default that means "we haven't configured admin access
   * yet, so nobody can run cron jobs by hand."
   *
   * Why a token, not better-auth: the cron might need to run while
   * the TidySuite team is offline (e.g. a Resend outage recovery at
   * 2am). Tokens are rotatable without code changes; sessions are
   * tied to a specific user. v1 admin ops are token-based.
   */
  CRON_TRIGGER_SECRET?: string;

  // ============================================================================
  // v2 M2+ H1.1 — Cloudflare Access (SAML SSO SP proxy)
  // ============================================================================

  /**
   * Cloudflare Account ID. The CF Access API endpoints are scoped to
   * the account. The wrangler.toml [vars] section has this as a public
   * var (account IDs are not sensitive).
   */
  CF_ACCOUNT_ID?: string;
  /**
   * Cloudflare API token with `Access:Edit` (or broader) scope. Used
   * by the H1.1 SAML flow to create / update / delete CF Access
   * applications per org. Set via `wrangler secret put CF_API_TOKEN`.
   *
   * The same token is the cfut_* token used for zone-level ops
   * (see /Users/mo/Documents/clients/dev/tokens/cloudflare-tokens.md)
   * — that token has Account:Email Routing + zone scopes, which
   * include Access:Edit for self-hosted SAML apps.
   *
   * When unset, the H1.1 SAML endpoints return 503 ("SAML not
   * configured") and the UI shows "SAML SSO requires Cloudflare
   * Access — contact support to enable."
   */
  CF_API_TOKEN?: string;
  /**
   * The Tidy domain that CF Access should protect. The CF Access app's
   * "domain" field (the URL the user lands on after the IdP redirect).
   * Defaults to BETTER_AUTH_URL's hostname. Configurable so we can
   * point a dev CF Access app at a preview domain.
   */
  CF_ACCESS_DOMAIN?: string;
}

export const REQUIRED_BINDINGS: Array<keyof Env> = ['DB', 'AUTH_SECRET'];
