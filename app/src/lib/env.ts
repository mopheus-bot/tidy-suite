/**
 * Environment bindings.
 * Single source of truth for what bindings + secrets the Worker expects.
 * Anything you add here must also be referenced in wrangler.toml or .dev.vars.
 */
export interface Env {
  /** D1 database binding. Required. */
  DB: D1Database;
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

  // ============================================================================
  // Future bindings (v0.1: not bound, kept here for the schema reference)
  // ============================================================================

  /** R2 bucket for binary assets: generated bid PDFs, future logos, photos. Bound in wrangler.toml as TIDY_ASSETS. */
  TIDY_ASSETS?: R2Bucket;
  // Resend API key for transactional email.
  // RESEND_API_KEY?: string;
  // Stripe secret key.
  // STRIPE_SECRET_KEY?: string;
  // Stripe webhook signing secret.
  // STRIPE_WEBHOOK_SECRET?: string;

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
}

export const REQUIRED_BINDINGS: Array<keyof Env> = ['DB', 'AUTH_SECRET'];
