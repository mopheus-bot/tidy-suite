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
}

export const REQUIRED_BINDINGS: Array<keyof Env> = ['DB', 'AUTH_SECRET'];
