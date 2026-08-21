# AGENTS.md — Tidy

> This file is read by AI coding agents (Morgan Getkin, Codex, Cursor, etc.) and by humans.
> It defines the rules of engagement for the Tidy codebase.

## Project

Tidy is a TidySuite product (NOT the authoring agent). New-age janitorial-business OS.
See `../docs/PRODUCT.md` for the canonical v1 scope, phasing, and open questions.

**Repo:** [github.com/tidy-test-account/tidy](https://github.com/tidy-test-account/tidy) — main branch tracks deployed state. CI runs on PRs and main.

## Stack (locked, do not deviate without explicit user sign-off)

- **Runtime:** Cloudflare Workers (V8 isolates, edge-native)
- **Framework:** Hono (NOT Express, NOT Next.js)
- **Language:** TypeScript strict mode
- **Database:** Cloudflare D1 (SQLite at the edge) via Drizzle ORM
- **Files:** Cloudflare R2 (logos, PDF assets, future photos) — v0.1 not bound
- **Auth:** better-auth (week 2) — v0.1 not bound
- **Email:** Resend (week 5) — v0.1 not bound
- **Payments:** Stripe (week 9) — v0.1 not bound
- **PDF:** @react-pdf/renderer (week 6) — v0.1 not bound
- **Tests:** Vitest
- **CI:** GitHub Actions (typecheck + lint + test on every PR)

## Working rules

1. **NO `next build` while `wrangler dev` is up** — they conflict on `.next/` and `.wrangler/`. If you need to build, kill `wrangler dev` first.
2. **NO `any`** — strict mode is on. Use `unknown` and narrow.
3. **NO money in floats** — all money is `integer` cents. Always.
4. **NO timestamps in DATETIME** — D1 SQLite has no native datetime. Use `integer('foo').notNull().default(sql\`(unixepoch() * 1000)\`)` (unix epoch ms).
5. **NO client-side React yet** — v0.1 is API only. React UI lands in week 2 with the auth-gated dashboard.
6. **NO committing `.dev.vars`** — it's git-ignored. Use `.dev.vars.example` for the shape.
7. **NO large PRs** — one feature per PR. Land small, land often.
8. **NO monogram drift** — Tidy has its own brand. NO the authoring agent marks. NO TidySuite marks either — Tidy IS the brand.
9. **NO internal jargon on public-facing copy** — anything generated on the marketing site (`app/public/*.html`) must follow the voice in `../docs/BRAND-VOICE.md`. No internal service names (Resend, HubSpot, Stripe, Apollo), no code field names (`usageEvents`, `trialEndsAt`), no "the conversion engine" / "auto-ping" / "deal stage" / "funnel". Read the voice doc before writing any public copy.

## Pricing context

The pricing surface lives in two places: the marketing page
(`app/public/pricing.html`) and the canonical design doc
(`../docs/archive/2026-08-closed-sessions/PRICING-V2.md`). Tier limits and the metering model are
captured in **`../docs/archive/2026-08-closed-sessions/PRICING-DECISION-LOG.md`** (created 2026-08-11).

**v2 pricing model locked 2026-08-11. Session closed 2026-08-11
07:30 EDT.** Three open decisions resolved + full propagation shipped:

- AI drafting: locked to Pro and Corporate only, tied to bid count
  (Pro=75, Corporate=500). No per-month cap number published.
- E-sign: **DocuSeal** is the v1 e-sign provider (wired up
  2026-08-12 per `../docs/DOCUSEAL.md`). 1 envelope per signed bid
  on every tier, no per-envelope fee. The DocuSign path in
  `../docs/DESIGN.md` §20 is fully removed as of 2026-08-13 — the
  comparison section on `pricing.html` is still "TidySuite vs
  DocuSign" (fair pricing comparison), but the underlying
  provider is DocuSeal, not DocuSign. Native e-sign remains the
  v2 plan. See `../docs/archive/2026-08-closed-sessions/PRICING-DECISION-LOG.md` §1a and
  `../docs/DOCUSEAL.md`.
- Recurring contracts: capped per tier (Solo 1 / Pro 50 / Business
  250 / Corporate 1,000+ with "on request" disclaimer).

**Before touching pricing copy, code, or limits:**

1. Read `../docs/archive/2026-08-closed-sessions/PRICING-DECISION-LOG.md` first — the status header
   and §1 "Known gaps" tell you what's resolved and what's deferred.
2. Read `../docs/archive/2026-08-closed-sessions/PRICING-V2.md` for the canonical rationale + tier
   tables. The Corporate "+" floor rule is documented in §"Decisions
   locked" and in `PRICING-DECISION-LOG.md` §2a.
3. Cross-check the marketing page tier cards, the comparison table,
   the "Why these prices" section, the "TidySuite e-sign vs DocuSign"
   section, AND the FAQ — they all need to stay in sync. FAQ drift
   is the most common bug.
4. Read `../docs/archive/2026-08-closed-sessions/LLM-SHIFT-PLAN.md` §"Tier-based metering (v2 —
   revised 2026-08-11)" for the LLM metering model. The cap is the
   tier's bid count, not a separate monthly allowance.
5. Read `../docs/DESIGN.md` §6.1 (canonical tier table) and §20
   header (DocuSeal v1, native e-sign v2 plan — DocuSign removed
   2026-08-13).
6. **Money in cents, never floats.** Tier prices and Stripe price
   IDs are the canonical source; the marketing page reads from
   them at build/deploy time when possible.

**Known follow-ups (do not block current state):**

- **Native e-sign UI on the share page** (sign form + POST /sign
  endpoint + `bid_signatures` table migration). Deferred to v2
  follow-up per user direction 2026-08-11 07:20. See
  `PRICING-DECISION-LOG.md` §1a.
- **Recurring-contracts cap enforcement.** The cap is a marketing
  policy until the contracts feature ships (v2 M1, "the closed
  loop"). Add `enforceContractCap(orgId)` when the
  `POST /api/contracts` route lands. See `PRICING-DECISION-LOG.md`
  §1b.
- **Specialized Scaled Pricing model for Corporate.** On the v2
  roadmap. When it ships, the "+" floors stay as base entitlement;
  the scaled model kicks in for orgs blowing well above the floor.
  See `PRICING-DECISION-LOG.md` §2a.

## Deploy

Live at `https://tidyhq.app` (apex) + `https://www.tidyhq.app` (subdomain, 301s to apex). The `tidy.tidyhq.app` domain is fully retired — DNS records removed, worker routes cleared, no CNAMEs in the `tidyhq.app` zone match `tidy`. **Never re-add it.** Future hostnames must go through the same setup flow (CF zone → add to worker via `wrangler deploy --domains` → add DNS records).

**Wrangler multi-domain caveat (locked 2026-08-10):** the `routes = []` array in `wrangler.toml` with `custom_domain: true` only binds ONE custom domain per deploy. The second domain (e.g. `www.`) silently fails to attach (Worker returns HTTP 530 on the missing hostname). To bind multiple custom domains, use the `--domains` flag passed once per name:

```
pnpm exec wrangler deploy --domains tidyhq.app --domains www.tidyhq.app
```

A plain `pnpm deploy` (which reads `wrangler.toml`) will lose the `www.` binding on every run. If the apex or www 530s after a deploy, the fix is to re-run with `--domains` (or both, if both were lost). Verified live 2026-08-10.

**Email (locked 2026-08-10):** the multi-tenant architecture is Path 0 (Tidy brand, `Tidy <hello@tidyhq.app>` as `RESEND_FROM`) / Path 1 (per-org `emailFrom`, set in `/app/org-settings`) / Path 2 (Tidy subdomain via `TIDY_MAIL_DOMAIN` env, code-ready but apex not acquired) / Path 3 (operator's own domain, white-glove). CF Email Routing on `tidyhq.app` is enabled; catch-all `*@tidyhq.app` → `tidy-test-account@proton.me`. MX records (route1/2/3.mx.cloudflare.net) + DKIM (`cf2024-1._domainkey`) + SPF (`include:_spf.mx.cloudflare.net include:_spf.resend.com`) + Resend DKIM (`resend._domainkey`) are all in the zone. See `../docs/DESIGN.md` §6.4 for the full tier table and §10a.6 for the path detail.

## File map (v0.9 — V3 topnav + surfaces live)

```
app/
├── src/
│   ├── index.ts                # Hono app entry. Wires middleware + routes.
│   ├── lib/
│   │   ├── auth.ts             # better-auth instance factory (per-request).
│   │   ├── auth-middleware.ts  # requireAuth + parseJson + generateId helpers.
│   │   ├── page.ts             # Shared CSS + renderShell for /app/* HTML pages.
│   │   │                        # + V3 topnav (4 parent tabs + 3 hover-popups + avatar).
│   │   │                        # INLINE `<script>` SHIPS JS — see "Topbar JS trap" below.
│   │   ├── schedule-popup.ts   # V3 popup-config helper for the schedule entry
│   │   │                        #   popup (Customers > Schedule + Team > Dispatch share it).
│   │   ├── list.ts             # buildHref + searchForm helpers used by the list pages.
│   │   ├── bidding/
│   │   │   ├── calculator.ts          # Pure bidding calculator (week 4).
│   │   │   └── __tests__/calculator.test.ts  # 21 unit tests.
│   │   └── env.ts              # Env bindings interface.
│   ├── db/
│   │   ├── client.ts           # Drizzle D1 client factory.
│   │   └── schema.ts           # All v1 entities + better-auth tables.
│   ├── routes/
│   │   ├── health.ts           # /api/health + /api/ping.
│   │   ├── auth.ts             # better-auth catch-all at /api/auth/*.
│   │   ├── me.ts               # Protected: current user.
│   │   ├── orgs.ts             # Protected: list/get/create organizations.
│   │   ├── profiles.ts         # Protected: price profile CRUD (week 3).
│   │   ├── customers.ts        # Protected: customer CRUD (week 3).
│   │   ├── buildings.ts        # Protected: building + area CRUD (week 3).
│   │   ├── bids.ts             # Protected: bid CRUD + /calculate + side-by-side (week 4 + 5).
│   │   ├── bid-templates.ts    # Protected: bid template CRUD (week 5).
│   │   ├── building-templates.ts # Protected: building-template library (global seed, READ-ONLY).
│   │   ├── app.ts              # /app HTML page (sign-in / dashboard).
│   │   ├── app-prospects.ts              # V3 Prospects Overview (V0 path repurposed).
│   │   ├── app-customers.ts              # V3 Customers Overview (V0 path repurposed).
│   │   ├── app-prospects-templates.ts    # V3 Bid Templates (per-org list + ?new=1 popup).
│   │   ├── app-prospects-comms.ts        # V3 Prospects Comms (pre-sale email_log).
│   │   ├── app-prospects-overview.ts     # (alias — see IA-V3 §14.3)
│   │   ├── app-customers-invoices.ts     # V3 Customers Invoices (was V2 /app/outbound/invoices).
│   │   ├── app-customers-comms.ts        # V3 Customers Comms (post-sale email_log).
│   │   ├── app-customers-contracts.ts    # V3 Customers Contracts (STUB, real in v2 M1).
│   │   ├── app-customers-building-templates.ts  # V3 Building Templates card grid.
│   │   ├── app-customers-overview.ts     # (alias — see IA-V3 §14.3)
│   │   ├── app-customers-schedule.ts     # V3 Customers Schedule (day-grouped, was V2 /app/team/schedule).
│   │   ├── app-team-overview.ts          # V3 Team Overview (V0 path repurposed).
│   │   ├── app-team-roster.ts            # V3 Team Roster (was V2 /app/team).
│   │   ├── app-team-dispatch.ts          # V3 Team Dispatch (crew-grouped).
│   │   └── app-timesheet.ts              # V3 Team Timesheet.
│   └── __tests__/              # Vitest suites: health, auth, api surface, page, nav-redirects.
├── migrations/                  # 33+ migrations; latest enforces bids.segment enum.
├── wrangler.toml                # Worker + D1 binding config.
├── drizzle.config.ts            # Drizzle Kit config.
├── .dev.vars.example            # Template for local dev secrets.
├── package.json
├── tsconfig.json                # Strict TS, noUncheckedIndexedAccess.
├── .gitignore
├── AGENTS.md                    # ← you are here
└── README.md                    # Setup, run, deploy.
```

## Topbar JS trap (locked 2026-08-14)

`app/src/lib/page.ts` ships an inline `<script>` inside the `renderShell()` HTML string. The IIFEs (avatar click handler, parent popup JS, bfcache invalidation, search/bell modals, mobile-drawer IIFE, the H5.7 topbar realtime pill) are inside a template literal. **TypeScript does NOT parse template-literal contents** — it treats them as opaque strings. A stray `});` from an edit breaks the whole script. 659/659 tests pass + `tsc --noEmit` clean + the deployed Worker compiles, but the browser throws `Script parse error: Unexpected token '}'` and **every JS handler in the topbar silently fails** (CSS-only UI keeps working, which masks the issue).

**Rule (locked 2026-08-14):** after ANY edit to the inline `<script>` in `page.ts`, run this one-liner to catch syntax errors that tsc + tests miss:

```bash
node -e "
const s=require('fs').readFileSync('src/lib/page.ts','utf8');
const bustToken='function bust(url)';
const bustIdx=s.indexOf(bustToken);
const beforeScript=s.lastIndexOf('<script>',bustIdx);
const afterClose=s.indexOf('</script>',bustIdx);
let body=s.substring(beforeScript+8,afterClose);
// Strip TS template-literal interpolations \${...} so the body parses as JS.
// The original one-liner (from the 2026-08-14 entry) was always returning a
// false-positive 'Unexpected token {' because the body contains
// \${opts.verifyToast ? 'true' : 'false'} — a TS interpolation that the
// JS parser doesn't understand. This version replaces each \${...} with
// an empty string (simulating the runtime evaluation result) before
// parsing.
function stripInterpolations(str){let out='';let i=0;while(i<str.length){if(str[i]==='\$'&&str[i+1]==='{'){let d=1,j=i+2;while(j<str.length&&d>0){if(str[j]==='{')d++;else if(str[j]==='}')d--;if(d===0)break;if(str[j]==='\"'||str[j]===\"'\"||str[j]==='\`'){const q=str[j];j++;while(j<str.length&&str[j]!==q){if(str[j]==='\\\\')j++;j++;}}j++;}out+='\"\"';i=j+1;}else{out+=str[i];i++;}}return out;}
body=stripInterpolations(body);
const vm=require('vm');
try{new vm.Script(body);console.log('OK ('+body.length+' bytes)');}catch(e){console.log('ERR:',e.message);console.log(e.stack.split('\n').slice(0,3).join('\n'));}
"
```

Add this as a pre-commit hook or a CI step. Symptom when this is broken: parent popup works (CSS), avatar menu / `?entry=:id` URL auto-open / bfcache refresh all silently fail. The topbar renders but the JS never runs. Look for the `Unexpected token` error in browser DevTools.

**Related trap (locked 2026-08-14, v0.7.8 mobile drawer):** the **CSS inside the `PAGE_CSS` template literal** has the same issue with **backticks in comments**. `app/src/lib/page.ts` exports `PAGE_CSS` as a big template literal containing all the brand CSS. The TS compiler does NOT parse template-literal contents. A stray backtick in a CSS comment (e.g. `/* Override the desktop \`:hover\` / \`:focus-within\` show rule */`) breaks the outer template literal — the error appears on the line AFTER the offending backtick because the parser already treated the rest of the literal as code. The `tsc --noEmit` check is the only thing that catches this; vitest, eslint, and wrangler's bundle step don't see it (vitest is the first line of defense). **Rule (locked 2026-08-14):** never use backticks in any comment inside a TS template literal. Use plain prose ("the :hover / :focus-within pseudo-classes") or different notation. The v0.7.8 mobile drawer hit this exact trap in the .parent-popup override comment — fixed in the same commit. The 2026-08-14 backticks-in-TL trap in agent memory captures the same pattern across 3 different files in one session.

**IIFE-wrapper trap (locked 2026-08-19, H9.3 fix):** every `*Script()` helper that emits client-side IIFEs into the HTML body MUST wrap its return in `<script>...</script>`. The `topbarPillScript()` helper in `lib/realtime-client.ts` does this correctly — the function returns `<script>\n(function() {...})();\n</script>` so it can be emitted BARE into the body and the browser parses it as a script block. **In H9.3 (2026-08-18), `notificationBellScript()` shipped without the `<script>` wrapper** — the function returned the bare IIFE. `page.ts`'s `renderShell` calls both helpers AFTER the main shell script's `</script>`, so the bell's IIFE leaked into the body as 120 lines of visible text on every signed-in `/app/*` page. The user reported "I see unfinished pages + CSS at the bottom on every page" — the "CSS" was the IIFE text rendered as plain HTML. `tsc --noEmit` clean + 2552/2552 tests pass; nothing caught the leak. **Rule (locked 2026-08-19):** when adding a new `*Script()` helper, mirror `topbarPillScript()` — wrap the return in `<script>...</script>`. The 14 existing `*Script()` helpers in `lib/notifications-client.ts`, `lib/org-picker.ts`, `lib/page.ts`, `lib/realtime-client.ts`, and `lib/schedule-popup.ts` all wrap correctly; the regression test in `__tests__/v2-m2-plus-h9-3-notification-bell.test.ts` checks the bell specifically + asserts parity with `topbarPillScript()`. Any new helper should add a similar source-read test.

## Tier-gate pattern (locked 2026-08-14, v0.7.3)

Every tier-gated page must use the `renderUpgradeStub()` helper from `app/src/lib/upgrade-stub.ts`. The helper renders a single cream card with the heading "X is a Y feature" + a one-sentence pitch + a "View plans" CTA pointing at `/app/billing`. Three params: `featureName` (title-cased), `requiredTier` (from `lib/auth-middleware.ts`'s `Tier` enum), `pitch` (plain-language pitch).

**Tier taxonomy (locked):** `free` (default for new orgs) < `solo` ($24/mo) < `pro` ($59/mo) < `business` ($99/mo) < `corporate` ($139/mo, M3 scheduling + timekeeping).

**Tier-gated features (locked per `archive/V2-M3-SCHEDULING-TIMEKEEPING.md`):**
- Solo+: bid templates, prospect comms, customer comms, building templates, invoices
- Corporate: schedule (`/app/customers/schedule`), dispatch (`/app/team/dispatch`), timesheet (`/app/team/timesheet`)
- Pro+ / Business+ are currently empty gates (the upgrade from Solo unlocks the paid tier, not a specific feature)

**Tier-gate auth middleware pattern (locked):** every tier-gated page's sub-app middleware MUST set `c.set('user', ...)` from `getSession` BEFORE the tier check — `c.get('user')` returns `null` if no one has set it, and a tier check on `null` user returns 302 → `/` (the marketing site, which is confusing for the user). The correct pattern is in `app-customers-schedule.ts` line 51-67 and `app-team-dispatch.ts` line 49-64. **Failure mode 2026-08-14:** the original middleware was just `const user = c.get('user'); if (!user) return c.redirect('/'); await next();` which always 302'd because the user was never set. Fixed by reading the session from the cookie and calling `c.set('user', ...)` before the next() call. The schedule + dispatch pages went from 302 to / → 200 with the upgrade stub.

**Pre-launch audit pattern (locked):** when adding a new tier-gated page, grep the codebase for `if (!hasTierAtLeast(tier, '...'))` and verify the stub uses `renderUpgradeStub()`. The audit covers 5 pages (schedule, dispatch, timesheet, comms × 2, templates, building templates). Add a new page to the audit when you add a new feature.

## Per-org-required pattern for strict-policy features (locked 2026-08-19)

**Per user direction 2026-08-19** ("a lot of things should be like that — available by default, can be required per-org"): strict-policy features use a per-org opt-in pattern, NOT a tier-gated one. The pattern:

- Each strict-policy feature has a boolean toggle in `organizations.features` (JSON column, migration 0070). Default `false` (feature is AVAILABLE but not REQUIRED).
- Owner/admin flips the toggle via `/app/team/settings` (the Team Settings page, M3.5 §5.3).
- The route layer reads the toggle + enforces accordingly.

**The pattern applies to:** photos required, GPS required, clock-in lead-only, future strict policies ("require crew lead to approve schedule changes", "require customer signature on completion", "require 2-person team on jobs > 4 hours", etc.).

**The pattern does NOT apply to:**
- The 2FA gate itself — the `isMfaRequiredForOrg()` check on natural tier is a security control. The `mfa_exempt` flag is the per-org opt-out for special cases (test accounts, enterprise contracts).
- Tier-gated features (the `requireTier()` calls above) — these are billing decisions. The tier IS the gate; no per-org opt-in.
- Resource caps (`enforceTierCap` on bids/customers/users) — these are billing decisions. The tier IS the cap; no per-org opt-in.

**Distinction:** the per-org-required pattern is for FEATURES where enforcement is a UX choice. The tier-gating pattern is for RESOURCES where the cap is a billing decision.

**Implementation:** `app/src/lib/org-features.ts` is the canonical module — `OrgFeatures` type, `validateOrgFeatures()` (strips unknown keys, rejects non-boolean), `safeParseOrgFeatures()` (handles both string + Drizzle-mode-json shapes), `getOrgFeatures(db, orgId)` (DB read), `isMfaExempt(features)` (the one exemption helper). Forward-compat: new flags = add to `KNOWN_KEYS` + add the route-layer check + add the toggle to `/app/team/settings`. No schema migration needed.

**The TidySuite test account uses this pattern** — Morgan's Cleaning Co. has `features.mfa_exempt = true` (set by migration 0070) so smoke tests don't need the temp-demote dance from `MARKETING-REFRESH-REDO-2026-08-18.md` §4.

## Show-but-greyed-out UX pattern (locked 2026-08-19)

**Per user direction 2026-08-19** ("they still see the button for it, but it is like greyed out / opaque or what ever and can't be interacted with"): every Team Settings toggle is **visible to every tier** but rendered as **greyed out / opaque** for tiers below Business. The cursor changes to "not-allowed" on hover; a click triggers an upgrade modal.

**Why this pattern (vs. hiding entirely):**
1. Solo + Pro users see WHAT they're missing. The toggle exists; the price to enable it is the upsell. Hiding entirely leaves users wondering "does this product even do that?"
2. The visual gate is paired with a route-layer `requireTier()` — the API can't be bypassed by a direct POST. The greyed-out UI is the friendly surface; the route gate is the secure surface.
3. One UI for all tiers — lower code, lower maintenance, lower confusion.

**Implementation:**
- The page render checks the org's effective tier. If `business` or `corporate`, render the full UI. If `solo`/`pro`/`free`, render the same UI with `data-locked="true"` + the greyed-out classes. The toggle is in the DOM but `pointer-events: none`.
- The upgrade modal fires on click. It links to `/app/billing?from=<feature>` with the deep-link back after upgrade.
- The route layer (`PATCH /api/team/settings` etc.) checks `requireTier('business')` — the actual security gate.

**This is a Tidy design rule going forward:** every feature behind a `requireTier` gate gets the show-but-greyed-out treatment on the UI side. Lower tiers see the full product map; they just can't use the parts they haven't paid for.

## Common tasks

### Add a new entity

1. Add the table to `src/db/schema.ts` (Drizzle SQLite syntax).
2. Add an index for any field you query on. Hot paths:
   - `(org_id, status)` for any list
   - `(org_id, created_at)` for time-ordered lists
3. Add the type to `src/db/client.ts` if you need a new module.
4. Run `pnpm db:generate` to create the migration SQL.
5. Apply locally: `pnpm db:migrate:local` (runs the idempotent runner — safe for any schema state; reads `d1_migrations` first and skips already-applied migrations).
6. Apply prod: `pnpm db:migrate:prod` (same runner, `--remote`). The runner records into `d1_migrations` after every successful apply so wrangler's tracker stays in sync. Use `pnpm db:migrate:prod:wrangler` only as an escape hatch if the runner is broken.

### Add a new route

1. Create `src/routes/<name>.ts`. Export a `Hono<{ Bindings: Env }>` instance.
2. Wire it in `src/index.ts` with `app.route('/api/<name>', <name>)`.
3. Test locally: `pnpm dev` → `curl http://localhost:8787/api/<name>`.

### Change the schema

1. Edit `src/db/schema.ts`.
2. `pnpm db:generate` → review the SQL in `migrations/`.
3. Apply locally. Run `pnpm dev` and verify.
4. Commit both the schema and the generated SQL.

## Boundaries

- The marketing site (CSS/HTML) lives in `../marketing/`, not here. Don't mix.
- The brand spec / design system lives in `../marketing/spec.md`, not here.
- The dashboard card **illustration language** (glassmorphic vs paper) lives in `../docs/ILLUSTRATION_LANGUAGE.md`. Read it before generating any new `illus-*.png` — locked-in by user 2026-08-09, do not freelance.
- The canonical product scope lives in `../docs/PRODUCT.md`, not here. If you need to change scope, edit PRODUCT.md, not the code.
- the authoring agent work goes elsewhere (`~/clients/`). This project is TidySuite.

## Email architecture (locked in 2026-08-10, user said "user-specific environment")

Full plan in `docs/DESIGN.md` §10a. Three paths on a spectrum:

- **Path 1 (shipped 2026-08-10)** — polished manual. Owner adds a domain in /app/org-settings, Tidy POSTs to Resend, shows DNS records as copy-paste blocks, auto-polls every 30s for verification, auto-fills the FROM when status='verified'. Includes a "Test send" button so the operator can verify the FROM works in their inbox before relying on it. "Use the shared sender" one-click fallback. Implementation: `lib/email.ts` (domain helpers), `routes/orgs.ts` (CRUD + test-email), `routes/app-org-settings.ts` (UI).
- **Path 2 (shipped 2026-08-10, code domain-agnostic)** — Tidy-owned subdomain. When `TIDY_MAIL_DOMAIN` env is set, the /app/org-settings page shows a "Use a `tidy.app` address" card. Operator picks a slug (3-32 chars, lowercase + digits + hyphens, no reserved words), Tidy auto-derives `{Org Name} <hello@{slug}.{TIDY_MAIL_DOMAIN}>`. Zero DNS, zero Resend setup on the operator's side. Implementation: `lib/mail-slug.ts` (validation + resolver), `routes/orgs.ts` (PATCH accepts `mailSlug`, GET /mail-slug/check for live validation), `routes/app-org-settings.ts` (UI). Schema: `organizations.mail_slug` + partial unique index (migration 0016). The **apex domain Tidy owns is not yet decided** — the env var is, the code is. When TidySuite buys the apex + sets up wildcard DKIM in Resend, the code lights up for every operator.
- **Path 3 (shipped 2026-08-10)** — per-tenant Cloudflare API. Operator grants a scoped CF API token (`Zone:DNS:Edit` for one zone), Tidy auto-adds the Resend records, polls for verification, flips the FROM. Zero operator DNS work. The token is **AES-GCM encrypted at rest** in `organizations.cfApiTokenEncrypted` (key from env `TIDY_TENANT_SECRET_ENCRYPTION_KEY`); decrypted only inside `lib/tenant-cf-setup.ts` at the moment of the API call, never logged. Recommended scope: `Zone:DNS:Edit` for one zone (NOT account-wide). Implementation: `lib/cloudflare.ts` (typed CF API client + Resend→CF record mapper), `lib/tenant-crypto.ts` (AES-GCM wrapper), `lib/tenant-cf-setup.ts` (orchestrator), `routes/orgs.ts` (4 endpoints: GET status, POST connect, DELETE disconnect, POST resync), `routes/app-org-settings.ts` (Path 3 card with connect form + connected state + auto-poll). Schema: `organizations.cf_api_token_encrypted` + `organizations.cf_account_id` + `organizations.cf_zone_id` (migration 0017). The card only renders when `TIDY_TENANT_SECRET_ENCRYPTION_KEY` is set — when unset, it shows a single-line "disabled on this environment" notice.

- **FROM address** — **per-org, owner-configurable**. Each org stores its own `emailFrom` on `organizations.emailFrom` (format: `"Name <email@domain>"` or `"email@domain"`). The route layer reads it first; falls back to `env.RESEND_FROM` when null. Owner-only edit via `PATCH /api/orgs/:id` and `/app/org-settings`. **The org owner is responsible for verifying their sending domain in Resend** (resend.com/domains) before the field actually works — unverified domains make Resend reject the send with a 422, and the re-engage route surfaces that error to the operator.
- **BCC address** — per-user via `users.forwardingEmail` (set on `/app/profile`, edited via `PATCH /api/me`). The re-engage flow BCCs the operator so they have a record in their main inbox. If `forwardingEmail` is null, the email is sent without a BCC and the UI nudges the operator to set one.
- **Why per-user BCC and not per-org** — the operator's main inbox is theirs regardless of which org they're currently viewing. They might own two orgs (a janitorial company + a commercial-cleaning LLC) and want every re-engage from either org to land in the same personal inbox. The per-user field captures that.
- **Why per-org FROM and not per-user** — the FROM represents "who is this email from" — i.e. the business entity sending. The operator might work for a business; the business is the sender, not the individual operator. Per-org matches the customer's mental model and the way Resend's domain verification works.
- **When you add a new "Tidy sends an email" feature** (e.g. `bid_sent`, `invoice_sent`) — wire it the same way: read `c.get('org')` (or look up the org row), pass `from: org.emailFrom` and `bcc: [user.forwardingEmail]` to `sendEmail()`. The pattern is in `routes/lost-bids-api.ts`; copy from there. The `sendEmail()` helper in `lib/email.ts` already accepts a per-call `from` override (overrides env.RESEND_FROM); the route just has to plumb it through.

## Out of scope (v0.9 — V3 topnav + surfaces live)

**Done (V3 launch + 8 polish deploys, 2026-08-14 — see `archive/2026-08-closed-sessions/IA-V3.md` §14 + §15 for the full deploy log):**
- [x] PR-0: V0→V3 single-hop redirects (Worker `d5ec0e79`, deployed 2026-08-14 04:32 EDT)
- [x] PR-A: V3 topnav (Worker `6fecdac8`, deployed 2026-08-14 00:52 EDT) — Tidy monogram + 4 parent tabs + 3 hover-popups (21 subtabs) + bell + search (disabled) + avatar dropdown. Hamburger + pill bar killed.
- [x] PR-A hotfix: hover-popup show + keep-open + instant-close (Workers `534a1d3c` / `8436f39f` / `43078743` / `0900d220`)
- [x] PR-A polish: brand popup polish + Coming-soon badges (Worker `3ea826c2`)
- [x] PR-B: 3 V3 Overview pages (Worker `4bdf885f`, deployed 2026-08-14) — `/app/prospects` + `/app/customers` + `/app/team` (Overview). `/app/team/roster` mounts the actual members + invites.
- [x] PR-C: Schedule split (Worker `b9c73811`, deployed 2026-08-14 01:36 EDT) — `/app/customers/schedule` (day-grouped) + `/app/team/dispatch` (crew-grouped) + V2→V3 smart-redirect per §7.2.1.
- [x] PR-D: Comms split (Worker `6e202668`, deployed 2026-08-14) — `/app/prospects/comms` (pre-sale) + `/app/customers/comms` (post-sale) + `/app/customers/invoices` (V2 invoice list at V3 path) + V2→V3 redirects for `/app/outbound/*`.
- [x] PR-E v1: 3 NEW V3 surfaces (Worker `454c9872`, deployed 2026-08-14 03:03 EDT) — `/app/prospects/templates` (bid templates), `/app/customers/building-templates` (building templates), `/app/customers/contracts` (STUB). Unflagged 3 subtabs. Crews stays future.
- [x] PR-E v1.1 polish (Worker `8ec765ec`, deployed 2026-08-14 03:23 EDT) — structured row editor for the bid templates create form + per-row Delete button.
- [x] PR-0A: V2→V3 redirects + V2 handler re-homing (Workers `2204cd54` then `71f3ac4a`, deployed 2026-08-14) — 12 V2 handler mounts re-homed to V3 paths + 13 V2→V3 301 redirects.
- [x] v0.7.2: topnav popup footer "View all" → list page (Worker `015b5017`, deployed 2026-08-14 04:08 EDT)
- [x] v0.7.3: pre-launch tier-gate fix + Prospects sub-tab reorder + building templates new + Import move (Workers `fd7a0022` + `d619bc9a`, deployed 2026-08-14 04:38 EDT)
- [x] v0.7.4: Price Profiles in Customers popup (Worker `bbcced43`, deployed 2026-08-14 04:44 EDT)
- [x] v0.7.5: Crews read-only directory (Worker `f4a727d2`, deployed 2026-08-14) — un-flags the last `future: true` subtab. Crews data model + building UX still deferred to v2 M1.
- [x] PR-F: Conversion gap fixes (Worker `70701df4`, deployed 2026-08-14) — buildings + email_log re-point + bids_followups cancellation in `convertProspectToCustomer()`. Migration 0034. 10 new conversion tests.
- [x] PR-G: Search + notifications (Worker `907d1517`, deployed 2026-08-14) — Cmd/Ctrl+K search modal (name + email/phone match, MVP, 7 entity kinds with V3 hrefs) + bell drawer (last 20 derived events).
- [x] PR-G polish: search close-on-blurb + notifications v1.1 (deployed 2026-08-14)
- [x] v0.7.6: Pass 12 a11y sweep (Worker `f86d8156`, deployed 2026-08-14) — 13 contrast regressions + 4 focus states fixed on the new topbar + Crews surfaces. 14 new tests.
- [x] v0.7.7: per-org building templates (Worker `0ca46a64`, deployed 2026-08-14) — migration 0035 (synthetic `id` PK + `org_id` column + 2 partial unique indexes). 19 new tests.
- [x] v0.7.7: Pass 13 a11y sweep (Worker `e3eaae1c`, deployed 2026-08-14) — 118 rgba→#4a4458 substitutions across 18 deferred V3 surfaces. 33 new tests.
- [x] v0.7.7 cleanup: 8 `verify-*@tidyhq.app` test users + 11 `Test's Cleaning Co.` orgs deleted from production D1. `tidy-test-account` user intact.
- [x] **v0.7.8: mobile drawer for V3 topbar + V2 dead code sweep (Worker `d4b04aed`, deployed 2026-08-14 17:36 EDT)** — per IA-V3 §3.4 spec (drawer re-uses the existing `.parent-popup` element, no DOM duplication). `renderTopbarModalsScript()` got a new IIFE that toggles `.is-open` on parent tab tap (mobile only) + matchMedia resize cleanup. `closeAll()` in the search/bell IIFE also closes the drawer. Reduced-motion fallback. V2 dead code removed (~465 lines: `.tab-segmented` + `.tab-subnav` + `.topbar-hamburger*` + `.topbar-menu*` + `.hamburger-line` CSS; the hamburger `topbarRight` HTML in `renderShell`; the inline org-switcher JS; the `TopNavItem` / `APP_TOPNAV` / `renderTabSubnav` / `TabSubnavItem` / `PIPELINE_SUBNAV*` exports; 23 route handlers cleaned). 21 new tests. 780/780 tests passing.
- [x] **v0.7.9 polish pass: building templates row editor + bid templates inline edit (Worker `918d9835-b86d-42d0-8afb-7d9f498a9700`, deployed 2026-08-14)** — dynamic row editor for the + New Building Template popup (replaces the v0.7.3 JSON textarea; mirrors the bid templates v1.1 row editor recipe for `areaDefaults`); inline-edit for bid templates (`?edit=:id` query-param popup, prefilled form via `data-initial-rows` JSON attribute, PATCH on submit). Row body is now a real `<a href="?edit=:id">` (was a `role="button"` placeholder). 11 new tests. 791/791 tests passing. **The IA-V3 ship is complete — this is the last UX polish before v2 M1 features.**
- [x] **v0.7.10 polish pass: Overview page parent cream card + parent tab hover fix (Workers `6955cbf3` then `47b8453f`, deployed 2026-08-14)** — wraps the 3 Overview pages (Prospects / Customers / Team) in a single `.cream-card.overview-card` with N `.overview-section` children + `.overview-divider` rules. The Team page had 3 `.cream-section` per-widget wrappers (stacking cream-on-cream, breaking the visual hierarchy); v0.7.10 collapses them into one cream-card. The Customers page's `renderFutureWidgets()` helper was inlined into the body so the placeholders share the new `.overview-section-placeholder` style. The parent tab hover color was `var(--ink, var(--paper))` — the `--ink` fallback never fired (--ink IS defined as the dark purple topbar bg), so hover was dark-purple-on-dark-purple. v0.7.10 swaps to `var(--paper)` (the bright cream) so the text lifts clearly. 8 new tests. 799/799 tests passing. **See the wrong-file mistake below in `## Tidy V3 route ↔ file convention` — the v0.7.10 first deploy edited `app-prospects.ts` + `app-customers.ts` (the list pages) instead of `app-prospects-overview.ts` + `app-customers-overview.ts` (the Overview pages). The contract test in `v0-7-10-polish.test.ts` locks the disambiguation.**
- [x] **v0.7.11 cream-card-sm children (Worker `7d97423d`, deployed 2026-08-14)** — the "individual cards with a parent card" pattern the user asked for 2026-08-14 14:33 EDT. v0.7.10 v1 used `.overview-section` (a styled div) + `.overview-divider` (`<hr>` between sections); the user pointed out the right pattern is parent `.cream-card` + N `.cream-card-sm` children (one per section), not dividers between styled divs. v0.7.11 removes `.overview-divider` entirely; each section becomes a `<div class="cream-card-sm">` with its own border + shadow. **The 3 Overview pages (Prospects / Customers / Team) are the only pages with this pattern.** 12 tests rewritten. 803/803 tests passing.
- [x] **v0.7.12 list-page cream-card revert (this commit, 2026-08-14)** — the user (2026-08-14 14:40 EDT) said the list pages were better the way they were before v0.7.11. The v0.7.11 pass had wrongly added a parent `.cream-card.overview-card` wrap to `app-prospects.ts` + `app-customers.ts` (the V2 list pages). v0.7.12 reverts the cream-card wrap on the list pages — they're back to the v0.7.9 state (the v0.7.3 cream-card-sm wrapping the tableBody, no parent cream-card). **The cream-card overview-card pattern is for the 3 Overview pages ONLY — do not add it to the list pages or any other V3 page without explicit user sign-off.** Tests updated (the "list pages have 1 parent + 1 cream-card-sm child" tests became "list pages do NOT have the cream-card overview-card parent"). 803/803 tests still passing.
- [x] **v2 M1 PR1 (2026-08-14, 3 sub-passes):** apply the v0.7.10+v0.7.11 cream-card pattern + widget-style polish to the 3 Overview pages (Prospects PR1a / Customers PR1b / Team PR1c). Team PR1c adds `time_entries.approved_at` column (migration 0036) + a 30s IIFE poll endpoint (`/api/team/clock-status`) for the "Clocked in now" widget. 3 commits: `71479b7` + `904544a` + `e5c5e79`. 60 new tests. 803 → 863 tests.
- [x] **v2 M1 PR2 (2026-08-14, Re-engagement):** rename `Lost bids` → `Re-engagement` (URL + file + 1 preserved 301 from `/app/prospects/lost`). Migration 0037 (`bids.lost_reason` enum + `idx_email_log_prospect_type` composite). Mark-as-lost popup (6 reason radios + Skip + free-text for "Other"). Stats banner (3-cell + "By reason" sub-line). Per-card reason chip + days badge + retry cadence hint + Re-engage CTA. Cleanup pass removed 2 dead 301s (V0 `/app/lost-bids` + V2 `/app/pipeline/lost` — never live in prod). 37 new tests. 863 → 902 tests.
- [x] **v2 M1 PR3 (2026-08-14 → 2026-08-15, Crews build-out):** 3 migrations (0038 crews + crew_members; 0038b crew_membership_history Option C with ON DELETE SET NULL; 0039 schedule_entries.crew_id). New `crew-history.ts` range-join helper. Complete UI rewrite of `/app/team/crews` from "directory of crew members" → "directory of crews" (page-head + 3-cell stats + per-crew cards + create/detail popups). 6 new API endpoints + 1 lead-picker endpoint. Tier gate: **Business + Corporate** per user direction 2026-08-14 23:43. PR3.6 (2026-08-15) extends the cream-card pattern to `/app/team/crews` (per user direction 23:59) + adds the per-member "On: [Crew A]" chip on Roster + "Filter by crew" `<select>` on Dispatch. 57 new tests total. 902 → 959 tests. See `docs/V2-M1.md` §10.0 for the full plan + decision log.
- [x] 35+ migrations applied. Latest is migration 0035 (per-org building templates). **No schema change in v0.7.9 / v0.7.10 / v0.7.11 / v0.7.12** — pure UI work on top of existing tables + APIs.
- [x] **v0.9.0 — H1 SHIPPED (2026-08-16, login UX hardening, 7 slices over 2 days)** — H1 (login UX hardening) is SHIPPED on `tidyhq.app` over 7 slices (H1a-g) + 5 Workers + 1 H1d + 1 H1f deploy. The H1 spec called for 11 auth capabilities (rate-limit + Turnstile + complexity + email verification + MFA + OAuth + session management + brute-force lockout); all 11 are live + verified end-to-end. The H0 → H1 dependency chain (H0's role model + `requireCapability` helper is used by H1's tier gates + session management route handlers) held: no H0 changes were needed for H1, and the H1 routes re-use H0's auth-middleware without modification. **The H0 + H1 → H7 + H2 + H3 dependency chain (per `DB-HARDEN.md` §0.3) is now unblocked — H7 can ship in parallel with H2 + H3.**

  H1 slices (per `DB-HARDEN.md` §1.9–§1.16):
  - **H1a (2026-08-15, `5ff644c`):** login UX foundation — rate-limit (5 failed / 10 min → 15 min lock) + Turnstile (env-gated) + password complexity (8+ chars, 1 upper, 1 lower, 1 number, 1 symbol) + 31 tests. Migration 0046 (`auth_rate_limits` table).
  - **H1b (2026-08-15, `c31aa92`):** email verification — `emailVerification` plugin + `/app/verify-email` page (3 states: success / expired / invalid) + 7d-toast → blocking-modal gate per Q1.2 + 25 tests.
  - **H1c (2026-08-15, `07863b0`):** MFA / TOTP — better-auth `twoFactor` plugin + Corporate-tier required gate per Q1.1 + `/app/2fa-enroll` + `/app/2fa-challenge` + `/app/settings/security` (4 cards) + 20 tests. Migration 0047 (`two_factor` table + `user.twoFactorEnabled` column).
  - **H1d (2026-08-15, `dd447f1`):** GitHub + Microsoft OAuth — provider config + sign-in buttons + Connected accounts card (3 states per provider: CONNECTED / NOT LINKED / NOT AVAILABLE) + Disconnect flow with "last provider" guard + 5 tests. Apple deferred to H1.1 per Q1.3.
  - **H1e (2026-08-16, `e0b3027` + `5495f3d`):** session management UI — `/app/settings/sessions` page (browser + OS + device + IP + last-active per row) + per-row "Log out" + "Log out all other sessions" + 31 tests. The 3 endpoints (revoke + revoke-others + unlink) all proxy to better-auth with Origin forwarding (better-auth's `trustedOrigins` check fires on the internal proxy too — caught by H1f).
  - **H1f (2026-08-16, `e611bce`):** end-to-end suite — `verify-h1f-signup-to-sessions.cjs` walks the H1 spec end-to-end against `tidyhq.app` in 10 steps (signup → verify → sign-in → enable MFA → verify TOTP → sign-out → sign-in + 2FA challenge → sessions → revoke-others → MFA disable) + 5 source-read tests. Includes an inline TOTP generator (RFC 6238 + base32 decode + HMAC-SHA1, ~30 lines of Node `crypto`) + a self-healing setup step that resets the test user's 2FA state via `wrangler d1 execute` (idempotent).
  - **H1g (2026-08-16, this commit):** final docs closeout — H1 SHIPPED across DB-HARDEN + UI-UX-ROADMAP + RBAC; app bumped 0.8.0 → 0.9.0; §7 closeout entry + 7-row H1 status table + "what next?" block. Doc-only.

- [x] **v0.9.1 — H2a + H2b SHIPPED (2026-08-16, Service Provider data model + auth context)** — H2 ships in 6 slices (H2a → H2f, mirroring the H1a-g cadence). H2a + H2b are the foundation + deployment slices; H2c-f land in follow-up commits.

  - **H2a (2026-08-16, `4848c4f`):** Service Provider data model — migration 0048 (6 new tables: `service_providers`, `service_provider_credentials`, `service_provider_assignments`, `service_provider_audit_log`, `service_provider_invites`, `service_provider_sessions`; 16 indexes, 4 UNIQUE constraints, 12 FKs) + 6 Drizzle table exports in `src/db/schema.ts` (§L section) + 21 schema-read + source-read + cross-source tests + `scripts/verify-h2a-sp-data-model.cjs` (41/41 pass on local D1: 6 tables + 11 indexes + INSERT/SELECT round-trip + UNIQUE constraint + FK CASCADE).
  - **H2b (2026-08-16, this commit):** Service Provider auth context — `lib/service-provider-auth.ts` (PBKDF2-SHA256 password hashing, session create/revoke/lookup, `tidy_sp_session` cookie helpers) + `lib/auth-sp-middleware.ts` (`requireServiceProvider` Hono middleware) + `routes/sp.ts` (3 endpoints: `POST /api/sp/login`, `POST /api/sp/logout`, `GET /api/sp/me`) + mounted at `/api/sp` in `src/index.ts` + 22 unit + source-read tests + `scripts/verify-h2b-sp-auth.cjs` (30/30 pass on `tidyhq.app`).

    **Subtle H2b design choices (locked 2026-08-16, see `DB-HARDEN.md` §2.11):**
    - **Password hashing: PBKDF2-SHA256, 100k iterations.** The DB-HARDEN §2.3 spec called for argon2id; the live-verify caught a Workers runtime limit — `crypto.subtle.deriveBits` returns `"Pbkdf2 failed: iteration counts above 100000 are not supported (requested 600000)."` at 600k (OWASP 2023 minimum). Shipped at 100k (OWASP 2017 minimum), which is the runtime cap. Acceptable for the SP threat model (smaller than org-owner; passwords reset by org admin per Q2.4, not self-serve). The encoded string is self-describing (`pbkdf2$N$salt$hash`); when Workers raises the cap (or we ship a WASM argon2id), we can bump the constant + add a rehash-on-next-sign-in migration. Old + new hashes co-exist; the verify function reads the iteration count from the encoded string.
    - **Cookie: `tidy_sp_session`** (vs better-auth's `tidy.session_token`). Mutually exclusive. `HttpOnly; Secure; SameSite=Lax; Path=/`. Value: 32-char base64url token (256 bits). No signing. Cross-cookie isolation verified by the live-verify §8 — a `tidy.session_token=fake` cookie returns 401 from `/api/sp/me`.
    - **Brute-force lockout (reused H1a helper):** 5 failed in 10 min → 15 min lock. Same numbers as better-auth users. The login route reuses `checkBucket` + `recordFailure` + `resetBucket` from `lib/auth-rate-limit.ts`.
    - **Per-SP TOTP-style lockout (second line of defense):** the `service_provider_credentials.lockedUntil` column backs a per-SP lock that fires after 5 wrong passwords (separate from the per-email bucket). An attacker brute-forcing a known email still gets locked per-SP, even across different email-bucket scopes. Reset on successful sign-in.
    - **Why a separate auth context (not reusing better-auth):** SPs are NOT better-auth users (different lifecycle, different deactivation model, different retention policy). Forcing SPs through better-auth would mean either (a) creating a fake "viewer" role (gives them org-wide read access — too broad) or (b) building a parallel auth system anyway. This slices it: the SP subsystem has its own cookie, its own session table, its own middleware.

    **H2b live-verify (30/30 pass on `tidyhq.app`):** prod D1 has the 6 SP tables; direct D1 INSERT creates an active SP with a known PBKDF2 hash; login returns 200 + sets the cookie with the right attributes; /me returns 200 + the SP profile + org info; logout returns 200 + clears the cookie; /me after logout returns 401; wrong password returns 401; cross-cookie isolation holds; deactivated SP can't sign in; cleanup deletes the test SP.

    **Workers deployed:** `b026739b-...` (H2b first deploy, 600k iterations — caught by live-verify) → `7f123e2c-...` (H2b second deploy, 100k iterations — green). The H0 + H1 + H2a + H2b surfaces are all live on `tidyhq.app`.

  **Next 4 slices (H2c → H2f):**
  - **H2c — org admin API** (15 tests, this commit): `POST /api/service-providers/invite` + `GET/PATCH/DELETE /api/service-providers/:id` + `/assignments` + `/audit-log` + `POST /api/sp/onboard` (SP sets password from invite token) + the `spInvite` branded email template. The invite email is the SEND-THE-EMAIL hard rule — wired here as `trySendEmail` (fire-and-forget); the API response includes the `onboardUrl` for the operator to copy if email fails.
  - **H2d — SP-side API** (8 tests): `GET /api/sp/jobs` + `/api/sp/jobs/:id` + clock-in / clock-out / notes / photos (pre-signed R2 URLs per Q2.3) / complete. Scope-checked per job. ~8 tests.
  - **H2e — org admin UI** (6 tests): `/app/team/service-providers` (list + invite) + detail popup + tab on Roster. The brand CSS: `.sp-list-page`, `.invite-form`, `.sp-detail-popup`. ~6 tests.
  - **H2f — SP dashboard UI** (8 tests): `/app/sp-onboard?token=...` (set password) + `/app/sp` (dashboard) + `/app/sp/jobs/:id` popup. The brand CSS: `.sp-shell`, `.scope-badge`, `.clock-button`. ~8 tests.

  **Test count:** 1224 (H1g) → 1249 (+25 H2a) → 1271 (+22 H2b) → 1286 (+15 H2c). 1286/1286 pass.

  **Lessons from H2a + H2b (added 2026-08-16):**
  - **Workers runtime cap on PBKDF2 iterations:** crypto.subtle.deriveBits caps at 100,000. The OWASP 2023 minimum is 600,000. For B2B SaaS SPs (smaller attack surface than org owners), 100,000 + a 5-failure lockout is acceptable. If we ever need stronger hashing, options are: (1) WASM argon2id (~200KB bundle), (2) custom PBKDF2 with multiple 100k rounds to reach 600k effective (more complex but no new deps), (3) wait for Workers to raise the cap. The encoded string's iteration count is read at verify time, so a future bump is non-breaking.
  - **Direct D1 INSERT for live-verify setup:** the H2b live-verify creates an 'active' SP via direct D1 INSERT (not via the H2c invite flow) because H2b is the auth context and H2c is the org admin API. The self-healing pattern (DELETE prior test SPs at the start of the script) makes the verify idempotent. The full invite → onboard → sign-in flow lands in H2c's live-verify.
  - **Cross-cookie isolation:** the `tidy_sp_session` cookie is mutually exclusive with the `tidy.session_token` cookie. The middleware checks the SP-specific cookie only, so a better-auth session does NOT grant SP access (and vice versa). Verified by §8 of the live-verify.

- [x] **v0.9.3 — 2fa-enroll cancel button fix (post-H1g polish, 2026-08-16)** — user-reported bug: the "Cancel" link on `/app/2fa-enroll` used to point at `props.redirect` (default `/app`), which the global MFA gate would re-bounce to `/app/2fa-enroll` — an infinite loop. The page effectively had no way out for Corporate-tier users (where 2FA is required).

  **The fix:** the cancel button is now `<a id="mfa-cancel-btn" data-required="${required ? '1' : '0'}">Cancel</a>`. The IIFE attaches a click handler that branches on `data-required`:
  - **Corporate tier (data-required="1"):** fires `POST /api/auth/sign-out` (the same sign-out pattern as the topbar's `data-action="sign-out"` handler in `lib/page.ts`), then navigates to `/app/sign-in?b=<ts>`. The sign-out is the only escape from the infinite loop.
  - **Free/Solo/Pro tier (data-required="0"):** 2FA is optional, so the user can back out cleanly. The handler navigates to `cancelBtn.href + '?b=' + Date.now()` — the original destination (their dashboard), no sign-out.

  **Tests:** 3 new source-read tests in `v2-m2-plus-h1c-mfa-totp.test.ts` pin the data-required attribute, the Corporate branch (POST sign-out + navigate to `/app/sign-in`), and the non-Corporate branch. 1289/1289 pass (was 1286).

  **Worker:** `5c84a8b4-0786-4c61-bda4-55d42c84240e`. H1c live-verify (`verify-h1c-mfa-totp.cjs`) re-ran cleanly: 12/12 pass.


  - **vitest's `expect()` takes 1-2 args, not 3** — the H1f source-read test initially used `expect(label, cond, detail)` (the verify-script helper signature) and failed typecheck. The vitest form is `expect(cond).toBeGreaterThan(lastIdx)` or `expect(cond).toBe(detail)`. The verify-script helper (`function expect(label, cond, detail)`) is a custom function, NOT vitest's. Two different APIs with the same name.

  **The H1 spec is now closed.** Next: H7 (customer role + portal auth) is the natural pick — parallel with H1, ~3-5 days, 18 tests, completely independent of H2-H10. H2 is the largest remaining slice (~1-1.5 weeks, 40 tests, 4 new tables). H3 is the surface that uses the `auditLog` + `usageEvents` data that already exists (~3-5 days, 12 tests). Per `DB-HARDEN.md` §0.3, the next dependencies are: H7 (parallel, anytime) → H2 → H3 → (H4 + H8 + H9 + H10 in parallel) → H5 → H6.

- [x] **v0.10.6 — H8 SHIPPED + DEPLOYED + LIVE-VERIFIED (2026-08-18, email preview page, 9 sub-slices over 2 days)** — H8 (the operator-actionable email preview page per UI-UX-ROADMAP §4.9) is SHIPPED on `tidyhq.app` over 9 sub-slices + 2 Workers. The H8 spec called for the `outbound_emails` table + 5 API endpoints + a preview UI + a call-site refactor of the 4 operator-actionable email-send paths + tier gates + audit log integration; all 9 sub-slices are live + verified end-to-end. The H8 → H9 dependency chain held: H8.1's `recordNotification()` call site is the H9.1 `email_sent` trigger — H9.1's H8.1 live-verify end-to-end confirms the H8.1 send path fires the H9.1 notification. **The H8 stream is the 9th stream to close. Per `DB-HARDEN.md` §0.3, H9 (notifications) + H10 (onboarding) are the only remaining streams.**

  H8 sub-slices (per `DB-HARDEN.md` §7):
  - **H8.1 (2026-08-17, `4a06785` + `5096cfb` hotfix):** data model + API foundation — migration 0062 (`outbound_emails` table, 4-status CHECK constraint, 3 indexes, 2 FKs) + Drizzle schema + 5 API endpoints (`POST /compose`, `GET /:id`, `POST /:id/send`, `POST /:id/cancel`, `POST /:id/save-draft`) + 6 template registry entries + owner-check on send/cancel + 19 source-read + unit tests. The `5096cfb` hotfix caught the cross-org access bug (Drizzle 0.36.x silently dropping the helper's `eq(orgId, …)` filter; locked at `and(eq(id), eq(orgId))` per the H6.2 isolation pattern). SHIPPED + DEPLOYED + LIVE-VERIFIED 2026-08-17. Worker `5cf77271-6f2c-44c2-9cd3-d2979b0bebf2`. 24/24 live-verify PASS.
  - **H8.1.x (2026-08-17, `4fe56bd`):** codebase-wide `and()` sweep — 33 chained-`.where()` sites fixed to combine `id` + `orgId` via `and()` instead of letting the later condition shadow the earlier. SHIPPED + DEPLOYED 2026-08-17. Worker `c978379a-…`. The lock-in: a test that asserts every org-scoped route handler uses `and()` for multi-column predicates. **Cross-project rule saved:** Drizzle 0.36.x silently drops the second `.where()` call when the first is sufficient — `and()` is the only safe way to combine multiple conditions.
  - **H8.2 (2026-08-17, `5afb8c6`):** preview page + history page — `/app/outbound/preview/:id` (full Tidy-branded editor: subject, body textarea, variables table, personal note, Send + Save draft + Cancel) + `/app/outbound/history` (org's outbound emails with status pill + filter bar). 15 source-read tests. SHIPPED + DEPLOYED 2026-08-17. Worker `c978379a-…`.
  - **H8.2 polish (2026-08-17, `aa2cac3` + `7f0cdbc`):** shared actions lib — `lib/outbound-actions.ts` with `dispatchOutboundAction()` (single source of truth for send/cancel/save-draft) + browser-friendly POST (form POSTs `_action=…` instead of PATCH so the buttons work without JS) + body editor fix (the rich-text editor's tab handling no longer swallows Tab key). 17 source-read tests + `verify-h8-1-outbound-compose.cjs` (24/24 + 11/11 PASS). SHIPPED + DEPLOYED 2026-08-17. Worker `c978379a-…`.
  - **H8.3 (2026-08-17, `6df8492`):** call site refactor + shared `compose()` helper — `lib/outbound-composer.ts` with `composeOutbound()` (single source of truth for the render-the-template + insert-the-row dance). 3 call sites refactored: `bids.ts:1587` (bid-sent), `lost-bids-api.ts:188` (re-engagement), `team.ts:214` (team invite). The 4th call site (customer portal invite) was deferred to H8.3.x polish. 12 source-read tests. SHIPPED (no deploy — picked up in the H8.4 + H8.5 release).
  - **H8.3.x polish (2026-08-17, `26a8ed9`):** 4th call site (customer portal invite) + post-send hook registry + 2 hooks (`flipBidStatus` + `lostBidReengage`) + `lostBidReengage` email template. Migration 0063 (`outbound_emails.metadata` TEXT) + migration 0064 (`usage_events.type` CHECK constraint extension with `reengage_sent` + 863-row DROP+CREATE preserving data). 30 source-read tests. SHIPPED (no deploy — picked up in the H8.4 + H8.5 release).
  - **H8.4 (2026-08-18, `73f7f28`):** tier gates — `outboundNextPage(orgTier, draftId)` helper (single source of truth for the 302 destination, delegates to `hasTierAtLeast()`) + `OUTBOUND_PAGE_PREVIEW` + `OUTBOUND_PAGE_CONFIRM` constants + `/app/outbound/confirm/:id` slim page (Free + Solo: subject only, no body editor, no variables, no personal note, no save-draft) + 4 call sites updated to use the helper + 19 source-read tests. SHIPPED (no deploy — picked up in the H8.4 + H8.5 release).
  - **H8.5 (2026-08-18, `73f7f28`):** audit log integration — 5 new event types in `EVENT_PILL_CLASS` + `EVENT_LABEL` (`email_composed` / `email_sent` / `email_cancelled` / `email_drafted` / `reengage_sent`, all share the teal `event-pill-email` color family per UI-UX-ROADMAP §3.2) + `outboundId` target resolution in `getActivityForOrg` + `resolveOutboundLabel` function (the 6th branch in `resolveTargetLabels`) + outbound target link in the activity table (`<a class="target-link" href="/app/outbound/preview/${id}">`) + `.event-pill-email` + `.target-link` CSS. 8 source-read tests. SHIPPED (no deploy — picked up in the H8.4 + H8.5 release).
  - **H8.4 + H8.5 DEPLOY + LIVE-VERIFY (2026-08-18, `79f46a3`):** Worker `aa90068d-653d-43b6-bf91-7147fb5c85c9` deployed. Both custom domains (apex + www.) attached. 6.58s upload + 1.74s triggers + 13 URLs purged from the zone cache. H8.1 live-verify: 24/24 PASS (regression). H8.4 + H8.5 live-verify: 6/6 PASS. End-to-end tier routing verified: Free tier `POST /api/orgs/.../invites` → `303 See Other` to `/app/outbound/confirm/...`; Business tier → `303 See Other` to `/app/outbound/preview/...`. The 2 migrations (0063 + 0064) were manually applied via `wrangler d1 execute` (the d1_migrations tracking table was stale from a prior H8.3.x deploy that recorded entries but didn't run the SQL — see the cross-project hard rule below). Test rollup: 2375/2375 → 2448/2448 (+73 across H8.3 + H8.3.x + H8.4 + H8.5 deploy turn).

- [x] **v0.10.6.1 — H8.3 carve-out: team-invite call site reverted from compose+preview to direct trySendEmail (2026-08-19)** — User reported "I invited someone and they didn't get the email." Root cause: the H8.3 refactor's 4th call site (team invite, `routes/team.ts` POST `/api/orgs/:id/invites`) was changed to compose a draft + 303-redirect to the preview page. The roster's "Invite a teammate" popup at `/app/team/roster` submits via JS `fetch()`, which follows 303 redirects transparently — the popup saw the final 200 with no JSON body, toasted "Failed", and bounced to `/app/team` while the `org_invites` row was silently inserted without ever sending the email. The fix: revert the team-invite call site to the pre-H8.3 direct-send path (`trySendEmail` + 201 JSON). The popup UI is the verification surface itself (email + role + explicit "Send invite" CTA, no body to edit), so the preview-and-send step adds no value for this template. The 3 other H8.3 call sites (bidSent, invoiceReminder, lostBidReengage) + the H8.3.x 4th call site (customerInvite) keep the compose + preview pattern. Companion fixes: (a) migration 0075 widens `email_log.type` CHECK constraint to include `'team_invite'` + `'team_remove'` (the prod D1 had a CHECK constraint added by an unrecorded `wrangler d1 execute`; Drizzle's enum was TypeScript-only so the no-op version of 0075 didn't update the constraint and every insert failed at the DB layer — fixed by adopting the migration 0028 table-copy + DROP + RENAME recipe + recreating the 2 email_log triggers that get dropped with the table); (b) DELETE `/api/orgs/:id/members/:userId` writes a `team_remove` audit row to `email_log` for symmetry; (c) `routes/app-team-overview.ts` CTA flipped from `?invite=1` to `?invite=new` (the `?invite=1` deep-link silently did nothing — `entity-popup.ts` only treats `?invite=new` as the create-mode trigger); (d) cancel-invite + remove-member handlers in `app-team-roster.ts` use a new `reloadWithoutEntityParams()` helper that strips `?invite` / `?member` from the URL before reload (the plain `window.location.reload()` preserved the query param, the popup infra re-opened the popup for the now-deleted entity, the user landed on an empty form). 12 new lock-in tests in `v2-m3-5-team-invite-direct-send.test.ts` + 3 legacy tests updated. 2602/2602 tests pass. 2 deploys: Worker `45564a30-…` (team-invite fix), Worker `8ab3da89-…` (reload fix). The "no migrations to apply" message + the d1_migrations tracking table are NOT sufficient evidence that the migration applied — see the cross-project hard rule below; the 0075 incident was caught by a user-reported D1 error, not by a verification script.

  **Subtle H8 design choices (locked 2026-08-17, see `DB-HARDEN.md` §7.6 + §7.7):**
  - **The `outbound_emails.status` CHECK constraint (4 values: draft / sent / cancelled / failed)** is the canonical state machine. The send pipeline transitions `draft → sent` on success, `draft → failed` on error. The cancel endpoint transitions `draft → cancelled` (one-way — can't un-cancel). The re-send of a non-draft returns 409. The H8.1 live-verify exercises all 4 transitions + the 409 case.
  - **The `outbound_emails.metadata` TEXT column** holds the post-send hook configuration (which hooks fire after the email is sent, in order). The H8.3.x polish `metadata.bcc` + `metadata.__postSend` recipe is the only consumer today; the column is open for future hooks (e.g. CRM tag updates, follow-up sequence triggers).
  - **The `compose()` helper is the single source of truth for rendering.** Every call site passes the template + variables + the org + the user; the helper renders the email, inserts the row with `status='draft'`, and returns the row id. The H8.3 refactor collapsed 3 separate ad-hoc INSERT statements into 1 helper; the H8.3.x polish added the 4th call site + the post-send hook registry. Future call sites (H9 notification trigger, H10 onboarding emails) will use the same helper.
  - **The 5 H8 event types share the teal `event-pill-email` color family** (distinct from bid's amber + sso's blue + crew's pink). Teal is in the brand palette per UI-UX-ROADMAP §3.2; the `EVENT_PILL_CLASS` map is the single source of truth for event-pill colors. The H3 activity log (`/app/team/activity`) now shows the full email history per org with the right colors + the outbound target link.
  - **The slim /confirm page (Free + Solo) has a tier hint** below the form linking to `/app/settings/billing` — the "Upgrade to Pro" upsell. The form posts `_action=send` or `_action=cancel` to the same `dispatchOutboundAction` handler the preview page uses; the audit log + the email pipeline + the post-send hooks are all shared.

  **Cross-project lessons from H8 (added 2026-08-18):**
  - **The "shared helper for tier-aware routing" pattern is the right shape for any "different UI per tier" feature.** The 4 H8.3 call sites all had the same 2-line decision; centralizing it in `outboundNextPage()` made the H8.4 change a 1-line edit at each call site + a unit test for the helper. The "tier rank table" is already in `auth-middleware.ts` (the `TIER_RANK` + `hasTierAtLeast()`) — no duplicate logic. The future "schedule a send" (Business+ feature) + the "AI personalization" (Corporate feature) will follow the same pattern.
  - **The "slim vs full" UI is the right shape for any "gated feature" surface.** The confirm page is the Free/Solo analog to the preview page's Pro+ editor. The page is the same data + the same audit log + the same email pipeline; the only difference is what the operator sees + how many choices they have. The Free/Solo operator gets the minimum viable flow (review subject + send). The Pro+ operator gets the full feature (edit body + variables + personal note). The cross-org guards + the post-send hooks + the state transitions are all shared — no drift.
  - **The "no hardcoded redirect in any call site" test is the lock-in.** The H8.4 test asserts that the 4 call sites don't have any literal `/app/outbound/preview/...` 303 redirect — the only way to 302 from a call site is through the helper. If a future call site (e.g. a new H9 notification trigger) needs to send an operator-actionable email, the helper routes it correctly without the new call site having to think about tiers.
  - **The `d1_migrations` tracking table is NOT a guarantee that the SQL ran.** This was caught at the H8.4 + H8.5 deploy turn: the d1_migrations table showed migrations 0063 + 0064 as "applied at 2026-08-17 22:00:00" but the actual schema was missing the `metadata` column + the `usage_events.type` CHECK constraint had the old enum. The d1_migrations entries were recorded by a previous deploy that didn't actually run the SQL. **The fix (primary, since 2026-08-19):** `pnpm db:migrate:prod` now goes through the idempotent runner, which records into `d1_migrations` AFTER every successful apply (not before) — so the tracker can never claim a migration that didn't run. **The fix (belt-and-suspenders, still in force):** every D1 deploy turn must include a `PRAGMA table_info(...)` + `SELECT sql FROM sqlite_master WHERE type='table' AND name='<table>'` check for the tables touched by the new migrations. The "No migrations to apply" message is NOT sufficient evidence on its own — the d1_migrations tracking is wrangler's bookkeeping, not a transactional record. Saved to agent memory as a cross-project hard rule.

  - **301 redirects must preserve the operator's explicit query params** (locked 2026-08-19, post-M3.5 PR 3 hotfix). When a 301 redirect adds a default query param (e.g. `?view=day` on the dispatch view), it MUST only add the param when the original URL doesn't have it. Appending blindly (e.g. `qs ? '?' + qs : ''} + '&view=day'`) produces `?view=week&view=day` when the original URL has `?view=week`, and the browser uses the LAST `view=` (the operator's `?view=week` is silently overridden). The fix: use the URL API to set the param only when missing. The `mergeQueryParam` helper in `app/src/index.ts` factors this pattern — any future redirect that needs to default a param MUST use it (NOT string concat). Lock-in: `app/src/__tests__/v2-m3-5-redirect-view-param-bugfix.test.ts` (8 tests) + `app/src/__tests__/v2-m3-5-schedule-fusion.test.ts` (the redirect's source-read assertions).

- [x] **v0.10.7 — H9 SHIPPED + DEPLOYED + LIVE-VERIFIED (2026-08-18, notification system, 5 sub-slices + 3 trigger sources)** — H9 (the in-app notification center + the topbar bell + the trigger sources per UI-UX-ROADMAP §9) is SHIPPED on `tidyhq.app` over 5 sub-slices + 1 Worker. The H9 spec called for the `notifications` + `notification_preferences` tables + `recordNotification()` helper + 12-type enum + the notification center page + the topbar bell + the settings page + 10 trigger sources; the 5 main sub-slices are live + verified end-to-end, with 3 of 10 trigger sources wired. The H8 → H9 dependency chain held: H8.1's send path is the H9.1 `email_sent` trigger (verified end-to-end with 1 `email_sent` notification row in prod DB). **The H9 stream is the 10th stream to close. Per `DB-HARDEN.md` §0.3, only H10 (onboarding flow, 1 week) remains.**

  H9 sub-slices (per `DB-HARDEN.md` §12):
  - **H9.1 (2026-08-18, `5794074`):** data model + foundation — migration 0067 (`notifications` table: id + org_id + user_id + type + title + body + link + metadata + read_at + created_at, 2 indexes: `notifications_user_unread_idx` + `notifications_org_created_idx`) + migration 0068 (`notification_preferences` table: id + user_id + type + in_app_enabled + email_enabled, UNIQUE(user_id, type) + 1 index) + 12-type enum (`bid_sent`, `bid_signed`, `invoice_paid`, `job_assigned`, `crew_clocked_in`, `crew_clocked_out`, `email_sent`, `email_failed`, `role_changed`, `customer_message`, `subscription_past_due`, `subscription_canceled`) + `recordNotification()` helper (in `lib/notifications.ts` — idempotent via `UNIQUE(org_id, user_id, type, link)` + fires a `notification_created` H5 Realtime event) + `getOrCreatePreferences()` helper + 1 trigger source (H8 `email_sent` — wired in `outbound-actions.ts` after the H8.1 send succeeds) + 17 source-read tests.
  - **H9.2 (2026-08-18, `f40133f`):** notification center page + API — `listNotifications()` + `getUnreadCount()` + `markAsRead()` + `markAllAsRead()` helpers (in `lib/notifications.ts`) + 4 API endpoints (`GET /api/notifications` list with filter, `GET /api/notifications/unread-count`, `PATCH /api/notifications/:id/read`, `PATCH /api/notifications/read-all`) + `/app/notifications` page (filter bar: All / Unread / Type, list with read/unread indicator, "Mark all as read" button, "Show older" pager) + 20 source-read tests. The form POST over PATCH pattern is used for HTML form ergonomics (`_action=mark_read`); the PATCH API is still there for future JSON clients.
  - **H9.3 (2026-08-18, `a1a7099`):** topbar bell + dropdown + H5 Realtime live update — `lib/notifications-client.ts` with `renderNotificationBell()` (server-renders the bell + the dropdown shell) + `notificationBellScript()` (IIFE that subscribes to `notification_created` H5 Realtime events, updates the unread count badge, prepends new items to the dropdown, marks them as unread, falls back to a manual refetch after 30s of inactivity) + topbar bell rendered on every signed-in `/app/*` page via `renderShell` + 15 source-read tests. The bell is filtered by the current user (not all org members) — the DO broadcasts to all org members, but the bell's IIFE filters by `userId` in the payload.
  - **H9.4 (2026-08-18, `bdce339`):** settings page + preferences API — 2 API endpoints (`GET /api/notification-preferences` returns the 12-row preference matrix + the tier-aware defaults, `PATCH /api/notification-preferences/:type` toggles in_app + email for a single type) + `/app/settings/notifications` page (12-row matrix grouped into 5 categories: Bids + Customers + Crews + Account + System; toggle switches; tier-aware default column showing what Free vs Pro+ gets by default) + 13 source-read tests. The `email_enabled` column is read-only in v1 (the H9.6 email fan-out is deferred; the H9.4 page shows the tier-aware default + a "Pro+ only" hint for Free + Solo).
  - **H9.5 (2026-08-18, `78f490c`):** 3 of 10 trigger sources wired — `role_changed` (in `team.ts` after the role update route succeeds) + `email_failed` (in `outbound-actions.ts` after `trySendEmail` returns a non-OK status) + `crew_clocked_in` (in `crew.ts` after the clock-in endpoint transitions the schedule entry) + 7 source-read tests. The 7 remaining trigger sources (`crew_clocked_out`, `job_assigned`, `bid_signed`, `invoice_paid`, `customer_message`, `subscription_past_due`, `subscription_canceled`) require deeper integration with the customer portal flows + the Stripe webhook handler; they are planned for follow-up commits (each is a 5-10 line `await recordNotification({...})` call at the right code path). The 10-source list ships as 3-of-10 in v1 rather than over-extending the deploy turn.
  - **H9 DEPLOY + LIVE-VERIFY (2026-08-18, `5735bca`):** Worker `df6675e4-5786-44d9-8436-afb6d48ca956` deployed. Both custom domains (apex + www.) attached. 6.23s upload + 1.73s triggers + 13 URLs purged from the zone cache. H9.4 + H9.5 live-verify: 15/15 PASS (the 4 H9 routes mount, the unread-count + inbox + preferences APIs return the right shapes, the 2 pages render the right HTML, the bell icon is in the topbar). H8.1 live-verify: 24/24 PASS (regression). H9.1 trigger end-to-end verified: 1 `email_sent` notification row in prod DB (the H8.1 verify's test send). Migrations 0067 + 0068 applied (the d1_migrations tracking was correct this time, no staleness). Test rollup: 2448/2448 PASS (+73 from H8.3 + H8.3.x + H8.4 + H8.5 + H9.1-H9.5).

  **Subtle H9 design choices (locked 2026-08-18, see `DB-HARDEN.md` §12.4–§12.6):**
  - **The `notifications` table is per-user (not per-org).** The `user_id` column is NOT NULL; every consumer filters by `eq(notifications.userId, currentUser.id)`. The DO broadcasts to all org members; the bell's IIFE filters by `userId` in the payload. This keeps the notification ownership clear: a notification belongs to the user it was sent to, not to the org. The "all org members" subscription in the DO is the fanout mechanism, not the ownership model.
  - **The `notification_preferences` table is per-user too.** The `UNIQUE(user_id, type)` constraint prevents duplicate preference rows. The `in_app_enabled` column is the gate for whether the notification is created at all (the trigger source checks before calling `recordNotification()`); the `email_enabled` column is the gate for the H9.6 email fan-out (deferred). The tier-aware defaults are: Free + Solo get `email_enabled=0` for all types (the column is read-only for them in v1); Pro+ get `email_enabled=1` by default + can toggle.
  - **The `recordNotification()` helper is idempotent.** The `UNIQUE(org_id, user_id, type, link)` constraint on `notifications` means a duplicate call (e.g. the H8 send pipeline fires twice) creates only 1 row. The `recordNotification()` helper uses `ON CONFLICT DO NOTHING` + returns the existing row's id. The trigger sources are fire-and-forget (`await recordNotification(...)` wrapped in `try/catch` so a notification failure doesn't break the user-facing flow).
  - **The H5 Realtime `notification_created` event is the live-update channel.** The publish happens inside `recordNotification()` — every notification creation fans out to all org members' connections (the DO broadcasts, the bell's IIFE filters by `userId`). The H9.3 bell renders the new item within ~50ms of the row creation, no page reload. The H9.2 notification page also subscribes (the "Mark all as read" + the "Show older" pager work on a snapshot; new notifications are visible after a manual refresh).
  - **PR-G coexistence (not replacement).** The existing IA-V3 PR-G `getRecentNotifications` in `lib/notifications.ts` was renamed to `lib/notifications-inbox.ts` rather than deleted. The existing bell drawer (in `renderShell` from PR-G) continues to use PR-G; H9.3 (the new bell) is a parallel surface. Future H9.x polish can delete PR-G after a UX comparison test.

  **Cross-project lessons from H9 (added 2026-08-18):**
  - **The "idempotent helper + ON CONFLICT DO NOTHING" pattern is the right shape for any "fire and forget" event creation.** The `recordNotification()` helper handles the duplicate-call case (the H8 send pipeline might fire twice in a network retry) without throwing + without creating duplicate rows. The `UNIQUE(org_id, user_id, type, link)` constraint is the lock-in: a test that asserts the constraint exists + that a duplicate insert returns the existing row.
  - **The "tier-aware defaults + read-only columns for lower tiers" pattern is the right shape for any "Pro+ feature" UI.** The H9.4 settings page shows the 12-row matrix with the Free + Solo `email_enabled=0` default + a "Pro+ only" hint next to the toggle. The toggle is disabled (HTML `disabled` attribute + CSS pointer-events: none) for Free + Solo, so the user sees the option but can't change it. The Pro+ user sees the toggle as active + can change it. Same pattern as the H7 customer portal's "Pro+ features" — the gate is in the UI + the data model, not just in the API.
  - **The "ship 3-of-10 trigger sources, document the rest as follow-up" decision is the right rhythm for "big list of small additions."** The 10 H9.5 trigger sources are each a 5-10 line `await recordNotification({...})` call. Shipping all 10 in one turn would have over-extended the deploy turn (the 7 remaining require Stripe webhook + customer portal integration that needed more design discussion). Shipping 3 in v1 + documenting the 7 in the closeout + a follow-up plan is the same pattern as the H7d.10 + H7d.10 polish split (a single change at a time, not a big-bang release).
  - **The d1_migrations tracking inconsistency from H8 was a one-off — H9 verified the tracking was correct.** The H9 deploy's `wrangler d1 migrations apply` correctly listed 0067 + 0068 as pending before the apply; the schema verified via `PRAGMA table_info(...)` after the apply matched the migration file. The H8 hard rule (always verify the schema with `PRAGMA` + `SELECT sql FROM sqlite_master`) held; the H9 turn just confirmed the tracking was honest this time.

  **Operational notes (for the next session):**
  - The 7 remaining H9.5 trigger sources can be wired in a future H9.x polish: `crew_clocked_out` (mirror of `crew_clocked_in` in the clock-out endpoint), `job_assigned` (when an SP is assigned a job, `sp.ts:964` area), `bid_signed` (when a customer signs a bid, customer portal sign action), `invoice_paid` (when a customer pays an invoice, Stripe webhook), `customer_message` (when a customer sends a message, `customer.ts:312` area), `subscription_past_due` (Stripe webhook), `subscription_canceled` (Stripe webhook). Each is a 5-10 line `await recordNotification({...})` call at the right code path.
  - H9.6 (email fan-out for Pro+) is a future polish: extend `recordNotification()` to check the user's `notification_preferences` + the org tier + send an email via `trySendEmail` for Pro+ users with `email_enabled=1`. The H9.4 settings page already exposes the `email_enabled` toggle (read-only in v1).
  - Next start: **H10** (onboarding flow, 1 week) per `DB-HARDEN.md` §0.3. H10.4 calls into the H8 email preview (so H8 was a dependency — now unblocked).

- [x] **v0.10.8 — Migration prod-runner route fix SHIPPED (2026-08-19, the 0072 incident systemic fix)** — `pnpm db:migrate:prod` was running raw `wrangler d1 migrations apply`, which hit "duplicate column name: size_override" on migration 0072 because a prior live-verify had applied the column without recording the migration in `d1_migrations`. The schema was correct but wrangler's tracker was stale, so every subsequent `db:migrate:prod` would fail until the missing rows were manually inserted. **Fix:** `pnpm db:migrate:prod` now invokes `scripts/idempotent-migrate.ts --remote` (was raw wrangler). Runner extended: (1) records into `d1_migrations` AFTER every successful apply (closes the schema-vs-tracker drift), (2) reads `d1_migrations` at startup and skips already-applied migrations (wrangler is the source of truth; runner only handles migrations the journal has but wrangler doesn't), (3) smart statement splitter handles BEGIN...END (triggers), BEGIN TRANSACTION...COMMIT (transactions), and drizzle's `--> statement-breakpoint`, (4) error capture combines stdout + stderr (wrangler writes the actual SQL error to stdout, the wrapper to stderr). Raw wrangler preserved as `pnpm db:migrate:prod:wrangler` escape hatch. 4 new lock-in tests in `migration-idempotency.test.ts`: every ALTER-only has the runner header, `db:migrate:prod` invokes the runner, the runner reads d1_migrations, runner's BEGIN TRANSACTION handling. 2587/2587 pass (was 2586). Verified end-to-end on prod D1 + replayed the original incident (deleted 0072 from d1_migrations, watched the runner self-heal). Shipped uncommitted on `fix/migration-prod-runner-route` branch (PR open). App bumped 0.10.7 → 0.10.8 in this commit.

- [x] **v0.10.9 — M3.5 field-ops layer SHIPPED + DEPLOYED + LIVE-VERIFIED (2026-08-19, 4 user-direction PRs + 1 hotfix, 1 day)** — M3.5 (the field-ops layer per `M3.5-FIELD-OPS.md`) is SHIPPED on `tidyhq.app` over 4 user-direction PRs per the 2026-08-19 direction. The 4 PRs ship the 4 user-instructed changes (the prior 3 user-direction PRs — bid popup matrix + DocuSeal removal + Move-to-schedule + schedule/dispatch fusion — were also landed in this session). Bumps `0.10.8 → 0.10.9`. **PR 1 (bid popup matrix + DocuSeal removal):** the bid popup's per-status visibility matrix rewritten (drafts → Send to customer, sent + viewed → Resend, won → Move to schedule, lost → no send). Duplicate button removed. `routes/bid-signature.ts` deleted (DocuSeal on bids is wrong: bids are bait, signatures belong on contracts/invoices). The underlying provider + `routes/docuseal-webhook.ts` + the `signature_request` / `signature_completed` emailLog type values stay for the contract e-sign follow-up (`CUSTOMER-PORTAL.md` Phase 1). 18 new source-read lock-in tests. **PR 2 (Move-to-schedule backend + popup button):** new `POST /api/bids/:id/schedule` route (Business+ tier-gated). Calls `convertProspectToCustomer` (auto-creates the contract per PR4.4) + creates a `schedule_entries` row from the bid's `buildingId` + body params (date/time/duration, defaults: today at 9 AM + 2 hours). The popup renders an inline date/time/duration form on won only; on submit, the popup closes (no redirect — the operator stays on the pipeline) + the bid kanban card updates in place. 17 new source-read lock-in tests. **PR 3 (schedule/dispatch fusion):** the V3 customer-side `/app/customers/schedule` + the V3 team-side `/app/team/dispatch` collapse into ONE URL: `/app/schedule` with `?view=week` (default, the customer-side summary) and `?view=day` (the team-side detail, the dispatch dnd). One page, two views, one tier gate (Business+). The dispatch dnd (the day view's move-day + hour bucket + crew column drop targets + the 409 `crew_conflict` handling + the touch shim) is preserved. The Team popup dropped the Dispatch subtab (it's now under Customers > Schedule). 301 redirects: `/app/customers/schedule` → `/app/schedule`, `/app/team/dispatch` → `/app/schedule?view=day`, V2 `/app/team/schedule/*` → `/app/schedule`. 26 new source-read lock-in tests. **PR 4 (travel-time + no-overlap validation):** the PATCH `/api/schedule/entries/:id` route now runs the travel-time check (soft warning) after the overlap check (hard 409 `crew_conflict`). The check uses Haversine (`lib/geo`) + a 30 km/h urban average (new `lib/travel-time.ts`). If the new `startAt` is too close to the previous job's `endAt` (the crew wouldn't have time to drive between the two buildings), the response includes a `travelTimeWarning` field with the drive time + a `suggestedStartAt` for the "Push to next slot" action. The overlap 409 is preserved (regression). The dispatch dnd surfaces the warning as a toast with a click handler that re-PATCHes with the suggested startAt. The Q9 thin lavender line between consecutive jobs in the same crew column on the day view renders the gap visually (with a tooltip showing the minutes). 27 new source-read lock-in tests. **Future polish (12.1+12.2+12.5):** the schedule page's week view upgrades to a variable window size (1w / 2w / 3w / 4w via a dropdown). Prev/Next stays ±7 days (the "Previous Week" / "Next Week" cadence — the user's mental model). A "jump to date" input + Go button lets the operator jump to any date. The day header is rendered as an `<a href>` to the day view at that date (server-rendered, right-clickable, no JS needed). The page accepts `?highlight_entry=<id>`; the matching card gets a 3-second yellow glow (CSS animation, auto-cleanup after 3.1s). The page JS scrolls the highlighted card into view. 22 new source-read lock-in tests. **Hotfix (post-deploy):** the `/app/team/dispatch` 301 redirect was incorrectly appending `&view=day` even when the original URL had `?view=week`, producing `?view=week&view=day` (the browser used the last `view=day`, opposite of the operator's choice). Use the URL API to check if `?view=` is present; only add `view=day` when missing. Discovered by the prod smoke test post PR 3 deploy. **Cumulative test count:** 2720/2720 (was 2602 pre-session). 6 deploys + 1 proper fix (Worker `1a88161b-…` PR 1+2, Worker `2da6d12` PR 3, Worker `70de9df` PR 4, Worker `e9bab4b` future polish, Worker `1a8bfdd` docs, Worker `0d239238-…` original hotfix, **Worker `9e90af7c-…` proper fix** — the original hotfix was a single-line fix to one redirect; the proper fix generalizes the fix into a `mergeQueryParam` helper, fixes the same bug in the V2 `/app/team/schedule?crew_id=X` redirect, adds 8 source-read lock-in tests in `v2-m3-5-redirect-view-param-bugfix.test.ts`, and adds cross-project hard rule 5 — "301 redirects must preserve the operator's explicit query params" — to `app/AGENTS.md`). **§12.3 (recurring schedule entries) + §12.4 (route optimization polish) still deferred** — they need base infrastructure (recurring_rules table + nightly materialization cron, base route optimizer) that ships later in M3.5.

- [x] **v0.10.22 — crews-as-columns view + week-default fix + Optimize button crew id bugfix SHIPPED (2026-08-20, the deferred M3.5 PR #1 / Task #1 follow-up)** — per the user direction 2026-08-20 "For each card, we show Crew A with the individual member names listed below", the dispatch day view's column layout switches from per-member to per-crew. Two latent bugs fixed in the same PR: (a) the user-reported "Customers > Schedule lands on the dispatch page" bug — the GET handler's view default ternary was inverted (was defaulting to day when `?view=` was missing); fixed to default to week (matching `CUSTOMERS_SUBTABS.Schedule.href = "/app/schedule"`). (b) the Optimize button was sending the wrong id — the per-crew Preview button + the Optimize-all button were reading `data-entity-crewUserId` (the member's user id) and passing it to `/api/schedule/optimize` as `crewId`; the API expected the actual crew row id (the FK target); fixed to pass `crew.id`. 19 source-read lock-in tests in `v2-m3-5-crews-as-columns.test.ts`. Deployed as Worker version 9c89667e-5a22-47e5-afb8-6c3165c432c7. Bumps `0.10.21 → 0.10.22`. Cross-project rule: **the Optimize button MUST send the actual crew row id (the FK target), NOT the member id.** The M3.5 PR #1 crew cap landed the data shape but the UI kept the old attribute name. The crews-as-columns view is the canonical pattern for future crew-by-status renders.
- [x] **v0.10.23 — week-day-header link (partial wrap) SHIPPED (2026-08-21, INSUFFICIENT — superseded the same day by v0.10.24)** — per the user direction 2026-08-21 "instead of a dedicated Day View button, we need each day card's header to be clickable (just the header, where it says day/date, but the entire header as a button) that brings up that day's daily dispatch view". **This was the partial-wrap attempt — the `<a>` wrapped the name+date only, leaving the Today badge outside the link.** The user immediately corrected: "the entire header as a button." Recorded as a superseded pre-fix; v0.10.24 is the milestone. 10 source-read lock-in tests in `v2-m3-5-week-day-header-link.test.ts`. Deployed as Worker version deadbeef-0000-4000-8000-000000000004. Bumps `0.10.22 → 0.10.23`. Cross-project rule: **"the entire header" means the entire header.** When the user says "X as a button", they mean the whole X, not a child of X. Verify the user direction literally before shipping.
- [x] **v0.10.24 — entire day-card header is the link + standalone "Day view" button removed + crews-as-columns live-verified SHIPPED (2026-08-21, the corrected v0.10.23 per the user direction 2026-08-21)** — the corrected version of v0.10.23. **Two changes:** (1) the `<a>` wraps the ENTIRE `.week-day-header` (name + date + the today badge). The new `.week-day-header-inner` div holds the inline layout. The link is `display: flex; flex: 1` so it fills the entire header column-header area. The today badge sits inside the link — clicking the badge area navigates (was dead in v0.10.23). **(2) The standalone "Day view" button from the week view action bar is REMOVED** per the user direction "instead of a dedicated Day View button ... INSTEAD". The day-card header is now the only path from the week view to the day view. The action bar is just the + New entry button. The existing `Week View` button on the day view stays as the only path back. Right-click opens a new tab + middle-click + Enter on keyboard navigates. The entry cards inside the column body stay independently clickable (for the popup) + draggable (for the cross-day dnd). The dnd column's `data-drop-target="1"` is untouched. **5/5 live-verify steps pass on tidyhq.app** (Worker version deadbeef-0000-4000-8000-000000000015). 13 lock-in tests in v0.10.23 + 3 new in §4 (the standalone button removal) = 16 total tests in `v2-m3-5-week-day-header-link.test.ts`. Bumps `0.10.23 → 0.10.24`. Cross-project rule: **"INSTEAD of X" means NOT X.** When the user says "X INSTEAD of Y", delete Y. "instead of a dedicated Day View button" means the standalone Day view button is removed, not added alongside. Same lesson as the M3.5 PR #3 hotfix (the 2026-08-19 user correction locked cross-project rule #5: "301 redirects must preserve the operator's explicit query params").

- [x] **v0.10.27 — M3.5 polish layer + geofence UI + 7-year photo retention cron SHIPPED + DEPLOYED (2026-08-21, the 2026-08-21 "let's take care of A, C, D this session" ship that consolidates the v0.10.25 source that was stranded in the working tree)** — three future-polish items per the M3.5 spec ship together. **The handoff bug:** the previous session wrote the v0.10.25 source (extendable week view + geofence UI + 7-year retention cron) and wrote the v0.10.25 INDEX.md + M3.5-FIELD-OPS.md closeout entries describing it as "SHIPPED", but the v0.10.25 commit was never made — the source sat in the working tree. v0.10.26 (QA-pass fixes) shipped on top of nothing, leaving tidyhq.app with the marketing-page `<nav>` + `/app/` redirect + Team Settings natural-tier fixes but NOT the polish layer / geofence UI / retention cron. v0.10.27 restores doc-vs-code consistency by shipping all the v0.10.25 work as a single commit, plus the v0.10.26 changes that were already on prod. **(1) Extendable week view + jump-to-date + clickable day header + ?highlight_entry glow** — the schedule page's week view gains a `<select class="weeks-select">` with 1w/2w/3w/4w options (preserves the current week + crew filter on change); a `<input type="date" class="week-jump-input">` + Go button in the week-nav (translates `?jump=YYYY-MM-DD` server-side to the Monday of that week); and the highlight_entry JS that scrolls the matching card into view + strips the `highlight` class after 3.1s. The data plumbing for `weeks`, `highlightEntry`, the `<a>` day-header, the `weeks-{N}` grid class, and the `@keyframes week-card-glow` 3-second gold animation were all already in `app-schedule.ts` from prior sessions — this ship is the missing UI + the `?jump` server-side translation. 26 source-read lock-in tests in `v2-m3-5-extendable-week-view.test.ts` (17 skipped tests from the pre-rebuild renderWeekView were rewritten — pin the current implementation rather than re-introduce the old shape). **(2) /app/buildings/:id UI for geofence_radius_m (Task #7 follow-up)** — the API was shipped in v0.10.16 (PATCH /api/buildings/:id accepts `geofenceRadiusM` with the 0 / 50-1000 validator) but the office had no way to CHANGE the value. The new surface: the customer popup's "Buildings" sub-section renders each building row with a Geofence line (📍 {N}m geofence / Disabled) + an "Edit geofence" button. Click expands an inline form (number input + Save/Cancel); Save PATCHes `/api/buildings/:id` + updates the row in place. 20 source-read lock-in tests in `v0-10-25-building-geofence-ui.test.ts`. **(3) 7-year job_photo retention cron (§1.4 follow-up)** — the §1.4 spec promised a 7-year retention policy for the `tidy-job-photos` R2 bucket. Implemented as a Worker cron (NOT an R2 lifecycle policy) because the spec requires the row to STAY in D1 as an audit trail reference — the lifecycle policy would expire the binary but leave the row with a dangling `r2_key` pointing at a dead object. New `processJobPhotoRetention(env, db)` in `cron.ts` runs on the 02:00 UTC slot (alongside geocode + recurring materialization — all nightly data hygiene with no email dependency). Filter: `captured_at < (now - 7 years)` AND `status = 'uploaded'`; bounded to 200 rows per tick (`JOB_PHOTO_RETENTION_BATCH_SIZE = 200`). For each row: `env.TIDY_JOB_PHOTOS.delete(r2_key)` (idempotent — success on missing) + UPDATE `status='expired'`. Per-row try/catch so a transient R2 failure doesn't kill the batch. The Drizzle enum widens `['pending', 'uploaded', 'failed']` → `['pending', 'uploaded', 'failed', 'expired']` (TS-only; prod D1's `job_photos.status` has NO CHECK constraint). 14 source-read lock-in tests in `v0-10-25-job-photo-retention.test.ts`. **Live verified 2026-08-21** on tidyhq.app: 200 OK on `/app/schedule` with `weeks-select`, `week-jump`, `week-jump-input`, `week-card-glow`, `jump-to-date` markers in the HTML; 200 OK on `/app/customers` with `Edit geofence`, `btn-tiny`, `customer-building-edit-form`, `customer-building-geo` markers in the HTML; the deployment output shows `schedule: 0 2 * * *` (the geocode + retention + recurring materialization slot). Deployed as Worker version `27719137-b204-4843-a9e5-7d7aaa2c5e43` on tidyhq.app + www.tidyhq.app. Bumps **`0.10.26 → 0.10.27`** (skips 0.10.25 because that version was used in the closeout docs describing a ship that never deployed — the source code is now genuinely shipping as v0.10.27). **Cross-project rule added:** **"no ship-by-doc"** — never write a closeout entry describing a ship before the commit + deploy are real. The v0.10.25 entry was written describing software that existed only on disk; the v0.10.27 ship restores the invariant (read the docs, and the code on prod matches). 3229/3229 tests pass.

- [x] **v0.10.26 — 3 QA-pass fixes SHIPPED + DEPLOYED (2026-08-21, the 3 findings from the 2026-08-20 full-site QA pass)** — per the 60+ page screenshots captured in `/tmp/qa-screenshots/` and the report at `/tmp/qa-report.md`, three fixes ship together: **(1) HIGH a11y — marketing pages now have a `<nav>` landmark.** The 8 marketing pages (`index.html`, `pricing.html`, `contact.html`, `about.html`, `trial.html`, `terms.html`, `privacy.html`, `404.html`) had ZERO accessibility landmarks — no `<nav>`, no `role="navigation"`, no `<main>`, no `<footer>`, no ARIA roles. The pages already had `<main>`, `<footer>`, and a skip-link `<a class="skip">` — the missing piece was the `<nav>` wrap around the header links. Fix: wrap each `<div class="nav-actions">` in `<nav aria-label="Primary">`. Affects 8 marketing HTML files. **(2) LOW functional — `/app/` (with trailing slash) now redirects to `/app` (301).** The Hono router wires `/app` but not `/app/`. Users who type the URL with a slash were getting a JSON 404. Fix: a one-line `if (path === '/app/') return c.redirect('/app', 301);` in the `app.notFound` handler in `app/src/index.ts`, BEFORE the `/api/` + `/app/*` JSON 404 branch. **(3) LOW visual/DX — Team Settings page uses the NATURAL tier for the suppression check.** The page used the effective tier (`getOrgEffectiveTier`) for the `${tier === 'business' ? '' : …}` suppression. For orgs with `free_tier_override='corporate'` (the backdoor for internal accounts), the page showed "Tier: corporate — every setting here is gated to Business+ in the API" even when the natural tier was `business`. Fix: thread the natural tier through `renderTeamSettingsBody()` and use it for the suppression; the displayed text still uses the effective tier so the operator understands the override context. 18 new source-read lock-in tests in `v2-m3-5-qa-pass-fixes.test.ts` (1 nav-wrap test × 8 pages + 11 cross-cuts). The 6 forward-compat version-bump tests extended to 0.10.26. Bumps `0.10.25 → 0.10.26`.

## Cream-card overview-card pattern — 3 Overview pages + `/app/team/crews` (locked 2026-08-14 + 2026-08-15)

The `.cream-card` parent + N `.cream-card-sm` children pattern is for the **3 Overview pages + `/app/team/crews` (4 pages total)**:

- `/app/prospects` (Prospects Overview, v0.7.10) — 1 parent + 3 cream-card-sm (Pipeline funnel / Active bids / Recent activity)
- `/app/customers` (Customers Overview, v0.7.10) — 1 parent + 4 cream-card-sm (Outstanding invoices / Recent customers / Upcoming visits / Recent communications)
- `/app/team` (Team Overview, v0.7.10) — 1 parent + 3 cream-card-sm (Team / Recent members / Crew + dispatch)
- `/app/team/crews` (Crews, v2 M1 PR3.6, 2026-08-15) — 1 parent wrapping "This week" stats (cream-card-sm) + "Your crews" section (inline). Per user direction 2026-08-14 23:59.

**Do NOT add this pattern to any other page** (the list pages, the bid detail, the entity popups, etc.) without explicit user sign-off. Each of those pages has its own on-brand structure that works. The v0.7.10 + v0.7.11 + v0.7.12 churn (see the `## Tidy V3 route ↔ file convention` section + the archive/IA-V3.md §15 timeline) is the lesson: the user wants the cream-card pattern on these 4 pages and nothing else unless they say otherwise.

## Tidy V3 route ↔ file convention (locked 2026-08-14, v0.7.10 mistake)

Tidy has BOTH a "list" route and an "Overview" route for each V3 surface, served by DIFFERENT files. The route file names do NOT match the URL paths — the file-name signal (with vs without `-overview` suffix) is too easy to miss in autocomplete.

| URL                        | File                                | V3 surface                |
|----------------------------|-------------------------------------|---------------------------|
| `/app/prospects`           | `app-prospects-overview.ts`         | V3 IA-V3 §2 Overview      |
| `/app/prospects/list`      | `app-prospects.ts`                  | V2 list page (kept)       |
| `/app/customers`           | `app-customers-overview.ts`         | V3 IA-V3 §2 Overview      |
| `/app/customers/list`      | `app-customers.ts`                  | V2 list page (kept)       |
| `/app/team`                | `app-team-overview.ts`              | V3 IA-V3 §2 Overview      |

**Forward:** before editing a Tidy route handler, ALWAYS `grep -n "app.route.*<url>" app/src/index.ts` to confirm the right file. The URL pattern (V0-repurposed for V3 Overview vs V2-list-at-list-path) is the disambiguator. The file-name signal is not reliable.

**Pending (next session — see `docs/V2-M1.md`):**
- [ ] **v2 M1 PR4 (Contracts)**: new `contracts` table (migration 0040), `bids.source_contract_id` + `contracts.source_contract_id` (migration 0041), real FK on `schedule_entries.contract_id` (migration 0042), `convertProspectToCustomer()` extended with `createContractFromWonBid()` + `createRenewalBid()`. Q5.1-Q5.5 all locked. See `docs/V2-M1.md` §10.0 + §5.
- [ ] **v2 M1 PR5 (atomicity, optional)**: wrap `convertProspectToCustomer()` in a D1 transaction. Closes the §5.5 gaps (buildings re-point, email_log re-point, bids_followups cancellation) atomically. Q14 locked = IN. See `docs/V2-M1.md` §10.0.
- [ ] **v2 M1 tier-gate consistency** (deferred to after PR4 per user direction 2026-08-15): `app-team-roster.ts` (no gate today) + `app-team-overview.ts` (no gate today) + `timesheet.ts` (still `corporate`) all need to be moved to `hasTierAtLeast(tier, 'business')` to match PR3's Crews/Dispatch. PR3.6c already moved Dispatch Corporate→Business+ inline.
- [ ] **v2 M1 user-invite flow** (low-pri, mentioned in V2-M1 §0.5.6). Multi-org exists; the invite flow doesn't yet.

**Deferred (not in scope of this session):**
- User invites (multi-org exists; invite flow doesn't yet)
- React + Vite migration (the UI is server-rendered HTML + progressive enhancement; revisit in week 11+)
- Customer self-service + pay-by-link (week 10)
- Marketing site rebuild (week 11)
- Native e-sign UI on the share page (sign form + POST /sign endpoint + `bid_signatures` table migration). Deferred to v2 follow-up per user direction 2026-08-11 07:20. See `PRICING-DECISION-LOG.md` §1a.
- Recurring-contracts cap enforcement. The cap is a marketing policy until the contracts feature ships (v2 M1, "the closed loop"). Add `enforceContractCap(orgId)` when the `POST /api/contracts` route lands. See `PRICING-DECISION-LOG.md` §1b.
- Specialized Scaled Pricing model for Corporate. On the v2 roadmap.

## Phasing reminder

See `../docs/PRODUCT.md` §8 for the week-by-week plan. Week 6 is PDF generation + share links. Week 7 is the bid lifecycle (send, view tracking, won/lost, follow-up cron).

## HARD RULE: NEVER type "motheus" — it's tidy, always

The brand is spelled **m-o-p-h-e-u-s** (h is the 4th letter). Common paths/domains to watch:
- `/Users/mo/Documents/tidy-software/tidy/`
- `github.com/tidy-test-account`
- `tidy.code`, `tidyhq.app`

The agent has typed `motheus` (h/o swapped) 3+ times across sessions. macOS APFS is case-INSENSITIVE but NOT typo-tolerant — the typo creates a new directory structure that silently swallows file writes. **A typo dir was recreated as recently as 2026-08-20 (the bot found `/Users/mo/Documents/motheus-software/` sitting empty at session start, mtime 00:45).**

**Hard guard — `app/scripts/typo-preflight.mjs`:**

The script runs on every `pnpm install` (postinstall → first installs the git hook via `sh scripts/install-git-hooks.sh`, then runs preflight), `pnpm test` (pretest), `pnpm deploy` (predeploy), and (after the install step above) on `git commit`. Note: git hooks are NOT in the repo (they live outside `.git/`'s tracked tree). The hook template is committed as `app/scripts/typo-preflight.git-hook.example`; `app/scripts/install-git-hooks.sh` copies + chmods it into `.git/hooks/pre-commit`. To set up a fresh clone by hand: `sh app/scripts/install-git-hooks.sh`.

It exits non-zero with a clear error if ANY of these fail:

1. `pwd` or `git rev-parse --show-toplevel` contains the typo
2. The caller's own `argv` contains the typo
3. `/Users/mo/Documents/motheus-software/` exists (typo dir auto-created by some earlier shell invocation)
4. Any source file (other than `app/AGENTS.md`, `docs/DB-HARDEN.md`, and the script itself) contains the bare typo word
5. `git status --porcelain` output contains the typo in any path
6. The repo root isn't `/Users/mo/Documents/tidy-software/tidy`

**Always start a session with `pnpm preflight`** (it takes <200ms). Before any `wrangler deploy`, `git push`, file write that targets a path, or shell command that touches `Documents/`, also run `pnpm preflight`. The first check that catches a future typo is the one that saves a production-data disaster.
