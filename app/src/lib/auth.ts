/**
 * Tidy auth config — better-auth.
 *
 * Stack: better-auth 1.x on Cloudflare Workers, backed by D1 via Drizzle.
 * Providers: email + password (primary), Google OAuth (optional, enabled
 * if GOOGLE_CLIENT_ID and GOOGLE_CLIENT_SECRET env vars are set).
 *
 * Lifecycle: on user signup, we auto-create a default Organization and a
 * `members` row linking the user as `owner`. This is Tidy's "every user
 * gets their own org" model — they can invite teammates later.
 *
 * v0.1: no org plugin (Tidy has its own org model). No magic links, no
 * email verification, no 2FA. Those land in v0.2 / week 3+.
 */
import { betterAuth } from 'better-auth';
import { drizzleAdapter } from 'better-auth/adapters/drizzle';
import { getDb } from '../db/client';
import * as schema from '../db/schema';
import type { Env } from './env';

function generateId(): string {
  // Simple ULID-ish id. crypto.randomUUID() is fine for v0.1.
  return crypto.randomUUID().replace(/-/g, '');
}

export function createAuth(env: Env) {
  const db = getDb(env.DB);
  const googleEnabled = Boolean(env.GOOGLE_CLIENT_ID && env.GOOGLE_CLIENT_SECRET);

  return betterAuth({
    appName: 'Tidy',
    secret: env.AUTH_SECRET,
    baseURL: env.BETTER_AUTH_URL || 'http://localhost:8787',
    // Trusted origins for auth endpoints. Add new ones here, not via env.
    // (Reading trustedOrigins from env at runtime is fragile in wrangler 4.x.)
    trustedOrigins: [
      'http://localhost:8787',
      'https://tidy.tidyhq.app',
      'https://tidy-tidy.surge.sh',
    ],
    database: drizzleAdapter(db, {
      provider: 'sqlite',
      schema: {
        user: schema.user,
        session: schema.session,
        account: schema.account,
        verification: schema.verification,
      },
    }),
    emailAndPassword: {
      enabled: true,
      autoSignIn: true,
      minPasswordLength: 8,
      maxPasswordLength: 128,
    },
    ...(googleEnabled
      ? {
          socialProviders: {
            google: {
              clientId: env.GOOGLE_CLIENT_ID!,
              clientSecret: env.GOOGLE_CLIENT_SECRET!,
            },
          },
        }
      : {}),
    advanced: {
      cookiePrefix: 'tidy',
      useSecureCookies: env.ENVIRONMENT === 'production',
    },
    session: {
      expiresIn: 60 * 60 * 24 * 30, // 30 days
      updateAge: 60 * 60 * 24, // refresh once per day
      cookieCache: {
        enabled: true,
        maxAge: 60 * 5, // 5 min cache
      },
    },
    // After a new user is created, auto-spin up an Organization and add the
    // user as the owner. This is the "every user gets their own org" model.
    databaseHooks: {
      user: {
        create: {
          after: async (user) => {
            // Best-effort: don't fail signup if the org auto-create fails.
            try {
              const orgId = generateId();
              const memberId = generateId();
              const now = new Date();

              await db.insert(schema.organizations).values({
                id: orgId,
                name: `${user.name}'s Cleaning Co.`,
                createdBy: user.id,
                settings: { autoCreated: true, source: 'signup' },
                createdAt: now,
                updatedAt: now,
              });

              await db.insert(schema.members).values({
                id: memberId,
                orgId,
                userId: user.id,
                role: 'owner',
                acceptedAt: now,
                createdAt: now,
                updatedAt: now,
              });
            } catch (err) {
              // Log but don't throw. The user is created; they can be retro-org'd manually.
              console.error('Failed to auto-create org for new user', user.id, err);
            }
          },
        },
      },
    },
  });
}

export type Auth = ReturnType<typeof createAuth>;
