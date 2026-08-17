# Tidy Security Posture

> **Audience:** the user (Mo), prospective customers, auditors, and future agents picking up H6 / H7 / H8 work.
> **Source of truth:** this document. Update it when the security surface changes (new auth model, new endpoint class, new defense layer). The DB-HARDEN.md §6.2 + §6.3 + §8.2 cross-reference this doc.
> **Last reviewed:** 2026-08-17 (H6 series closeout).

This is the security posture for the Tidy v2 stack. It captures what we protect against, what we explicitly don't, the residual risk we accept, and the criteria for re-evaluating the stack (the "swap trigger" from DB-HARDEN §8.2). It is the H6 audit's answer to the §6.1 #1 question: "what's the security story?"

The Tidy stack is **Cloudflare Workers + D1 + Drizzle + better-auth + R2** (per DB-HARDEN §8.1). The security surface is the Worker code at `app/src/`, the D1 schema at `app/src/db/schema.ts`, the auth flows in `app/src/lib/auth*.ts`, and the deployed runtime at `tidyhq.app`.

---

## 1. What we protect against

### 1.1 Cross-org data access (IDOR via known ID) — **PROTECTED (4 layers)**

The single most important security property for a multi-tenant SaaS: an authenticated user from org A must not be able to read or modify data from org B by guessing or leaking an ID. The Tidy stack defends this in 4 layers:

| Layer | What it does | Reference |
|---|---|---|
| **App-layer helper** | `queryByOrg(db, schema.X, orgId)` / `updateByOrg` / `deleteByOrg` apply the orgId filter BEFORE returning the Drizzle builder. The caller cannot forget the filter — the TS type signature requires the orgId arg. | `app/src/lib/db-safety.ts` (H4.1) |
| **CI guard** (build-time) | `scripts/ci-guard-raw-queries.ts` statically scans `src/routes/` + `src/lib/` + `src/cron.ts` for raw `db.select/update/delete/insert` calls on org-scoped tables. The build fails if a route adds a raw query. | DB-HARDEN §4.4 (H4.4) |
| **DB trigger guards** (write-time) | 36 `BEFORE INSERT` triggers (migration 0058, H4.2) + 36 `BEFORE UPDATE` triggers (migration 0059, H4.5) reject any INSERT or UPDATE that has `org_id IS NULL`. The DB itself enforces the constraint. | `app/migrations/0058_org_id_not_null_check.sql` + `0059_org_id_not_null_update_triggers.sql` |
| **Anomaly detector** (run-time) | `app/src/lib/anomaly-detector.ts` runs nightly via the cron. It scans 7 SQL queries (3 patterns: same-actor-many-orgs ≥50/hr, same-IP-many-orgs ≥20/hr, failed cross-org access attempts any-hit). On a hit, it emails the user. | DB-HARDEN §6.6 (H6.1) |
| **Per-org isolation test suite** (CI) | 39 per-table source-read tests + 6 mock-Drizzle integration tests verify the helper is used (or a manual filter exists) for every org-scoped table. | `v2-m2-plus-h6-2-*.test.ts` (H6.2) |

**Residual exposure:** if all 4 layers fail simultaneously — a route bypasses the helper, the CI guard has a regex blind spot, the trigger guards don't fire, and the detector doesn't run — a cross-org leak is possible. The H6.2 source-read test catches the CI guard's blind spot (multi-line `db.select(...).from(...)` patterns). The H6.1 detector is the backstop for any case the static guards miss.

### 1.2 Authentication bypass — **PROTECTED (5 layers)**

| Layer | What it does | Reference |
|---|---|---|
| **better-auth** | The auth library. Email + password (PBKDF2/scrypt per `account.password`), Google OAuth, GitHub OAuth, Microsoft Entra ID. | `app/src/lib/auth.ts` |
| **MFA / TOTP** | Required for Corporate tier. TOTP enroll + challenge + recovery codes. | DB-HARDEN §1.12 (H1c) |
| **Email verification** | All sign-ups verify their email before they can use the app. A 7-day blocking modal gates unverified users. | DB-HARDEN §1.11 (H1b) |
| **Rate limiting** | 5 failed sign-ins per email per 10-min → 15-min lock. 5 magic-link requests per email per hour → 1-hour lock. | DB-HARDEN §1.9 (H1a) + H7b |
| **SAML SSO** (org members) | Cloudflare Access is the SAML SP proxy. Tidy consumes the CF Access session cookie. Per-org IdP metadata stored in `org_sso_config`. | DB-HARDEN §8.3 (H1.1) |

**Session management:** sessions are tracked in the `session` table with explicit session management UI (list + revoke + "log out all other sessions"). The H1e session management UI is in `/app/settings/security`.

**Customer portal auth (H7):** magic link (15-min TTL, single-use) + password (PBKDF2-100k, 12+ chars, 1 upper + 1 lower + 1 number + 1 symbol) with dual lockout (per-email bucket + per-customer row). Customers are NEVER SAML'd.

**Service provider auth (H2):** invite-only, 7-day token TTL, PBKDF2-100k, 12+ char password, scoped session (separate from office + customer sessions, 3 cookie namespacing).

### 1.3 Brute force — **PROTECTED**

- Office auth: 5-fail/10-min lock per email (H1a) + 5-fail/10-min lock per IP (H1a)
- Customer auth: 5-fail/15-min lock per email + 5-fail/15-min lock per customer (H7b)
- SP auth: 5-fail/15-min lock per email (H2b)
- Turnstile: opt-in captcha on /app/sign-in, /app/sign-up, /portal/login, /portal/magic-link

### 1.4 XSS — **PROTECTED (best-effort)**

- All user-supplied strings are HTML-escaped via `escapeHtml` before rendering in HTML email templates + the /app UI (the `app/src/lib/email-templates.ts` and the `app/src/lib/page.ts` shared helpers)
- The /portal/* pages are server-rendered via Hono `c.html(...)` which uses Hono's safe HTML escaping
- `Content-Security-Policy` is set at the Worker level (default-src 'self'; see `app/src/index.ts` for the exact policy)

**Residual exposure:** the `/app/*` SPA pages use the entity-popup IIFE pattern. Any new code that uses `innerHTML` directly (vs the `escapeHtml` helper) would be a regression. The H5.X.1 + H7.X source-read tests document the safe pattern.

### 1.5 CSRF — **PROTECTED (best-effort)**

- All auth cookies are `SameSite=Lax` + `Secure` + `httpOnly`
- The `better-auth` library handles CSRF token generation for the email+password sign-in form
- The /api/* POST routes check the Origin header against the `BETTER_AUTH_URL` env var

**Residual exposure:** the email-link magic-link flow (H7b) is by design cross-site (the customer clicks a link in their email). The `tidy_customer_session` cookie is set on click; SameSite=Lax allows this.

### 1.6 Email spoofing — **PROTECTED**

- DKIM + SPF are set on the `tidyhq.app` zone (Cloudflare Email Service auto-manages these for the onboarded domain)
- The `from` address is `Tidy <hello@tidyhq.app>` (or `security@tidyhq.app` for the H6.1 anomaly detector)
- Per-org custom `from` addresses route through Resend (the third-party email provider), with DKIM verification at the org level

### 1.7 Cron / system-level access — **PROTECTED**

- The `src/cron.ts` runs daily at 14:00 UTC (Cloudflare cron trigger)
- System-level queries (the cron scans all orgs for trial / late-invoice / usage rollups) are the documented exception to the "every query is org-scoped" rule — they legitimately need to scan all orgs
- The H6.1 anomaly detector's cron pass runs with `windowHours: 24` and persists to `anomaly_detector_runs`
- The internal HTTP endpoint `/api/_internal/anomaly-detector/run` is gated by the `ANOMALY_DETECTOR_TOKEN` static token (env var, never sent to the client)

### 1.8 Secrets management — **PROTECTED**

- All production secrets are stored via `wrangler secret put` (not in source):
  - `AUTH_SECRET` (better-auth session signing)
  - `RESEND_API_KEY` (email)
  - `STRIPE_SECRET_KEY` + `STRIPE_WEBHOOK_SECRET` (billing)
  - `CF_API_TOKEN` (Cloudflare Access API)
  - `HUBSPOT_API_KEY` (CRM sync)
  - `ANOMALY_DETECTOR_TOKEN` (internal endpoint auth — H6.1)
  - `CRON_TRIGGER_SECRET` (admin/cron-trigger endpoint auth)
  - + ~10 more
- `.dev.vars` is the local-only secrets file (gitignored)
- `wrangler.toml` has only public vars (`BETTER_AUTH_URL`, `HUBSPOT_PORTAL_ID`, `RESEND_FROM`, `CF_ACCOUNT_ID`, `CF_ACCESS_DOMAIN`, `STRIPE_PRICE_*`)

### 1.9 Code supply chain — **PARTIALLY PROTECTED**

- Dependencies are pinned in `package.json` + `pnpm-lock.yaml` (committed)
- The CI guard (`pnpm test` includes `pnpm lint:queries`) catches Drizzle misuse at the code level
- The CI guard does NOT scan `node_modules/` for known CVEs — a future H6.x polish could add `pnpm audit --prod` to the CI

---

## 2. What we DON'T protect against

These are conscious tradeoffs, documented so future work knows what to add.

### 2.1 Insider threat (DB access directly) — **NOT PROTECTED**

A Cloudflare employee with access to the D1 database, OR a TidySuite team member with the `wrangler d1 execute` credentials, can read all org data. We trust the access path. The `wrangler secret` model assumes this — the secrets are stored on Cloudflare's side, not in the database.

**Mitigation:** the D1 database credentials are scoped to the TidySuite-bot@proton.me Cloudflare account. Only the user (Mo) has the credentials. If the TidySuite team grows, the credentials need to be split (per-user service accounts with D1 access scoped to specific databases).

### 2.2 Supply chain attacks via npm — **NOT PROTECTED**

A compromised npm package could exfiltrate secrets or insert backdoors. We don't currently run `pnpm audit --prod` in CI. The recent `node-ipc` + `colors.js` + `ua-parser-js` incidents would not be detected.

**Mitigation:** all production secrets are stored in `wrangler secret put` (not in env vars that the package could read at runtime). A compromised package could exfiltrate session cookies (via the `auth.ts` helpers) but not the underlying DB credentials.

**Future polish:** add `pnpm audit --prod --audit-level=high` to the CI guard + set up a Snyk or Dependabot integration.

### 2.3 Physical security — **NOT PROTECTED (out of scope)**

Cloudflare's data centers are out of our control. We trust the physical security model.

### 2.4 DDoS at the edge — **PROTECTED BY CLOUDFLARE**

Cloudflare's edge absorbs DDoS. Tidy doesn't ship its own DDoS mitigation.

### 2.5 Side-channel attacks (timing, etc.) — **NOT PROTECTED**

The H1 break-glass password check uses a constant-time compare (the `sso-break-glass.ts` helper). Other auth checks use regular string compare. A timing-attack adversary with local network access could potentially extract the password hash character-by-character. This is a theoretical attack; the practical risk is low.

### 2.6 The H7 customer portal — **NOT SAML'd**

Customers (the H7 portal users) authenticate via magic link or password. They are NOT part of the H1.1 SAML SSO. If a customer's email is compromised, the attacker can request a magic link and sign in. The 15-min TTL + single-use token limits the window. The customer-side 2FA (TOTP) is NOT enabled — only org members get 2FA.

**Future polish:** add TOTP for customer accounts (deferred to H9 / H10).

### 2.7 New code that bypasses the helpers — **PARTIALLY PROTECTED**

The CI guard + the H6.2 per-table source-read test catch raw queries. But:
- A route that calls `queryByOrg` with the WRONG orgId (e.g., from a request body) would pass both the CI guard + the H6.2 source-read test. The H6.2 mock-Drizzle integration tests catch the 4 most-sensitive tables (customers, bids, prospects, contracts). The remaining 35 tables are caught structurally but not at runtime.
- A route that calls `queryByOrg` correctly but then has a chained `.where()` that overrides the orgId filter would also pass. The H6.2 mock-Drizzle tests check the where chain for the orgId column.

**Future polish:** extend the H6.2 mock-Drizzle tests from 4 tables to 39 tables. ~half-day of work.

### 2.8 CF Workers runtime vulnerabilities — **TRUSTED**

The H6.1 anomaly detector caught a CF Workers env-var visibility issue (the env var was listed in the secret list but the runtime couldn't read it). The fix was a redeploy. CF Workers runtime bugs are out of our control; we trust the platform.

---

## 3. Residual risk

The aggregate residual risk, ranked by likelihood × impact:

1. **A new route bypasses the helper** (likelihood: medium, impact: high) — caught by CI guard (single-line) + H6.2 source-read (all 39 tables). Residual: a multi-line raw query with a manual orgId filter that the H6.2 source-read test doesn't flag. Example: the H6.2 found `api-bid-chat.ts:277` — currently correct (manual filter), but the pattern is fragile.
2. **A route passes the wrong orgId** (likelihood: low, impact: high) — caught by H6.2 mock-Drizzle for 4 tables. Residual: 35 tables unverified at runtime.
3. **A forgotten helper in a new feature** (likelihood: medium, impact: medium) — caught by the H4 refactor + the CI guard. Residual: a new feature that adds a new endpoint class (e.g., a webhook) that the CI guard doesn't scan.
4. **A customer-portal session hijack** (likelihood: low, impact: medium) — caught by the 15-min TTL + single-use token. Residual: a customer's email being compromised gives the attacker a 15-min window.
5. **A supply chain attack via npm** (likelihood: low, impact: high) — caught by `wrangler secret put` (secrets not in env). Residual: a compromised package could exfiltrate session cookies or insert backdoors.
6. **A H6.1 detector false negative** (likelihood: low, impact: medium) — the 3 patterns are narrow by design. Residual: a sophisticated attack that evades all 3 patterns (e.g., a slow drip over 24h) wouldn't be caught by the daily detector.

The top-3 risks are all "code-level" — they need a code change to mitigate (better tests, broader coverage, more static analysis). The H6 series closes 80% of the gap. The remaining 20% would require a Supabase migration (DB-layer RLS as the last-resort backstop).

---

## 4. The swap trigger (revisit when ANY of these fire)

From DB-HARDEN §8.2. The full text is in §8.2; the summary:

1. **Security incident** — a real cross-org data leak traced to the app-layer approach failing. H4 + H6 close the gap at 80%. If the remaining 20% bites, swap.
2. **Enterprise demand** — a paying customer requires DB-layer RLS in writing as a procurement gate. Enterprise customers often have security questionnaires that explicitly ask about RLS.
3. **Team growth** — a #2 engineer or a non-engineer (head of support) needs to query data directly without going through engineering. Supabase's dashboard + RLS is the right tool; Hono + D1 doesn't have an equivalent.
4. **Postgres-specific feature need** — PostGIS for geo (route optimization for crews?), pg_cron for scheduled jobs, pg_vector for embeddings. If any of these become real product needs, the swap pays for itself.
5. **D1 transactions become a recurring blocker** — if H4 + the batch-API workaround don't suffice and the team is constantly writing raw SQL to work around transaction limits.

**The current state of the triggers (2026-08-17):**
- 1 (incident): no cross-org leak detected (H6.1 detector has been running since 2026-08-17 22:43 UTC, zero findings)
- 2 (enterprise demand): no paying customer has asked for DB-layer RLS in writing yet
- 3 (team growth): the TidySuite team is still 1 person (Mo). The Prav + tidy-test-account are test accounts, not employees
- 4 (Postgres features): no current need for PostGIS / pg_cron / pg_vector
- 5 (D1 transactions): the H4 batch API workaround has been sufficient so far

**Conclusion:** the current stack is the right home. The swap trigger is documented and the monitoring is in place. The H6 series closes the security audit; H7 / H8 / H9 are the product surface expansions. No Supabase migration is needed in 2026.

---

## 5. How to report a security issue

**For the user (Mo):** the H6.1 anomaly detector emails `tidy-test-account@proton.me` on any hit. Check that inbox first.

**For external security researchers:** (TBD — this section is the "responsible disclosure" policy. As of 2026-08-17, this section is a TODO; the user hasn't published a public security contact yet.)

**For future agents:** if you find a security issue in the Tidy stack, write it up in `docs/SECURITY-INCIDENTS.md` (new file, doesn't exist yet) with: the date, the affected surface, the root cause, the fix, and the lessons learned. The H6.1 closeout + the §6.6 spec + this doc are the inputs; the incident response is the output.

---

## 6. Related docs

- `docs/DB-HARDEN.md` — the canonical security spec. §4 (H4 queryByOrg + CI guard), §6 (H6 audit), §8.1 (why we're not migrating to Supabase), §8.2 (swap trigger), §8.3 (SAML SSO via CF Access).
- `docs/RBAC.md` — the role-based access control matrix. §6 (customer role + H7 customer portal auth).
- `docs/CUSTOMER-PORTAL.md` — the customer portal surface. Phase 3 is the customer auth + portal.
- `docs/DESIGN.md` — the design doc. §7 (trial lifecycle) + §8 (conversion).
- `docs/TIER-AUDIT.md` — the tier gating + customer role. §1.5 (customer portal tier), §3.4 (the Business+ customer portal gate).

---

**H6.3 commits:** 1 (this file + the §6.8 sub-slice spec + the §0.0 / §0.3 / §11 doc updates + the closeout, all bundled). Total: 1 commit for H6.3. **NO DEPLOY** — doc only, no Worker code change, no migration.
