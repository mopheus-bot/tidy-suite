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
import { magicLink, twoFactor } from 'better-auth/plugins';
import { and, desc, eq } from 'drizzle-orm';
import { getDb } from '../db/client';
import * as schema from '../db/schema';
import type { Env } from './env';
import { trySendEmail } from './email';
import { crewInvite, welcomeEmail, passwordReset, verifyEmail, mfaBackupCodesRegenerated } from './email-templates';
import { notifyWhiteGloveSignup } from './crm';

function generateId(): string {
  // Simple ULID-ish id. crypto.randomUUID() is fine for v0.1.
  return crypto.randomUUID().replace(/-/g, '');
}

export function createAuth(env: Env) {
  const db = getDb(env.DB);
  const googleEnabled = Boolean(env.GOOGLE_CLIENT_ID && env.GOOGLE_CLIENT_SECRET);
  // v2 M2+ H1d (2026-08-15) — GitHub + Microsoft Entra ID.
  // Per DB-HARDEN.md §1.3 (locked 2026-08-15): each provider is
  // enabled IFF both client id + secret are set. When a
  // provider's env vars are missing, the sign-in button for
  // that provider is hidden (see renderSignIn / renderSignUp).
  // The Microsoft provider uses tenantId='common' for now —
  // any Microsoft account (personal + work + school) can sign
  // in. When we know our specific Entra ID tenant, we can
  // narrow this to a single tenant for SSO.
  const githubEnabled = Boolean(env.GITHUB_CLIENT_ID && env.GITHUB_CLIENT_SECRET);
  const microsoftEnabled = Boolean(env.MICROSOFT_CLIENT_ID && env.MICROSOFT_CLIENT_SECRET);

  return betterAuth({
    appName: 'Tidy',
    secret: env.AUTH_SECRET,
    baseURL: env.BETTER_AUTH_URL || 'http://localhost:8787',
    // Trusted origins for auth endpoints. Add new ones here, not via env.
    // (Reading trustedOrigins from env at runtime is fragile in wrangler 4.x.)
    trustedOrigins: [
      'http://localhost:8787',
      'https://tidyhq.app',
      'https://tidy-tidy.surge.sh',
    ],
    // v2 M2+ H1b (2026-08-15) — email verification.
    // Per DB-HARDEN.md §1.3 + §1.5: every new sign-up gets a
    // branded verification email. The user clicks the link,
    // lands on /app/verify-email?token=... (our branded page
    // — not better-auth's default /api/auth/verify-email),
    // which calls auth.api.verifyEmail() and redirects to
    // /app. The 7d-toast / blocking-modal gate is in
    // `lib/auth-email-verify.ts` + the /app render path
    // (not in this config — better-auth's gate is server-side
    // and we want a softer client-side UX per Q1.2).
    //
    // `sendOnSignUp: true` — auto-send on every new user.
    // `autoSignInAfterVerification: true` — the verify page
    // signs the user in immediately, no second click.
    // `expiresIn: 86400` — 24h link TTL (matches the password
    // reset TTL — same audience, same urgency).
    emailVerification: {
      sendOnSignUp: true,
      autoSignInAfterVerification: true,
      expiresIn: 60 * 60 * 24,
      sendVerificationEmail: async ({ user, url, token }) => {
        try {
          // better-auth's default `url` is
          // `${baseURL}/api/auth/verify-email?token=...&callbackURL=...`.
          // We ignore that and build our own URL pointing at the
          // branded page. The token is what better-auth uses to
          // verify on /api/auth/verify-email, so we pass it
          // through unchanged.
          const baseUrl = env.BETTER_AUTH_URL || 'https://tidyhq.app';
          const verifyUrl = `${baseUrl}/app/verify-email?token=${encodeURIComponent(token)}`;
          const message = verifyEmail({
            firstName: user.name,
            verifyUrl,
            expiresInHours: 24,
          });
          await trySendEmail(env, {
            to: user.email,
            subject: message.subject,
            html: message.html,
            text: message.text,
            tags: [
              { name: 'type', value: 'email_verification' },
              { name: 'user', value: user.id },
            ],
          });
        } catch (err) {
          // Best-effort — the verification row is in the DB
          // (better-auth creates it before calling this), so
          // the user can request a fresh link from
          // /app/verify-email if this send fails.
          console.error('Failed to send verification email', user.id, err);
        }
      },
    },
    database: drizzleAdapter(db, {
      provider: 'sqlite',
      schema: {
        user: schema.user,
        session: schema.session,
        account: schema.account,
        verification: schema.verification,
        // v2 M2+ H1c (2026-08-15) — TOTP MFA. The twoFactor plugin
        // owns this table. Adding it to the drizzleAdapter schema
        // is what wires the plugin to our hand-written drizzle
        // table (see src/db/schema.ts `twoFactor`).
        twoFactor: schema.twoFactor,
      },
    }),
    emailAndPassword: {
      enabled: true,
      autoSignIn: true,
      minPasswordLength: 8,
      maxPasswordLength: 128,
      // PR E (§18) — password reset. better-auth generates a
      // 24-char token, stores it in the `verification` table
      // (identifier = "reset-password:<token>", value = user.id,
      // 1-hour TTL by default), and calls this callback with
      // { user, url, token }. We compose the branded email and
      // link to our own /app/reset-password page (not better-auth's
      // default /reset-password page — see DESIGN.md §18.6).
      //
      // Note: better-auth's default `url` is
      // `${baseURL}/reset-password/${token}?callbackURL=...`. We
      // ignore that and build our own URL pointing at the
      // branded page. The token is what better-auth uses to
      // verify the reset on /api/auth/reset-password, so we pass
      // it through unchanged.
      sendResetPassword: async ({ user, token }) => {
        try {
          const baseUrl = env.BETTER_AUTH_URL || 'https://tidyhq.app';
          const resetUrl = `${baseUrl}/app/reset-password?token=${encodeURIComponent(token)}`;
          const message = passwordReset({
            firstName: user.name,
            resetUrl,
            expiresInMinutes: 60,
          });
          await trySendEmail(env, {
            to: user.email,
            subject: message.subject,
            html: message.html,
            text: message.text,
            tags: [
              { name: 'type', value: 'password_reset' },
              { name: 'user', value: user.id },
            ],
          });
        } catch (err) {
          // Best-effort — the verification row is already in
          // the DB, so the user can request a fresh link if
          // this send fails. Don't break the forget-password
          // response with an exception.
          console.error('Failed to send password reset email', user.id, err);
        }
      },
    },
    // v2 M2+ H1d (2026-08-15) — GitHub + Microsoft Entra ID
    // social providers. Per §1.3, the `socialProviders` object
    // is built conditionally: only providers with both env
    // vars set are exposed. When a provider is missing, the
    // sign-in button for it is hidden (no broken CTA). The
    // order is intentional: Google first (most common in
    // TidySuite's audience), then GitHub (developer market),
    // then Microsoft (enterprise market).
    socialProviders: {
      ...(googleEnabled
        ? {
            google: {
              clientId: env.GOOGLE_CLIENT_ID!,
              clientSecret: env.GOOGLE_CLIENT_SECRET!,
            },
          }
        : {}),
      ...(githubEnabled
        ? {
            github: {
              clientId: env.GITHUB_CLIENT_ID!,
              clientSecret: env.GITHUB_CLIENT_SECRET!,
            },
          }
        : {}),
      ...(microsoftEnabled
        ? {
            microsoft: {
              clientId: env.MICROSOFT_CLIENT_ID!,
              clientSecret: env.MICROSOFT_CLIENT_SECRET!,
              // tenantId 'common' allows personal + work + school
              // Microsoft accounts. When we lock down to a
              // specific Entra ID tenant, change this to the
              // tenant's GUID (e.g. '12345678-1234-1234-1234-123456789012').
              tenantId: 'common',
            },
          }
        : {}),
    },
    // M3 (archive/V2-M3-SCHEDULING-TIMEKEEPING.md) — magic-link crew auth.
    //
    // The crew invite flow (POST /api/crew/invite) pre-creates the
    // user + member row, then calls `auth.api.signInMagicLink` to
    // trigger this callback. The callback looks up the user's most
    // recent crew membership and sends the crew-branded invite email
    // (TidySuite amber wordmark, Fraunces heading, "Your sign-in link
    // to {Org} on Tidy Crew" copy).
    //
    // v2 M2+ H1b (2026-08-15) — flipped `disableSignUp: false` per
    // DB-HARDEN.md §1.2.5: magic link sign-in is now allowed for
    // new users too (was existing-only). The `sendMagicLink`
    // callback below only sends when the user is already a crew
    // member of some org; for non-crew emails the function returns
    // without sending. The "if userRow.length === 0" branch is
    // the new-user check — without it, random emails could
    // land in /api/auth/sign-in/magic-link and get auto-created
    // via the magic-link plugin's own sign-up path.
    //
    // `expiresIn: 86400` = 24 hours, not the default 5 minutes.
    // Crew members check email on their phone, possibly in a parking
    // lot before a shift. 5 minutes is too tight.
    plugins: [
      magicLink({
        expiresIn: 60 * 60 * 24,
        disableSignUp: false,
        sendMagicLink: async ({ email, url }) => {
          try {
            const db = getDb(env.DB);
            const userRow = await db
              .select({ id: schema.user.id })
              .from(schema.user)
              .where(eq(schema.user.email, email))
              .limit(1);
            if (userRow.length === 0) {
              console.warn('magic-link: user not found, refusing to send', email);
              return;
            }
            // Most recent crew membership. A user can be crew in
            // org A and office in org B; the link signs them in, and
            // the active-org cookie resolves to whichever org they
            // were viewing. We pick the most recently created crew
            // row for the email body.
            const crewRow = await db
              .select({
                orgName: schema.organizations.name,
                inviterName: schema.user.name,
              })
              .from(schema.members)
              .innerJoin(
                schema.organizations,
                eq(schema.members.orgId, schema.organizations.id)
              )
              .leftJoin(schema.user, eq(schema.members.invitedBy, schema.user.id))
              .where(
                and(
                  eq(schema.members.userId, userRow[0]!.id),
                  eq(schema.members.type, 'crew')
                )
              )
              .orderBy(desc(schema.members.createdAt))
              .limit(1);
            if (crewRow.length === 0) {
              console.warn('magic-link: user has no crew membership, refusing to send', email);
              return;
            }
            const tpl = crewInvite({
              inviterName: crewRow[0]!.inviterName ?? 'Your team',
              orgName: crewRow[0]!.orgName,
              signInUrl: url,
              expiresInHours: 24,
            });
            await trySendEmail(env, {
              to: email,
              subject: tpl.subject,
              html: tpl.html,
              text: tpl.text,
              tags: [
                { name: 'type', value: 'crew_invite' },
                { name: 'user', value: userRow[0]!.id },
              ],
            });
          } catch (err) {
            // Best-effort — the verification row is in the DB; the
            // crew can request a fresh link from the office (or via
            // /app/crew/sign-in in Task 4) if this send fails.
            console.error('Failed to send crew magic link', email, err);
          }
        },
      }),
      // v2 M2+ H1c (2026-08-15) — TOTP MFA.
      //
      // Per DB-HARDEN.md §1.12 + Q1.1 (locked 2026-08-15): TOTP-based
      // MFA is OPTIONAL for Solo / Pro / Business tiers, REQUIRED
      // for the Corporate tier. The org-tier gate is enforced by
      // the `requireMfaComplete` middleware in `auth-middleware.ts`
      // (which reads `isMfaRequiredForOrg(orgTier)` from
      // `lib/auth-mfa.ts`); this plugin is tier-agnostic and just
      // provides the TOTP primitives.
      //
      // Config (locked 2026-08-15):
      //   - issuer 'TidySuite' — what shows in the user's
      //     authenticator app (Authy, 1Password, etc.).
      //   - totpOptions: 6-digit, 30s period (RFC 6238 default).
      //   - backupCodeOptions: 10 codes per enrollment, generated
      //     by better-auth's built-in helper. The codes are 8 chars
      //     of base32 (no case ambiguity at transcribe-time).
      //   - twoFactorCookieMaxAge 600: 10 min between sign-in and
      //     the TOTP verify. After that the session is invalidated
      //     and the user re-signs-in. Matches the Workday/Asana
      //     pattern.
      //   - accountLockout (5/15 min): 5 consecutive failed TOTP
      //     or backup-code attempts -> 15 min lock. Resets on the
      //     next successful verify. Matches the brute-force
      //     lockout shape from H1a (auth-rate-limit.ts).
      //   - skipVerificationOnEnable: false — the user MUST enter
      //     a valid code to confirm enroll. Without this, a user
      //     could click "Enable 2FA", see the QR code, and never
      //     set up their authenticator — the enrollment would
      //     succeed with a secret they don't own.
      //   - allowPasswordless: false — Tidy users always have a
      //     password (per H1a complexity rules). passkey-only
      //     users are not in scope.
      twoFactor({
        issuer: 'TidySuite',
        totpOptions: { digits: 6, period: 30 },
        backupCodeOptions: { length: 10 },
        twoFactorCookieMaxAge: 600,
        accountLockout: {
          enabled: true,
          maxFailedAttempts: 5,
          durationSeconds: 60 * 15,
        },
        skipVerificationOnEnable: false,
        allowPasswordless: false,
      }),
    ],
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
    //
    // v0.8 (week 7): every new org starts in a 14-day Business trial.
    // `tier = 'business'`, `trialEndsAt = now + 14 days`, `trialConvertedAt = null`.
    // The cron (src/cron.ts) demotes the org to `free` when the trial expires
    // unless the org has been converted (manually by TidySuite until Stripe lands).
    databaseHooks: {
      user: {
        create: {
          after: async (user) => {
            // Best-effort: don't fail signup if the org auto-create fails.
            try {
              const orgId = generateId();
              const memberId = generateId();
              const profileId = generateId();
              const eventId = generateId();
              const trialEventId = generateId();
              const profileEventId = generateId();
              const now = new Date();
              const trialEndsAt = new Date(now.getTime() + 14 * 24 * 60 * 60 * 1000);

              await db.insert(schema.organizations).values({
                id: orgId,
                name: `${user.name}'s Cleaning Co.`,
                createdBy: user.id,
                // v0.8: every new org starts in a 14-day Business trial.
                // The cron (src/cron.ts) demotes to 'free' on expiry unless
                // trialConvertedAt is set.
                tier: 'business',
                trialEndsAt,
                trialConvertedAt: null,
                settings: { autoCreated: true, source: 'signup' },
                createdAt: now,
                updatedAt: now,
              });

              await db.insert(schema.members).values({
                id: memberId,
                orgId,
                userId: user.id,
                role: 'owner',
                // v0.8 (week 10+): self-invite. The org creator is, by
                // definition, the person who invited themselves. Setting
                // invitedBy = user.id (rather than null) means the column
                // is non-null for every member, and the question
                // "who invited this user?" has a sensible answer for
                // every row. The team-invite flow also sets this to the
                // inviter's userId.
                invitedBy: user.id,
                invitedAt: now,
                acceptedAt: now,
                createdAt: now,
                updatedAt: now,
              });

              // v0.8 (auto-default-profile): every new org gets a
              // "Daytime commercial" price profile so the operator can
              // start bidding immediately. Without this, the first
              // profile they try to create collides with the empty state
              // and the bid calculator has nothing to work from.
              // Sensible defaults: $20/hr wage, 15% overhead, 12% profit,
              // 2¢/sqft consumables, generic day-time productivity map.
              await db.insert(schema.priceProfiles).values({
                id: profileId,
                orgId,
                name: 'Daytime commercial',
                isDefault: true,
                wagePerHourCents: 2000,
                overheadPct: 15,
                profitPct: 12,
                productivity: {
                  vacuum: 2500,
                  sanitize: 1200,
                  polish: 600,
                  'deep-clean': 1200,
                  mop: 3500,
                  general: 2000,
                },
                consumablesPerSqftCents: 2,
                createdAt: now,
                updatedAt: now,
              });

              // Record the signup usage event + trial_started trial event so
              // the health score and HubSpot sync pick up the new org
              // immediately. best-effort: a failure here doesn't break signup.
              try {
                await db.insert(schema.usageEvents).values({
                  id: eventId,
                  orgId,
                  userId: user.id,
                  type: 'signup',
                  metadata: { source: 'auth_signup' },
                  createdAt: now,
                });
              } catch (err) {
                console.error('Failed to record signup usage event', user.id, err);
              }
              try {
                await db.insert(schema.usageEvents).values({
                  id: profileEventId,
                  orgId,
                  userId: user.id,
                  type: 'profile_created',
                  metadata: { source: 'auto_default', name: 'Daytime commercial' },
                  createdAt: now,
                });
              } catch (err) {
                console.error('Failed to record profile_created event', user.id, err);
              }
              try {
                await db.insert(schema.trialEvents).values({
                  id: trialEventId,
                  orgId,
                  type: 'trial_started',
                  metadata: {
                    trialEndsAt: trialEndsAt.getTime(),
                    source: 'auth_signup',
                  },
                  createdAt: now,
                });
              } catch (err) {
                console.error('Failed to record trial_started event', user.id, err);
              }

              // PR A (§17.1): fire the day-0 welcome email. Best-effort,
              // fire-and-forget — a failure here doesn't break signup.
              // The email is intentionally NOT BCC'd to forwardingEmail:
              // the user just signed up, so they haven't had a chance to
              // set one yet (forwardingEmail is set on /app/profile). The
              // day-7/12/expired emails in the cron DO BCC, once the
              // operator has had a chance to opt in.
              try {
                const baseUrl = env.BETTER_AUTH_URL || 'https://tidyhq.app';
                const message = welcomeEmail({
                  firstName: user.name,
                  orgName: `${user.name}'s Cleaning Co.`,
                  trialEndsAt,
                  appUrl: `${baseUrl}/app`,
                });
                await trySendEmail(env, {
                  to: user.email,
                  subject: message.subject,
                  html: message.html,
                  text: message.text,
                  tags: [
                    { name: 'type', value: 'welcome' },
                    { name: 'org', value: orgId },
                  ],
                });
              } catch (err) {
                // trySendEmail already catches + logs internally; this
                // catch is a belt-and-suspenders for any non-email error
                // (e.g. a template bug).
                console.error('Failed to fire welcome email', user.id, err);
              }

              // PR K (§22.3): ping the TidySuite team inbox with the
              // day-0 white-glove context email. Every new signup is
              // Business trial (tier='business' above), so no tier
              // gate here — the helper itself checks tier for safety.
              // Best-effort, fire-and-forget; a Resend failure doesn't
              // break signup. The team dedupes by orgId (visible in
              // the subject line) if the same ping fires twice.
              try {
                await notifyWhiteGloveSignup(orgId, env);
              } catch (err) {
                console.error('Failed to fire white-glove ping', user.id, err);
              }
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
