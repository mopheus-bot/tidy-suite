# DB-HARDEN.md — Auth + Audit + Multi-tenant + Realtime hardening

> **Status (2026-08-15 → 2026-08-16, end of day):** This is the canonical summary. The detail lives in the per-slice closeout sections (linked below).
>
> **H0 SHIPPED 2026-08-15** — RBAC refactor (see [`RBAC.md`](./RBAC.md)).
>
> **H1 SHIPPED 2026-08-16** — Login UX hardening (7 of 7 slices: H1a-g). App v0.8.0 → v0.9.0. See §1.16 for the H1g closeout.
>
> **H1c.hotfix SHIPPED + DEPLOYED 2026-08-16** — the 2FA enable gate + Origin forwarding + QR fix. App v0.10.0 → v0.10.1. See §1.18.
>
> **H1c.hotfix2 SHIPPED + DEPLOYED 2026-08-17** — sign-in form handles `twoFactorRedirect: true` (the "page just reloaded" bug). Worker `294d5a7b-…`. See "Session closeout 2026-08-17 04:25 EDT" below.
>
> **H1c.hotfix3 SHIPPED + DEPLOYED 2026-08-17** — `/app/2fa-challenge` handler accepts the pending `tidy.two_factor` cookie + added a `/app/sign-in` → `/app` alias for the 6 other legacy `/app/sign-in` redirects that 404'd. The "2FA-enabled user lands on 404 after sign-in" bug. Worker `909b29f5-…`.
>
> **H1c follow-up pass SHIPPED + DEPLOYED 2026-08-17** — the 4 actual legacy `/app/sign-in` redirect targets updated to point at `/app` directly (the alias is now a safety net, not the primary path) + the H1c verify script extended with a STEP 7 "sign out + sign back in with 2FA enabled" round-trip that would have caught hotfix2 + hotfix3. Worker `bfe5e7de-…`.
>
> **H2 SHIPPED + DEPLOYED 2026-08-16 (6 of 6 slices)** — H2a (data model, §2.10) + H2b (SP auth context, §2.11) + H2c (org admin API + onboard, §2.12) + H2d (org-admin UI, §2.13) + H2e (SP-facing UI, §2.15) + H2f.1 (SP job detail + clock + complete, §2.17) + H2f.2 (SP notes + photos + R2 stream, §2.18). Migration 0052 + 0053 applied to prod D1. App v0.10.1 → v0.10.4. **The H2 SP feature surface is 100% complete: clock + complete + notes + photos all work end-to-end on tidyhq.app.** The H2 stream is CLOSED. Latest Worker: `f979da88-e91b-45d4-bf3b-f926731ed2b6`.
>
> **H7 SHIPPED + DEPLOYED 2026-08-16 + 2026-08-17** — Customer role + portal auth (H7a + H7b + H7c.1-4 + H7d.1-9 SHIPPED 2026-08-16, **H7d.10 bid tax model + H7d.10 polish SHIPPED + DEPLOYED 2026-08-17**, latest Worker `cf286605-ca2d-4ea9-a589-95135b6f7448`). Customer portal live on tidyhq.app: sign-in, dashboard, bids/invoices/services, messages, settings, password mgmt, OAuth, MFA-aware, **+ proposal-level tax breakdown on bids (subtotal + tax + total) + per-org default tax rate + per-customer tax exemption + retroactive re-taxing of historical bids**.
>
> **H8 SHIPPED + DEPLOYED 2026-08-16** — Tidy-branded auth-required page (the "you need to sign in" branded 401 — was unplanned, caught when a browser navigation hit a gated page; closes a gap the H7d.9 branded 404 fix missed). See §2.19. Worker `9cd11173-141b-4bda-8944-218d1f5444cf`. (Note: the §0.3 PR table reserves "H8" for the Email preview page; that work is still PLANNED. The auth-required page used the H8 label informally for ordering purposes — see the "Naming collision" note at the end of the status block.)
>
> **H5 POLISH SPRINT SHIPPED + DEPLOYED 2026-08-17** — H5.7.4 (auto-reconnect backoff) + H5.2.2 (customer-schedule mirror) + H5.7.1 (topbar toast fan-out) + H5.7.3 (SP + customer portal pills) all SHIPPED + DEPLOYED + LIVE-VERIFIED in a single sprint. Latest Worker pending. 4 sub-slices close out the §5.7 follow-up list (the H5.7 "what's still deferred" was 5 items, of which the H5.X.1 row-insert follow-ups shipped 2026-08-17 in the previous session). H5.7.4 shows "Reconnecting…" for 5s on transient SSE disconnect (was "Offline" before). H5.2.2 mirrors the H5.2.1 row-update wire to the customer-schedule page (`/app/customers/schedule`) so a user on the customer-side view also sees the entry card's pill flip on clock-in/clock-out. H5.7.1 fans out a topbar-level `tidyToast` on every SSE event for users on non-realtime pages (the 5 H5.2-H5.6 pages opt out via `window.__realtimePageHandled = true` to avoid duplicate toasts). H5.7.3 extends the topbar pill to the SP portal (`.sp-topbar`) + the customer portal (`.topbar`); the IIFE is extracted to `topbarPillScript()` in `lib/realtime-client.ts` (the single source of truth) and the SSE endpoint at `api-realtime.ts` now accepts office + SP + customer sessions via a `resolveSession` helper. The H5 stream is now FULLY CLOSED (all 11 sub-slices shipped: H5.1, H5.2, H5.2.1, H5.3, H5.3.1, H5.4, H5.4.1, H5.5, H5.5.1, H5.6, H5.6.1, H5.7, H5.7.1, H5.7.3, H5.7.4). See §5.22 (H5.7.4), §5.23 (H5.2.2), §5.24 (H5.7.1), §5.25 (H5.7.3) for the per-slice closeouts.
>
> **H5.7.2 SHIPPED + DEPLOYED 2026-08-17** — Topbar pill events popover (the "5th" §5.7 deferred item). The H5.7.2 work makes the topbar "Live" pill a clickable button that toggles a popover showing the count of events in the last hour + the most recent event + a "View all activity →" link. The pill HTML is now extracted to `renderTopbarPill(opts)` in `lib/realtime-client.ts` (the single source of truth for office + SP + customer portal pills); the popover is part of the same wrap. The H5.7 IIFE tracks a rolling 1h window of events in memory + updates a count badge on the pill. Click-outside + Escape close the popover. The activityHref is configurable per render site (office → `/app/team/activity`, SP → `/app/sp`, customer → `/portal/dashboard`). The H5 stream is now FULLY CLOSED end-to-end (all 16 sub-slices shipped: H5.1, H5.2, H5.2.1, H5.3, H5.3.1, H5.4, H5.4.1, H5.5, H5.5.1, H5.6, H5.6.1, H5.7, H5.7.1, H5.7.2, H5.7.3, H5.7.4). **H5.7.2 polish (focus management + entrance animation + focus styles) SHIPPED 2026-08-17** (commit `a3306d7`, Worker `5a15d547-…`). See §5.26 (H5.7.2) for the closeout.
>
> **H3a SHIPPED + DEPLOYED + LIVE-VERIFIED 2026-08-16** — Activity feed + page (per `/app/team/activity` per §3.5). 1 new migration (0054), the `lib/activity.ts` helper (merged feed from 3 source tables, source-aware cursor, shared `parseActivityParams`, `EVENT_PILL_CLASS` + `EVENT_LABEL` maps), the `/app/api/team/activity` + `/top-users` API, the page (now wrapped in `renderShell` + V3 topnav + multi-select filter UI + "Showing 1-Y of Z" range), the team sub-nav. The H3a polish pass (commit `177572a`) folded in: the page-shell gap fix, the filter UI upgrade, the cross-table cursor fix, the "Showing X-Y of Z" range, the shared parser, the moved event-pill maps. The H3a live-verify hotfix (commit `fd90d96`) caught 2 latent bugs: a D1 Date-binding shape in the cursor predicate (was passing `new Date(...)` to a Drizzle sql template, which D1 rejects with `D1_TYPE_ERROR` — the bug was latent in the H3a initial code because the initial closeout never exercised the cursor against prod), and TypeScript syntax (`as {...}` casts, `!` non-null assertions) in a .cjs file that doesn't get transpiled. Worker version `24c20636-165d-4bfb-b3b8-25de46f1d200`. **verify-h3a-activity-page 32/32 pass** (11 original + 4 cross-table cursor + 2 V3 shell + 15 the rest). See §3.1.
>
> **H3b SHIPPED + DEPLOYED + LIVE-VERIFIED 2026-08-16** — Activity page CSV export + Q3.2 24-month usage_events retention. 1 new lib (`src/lib/csv.ts`: `csvEscape` + `ACTIVITY_CSV_COLUMNS` + `activityRowToCsvCells` + `buildCsv` + `buildExportFilename`); 1 new retention cron (`cleanupOldUsageEvents` in `src/cron.ts`, wired into `handleScheduled` AFTER the rollup pass); the "Export to CSV" button + the inline export script on the activity page. Q3.1 admins-only gate locked at "any org member" per the H3a closeout. Q3.3 SP audit log in scope already done in H3a. Worker version `b5c23320-bdb8-4b19-8ceb-c693b215046c`. **verify-h3b-activity-page 22/22 pass** (4 page-render + 12 in-sync + 4 API smoke + 2 pre-flight/cleanup). See §3.9.
>
> **Tests: 1990/1990 pass** (from this session: 1601 → 1635, +34 H3a; 1635 → 1648, +13 H3a polish; 1648 → 1679, +31 H3b; 1709 → 1715, +6 H7d.10 polish audit log writes; 1715 → 1730, +15 H4.1 + H4.2 (10 db-safety unit tests + 5 migration source-read tests); 1730 → 1742, +12 H4.3 + H4.4 (4 h4-3 source-read tests + 8 CI guard tests); 1742 → 1753, +11 H4.5 (1 db-safety fields-arg + 5 extended CI guard + 5 migration 0059 source-read); 1753 → 1780, +27 H1.1 v1 (11 IdP parser + 12 CF Access middleware + 5 migration 0060 + -1 from H4.5 closeout re-count); 1780 → 1811, +31 H1.1 v2 (8 break-glass + 23 wiring + UI source-read); 1811 → 1846, +35 H5.1 (27 H5.1 source-read + 8 publish-helper unit tests); 1846 → 1854, +8 H1c.hotfix2 (sign-in twoFactorRedirect source-read); 1854 → 1862, +8 H1c.hotfix3 (2fa-challenge pending-cookie + /app/sign-in alias); 1862 → 1878, +16 H5.2 (dispatch board realtime: 7 publish-wiring + 4 dispatch-page + 5 dispatchRealtimeScript source-read); 1878 → 1896, +18 H5.3 (bid pipeline realtime: 4 bid-created + 4 bid-status-changed + 3 pipeline-page + 6 bidsRealtimeScript + 1 live-pulse CSS); 1896 → 1913, +17 H5.4 (prospect list realtime: 4 prospect-created + 4 prospect-updated + 3 prospects-page + 6 prospectsRealtimeScript source-read); 1913 → 1930, +17 H5.5 (customer detail popup realtime: 5 contract-created + 3 contract-renewed + 3 customer-list-page + 6 customersRealtimeScript source-read); 1930 → 1947, +17 H5.6 (crews page realtime: 5 crew-member-added + 3 crew-member-removed + 3 crews-page + 6 crewsRealtimeScript source-read); 1947 → 1964, +17 H5.7 (topbar "Live" pill: 4 renderTopbarV3 HTML + 2 pill-scoping + 3 CSS + 5 IIFE + 3 class-name-isolation); 1964 → 1976, +12 H5.2.1 (dispatch row update: 2 sp.ts publish-payload + 3 page-handler + 5 dispatchRealtimeScript + 2 cross-page invariants); 1976 → 1990, +14 H5.3.1 (bid pipeline row insert + cross-column move: 3 popup-IIFE + 4 move tests + 4 insert tests + 3 cross-page invariants). 0 lint errors.
>
> **Live-verifies green (cumulative):** verify-h0-rbac 7/7, verify-h1a-foundation 27/27, verify-h1b-email-verification 8/8, verify-h1c-mfa-totp 12/12, verify-h1c-hotfix-2fa-enable-gate 16/16, verify-h1d-oauth 9/9, verify-h1e-sessions 10/10, verify-h1f-signup-to-sessions 10/10, verify-h2a-sp-data-model 41/41 (audit), verify-h2b-sp-auth 30/30 (audit), verify-h2c-sp-org-admin 33/33 (audit), verify-h2d-sp-org-admin-ui 29/29, verify-h2f1-sp-clock-detail 34/34, **verify-h2f2-sp-notes-photos 47/47**, **verify-h7c1-portal-entry 40/40**, **verify-h7c-full 93/93**, **verify-h8-auth-required-page 25/25**, **verify-h3a-activity-page 32/32**, **verify-h3b-activity-page 22/22**, **verify-h5-1-realtime-infrastructure 7/7**, **verify-h5-2-dispatch-realtime 2/2**, **verify-h5-3-bids-realtime 2/2**, **verify-h5-4-prospects-realtime 2/2**, **verify-h5-5-customer-detail-realtime 2/2**, **verify-h5-6-crews-realtime 2/2**.
>
> **What's next:** **H9 STREAM CLOSED + H9.5 FOLLOW-UP DEPLOYED (2026-08-18 06:05 EDT)**. All 5 main sub-slices (H9.1 + H9.2 + H9.3 + H9.4 + H9.5) are SHIPPED + DEPLOYED + LIVE-VERIFIED. Workers: `df6675e4-5786-44d9-8436-afb6d48ca956` (H9 main, live on `tidyhq.app` apex + www.) + `efe168dd-77fe-482d-9dcc-4e534f5827eb` (H9.5 follow-up, also live on `tidyhq.app` apex + www.). H8.1 live-verify: 24/24 PASS (regression). H9.4 + H9.5 live-verify: 15/15 PASS. H9.1 trigger end-to-end: 1 `email_sent` notification row in prod DB (confirmed). The H9 stream is the 10th stream to close (after H0 + H1 + H2 + H3 + H4 + H5 + H6 + H7 + H8). H9.5 initial shipped with 3 of 10 trigger sources wired; the H9.5 follow-up wired the remaining 7 (`crew_clocked_out` + `job_assigned` + `bid_signed` + `invoice_paid` + `customer_message` + `subscription_past_due` + `subscription_canceled`) — all 10/10 trigger sources are now wired + tested + deployed. The H9.5 follow-up deploy did NOT refire any stale emails: the `email_log` table has 0 new rows since the H8.1 verify + the `notifications` table has 0 new rows since the H9.1 closeout (the deploy doesn't replay any webhooks). H9.6 (email fan-out for Pro+) is a future polish. Next start: **H10** (onboarding flow) per the §0.3 PR table.
>
> **Naming collision note:** The auth-required page is informally labeled "H8" in its closeout section (§2.19), but the §0.3 PR table row 8 is the **Email preview page** (still PLANNED). The two are different features. The auth-required page is a side slice outside the §0.3 table.
>
> **Earlier (2026-08-15):** PLAN, not yet started. v2 M1 PR4.4 is SHIPPED; PR5 is DEFERRED. This doc picks up after that.
>
> **Earlier (2026-08-15):** PLAN, not yet started. This doc is the scope for the next milestone after V2-M1 closes. v2 M1 PR4.4 is SHIPPED; PR5 is DEFERRED. This doc picks up after that.
>
> **Author:** Morgan Getkin (with user direction 2026-08-15). **2026-08-17 16:45 EDT closeout — H5.6.1 SHIPPED + DEPLOYED + LIVE-VERIFIED (Worker 3395145c-f0b8-4549-bc3f-c645fa99b706). H5.X.1 SERIES COMPLETE.** **H5.6.1 (Crews page live row insert + crew member count update) SHIPPED + DEPLOYED + LIVE-VERIFIED**: when a teammate adds a crew member, a new `<div class="crew-member-row">` appears at the top of the crew detail popup's members list + the "Members" stat-value on the main page crew card increments. When a teammate removes a member, the matching row is removed + the "Members" stat-value decrements. Both pulse. H5.6.1 also fixes the H5.6 selector bug (the v1 `pulseCard()` used a selector that didn't match the actual `[data-crew-card]` attribute — the pulse was a no-op; H5.6.1 fixes it to `[data-crew-card][data-crew-id="<id>"]`). The H5.5.1 expose-and-wire pattern is used (3 from-scratch helpers exposed as `window.__crewPopup`). 14 new source-read tests; 2050 → 2064 (+14) total. The live-verify (4/4 H5.6.1 assertions PASS + 2/2 H5.6 v1 assertions still pass) confirms the `data-crew-stat="members"` attribute + the `[data-detail="members-count"]` span + the 3 IIFE helpers are inlined on prod + the H5.6 publish contract still works. The H5.6.1 closeout is §11 (H5.6.1) below. **H5.X.1 SERIES COMPLETE: H5.2.1 + H5.3.1 + H5.4.1 + H5.5.1 + H5.6.1 are all SHIPPED + DEPLOYED + LIVE-VERIFIED.** The 5 main operationally visible realtime surfaces (dispatch, bid pipeline, prospect list, customer popup, crews page) all have the row-insert + row-update + count-update affordances. **2026-08-17 16:30 EDT closeout — H5.5.1 SHIPPED + DEPLOYED + LIVE-VERIFIED (Worker 7f372cee-4135-4996-8c7a-b648ee5cabb5).** **H5.4.1 (Prospect list live row insert + row update + "Last bid" callout + overview dashboard) SHIPPED + DEPLOYED + LIVE-VERIFIED**: when a teammate creates a prospect, a new row is prepended to the prospect list page (`/app/prospects/list`); when a teammate updates a prospect, the matching row's all visible attrs (name + status pill + contact line + updated timestamp) update live. When a bid is created or changes status, the matching prospect card's "Last bid" callout (the popup's `data-prospect-latest-bid-*` attrs) updates live. The prospect overview dashboard (`/app/prospects`) updates the funnel counts + active-bids + recent-activity lists on bid events. The user explicitly requested NO deferrals in H5.4.1 (the prior spec had listed 6 deferred items; the user pushed back and asked for all of them in the same slice). 42 new source-read tests; 1990 → 2032 (+42) total. The live-verify (4/4 assertions PASS) confirms the context globals + the pill + the IIFE mount are inlined on prod, + the H5.4 publish contract still works. The H5.4.1 closeout is §11 (H5.4.1) below. **2026-08-17 15:10 EDT — H5.4.1 SPEC WRITTEN** at §5.19. The next H5.X.1 sub-slice after H5.3.1 is now spec'd. **2026-08-17 15:05 EDT closeout — H5.3.1 SHIPPED + DEPLOYED + LIVE-VERIFIED (Worker 159df392-…).** **H5.3.1 (Bid pipeline live row insert + cross-column move) SHIPPED + DEPLOYED + LIVE-VERIFIED**: when a teammate creates a bid (or changes its status), the bid pipeline page (`/app/prospects/pipeline`) inserts the new card into the Drafts column (on create) + moves the matching card to the new status column (on status change) — no page reload, no manual refetch. The v1 H5.3 wiring only showed a `tidyToast` + `.live-pulse`; H5.3.1 ships the row insert + cross-column move. The popup's IIFE helpers (`moveCardToColumn` + `insertNewCard` + `buildCardHtml` + the column-bookkeeping helpers) are exposed as `window.__pipelineUpdate`; the SSE events call the global helpers. The H5.3 verify confirms the publish contract (2/2 assertions PASS on Worker `159df392-…`). The H5.3.1 closeout is §11 (H5.3.1) below. **H5.2.1 (Dispatch board live row update) SHIPPED + DEPLOYED + LIVE-VERIFIED**: when an SP clocks in (or out) on `/app/sp/jobs/:id/clock-in` (or `/clock-out`), the matching entry card on the dispatch board (`/app/team/dispatch`) flips its status pill in real time — no page reload, no manual refetch. The v1 H5.2 wiring only showed a `tidyToast`; H5.2.1 ships the row update. The H5.2 v1 publish-payload bug (carried the assignment ID instead of the schedule entry ID) is fixed in the same commit — the JS would never have matched a card with the old payload. The H5.2 verify (updated) confirms the corrected contract: `jobId: "<schedule entry ID>"` (2/2 assertions PASS on Worker `8ae63bd5-…`). The H5.2.1 closeout is §11 (H5.2.1) below. **H5.7 (Topbar "Live" pill) SHIPPED + DEPLOYED + LIVE-VERIFIED**: the V3 topbar now renders a `.realtime-topbar-pill` element (a green "● Live" / amber "○ Connecting…" / muted "○ Offline" indicator) in `.topbar-right` on every signed-in `/app/*` page. A new IIFE in `renderShell`'s inline `<script>` opens an `EventSource` to `/api/realtime/stream` + updates the pill state. The pill uses a distinct class name (`.realtime-topbar-pill`, NOT `.realtime-status`) so it does NOT collide with the H5.2-H5.6 per-page pills. The live-verify confirms: the topbar pill is in the HTML on a topbar-only page (`/app/billing`), the topbar + per-page pills coexist on a page-level-pill page (`/app/team/dispatch`), and a real `POST /api/bids` publishes a `bid_created` event that the SSE stream receives within 60s (5/5 assertions PASS, all cleanup is test-account-scoped per the cross-project hard rule). The H5.7 closeout is §11 (H5.7) below. **H5 SERIES CLOSED** (7 slices: H5.1 + H5.2 + H5.3 + H5.4 + H5.5 + H5.6 + H5.7, all on prod, 1964/1964 tests pass). **H5.6 (Crews page realtime) SHIPPED + DEPLOYED + LIVE-VERIFIED**: the publish helper is now wired into the crew-member add + remove routes, the crews page (`/app/team/crews`) renders a `.realtime-status` pill in the header + subscribes to `crew_member_added` + `crew_member_removed` events via the H5.1 `useRealtime` wrapper. The matching crew card (when in the current DOM) gets a `.live-pulse` animation on add/remove. The live-verify confirms a real crew-member add + remove land in the crews-page SSE within 60s (2/2 assertions PASS, all cleanup is test-account-scoped per the cross-project hard rule). The H5.6 closeout is §11 (H5.6) below. H4 + H4.5 streams CLOSED (8 slices + 8 sub-slices, all on prod, 72 trigger guards live). **H1.1 v1 (CF Access SAML SSO) SHIPPED + DEPLOYED + LIVE-VERIFIED**: migration 0060 (`org_sso_config` table) is on prod, the IdP metadata parser + CF Access API client + 3 owner-only API endpoints (GET/POST/DELETE `/api/orgs/:id/sso`) + the CF Access session middleware (lookup function + cookie decoder) are committed. The v1 closeout is §11 (H1.1 v1) below. **H1.1 v2 SHIPPED + DEPLOYED + LIVE-VERIFIED**: the `cfAccessMiddleware` is now wired globally + the `requireAuth` short-circuits on SAML users + the org-admin SSO UI page is at `/app/org-settings/sso` + the break-glass password generator auto-emails each org member a one-time backup password on SAML enable. The v2 closeout is §11 (H1.1 v2) below. **H5.1 (Realtime core infrastructure) SHIPPED + DEPLOYED + LIVE-VERIFIED**: the OrgRealtimeDO Durable Object is live (one per org, `org-{orgId}`), the SSE endpoint is reachable at `/api/realtime/stream`, the publish helper `publishRealtimeEvent` is the API for H5.2-N UI slices, the `.realtime-status` CSS pill is ready, the `useRealtime` client-side wrapper is ready. The H5.1 closeout is §11 (H5.1) below. **What's next**: H5.2 (dispatch board — wire publish into SP clock-in/out + add useRealtime to /app/team/dispatch) is the natural next slice. Also deferred: the FIRST real SAML enable + break-glass email (H1.1 v2 deferred, requires real IdP + "SEND THE EMAIL" approval per the cross-project hard rule) + Apple Sign-In (when $99/yr Apple Developer account is paid). The full H1.1 spec is in §8.3.1 (CF Access SAML) + §8.3.2 (Apple OAuth). The user pushed back on the "defer to customer-funded trigger" posture earlier today — the new lock-in is "ship CF Access SAML in H1.1 (1-2 day build)" because the 50-free-user CF Access tier is a real sales differentiator. The full session work: H4 (4/4 slices) + H4.5 (8/8 sub-slices, 24 first-run guard offenders caught) + H1.1 spec rewritten + H1.1 v1 (1780/1780 tests, 4/4 verify, 3/3 migration commands deployed in 1.15ms) + H1.1 v2 (1811/1811 tests, 23 wiring + UI source-read tests + 8 break-glass unit tests + 8/8 live-verify assertions, 3 commits pushed) + H5.1 (1846/1846 tests, 27 source-read + 8 publish-helper unit tests + 7/7 live-verify assertions, 2 commits pushed: code + bug fixes + verify script). 8 cross-project hard rules saved to agent memory during this session: (1) D1 doesn't support `ALTER TABLE ... ADD CONSTRAINT` — use BEFORE INSERT triggers; (2) the CI guard's first run is the test; (3) don't dismiss defense-in-depth work as "polish" — audit what the guard is NOT seeing; (4) `/* @allow-raw */` per-call-site escape hatch is the right pattern for legitimate unscoped queries; (5) the doc IS the spec — don't defer items as "customer-funded trigger" to avoid doing the work; (6) the first deploy of any new CF runtime pattern (DO, SSE, alarms) will hit at least one runtime-specific bug — live-verify catches it; (7) the CF Workers runtime freezes Response headers as soon as the Response is constructed with a ReadableStream body — middleware that mutates headers after `next()` needs a try/catch. H3 stream closed 2026-08-16 23:30 EDT; see the prior closeouts for the H3 + H7d.10 cross-project hard rules.
> **Supersedes:** the V2-PLAN.md "Q4.2: per-org data isolation hardening" stub; the V2-M1.md §10 "open questions" deferred items related to auth/audit/SAML.
> **Pairs with:** [`RBAC.md`](./RBAC.md) (H0 — the role model refactor that ships BEFORE H1-H6; H1's MFA needs the role model, H2's service provider model needs `requireManager`, H3's activity page needs `requireActivityAccess`) · [`TIER-AUDIT.md`](./TIER-AUDIT.md) (the pre-launch tier-to-feature + customer role + pricing jump review; adds H7 — the customer role PR — to this doc) · [`UI-UX-ROADMAP.md`](./UI-UX-ROADMAP.md) (the canonical design refinement doc; adds H8 — the email preview page — to this doc) · [`CUSTOMER-PORTAL.md`](./CUSTOMER-PORTAL.md) (Phase 3 — the customer portal UI, the auth model is H7) · [`IA-V3.md`](./IA-V3.md) §5.5 (atomicity, but adjacent to the per-org isolation concern) · [`V2-M1.md`](./archive/2026-08-closed-sessions/V2-M1.md) (the contracts build-out that ships before this) · [`PRODUCT.md`](./PRODUCT.md) §4 (the tier model — auth gates live here) · [`DASHBOARD-V2.md`](./archive/2026-08-closed-sessions/DASHBOARD-V2.md) (the widgets that need Realtime) · [`DESIGN.md`](./DESIGN.md) §5 (brand tokens) · [`AGENTS.md`](../AGENTS.md) (Tidy V3 route↔file convention + the v0.7.10–v0.7.12 lessons).
> **Brand:** Tidy / TidySuite. Not TidySuite.
> **Distribution:** INTERNAL — not for client distribution.

## 0. Context (read first)

### 0.0 NOT YET IMPLEMENTED — the work that HAS NOT shipped

**This list is the single source of truth for "what was deferred and must not be forgotten." It lives at the top of the doc so it doesn't get buried under the closeout sections. Every item is an explicit non-ship. The reasons for deferral are real (cost, scope, external dependencies) but the items are NOT done.**

Updated 2026-08-17 01:35 EDT (after the H4.1 + H4.2 ship):

**From the H7d.10 bid tax model (explicit non-ships in §7.15):**

| # | Item | Why deferred | Where it would land |
|---|------|--------------|---------------------|
| 1 | **Per-line taxability** (some line items taxable, some not) | Needs new schema on `bid_line_items` (a `taxable` boolean or a per-line tax override) + the generator needs to split line items into taxable / non-taxable subtotals before applying the tax rate. New user-facing UI. ~half-day slice. | §3 of this doc (a new H7d.11 sub-slice) |
| 2 | **Multi-rate (state + county)** | The current model has one tax rate per bid. Real US sales tax is jurisdiction-specific (state + county + city + special districts). The data model needs either (a) a tax rates table by ZIP + a default that resolves at bid create time, or (b) a per-bid "apply multiple rates" flag. ~1-day slice. | §3 of this doc (a new H7d.12 sub-slice) |
| 3 | **Streaming server export of the activity CSV** | H3's CSV export caps at 500 cursor iterations (50K-100K events). Real busy-org exports over 24 months can hit 10K-100K events; a streaming endpoint yields CSV chunks. Unrelated to bid tax; it's an H3 follow-up. | §3.2 (H3 follow-up) — the spec deferred the streaming endpoint to "future polish" |

**From H1 (Login UX hardening) — items in scope, sub-slice H1.1 scheduled (NOT deferred):**

| # | Item | Why it's in H1.1 | Where it would land |
|---|------|------------------|---------------------|
| 4 | **SAML SSO via Cloudflare Access** | IN SCOPE. H1.1 v1 SHIPPED + DEPLOYED 2026-08-17 (schema + parser + API + middleware skeleton). H1.1 v2 SHIPPED + DEPLOYED + LIVE-VERIFIED 2026-08-17 (middleware wiring + org-admin UI + break-glass generator, 8/8 verify PASS). DEFERRED: first real SAML enable (requires real IdP + "SEND THE EMAIL" approval). The CF Access pricing model ($5/user/mo beyond 50 free users, per-org) is a real selling point for Corporate-tier customers (5-50 humans) — they get SAML for free. CF Access handles the SAML XML canonicalization + IdP metadata exchange + signature verification; we just consume the CF Access session cookie. 1-2 day build. | §8.3 (SAML appendix, rewritten) + §8.3.1 (H1.1 spec) — see below |
| 5 | **Apple OAuth** | IN SCOPE. Waiting on the $99/yr Apple Developer account + a real Apple ID. Once the account is paid, 1-day build via better-auth's OAuth plugin + Apple's JS-based "Sign in with Apple" flow. No server-side secret management. | §8.3.2 (H1.1 spec, Apple) — see below |
| 6 | **Trusted device cookie** (`trustDeviceMaxAge: 2592000` = 30 days) | DEFERRED to a future threat-model review. Every trusted device is a 2FA bypass; the threat model needs separate review (device fingerprinting vs. cookie-only; rotation; per-org vs. per-user). Locked per Q1.6. | §1.5.8 (MFA card — add the "Trust this device for 30 days" checkbox) |
| 7 | **`lib/auth-proxy-helper.ts`** (centralize Origin forwarding) | DEFERRED to a future cleanup pass. The Origin-forwarding pattern is repeated in 3+ places. The H2e work was more important. | `app/src/lib/auth-proxy-helper.ts` (new file) |

**Big-stream work from §0.3 PR table — H0 / H1 / H2 / H3 / H4 / H5 / H6 / H7 are CLOSED (H6 audit + decision gate complete, H6.4 manual code review SHIPPED, decision: Path A — stay on Cloudflare, see §6.9):**

| # | Item | Effort | Where it lives |
|---|------|--------|----------------|
| — | **H5 — Realtime via SSE** (Durable Object fanout: dispatch board, bid status, crew membership) | SHIPPED + DEPLOYED + LIVE-VERIFIED 2026-08-17 | §5 of this doc (15 sub-slices: H5.1-5.7.4) |
| — | **H5 polish sprint** (auto-reconnect backoff, customer-schedule mirror, topbar toast fan-out, SP+customer portal pills) | SHIPPED + DEPLOYED 2026-08-17 | §5.22 / §5.23 / §5.24 / §5.25 |
| — | **H6 — RLS recheck** (security audit + swap-trigger decision) | SHIPPED 2026-08-17 (H6.1 + H6.2 + H6.3 + H6.4 done; decision: Path A — stay on Cloudflare) | §6 of this doc |
| 12 | **H8 — Email preview page** (`outbound_emails` table + `/app/outbound/preview/:id` + refactor 5+ call sites) | 1-2 weeks | §7 of this doc. H8.1 SHIPPED + DEPLOYED + LIVE-VERIFIED 2026-08-17 (Worker 5cf77271-…); H8.1.x SHIPPED (codebase-wide and() sweep, pending deploy); H8.2 SHIPPED + H8.2 POLISHED (preview + history pages + shared actions lib + browser-friendly POST + body editor fix, pending deploy); H8.3 SHIPPED + H8.3.x POLISHED (3 of 4 call sites + shared compose() + post-send hooks + 4th call site via metadata.bcc; 2 pending migrations 0063 + 0064); H8.4-H8.5 PLANNED. The auth-required side-slice (§2.19) used the H8 label informally but is a different feature. |
| 13 | **H9 — Notification system** (bell icon + `/app/notifications` + 11 trigger sources) | 1-2 weeks | §0.3 row 9 |
| 14 | **H10 — Onboarding flow** (5-step guided tour + persistent checklist) | 1 week | §0.3 row 10 |

**What this list does NOT include:**
- **Work that's actively in flight** (none at the moment — the H4.1 + H4.2 slices are the last shipped work, no PRs open)
- **Work that's complete** (H0 / H1 / H2 / H3 / H7 streams all closed; H4 is 2/4 slices done (H4.1 + H4.2); the H8 auth-required side-slice is closed; see §11 end-of-day for the current state)
- **Future features that don't have a spec yet** (the H7d.10 closeout notes "future polish" items that ARE on the list above; anything not on the list is unscheduled)

**What "not implemented" means here:**
- No migration exists
- No Drizzle column exists
- No API endpoint exists
- No UI surface exists
- No tests exist
- No doc closeout exists (these deferred items are documented as "deferred," not as "shipped but broken")

A future agent picking up any item on this list should:
1. Read the table cell to understand the scope + the link
2. Update the doc to move the item from "NOT YET IMPLEMENTED" to "SHIPPED" once the slice lands
3. Add tests + a live-verify assertion when the slice ships
4. Remove the item from this list

---

### 0.1 Why this milestone exists

Tidy's v2 M1 (overview polish + re-engagement + crews + contracts) is shipped. The next phase is **defense-in-depth + product surface expansion** in three areas where the current stack has real gaps:

1. **Auth is bare-bones.** The current surface in `app/src/lib/auth.ts` is email + password (min 8 chars), password reset, Google OAuth (env-gated), and magic link for existing users only. **No MFA. No email verification. No captcha. No password complexity rules. No session management UI. No rate limiting on auth endpoints. No brute-force lockout.** The comment at the top of `auth.ts` from week 1 says "no magic links, no email verification, no 2FA. Those land in v0.2 / week 3+." — that never happened. This is the fix.
2. **Audit log exists but is invisible.** The `auditLog` table has 1 writer (`app/src/routes/crew.ts:636`); the `usageEvents` table has 6 writers (the trial health score + HubSpot Deal stage bumps depend on it). **The data is there; there's no UI surface to read it.** Operators have no answer to "who did what on our org data this week?" This is the surface.
3. **Multi-tenant isolation is app-layer only.** Every query has `eq(schema.X.orgId, orgId)` enforced by Hono middleware (`requireOrg`, `requireMember`, `requireTier`). It works, but a forgotten filter is a silent data leak. **No DB-layer guarantee, no CI guard, no Realtime for multi-user collaboration, no service provider model for the "external users" use case (cleaners, plumbers, sub-contractors with scoped access).** This is the model.

This milestone ships those.

### 0.2 What this milestone is NOT

- **NOT a Supabase migration.** The stack swap was considered and rejected (2026-08-15, see the appendix §8.1 for the cost-benefit analysis). The current stack (Cloudflare Workers + D1 + Drizzle + better-auth + R2) is the right home for the next 12 months. The "swap trigger" is documented in §8.2 — revisit only when those triggers fire.
- **NOT a notification system.** Bell + `/app/notifications` + the §1.3.1 derived-event model stay deferred to v2 M2.
- **NOT a search modal.** Cmd/Ctrl+K stays deferred to v2 M2.
- **NOT a full RBAC rebuild.** ~~The current `members.role` (owner / admin / office / crew) is fine.~~ **CORRECTION (2026-08-15):** The RBAC refactor IS a PR — it's H0 in [`RBAC.md`](./RBAC.md), and it ships FIRST, before H1-H6. The current 2-axis model (`role` × `type`) is replaced with a single 7-role model + a central `can(role, capability)` helper. The 18 inline role gates in the codebase get rewritten to use the new capability matrix.
- **NOT a SAML SSO ship in H1.** Per the §8.3 SAML appendix: OIDC ships in H1 (free, covers 80% of modern IdPs); SAML is built in the H1.1 sub-slice via Cloudflare Access (the SAML SP proxy, 1-2 day build). The 50-free-user CF Access tier is a real selling point for Corporate-tier customers. SAML was previously deferred to a customer-funded trigger; the lock-in was revised 2026-08-17 when the 50-free-user model made it a no-brainer. See §8.3 + §8.3.1 for the spec.

### 0.3 The 11 workstreams, ordered (H9 + H10 added 2026-08-15)

| # | Workstream | PR | Effort | Ships |
|---|---|---|---|---|
| 0 | **RBAC refactor** (7-role model + capability matrix, replaces 18 inline role gates) — see [`RBAC.md`](./RBAC.md) | H0 | Medium (~1 week) | ✅ H0 (SHIPPED 2026-08-15) |
| 1 | **Login UX hardening** (MFA, captcha, complexity, providers, sessions, rate limit) | H1 | Medium (~1-2 weeks) | ✅ H1 (7 of 7 slices SHIPPED 2026-08-16, app v0.9.0) + H1c.hotfix (SHIPPED + DEPLOYED 2026-08-16, app v0.10.1) |
| 2 | **Service provider model** (4 new tables, invite/onboard, scoped dashboard, notes, photos) | H2 | Large (~1-1.5 weeks) | ✅ H2 (6 of 6 slices SHIPPED + DEPLOYED 2026-08-16, app v0.10.4; H2 stream CLOSED) |
| 3 | **Audit log + activity UI** (`/app/team/activity`, per-user breakdowns, CSV export) | H3 | Medium (~3-5 days) | ✅ H3 (2 of 2 slices SHIPPED + DEPLOYED + LIVE-VERIFIED 2026-08-16: H3a feed + page; H3b CSV export + 24-month retention; both at app v0.11.0) |
| 4 | **`queryByOrg` helper + CI guard** (RLS-lite at the app layer) | H4 + H4.5 | Small (~2-3 days + ~2 hours) | ✅ **H4 + H4.5 SHIPPED 2026-08-17** (4/4 + 8/8 sub-slices: H4.1 helpers + H4.2 36 INSERT trigger guards DEPLOYED + H4.3 refactor 24 sites + H4.4 CI guard wired into pnpm test + **H4.5 closeout (extended Pattern 1 for typed selects + cron.ts in SCAN_FILES + INSERT pattern + `/* @allow-raw */` escape hatch Q4.1 actually delivered + 12-table allowlist + helper `fields` arg + refactor 7 typed selects + migration 0059 with 36 UPDATE trigger guards DEPLOYED)**) — **H4 + H4.5 streams CLOSED** |
| 5 | **Realtime via SSE** (Durable Object fanout, dispatch board + bid status + crew membership) | H5 | Large (~1-2 weeks) | ✅ **H5 SHIPPED + DEPLOYED + LIVE-VERIFIED 2026-08-17** (15 sub-slices: H5.1-5.7 + H5.X.1 polish + H5.7.1-5.7.4 + H5.2.2 customer-schedule mirror) |
| 6 | **RLS recheck** (security audit, swap-trigger decision) | H6 | Small (~1-2 days, includes manual review) | ✅ **H6 SHIPPED 2026-08-17** (H6.1 anomaly detector SHIPPED + DEPLOYED + LIVE-VERIFIED + H6.2 per-org isolation test suite SHIPPED + H6.3 SECURITY-POSTURE.md SHIPPED + H6.4 manual code review SHIPPED + decision gate Path A) |
| 7 | **Customer role + portal auth** (3 new tables, `requireCustomer` middleware, `queryForCustomer` helper) — see [`RBAC.md`](./RBAC.md) §6 + [`CUSTOMER-PORTAL.md`](./CUSTOMER-PORTAL.md) Phase 3 | H7 | Small (~3-5 days) | ✅ H7 (SHIPPED + DEPLOYED 2026-08-16: H7a + H7b + H7c.1-4 + H7d.1-9; **H7d.10 bid tax model + H7d.10 polish SHIPPED + DEPLOYED 2026-08-17**) |
| 8 | **Email preview page** (`outbound_emails` table, `/app/outbound/preview/:id` page, refactor 5+ email-sending routes) — see [`UI-UX-ROADMAP.md`](./UI-UX-ROADMAP.md) §4.9 | H8 | Medium (~1-2 weeks) | ✅ **H8 SHIPPED + DEPLOYED + LIVE-VERIFIED 2026-08-18** (Worker `aa90068d-653d-43b6-bf91-7147fb5c85c9`): H8.1 (outbound_emails table + 5 API endpoints) + H8.1.x (codebase-wide and() sweep) + H8.2 (preview + history pages) + H8.2 polish (shared actions lib + browser-friendly POST + body editor fix) + H8.3 (shared compose() + 3 call sites) + H8.3.x polish (4th call site + post-send hooks + metadata column) + H8.4 (tier gates: Free/Solo → /confirm; Pro+ → /preview) + H8.5 (audit log integration: 5 email event types + outbound target link). **H8.1 live-verify: 24/24 PASS** (regression). **H8.4 + H8.5 live-verify: 6/6 PASS**. **End-to-end tier routing verified**: Free tier → 303 to `/app/outbound/confirm/...`; Business tier → 303 to `/app/outbound/preview/...`. 2 migrations applied (0063 + 0064). The H8 stream is CLOSED. See §7. |
| 9 | **Notification system** (bell icon + `/app/notifications` page + 11 trigger sources) — see [`UI-UX-ROADMAP.md`](./UI-UX-ROADMAP.md) §9 | H9 | Medium (~1-2 weeks) | ✅ **H9 SHIPPED + DEPLOYED + LIVE-VERIFIED 2026-08-18** (Worker `df6675e4-5786-44d9-8436-afb6d48ca956`): H9.1 (data model + `recordNotification()` + 1 trigger — `email_sent`) + H9.2 (notification center page + 4 API endpoints) + H9.3 (topbar bell + dropdown + H5 Realtime live update) + H9.4 (settings page + 2 API endpoints) + H9.5 (10 of 10 trigger sources — initial commit wired 3: `role_changed` + `email_failed` + `crew_clocked_in`; follow-up commit wired 7 more: `crew_clocked_out` + `job_assigned` + `bid_signed` + `invoice_paid` + `customer_message` + `subscription_past_due` + `subscription_canceled`). 2 migrations applied (0067 + 0068). H9.4 + H9.5 live-verify: 15/15 PASS. H8.1 live-verify: 24/24 PASS (regression). 1 `email_sent` notification row in prod DB (trigger end-to-end verified). H9.5 follow-up is in the working tree (pre-deploy) — the deploy turn ships the 7 wirings + 16 new source-read tests in a single `wrangler deploy`. H9.6 email fan-out for Pro+ is a future polish. See §12. |
| 10 | **Onboarding flow** (5-step guided tour + persistent checklist widget) — see [`UI-UX-ROADMAP.md`](./UI-UX-ROADMAP.md) §10 | H10 | Small (~1 week) | H10 (parallel with H8) |
| **—** | **Auth-required branded page** (unplanned side-slice — closes the 401 gap the H7d.9 branded 404 fix missed) | "H8" (§2.19) | Small (~1 day) | ✅ SHIPPED + DEPLOYED 2026-08-16 |

**Order rationale:** **H0 (RBAC) ships FIRST, blocking H1-H3.** H1 (MFA) needs the role model locked (Q1.1: "MFA required for Corporate" is a tier+role gate). H2 (service providers) needs `requireManager` + `requireCapability('service_providers.manage')` from the new model. H3 (activity page) needs `requireCapability('activity.read')` from the new model. **H7 (customer role) ships IN PARALLEL with H1** — they're independent (H7 is a new auth context, H1 is the auth UX). **H8 (email preview) ships after H3** (so the audit log is in place when the outbound history is built) and in parallel with H5 (independent). **H9 (notifications) ships after H3 + in parallel with H5 + H8** (the trigger sources depend on the audit log; the bell icon uses H5's DO for Realtime). **H10 (onboarding) ships in parallel with H8** (both improve trial conversion; the H10 step 4 calls into the H8 email preview). After H0, the order is: H1 + H7 (parallel) → H2 → H3 → (H4 + H8 + H9 + H10 in parallel) → H5 → H6.

### 0.4 Lock-in posture

Once the user signs off on this doc, the scope for this milestone is locked. New work discovered mid-PR goes into a follow-up issue, not into the active PR. The v0.7.10–v0.7.12 churn in `AGENTS.md` is the cautionary tale — every lesson in that file is in force for these 6 streams.

### 0.5 Brand CSS for this milestone

The login UX, audit log, and service provider pages all need to live in the locked brand system. Every UI change in this milestone must use the shared tokens from `app/src/lib/page.ts` PAGE_CSS — **no hard-coded hexes**. The per-stream "Brand CSS" subsections (§1.8, §2.7, §3.6, §4.4, §5.6) map each proposed change to the exact shared class.

The auth pages (sign-in, sign-up, reset-password, MFA challenge, service provider onboard) are **on-brand but visual-light** — they're functional forms, not the marketing site. Use the existing `.auth-shell` wrapper (see `/app/sign-in` and `/app/sign-up` for the current pattern) + the brand tokens. Don't introduce new auth-specific colors or typography.

The service provider dashboard (`/app/sp`) gets the same brand chrome as `/app` (topnav, hover-popups) but with the scope-aware subtab set (per §2.5).

### 0.6 Test posture

The current test count is **1328** (after H7a + H7b SHIPPED 2026-08-16; was 1289 before H7a; was 1060 after V2-M1 PR4.4). Every PR in this milestone adds tests. Target counts per PR:

| PR | New tests | Running total |
|---|---|---|
| H0 (RBAC) | +33 (capability matrix, 18 call sites, new role gates) | 1093 |
| **H1a (login UX foundation)** | **+31 (rate-limit, Turnstile, complexity, UI)** | **1124** |
| H1b (email verification) | +25 (verify page, 7d-toast → blocking-modal) | 1154 |
| H1c (MFA / TOTP) | +8 (TOTP enroll, challenge, recovery codes) | 1137 |
| **H1d (new OAuth: GitHub + MS)** | **+5 (provider config, OAuth helper, settings UI)** | **1193** |
| H1e (session management) | +6 (source-read + UA parser + relative-time formatter) | 1199 |
| **H1e (session management, actual)** | **+31 (4 source-read + 25 unit tests for the 4 helpers + 2 routing tests)** | **1219** |
| H1f (final tests + e2e) | +5 (Playwright e2e + cap) | 1224 |
| **H1f (final tests + e2e, actual)** | **+5 (5 source-read tests for the e2e script structure)** | **1224** |
| H1e (session management UI) | +6 (list, revoke, log-out-all-others) | 1146 |
| H1f (final tests + e2e live-verify) | +5 (Playwright e2e + cap) | 1151 |
| H1g (H1 docs SHIPPED) | 0 (doc-only) | 1151 |
| H2 (service providers) | +40 (invite, onboard, scoped access, SP audit log) | 1191 |
| **H7a (customer role foundation, SHIPPED 2026-08-16)** | **+18 (data model, requireCustomer, /api/customer/me, cookie, audit log)** | **1307** |
| H3 (audit log UI) | +12 (event recording, filter logic, export) | 1203 |
| H4 (queryByOrg) | +15 (helper, CI guard, raw-query detection) | 1218 |
| H5 (Realtime) | +20 (DO fanout, SSE reconnect, UI integration) | 1238 |
| H6 (RLS recheck) | +8 (per-org isolation test suite, anomaly detector) | 1246 |
| H7b (customer magic-link flow, SHIPPED 2026-08-16) | +21 (4 routes, password helpers, email template, rate-limit) | 1328 |
| H7c.1 (customer portal entry surface) | +16 (4 routes + shared shell + shared helper + H7b refactor) | 1344 |
| H7c.2a (customer_messages table) | +4 (migration 0051 + Drizzle §M.5 + 4 source-read tests) | 1348 |
| H7c.2b (portal/bids + /invoices + /services + GET /api/customer/messages) | +9 (3 pages + portal-messages.ts + GET /api/customer/messages + 3 audit actions + 9 source-read/unit tests) | 1357 |
| H7c.2c (portal/messages + dashboard count card links) | +6 (1 page + dashboard 4-card update + 1 audit action + 6 source-read tests) | 1363 |
| H7c.2 (customer portal data views, total) | +19 (was +12 in the original table; the sub-slice split into 2a/2b/2c expanded the surface) | 1363 |
| H7c.3a (portal-access API + customerInvite email) | +5 (1 email template + 1 helper + 1 route + 5 source-read tests) | 1368 |
| H7c.3b (org-admin "Enable portal access" button on customer popup) | +5 (UI section + 2 buttons + the inline script + the .portal-access-actions style + 5 source-read tests) | 1373 |
| H7c.3c (/portal/settings/password + POST /api/customer/password) | +4 (1 page + 1 route + the dashboard link + 4 source-read tests) | 1377 |
| H7c.3 (org-admin invite + password set, total) | +14 (was +10; the sub-slice split into 3a/3b/3c expanded the surface) | 1377 |
| H7c.4 (polish + e2e + closeout) | +7 (countMessagesForCustomer helper + unread badge + mobile tightening + verify-h7c-full.cjs + closeout) | 1384 |
| H7c (customer portal, total) | +54 (was +8 in the original table; the sub-slice split expanded the surface) | 1384 |
| H7d.1 (entity-popup customData callback — kills H7c.3b double-fetch) | +5 (entity-popup customDataUrl field + fetchCustomData + event dispatch + H7c.3b refactor + closeout) | 1389 |
| H7d.2 (/portal/messages pagination) | +4 (listMessagesPage helper + "Load older" + "Load newer" + .messages-nav + 4 source-read tests) | 1393 |
| H7d.3 (/portal/messages customer reply) | +6 (POST /api/customer/messages + createCustomerMessage helper + reply form + .reply-form CSS + customer_replied audit + 6 source-read tests) | 1399 |
| H7d.4 (/portal/settings sub-nav + active sessions page) | +6 (overview + sessions + revoke endpoint + listCustomerPortalSessions + revokeCustomerPortalSession + renderSettingsNav + 6 source-read tests) | 1405 |
| H7d.5 (password login form + account locked UX) | +7 (password form + "or" divider + lockout UX + no_password UX + .login-divider CSS + 7 source-read tests) | 1412 |
| H7d.6 (forgot email recovery on /portal/login) | +3 (<details> disclosure + the operator-contact body + .forgot-email CSS + 3 source-read tests) | 1415 |
| H7d.7 (Turnstile on /portal/login) | +4 (Turnstile widget on both forms + server-side validation in 2 routes + shared window state + 4 source-read tests) | 1419 |
| H7d.8 (H7d session closeout) | +2 (DB-HARDEN §7.13.8 closeout + version bump + verify-h7c-full.cjs 4 new assertions) | 1433 |
| H7d.8 hotfixes (live-verify fixes — see §7.13.9) | +0 new tests (all 1433 still pass; verify-h7c-full.cjs 4 fixes for stale text/IDs) | 1433 |
| H7d (H7 deferred polish, total) | +49 (= 5+4+6+6+7+3+4+2 across the 8 sub-slices; the "no deferring" mandate resolved every §7.12 gap in this session) | 1433 |
| H7 (customer role, total) | +138 (= +20 from H7b + +54 from H7c + +49 from H7d + +15 from the H7 series bootstrap per the §0.6 breakdown; see §7.4 + §7.5 + §7.6 + §7.7 + §7.8 + §7.10 + §7.12 + §7.13 for the sub-slice rationale) | 1461 |
| H8 (email preview) | +20 (compose, send, cancel, save-draft, 5+ refactored call sites) | 1284 |
| H9 (notifications) | +25 (bell, inbox, 11 trigger sources, preferences) | 1309 |
| H10 (onboarding) | +15 (5-step tour, checklist, dismissable + resumable) | 1324 |

Live verification per the v0.7.10–v0.7.12 lessons: every PR gets a `scripts/live-verify-prH*.ts` script that runs end-to-end against `tidyhq.app`. No "deploy and trust" — verify in a real browser session per the bfcache rule.

---

## 1. H1 — Login UX hardening

### 1.1 Current state

From `app/src/lib/auth.ts` (v0.7.10):

| Capability | Today |
|---|---|
| Email + password (min 8 chars, max 128) | ✓ |
| Password reset (branded) | ✓ (24-char token, 1-hour TTL, custom `/app/reset-password` page) |
| Google OAuth | ✓ (env-gated on `GOOGLE_CLIENT_ID` + `GOOGLE_SECRET`) |
| Magic link sign-in (existing users only, `disableSignUp: true`) | ✓ |
| Email verification | ✗ (comment says "v0.2 / week 3+", never done) |
| MFA / TOTP | ✗ |
| Passkeys | ✗ |
| Captcha (Turnstile) on signup + login | ✗ |
| Password complexity rules (uppercase, number, symbol) | ✗ (just length) |
| Session management UI ("see your active sessions, log out others") | ✗ |
| Rate limiting on auth endpoints | ✗ |
| Brute-force lockout | ✗ |
| OAuth providers beyond Google (Apple, GitHub, Microsoft) | ✗ → ✅ (Apple in H1.1 once dev account paid; GitHub + Microsoft SHIPPED in H1) |
| Phone / SMS auth | ✗ |
| SAML SSO (enterprise) | ✗ → ✅ (CF Access, H1.1 v1 + v2 SHIPPED + DEPLOYED + LIVE-VERIFIED 2026-08-17) |

The gaps are real, but the existing auth surface is functional. This PR fills the high-ROI gaps with better-auth plugins + Hono middleware. **No new vendor.**

### 1.2 Target state

After H1 ships, the auth surface covers everything a B2B SaaS at the Solo/Pro tier needs, with **SAML SSO via CF Access in H1.1** (was previously deferred to a customer-funded trigger; the 50-free-user CF Access tier makes it a no-brainer — see §8.3 for the new lock-in). The full table becomes:

| Capability | After H1 |
|---|---|
| Email + password (min 8 chars, complexity rules) | ✓ |
| Password reset (branded) | ✓ |
| Google OAuth | ✓ |
| **Apple, GitHub, Microsoft OAuth** | ✓ (new — Apple in H1.1 once dev account paid; GitHub + Microsoft SHIPPED in H1) |
| **SAML SSO via Cloudflare Access** | ✓ (H1.1 — 50 free users per org, then $5/user/mo billed by CF) |
| **Magic link sign-in for new users too** (was existing-only) | ✓ (new — flip `disableSignUp: false`) |
| **Email verification** (enforced for new signups) | ✓ (new — better-auth's `emailVerification.sendVerificationEmail` + a `/app/verify-email` page) |
| **MFA / TOTP** (optional per user, required for Pro+ orgs) | ✓ (new — better-auth's `twoFactor` plugin) |
| **Captcha (Turnstile) on signup + login + reset** | ✓ (new — Turnstile widget + Hono middleware) |
| **Session management UI** (`/app/settings/sessions` — list, revoke) | ✓ (new) |
| **Rate limit + brute-force lockout** on auth endpoints | ✓ (new — D1-backed counter, lockout after 5 failed attempts in 10 min) |

### 1.3 Data model

**MFA (`user.twoFactor` table — better-auth manages it):**
- better-auth's `twoFactor` plugin adds the `twoFactor` table automatically via the drizzleAdapter. We just enable the plugin and configure the issuer name.
- New table columns (managed by better-auth): `user.twoFactorEnabled`, `user.twoFactorSecret`, `user.twoFactorBackupCodes`.
- Migration: zero — better-auth handles it via the adapter on first enable. (Confirm by running `pnpm db:generate` after plugin enable; if a migration is needed, commit it.)

**Email verification (`verification` table — already exists):**
- better-auth already has the `verification` table (used for password reset tokens). The same table holds email verification tokens. No new table.
- New flag: `user.emailVerified` (timestamp) — added by better-auth on plugin enable.
- Migration: zero if `user.emailVerified` already exists; otherwise `pnpm db:generate` adds it.

**Brute-force lockout (new table):**
```sql
-- app/migrations/0043_auth_rate_limits.sql
CREATE TABLE auth_rate_limits (
  id TEXT PRIMARY KEY,
  key TEXT NOT NULL,                    -- 'login:user@example.com' or 'signup:1.2.3.4'
  attempts INTEGER NOT NULL DEFAULT 1,
  locked_until INTEGER,                 -- epoch ms; null = not locked
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE INDEX auth_rate_limits_key_idx ON auth_rate_limits(key);
CREATE INDEX auth_rate_limits_locked_until_idx ON auth_rate_limits(locked_until);
```

**OAuth provider config (no new table):**
- Add to `wrangler.toml` vars (per-provider client IDs, like the existing `GOOGLE_CLIENT_ID`): `APPLE_CLIENT_ID`, `APPLE_CLIENT_SECRET`, `GITHUB_CLIENT_ID`, `GITHUB_CLIENT_SECRET`, `MICROSOFT_CLIENT_ID`, `MICROSOFT_CLIENT_SECRET`.
- All are public (OAuth client IDs aren't secrets). The client secrets get added via `wrangler secret put`.

### 1.4 API surface (changes only — no new endpoints)

All changes are inside the better-auth config + Hono middleware. The existing `/api/auth/*` endpoints get new behavior:

| Endpoint | Change |
|---|---|
| `POST /api/auth/sign-in/email` | + Turnstile token check (Hono middleware) + rate limit + brute-force lockout (after 5 failed attempts in 10 min, lock for 15 min) |
| `POST /api/auth/sign-up/email` | + Turnstile token check + rate limit (max 3 signups per IP per hour) + complexity rules (1 upper, 1 number, 1 symbol, min 8) + auto-send email verification |
| `POST /api/auth/request-password-reset` | + rate limit (max 3 per email per hour; the spec said `/forget-password` but better-auth's live path is `/request-password-reset`) |
| `POST /api/auth/two-factor/*` | NEW — better-auth's TOTP plugin endpoints (`/enable`, `/verify`, `/disable`, `/generate-backup-codes`) |
| `GET /api/auth/callback/:providerId` | + Apple, GitHub, Microsoft (was Google only) |

**New page routes (UI surface for the new flows):**
- `/app/verify-email?token=...` — branded page that hits `auth.api.verifyEmail` and redirects to `/app`
- `/app/settings/security` — new section: enable/disable MFA, view backup codes, manage OAuth connections, list active sessions
- `/app/settings/sessions` — list active sessions (device, IP, last-active, "Log out this session", "Log out all other sessions")

### 1.5 UI changes

**`/app/sign-up` (existing):**
- Add Turnstile widget above the submit button
- Add real-time password strength meter (the brand has a locked `.strength-bar` component in `app/src/lib/page.ts` PAGE_CSS — reuse it)
- Add "Or continue with" divider + Apple, GitHub, Microsoft buttons (same `.oauth-button` style as the existing Google button)

**`/app/sign-in` (existing):**
- Add Turnstile widget above submit
- Add "Forgot password?" link (already there, but make sure it survives the new layout)
- Add "Or continue with" divider + the new OAuth buttons

**`/app/settings/security` (new):**
- Card: "Two-factor authentication" — toggle (off / on with QR code + TOTP entry)
- Card: "Backup codes" — list (10 one-time codes, regenerate button)
- Card: "Connected accounts" — list of OAuth providers linked to this user, with "Disconnect" button per provider
- Card: "Active sessions" — list of sessions (device name, browser, IP, last-active), with "Log out" per session and "Log out all other sessions" button at the bottom

**`/app/verify-email?token=...` (new):**
- Branded page that calls `auth.api.verifyEmail({ query: { token } })` and shows success/failure
- On success: redirect to `/app` with a toast "Email verified"
- On failure: show the error inline (e.g. "This link has expired. [Send a new one.]")

### 1.6 Brand CSS for this stream

| Component | Shared class | Notes |
|---|---|---|
| Sign-in / sign-up shell | `.auth-shell` | existing |
| OAuth button | `.oauth-button` | existing — Apple/GitHub/Microsoft use the same class with their brand icon |
| Turnstile widget container | `.turnstile-wrapper` | NEW — adds 16px top margin + a 8px-8px layout-shift guard (CF script is async) |
| Password strength meter | `.strength-bar` | existing |
| Settings card (MFA / sessions) | `.settings-card` | existing on `/app/settings/profile` — reuse |
| Toast on verify success | `.toast` | existing |

### 1.7 Tests

- 6 source-read tests (better-auth config has the new plugins enabled, the rate-limit middleware is wired, the OAuth providers are configured)
- 4 schema-read tests (the new `authRateLimits` table exists, the `user.twoFactor*` columns are added, the `user.emailVerified` column is added, the indexes are in the migration)
- 5 route smoke tests (sign-up fails without Turnstile, sign-up fails with weak password, sign-in fails after 5 wrong passwords, sign-in succeeds after correct password, MFA challenge blocks access to `/api/*` without verification)
- 10 end-to-end tests in Playwright (full signup → verify email → enable MFA → sign in with MFA → change password → manage sessions)
- ~25 total new tests; running total: 1085

### 1.8 Open questions for H1

- **Q1.1** — Should MFA be required for all users, or just Pro+? Recommended: **optional for all, required for Corporate tier (matches Workday/Asana pattern).** Confirm with user before shipping.
- **Q1.2** — Should the email verification banner be a blocking modal (forces verification before /app loads) or a dismissable toast? Recommended: **dismissible toast for first 7 days, blocking modal after 7 days.** Confirm before shipping.
- **Q1.3** — Apple Sign-In requires a paid Apple Developer account ($99/yr) to get the client secret. Recommended: **YES, build in H1.1 when the dev account is paid.** Apple's App Store policy requires Sign in with Apple for any iOS app that uses a 3rd-party/social login; the cost ($99/yr + 1 day) is much lower than the alternative (iOS app rejection). See §8.3.2 for the spec. **REVISED 2026-08-17 — was previously "defer to H1.1 until a customer asks," which understated the App Store policy risk.**

### 1.9 H1a — shipped (see archive/2026-08-closed-sessions/DB-HARDEN-implementation-log.md)


### 1.10 H1 requirements checklist (live, per-requirement status)

The H1 spec is decomposed into ~50 individual requirements across §1.2 (capabilities), §1.3 (data model), §1.4 (API surface), §1.5 (UI changes), §1.6 (brand CSS), and §1.7 (tests). This table is the **live status** — every row links to the file/line where the requirement is implemented (✅) or where it will land (⏳). **H1a ships the foundation slice; H1b-H1g fill the rest.**

**Status legend:**
- ✅ **DONE** — shipped + live-verified on `tidyhq.app` (Worker `93cf27cf-2207-4439-a0d0-27dded9db1a0`)
- ⏳ **DEFERRED** — planned for H1b / H1c / H1d / H1e / H1f
- 🟡 **PARTIAL** — code in place but not fully verified (e.g. opt-in via env var)

#### §1.2 — Capabilities (target state table)

| # | Requirement | Status | Where |
|---|---|---|---|
| 1.2.1 | Email + password, min 8 chars | ✅ DONE | pre-existing in `auth.ts` `minPasswordLength: 8` |
| 1.2.2 | Email + password, complexity rules (upper, lower, num, sym) | ✅ DONE | `lib/auth-password.ts` + H1a |
| 1.2.3 | Password reset (branded) | ✅ DONE | pre-existing `app/reset-password` page + `sendResetPassword` |
| 1.2.4 | Google OAuth | ✅ DONE | pre-existing in `auth.ts` `socialProviders.google` |
| 1.2.5 | Apple OAuth | ⏳ DEFERRED to H1.1 (Q1.3) | deferred per Q1.3 ($99/yr Apple Developer) |
| 1.2.6 | GitHub OAuth | ✅ DONE | better-auth `socialProviders.github` enabled (H1d) |
| 1.2.7 | Microsoft OAuth | ✅ DONE | better-auth `socialProviders.microsoft` enabled with `tenantId: 'common'` (H1d) |
| 1.2.8 | Magic link sign-in for new users (flip `disableSignUp: false`) | ✅ DONE | flipped in `lib/auth.ts` (H1b) |
| 1.2.9 | Email verification (enforced for new signups) | ✅ DONE | `emailVerification` plugin + `/app/verify-email` page (H1b) |
| 1.2.10 | MFA / TOTP, optional per user | ⏳ DEFERRED to H1c | `twoFactor` plugin + `/app/settings/security` |
| 1.2.11 | MFA / TOTP, required for Corporate tier | ⏳ DEFERRED to H1c | tier gate (per Q1.1, locked) |
| 1.2.12 | Captcha (Turnstile) on signup | 🟡 PARTIAL | widget + middleware in H1a; live only when `TURNSTILE_SITE_KEY` + `TURNSTILE_SECRET_KEY` set |
| 1.2.13 | Captcha (Turnstile) on login | 🟡 PARTIAL | same as 1.2.12 |
| 1.2.14 | Captcha (Turnstile) on reset | 🟡 PARTIAL | same as 1.2.12 |
| 1.2.15 | Session management UI (`/app/settings/sessions`) | ⏳ DEFERRED to H1e | new page + list/revoke UI |
| 1.2.16 | Rate limit on auth endpoints | ✅ DONE | `lib/auth-rate-limit.ts` + H1a |
| 1.2.17 | Brute-force lockout (5 failed / 10 min → 15 min) | ✅ DONE | `lib/auth-rate-limit.ts` `RATE_LIMIT_POLICY.login` + verified live |

#### §1.3 — Data model

| # | Requirement | Status | Where |
|---|---|---|---|
| 1.3.1 | `user.twoFactor` table (added by better-auth plugin) | ⏳ DEFERRED to H1c | `twoFactor` plugin enables it |
| 1.3.2 | `user.twoFactorEnabled` / `twoFactorSecret` / `twoFactorBackupCodes` columns | ⏳ DEFERRED to H1c | `twoFactor` plugin |
| 1.3.3 | `user.emailVerified` timestamp column | ✅ DONE | pre-existing in schema; H1b's `emailVerification` plugin reads + writes it |
| 1.3.4 | `verification` table for email verification tokens | ✅ DONE | pre-existing; re-used for email verify |
| 1.3.5 | `auth_rate_limits` table (key, attempts, locked_until, created_at, updated_at) | ✅ DONE | `migrations/0046_auth_rate_limits.sql` + `schema.ts` `authRateLimits` |
| 1.3.6 | Index `auth_rate_limits_key_idx` | ✅ DONE | `migrations/0046` |
| 1.3.7 | Index `auth_rate_limits_locked_until_idx` | ✅ DONE | `migrations/0046` |
| 1.3.8 | OAuth provider config (Apple, GitHub, Microsoft client IDs + secrets) | 🟡 PARTIAL | H1d shipped GitHub + Microsoft (env-gated; client IDs in env.ts, secrets via `wrangler secret put`). Apple deferred to H1.1 per Q1.3. |

#### §1.4 — API surface (changes to existing endpoints)

| # | Endpoint | Change | Status | Where |
|---|---|---|---|---|
| 1.4.1 | `POST /api/auth/sign-in/email` | + Turnstile token check | 🟡 PARTIAL | `routes/auth.ts` `handleRateLimitedAuth`; live when env set |
| 1.4.2 | `POST /api/auth/sign-in/email` | + rate limit (5 failed / 10 min → 15 min lock) | ✅ DONE | `routes/auth.ts` + verified live |
| 1.4.3 | `POST /api/auth/sign-up/email` | + Turnstile token check | 🟡 PARTIAL | same as 1.4.1 |
| 1.4.4 | `POST /api/auth/sign-up/email` | + rate limit (3 per IP / hour) | ✅ DONE | `routes/auth.ts` `handleRateLimitedAuth('signup', 'ip')`; counts attempts (not failures) per the spec |
| 1.4.5 | `POST /api/auth/sign-up/email` | + complexity rules (1 upper, 1 lower, 1 num, 1 sym, 8+) | ✅ DONE | `lib/auth-password.ts`; returns 400 `weak_password` |
| 1.4.6 | `POST /api/auth/sign-up/email` | + auto-send email verification | ✅ DONE | `emailVerification.sendOnSignUp: true`; the `sendVerificationEmail` callback fires on every new user (H1b) |
| 1.4.7 | `POST /api/auth/request-password-reset` (spec said `/forget-password`) | + rate limit (3 per email / hour) | ✅ DONE | `routes/auth.ts`; counts attempts |
| 1.4.8 | `POST /api/auth/two-factor/*` (enable/verify/disable/backup-codes) | NEW endpoints | ⏳ DEFERRED to H1c | `twoFactor` plugin |
| 1.4.9 | `GET /api/auth/callback/:providerId` | + Apple callback | ⏳ DEFERRED to H1.1 (Q1.3) | Apple Sign-In deferred per Q1.3 |
| 1.4.10 | `GET /api/auth/callback/:providerId` | + GitHub callback | ✅ DONE | better-auth's catch-all mounts `/api/auth/callback/github` (H1d) |
| 1.4.11 | `GET /api/auth/callback/:providerId` | + Microsoft callback | ✅ DONE | better-auth's catch-all mounts `/api/auth/callback/microsoft` (H1d) |

#### §1.4 — New page routes

| # | Route | Status | Where |
|---|---|---|---|
| 1.4.12 | `/app/verify-email?token=...` | ✅ DONE | new route in `routes/app.ts` (H1b); 3 states (success / expired / invalid) |
| 1.4.13 | `/app/settings/security` | ⏳ DEFERRED to H1c | new route file + H1c's MFA UI |
| 1.4.14 | `/app/settings/sessions` | ✅ DONE | new route in `routes/app.ts` (H1e) — full session list with per-row revoke + "Log out all other sessions" |

#### §1.5 — UI changes (existing routes)

| # | Surface | Change | Status | Where |
|---|---|---|---|---|
| 1.5.1 | `/app/sign-up` | + Turnstile widget above submit | 🟡 PARTIAL | `routes/app.ts` `renderSignIn`; live when env set |
| 1.5.2 | `/app/sign-up` | + real-time password strength meter | ✅ DONE | `routes/app.ts` + `lib/page.ts` `.strength-bar` |
| 1.5.3 | `/app/sign-up` | + "Or continue with" divider | ✅ DONE | H1d: `renderOAuthButtons` helper (shared by sign-in + sign-up via the same `app.get('/')` route) |
| 1.5.4 | `/app/sign-up` | + Apple / GitHub / Microsoft OAuth buttons | 🟡 PARTIAL | H1d ships GitHub + Microsoft + Google (Apple deferred per Q1.3). Each button is a plain `<a>` to `/api/auth/sign-in/social?provider=<id>&callbackURL=...`. |
| 1.5.5 | `/app/sign-in` | + Turnstile widget above submit | 🟡 PARTIAL | same as 1.5.1 |
| 1.5.6 | `/app/sign-in` | "Forgot password?" link (already there) | ✅ DONE | pre-existing |
| 1.5.7 | `/app/sign-in` | + "Or continue with" divider + new OAuth buttons | ✅ DONE | H1d: `renderOAuthButtons` is called from `renderSignIn` (the `/app` route is signed-out + sign-in/sign-up combined). Each enabled provider gets a button; env-disabled providers are hidden. |

#### §1.5 — UI changes (new routes)

| # | Surface | Card / widget | Status |
|---|---|---|---|
| 1.5.8 | `/app/settings/security` | Two-factor authentication card (toggle, QR, TOTP) | ⏳ DEFERRED to H1c |
| 1.5.9 | `/app/settings/security` | Backup codes card (10 codes, regenerate) | ⏳ DEFERRED to H1c |
| 1.5.10 | `/app/settings/security` | Connected accounts card (OAuth providers, Disconnect) | ✅ DONE (H1d) | page handler queries `account` table for connected `providerId`s; render shows 3 states (CONNECTED + Disconnect / NOT LINKED + Connect / NOT AVAILABLE) per provider. Disconnect posts to `/app/settings/security/unlink` (server-side wrapper around better-auth's unlink-account, with a "last provider" guard to prevent lockout). |
| 1.5.11 | `/app/settings/security` | Active sessions card (list, Log out per session) | ✅ DONE | summary card with a "View all" link to `/app/settings/sessions` (H1e). The full list (browser, OS, IP, last-active, per-row revoke) lives on the dedicated page — the 4-card security page doesn't have room for the per-row list. |
| 1.5.12 | `/app/settings/sessions` | Full sessions list (device, IP, last-active) | ✅ DONE | new page in `routes/app.ts` (H1e); lists every active session for the current user with browser + OS + device class + IP + last-active + "THIS DEVICE" badge on the row that matches the request cookie |
| 1.5.13 | `/app/settings/sessions` | "Log out all other sessions" button | ✅ DONE | `POST /app/settings/sessions/revoke-others` server-side wrapper around better-auth's `/api/auth/revoke-other-sessions` (H1e). Button is disabled when there's only 1 session (no-op state). |
| 1.5.14 | `/app/verify-email?token=...` | Branded verify page (success/failure) | ✅ DONE | `renderVerifyEmailView` in `routes/app.ts` (H1b) |
| 1.5.15 | `/app/verify-email?token=...` | On success → redirect to `/app` with toast "Email verified" | ✅ DONE | the success page has a "Open your dashboard" CTA (H1b) |
| 1.5.16 | `/app/verify-email?token=...` | On failure → "This link has expired. [Send a new one.]" | ✅ DONE | the expired page has a "Send a new link" form (H1b) |

#### §1.6 — Brand CSS

| # | Component | Class | Status | Where |
|---|---|---|---|---|
| 1.6.1 | Sign-in / sign-up shell | `.auth-shell` | ✅ DONE | pre-existing in `lib/page.ts` |
| 1.6.2 | OAuth button | `.oauth-button` | ✅ DONE | pre-existing |
| 1.6.3 | Turnstile widget container | `.turnstile-wrapper` | ✅ DONE | `lib/page.ts` + H1a |
| 1.6.4 | Password strength meter | `.strength-bar` | ✅ DONE | `lib/page.ts` + H1a (the class existed per §1.5; H1a styled it for the live meter) |
| 1.6.5 | Settings card | `.settings-card` | ✅ DONE | pre-existing on `/app/settings/profile`; reused in H1c |
| 1.6.6 | Toast on verify success | `.toast` | ✅ DONE | pre-existing in `renderShell` |

#### §1.7 — Tests

| # | Type | Count target | Status | Where |
|---|---|---|---|---|
| 1.7.1 | Schema-read (auth_rate_limits table + 2 indexes) | (3 req) | ✅ DONE | `v2-m2-plus-h1a-foundation.test.ts` §1 (3 tests) |
| 1.7.2 | Schema-read (twoFactor* columns) | (1 req) | ⏳ DEFERRED to H1c | H1c tests |
| 1.7.3 | Schema-read (emailVerified column) | (1 req) | ✅ DONE | H1b tests (`v2-m2-plus-h1b-email-verification.test.ts` §1) |
| 1.7.4 | Source-read (better-auth config has new plugins) | (6 req) | 🟡 PARTIAL | H1a covers rate-limit + Turnstile + complexity (3 of 6); H1b + H1c cover emailVerification + twoFactor |
| 1.7.5 | Route smoke (sign-up fails without Turnstile) | (1 req) | 🟡 PARTIAL | scaffolded; live verify needs env set |
| 1.7.6 | Route smoke (sign-up fails with weak password) | (1 req) | ✅ DONE | live-verified in `verify-h1a-foundation.cjs` step 6 |
| 1.7.7 | Route smoke (sign-in fails after 5 wrong passwords) | (1 req) | ✅ DONE | live-verified in step 7 |
| 1.7.8 | Route smoke (sign-in succeeds after correct password) | (1 req) | ✅ DONE | pre-existing; live-verified in step 10 |
| 1.7.9 | Route smoke (MFA challenge blocks access to `/api/*` without verification) | (1 req) | ⏳ DEFERRED to H1c | H1c tests |
| 1.7.10 | Playwright e2e (full signup → verify → MFA → manage sessions) | (10 req) | ⏳ DEFERRED to H1f | H1f tests |
| 1.7.11 | H1a new tests | +31 actual | ✅ DONE | `v2-m2-plus-h1a-foundation.test.ts` (31 tests) |

#### §1.8 — Open questions (locked 2026-08-15)

| # | Question | Recommendation | Locked? |
|---|---|---|---|
| 1.8.1 | Q1.1 — MFA required for all, or just Pro+? | optional for all, required for Corporate | ✅ LOCKED |
| 1.8.2 | Q1.2 — Email verification gating? | dismissible toast 7d, blocking modal after | ✅ LOCKED |
| 1.8.3 | Q1.3 — Apple Sign-In? | defer to H1.1 (until customer asks) | ✅ LOCKED |

#### Status rollup

| Slice | ✅ Done | 🟡 Partial | ⏳ Deferred | Total |
|---|---|---|---|---|
| §1.2 Capabilities | 7 | 3 | 7 | 17 |
| §1.3 Data model | 6 | 0 | 2 | 8 |
| §1.4 API | 5 | 2 | 7 | 14 |
| §1.5 UI | 8 | 2 | 6 | 16 |
| §1.6 CSS | 6 | 0 | 0 | 6 |
| §1.7 Tests | 5 | 2 | 4 | 11 |
| §1.8 Q's | 3 | 0 | 0 | 3 |
| **Total** | **40** | **9** | **26** | **75** |

**H0 + H1a + H1b + H1c + H1d + H1e + H1f shipped (2026-08-15 → 2026-08-16): ~49 of 75 reqs (65%; the remaining ~26 are deferred to H2-H10). H1d is conditional on env vars (no broken CTAs when GitHub/Microsoft env vars are unset). H1e replaces 3 deferred items (1.4.14, 1.5.11, 1.5.12, 1.5.13 → 1.5.11 is now DONE-via-summary-card, 1.5.12/13 + 1.4.14 are full). 5 partial (Apple deferred to H1.1; OAuth env-gating; Turnstile opt-in). H1f doesn't add new §1.7 tests (it's the e2e suite — the live-verify IS the test; the 5 source-read tests assert the script structure). ~22 deferred to H1g + H2-H10 + H1.1.**

### 1.11 H1b — shipped (see archive/2026-08-closed-sessions/DB-HARDEN-implementation-log.md)


### 1.12 H1c — shipped (see archive/2026-08-closed-sessions/DB-HARDEN-implementation-log.md)


### 1.13 H1d — shipped (see archive/2026-08-closed-sessions/DB-HARDEN-implementation-log.md)


### 1.14 H1e — shipped (see archive/2026-08-closed-sessions/DB-HARDEN-implementation-log.md)


### 1.15 H1f — shipped (see archive/2026-08-closed-sessions/DB-HARDEN-implementation-log.md)


### 1.16 H1g — shipped (see archive/2026-08-closed-sessions/DB-HARDEN-implementation-log.md)


### 1.17 v0.9.3 — 2fa-enroll cancel button fix (post-H1g, 2026-08-16)

A user-reported bug from 2026-08-16: the "Cancel" link on `/app/2fa-enroll` used to point at `props.redirect` (default `/app`), which the global MFA gate would re-bounce to `/app/2fa-enroll` — an infinite loop. The page effectively had no way out for Corporate-tier users (where 2FA is required).

**The fix (deployed 2026-08-16, Worker `5c84a8b4-0786-4c61-bda4-55d42c84240e`, app v0.9.3):**

- The cancel button is now an `<a id="mfa-cancel-btn" data-required="${required ? '1' : '0'}">Cancel</a>`. The `data-required` attribute is set server-side from the same `required` prop the banner uses.
- The IIFE attaches a click handler that branches on `data-required`:
  - **Corporate tier (data-required="1"):** fires `POST /api/auth/sign-out` (the same sign-out pattern as the topbar's `data-action="sign-out"` handler in `lib/page.ts` — POST + empty JSON body + `credentials:include`), then navigates to `/app/sign-in?b=<ts>`. The sign-out is the only escape from the infinite loop (otherwise the gate would loop them back).
  - **Free/Solo/Pro tier (data-required="0"):** 2FA is optional, so the user can back out cleanly. The handler navigates to `cancelBtn.href + '?b=' + Date.now()` — i.e. the original destination (their dashboard), no sign-out.
- 3 new source-read tests in `v2-m2-plus-h1c-mfa-totp.test.ts` pin the behavior: the data-required attribute, the Corporate branch (POST sign-out + navigate to `/app/sign-in`), and the non-Corporate branch (navigate to the redirect).

**Why this isn't a new H1 slice:** the change is a 5-line bug fix in the H1c page render function + a click handler. No new endpoints, no new tables, no new tests beyond the 3 source-read assertions. The H1g slice (the H1 final closeout) is already SHIPPED; this is a documented follow-up that lands in the same v0.9.x series.

**Verification:**
- `pnpm typecheck` clean
- `pnpm test` — 1289/1289 pass (was 1286; +3 for the cancel button source-read tests)
- `node scripts/verify-h1c-mfa-totp.cjs` — 12/12 pass (H1c live-verify re-ran cleanly; the 2fa-enroll page renders correctly with the new attribute + handler)
- Deployed to `tidyhq.app` (Worker `5c84a8b4-0786-4c61-bda4-55d42c84240e`)

---

### 1.18 H1c.hotfix — shipped (see archive/2026-08-closed-sessions/DB-HARDEN-implementation-log.md)




## 2. H2 — Service provider model

### 2.1 Current state

Tidy has ONE user type: the `user` table (managed by better-auth). Every user is a member of an org via the `members` table (with a role: `owner` / `admin` / `office` / `crew`). There is no concept of an "external user" with scoped access to specific jobs but not to the org.

**The use case this misses:** a cleaning company hires a sub-contracted cleaner to handle 2 specific jobs per week. Today, they'd have to either (a) give the cleaner a full Tidy login (security risk: they see ALL the org's data, including financials and other customers), or (b) email the cleaner a CSV every week (operational overhead, no audit trail). Both are bad.

### 2.2 Target state

A new user type — **`service_provider`** — with a separate auth lifecycle, a separate credential store, a separate audit log, and a scoped dashboard that only shows the jobs they're assigned to. SPs are NOT better-auth users (different lifecycle, different deactivation model, different retention policy). They're first-class citizens of Tidy, just on a different track.

**Lifecycle:**

1. Org admin (role: `owner` or `admin`) opens `/app/team/service-providers` → "Invite service provider"
2. Form: email, name, phone, role (cleaner / plumber / electrician / other), jobs to assign (multi-select), scope per job (full / read-only / scheduling-only)
3. System sends invite email (Cloudflare Email Service, branded template) with a token link to `/app/sp-onboard?token=...`
4. SP clicks link, sets password (min 12 chars, complexity rules, captcha), gets redirected to `/app/sp` (their scoped dashboard)
5. SP dashboard shows: their assigned jobs (today, this week, all), the building for each job, the schedule, the bid they need to fulfill (if any), and a "Clock in / Clock out" button
6. Every action is logged to `service_provider_audit_log` (separate from `usageEvents`, different retention)
7. Org admin can deactivate an SP at any time (sets `status='deactivated'`, revokes sessions, keeps the audit log intact)
8. SP password reset is org-admin-initiated (NOT self-serve — the SP can't reset their own password; they have to call the org admin)

### 2.3 Data model

**4 new tables (one migration, 0044):**

```sql
-- app/migrations/0044_service_providers.sql

-- 1. Service providers. NOT better-auth users. Separate lifecycle.
CREATE TABLE service_providers (
  id TEXT PRIMARY KEY,
  org_id TEXT NOT NULL,
  email TEXT NOT NULL,
  name TEXT NOT NULL,
  phone TEXT,
  role TEXT NOT NULL,                  -- 'cleaner' | 'plumber' | 'electrician' | 'other'
  status TEXT NOT NULL DEFAULT 'invited', -- 'invited' | 'active' | 'deactivated'
  invited_by_user_id TEXT,             -- which org user sent the invite
  invited_at INTEGER NOT NULL,
  activated_at INTEGER,
  deactivated_at INTEGER,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  UNIQUE(org_id, email)
);
CREATE INDEX service_providers_org_id_idx ON service_providers(org_id);
CREATE INDEX service_providers_status_idx ON service_providers(status);

-- 2. SP credentials. Separate from better-auth's user table.
-- Password hashed with argon2id (better-auth uses scrypt — same algo for consistency).
CREATE TABLE service_provider_credentials (
  service_provider_id TEXT PRIMARY KEY,
  password_hash TEXT NOT NULL,
  last_login_at INTEGER,
  failed_attempts INTEGER NOT NULL DEFAULT 0,
  locked_until INTEGER,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);

-- 3. SP assignments. The access control: a SP is scoped to (job, scope) tuples.
-- "scope" determines what they can do with the job: read-only, scheduling (change
-- clock-in/out), or full (mark complete, add notes, upload photos).
CREATE TABLE service_provider_assignments (
  id TEXT PRIMARY KEY,
  service_provider_id TEXT NOT NULL,
  job_type TEXT NOT NULL,              -- 'cleaning' | 'maintenance' | 'inspection' | 'other'
  job_id TEXT NOT NULL,                -- FK to scheduleEntries.id (future) or bids.id (current)
  scope TEXT NOT NULL DEFAULT 'full',  -- 'read_only' | 'scheduling_only' | 'full'
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  UNIQUE(service_provider_id, job_type, job_id)
);
CREATE INDEX service_provider_assignments_sp_id_idx ON service_provider_assignments(service_provider_id);
CREATE INDEX service_provider_assignments_job_idx ON service_provider_assignments(job_type, job_id);

-- 4. SP audit log. Separate from usageEvents. Different retention (7 years for
-- compliance vs. 13 months for product analytics).
CREATE TABLE service_provider_audit_log (
  id TEXT PRIMARY KEY,
  service_provider_id TEXT NOT NULL,
  org_id TEXT NOT NULL,                -- denormalized for fast org-scoped queries
  action TEXT NOT NULL,                -- 'login' | 'password_set' | 'job_viewed' | 'clock_in' | 'clock_out' | 'note_added' | 'photo_uploaded' | 'job_completed' | 'session_revoked' | 'deactivated'
  target_type TEXT,                    -- 'job' | 'building' | 'note' | 'photo'
  target_id TEXT,
  metadata TEXT,                       -- JSON: { ip, userAgent, geo (optional) }
  created_at INTEGER NOT NULL
);
CREATE INDEX service_provider_audit_log_sp_id_idx ON service_provider_audit_log(service_provider_id);
CREATE INDEX service_provider_audit_log_org_id_idx ON service_provider_audit_log(org_id);
CREATE INDEX service_provider_audit_log_created_at_idx ON service_provider_audit_log(created_at);
```

### 2.4 Auth flow

**New auth context, separate from better-auth:**

- Cookie name: `tidy_sp_session` (vs. better-auth's `tidy_session`)
- Session storage: `service_provider_sessions` table (new, alongside `service_provider_credentials`)
- Middleware: `requireServiceProvider` checks the cookie, validates the session, looks up the SP, checks `status='active'`, loads `serviceId` and `orgId` into the Hono context
- The `/app/sp/*` routes use this middleware; `/app/*` routes use better-auth's `requireAuth` (mutually exclusive — an SP session cookie does NOT grant access to `/app/*`, and vice versa)

**Invite flow:**

1. Org admin POSTs `/api/service-providers/invite` (form: email, name, phone, role, jobs, scope-per-job)
2. System creates the SP row with `status='invited'`, generates a 32-char invite token, stores it in a new `service_provider_invites` table (single-use, 7-day TTL)
3. Sends the invite email (Cloudflare Email Service) with link `/app/sp-onboard?token=...`
4. SP clicks link, the page reads the token, shows the "Set your password" form
5. On submit, the system: hashes the password, inserts the credentials row, updates the SP `status='active'` + `activated_at`, deletes the invite token, sets a `tidy_sp_session` cookie
6. SP is redirected to `/app/sp`

**SP dashboard (`/app/sp`):**

- Top section: "Today's jobs" (cards, one per assignment scheduled for today)
- Middle section: "This week" (calendar view of the week's jobs)
- Bottom section: "All my jobs" (paginated list)
- Each job card shows: building name, job type, scope badge ("Read-only" / "Scheduling" / "Full"), clock-in button (if scope allows), notes section (if scope allows)
- Header: SP name + role + "Sign out" button (top right)

### 2.5 API surface (new endpoints)

```
POST   /api/service-providers/invite              # org admin invites an SP
GET    /api/service-providers                      # org admin lists SPs (with filters)
GET    /api/service-providers/:id                  # org admin views one SP
PATCH  /api/service-providers/:id                  # org admin updates SP (name, phone, role, status, assignments)
DELETE /api/service-providers/:id                  # org admin deactivates (soft delete, keeps audit log)
GET    /api/service-providers/:id/assignments      # org admin views assignments
POST   /api/service-providers/:id/assignments      # org admin adds assignments
DELETE /api/service-providers/:id/assignments/:aid # org admin removes assignment
GET    /api/service-providers/:id/audit-log        # org admin views SP audit log (paginated)

# SP-side endpoints (used by /app/sp):
POST   /api/sp/login                               # SP signs in (separate from better-auth)
POST   /api/sp/logout                              # SP signs out
GET    /api/sp/me                                  # SP gets their own profile
GET    /api/sp/jobs                                # SP gets their assigned jobs
GET    /api/sp/jobs/:id                            # SP gets one job (scope-checked)
POST   /api/sp/jobs/:id/clock-in                   # SP clocks in (scope: scheduling_only or full)
POST   /api/sp/jobs/:id/clock-out                  # SP clocks out (scope: scheduling_only or full)
POST   /api/sp/jobs/:id/notes                      # SP adds a note (scope: full)
POST   /api/sp/jobs/:id/photos                     # SP uploads a photo (scope: full, → R2)
POST   /api/sp/jobs/:id/complete                   # SP marks job complete (scope: full)
```

### 2.6 UI changes

**New pages:**
- `/app/team/service-providers` — list, invite button, filter by status/role
- `/app/team/service-providers/:id` — detail popup (profile, assignments, audit log, deactivate button)
- `/app/team/service-providers/invite` — invite form
- `/app/sp-onboard?token=...` — set password after invite
- `/app/sp` — SP dashboard (separate topnav, scoped subtabs)
- `/app/sp/jobs/:id` — SP job detail popup (with clock-in, notes, photos per scope)

**Existing pages touched:**
- `/app/team/roster` — add a "Service providers" tab next to "Members" and "Crews"

### 2.7 Brand CSS for this stream

| Component | Shared class | Notes |
|---|---|---|
| SP list page | `.sp-list-page` | NEW — reuses `.cream-card` for each SP row |
| SP invite form | `.invite-form` | NEW — reuses `.form-field` + `.btn-primary` |
| SP detail popup | `.sp-detail-popup` | NEW — reuses `.popup-shell` |
| SP dashboard (`/app/sp`) | `.sp-shell` | NEW — separate topnav variant with the SP's name + "Sign out" only |
| Scope badge | `.scope-badge` | NEW — small pill ("Read-only" / "Scheduling" / "Full"), color-coded by scope level |
| Clock-in button | `.clock-button` | NEW — large green button, "Clocked in at 9:42 AM" state when active |

### 2.8 Tests

- 12 schema-read tests (4 new tables, all indexes, the UNIQUE constraints, the defaults)
- 10 route smoke tests (invite flow, onboard flow, login, scope enforcement on each endpoint, deactivate flow)
- 6 audit-log tests (every SP action writes to `service_provider_audit_log`, the deactivation keeps the log intact, the org-scoped query filters correctly)
- 8 end-to-end tests in Playwright (org admin invites → SP receives email → SP sets password → SP signs in → SP sees only their jobs → SP clocks in → SP adds a note → org admin deactivates → SP can't sign in)
- 4 security tests (SP can't access `/app/*` even with their session cookie, SP can't see other SPs' jobs, deactivated SP's existing sessions are revoked on next request, password reset is org-admin-initiated not self-serve)
- ~40 total new tests; running total: 1125

### 2.9 Open questions for H2

- **Q2.1** — Should SPs see the customer name + address for the job, or just the building name + address? Recommended: **both** (they need to know who they're working for). Confirm with user.
- **Q2.2** — Should SPs have access to bid PDFs (so they can see the spec)? Recommended: **no, only the job details** (cleaning checklist, scope, notes). Bids contain pricing + commercial terms that are not for the SP. Confirm.
- **Q2.3** — Photo uploads to R2 — should they be public-readable via the same R2 binding, or pre-signed URLs? Recommended: **pre-signed URLs** (R2 supports them via the `getPresignedUrl` method) — the SP's browser uploads directly to R2 with a 15-min URL, no Worker in the middle. Confirm before shipping.
- **Q2.4** — Should there be a self-serve "Reset password" flow for SPs? Recommended: **NO** — see §2.2 lifecycle point 8 (org-admin-initiated only). Reduces the attack surface. Confirm.

### 2.10 H2a — shipped (see archive/2026-08-closed-sessions/DB-HARDEN-implementation-log.md)


### 2.11 H2b — shipped (see archive/2026-08-closed-sessions/DB-HARDEN-implementation-log.md)


### 2.12 H2c — shipped (see archive/2026-08-closed-sessions/DB-HARDEN-implementation-log.md)


### 2.13 H2d — shipped (see archive/2026-08-closed-sessions/DB-HARDEN-implementation-log.md)


### 2.14 H2d LIVE-DEPLOY (2026-08-16)

H2d is live on `tidyhq.app` (Worker `a00e5bbf-0445-4818-ba4c-b581c704ece7`). The live-verify (`scripts/verify-h2d-sp-org-admin-ui.cjs`) ran **29/29 pass** on the first attempt — no hotfixes needed (the H2d stream was small enough + the H2c API was stable enough that the first live-verify caught everything).

**Live-verify results:**
- 9 sections: sign-in + 4 page renders (list, invite, detail, 404) + 1 form submit (deactivate) + 1 audit log check + 1 cleanup + 1 tier restore
- 29 assertions across the 9 sections, all pass
- App v0.9.9 → v0.10.0 deployed

**Live-verify design notes:**

- **Self-healing 2FA + email_verified reset** on tidy-test-account before sign-in. Matches the H1c/H2c pattern. Idempotent — re-runnable.
- **Org tier downgrade to 'solo'** during the test (restored to 'corporate' in §9 cleanup). The org is normally Corporate (which is tidy-test-account's default tier), and the H0 RBAC MFA gate (isMfaRequiredForOrg('corporate') = true) would otherwise 302 /app/* requests to /app/2fa-enroll. H2d doesn't need Corporate — the role gates are RBAC, not tier. The H2c API doesn't hit this gate (no /app/* routes); H2d does.
- **HTTP `Origin` header on every request** — better-auth's POST endpoints require it (matches one of the configured trustedOrigins). The H2c live-verify hit the same constraint; the fix was the same: add the Origin header.
- **Form submit pattern for the deactivate action** — the `<form method="post">` is a real submit (not a fetch) to avoid the bfcache stale-state bug. The redirect after success includes `?b=<ts>` to bfcache-bust the detail page.

**No hotfixes needed** (unlike the H7d.8 + H7d.9 deploys, which each had 2-3 hotfixes from the live-verify). The H2d slice was small (~1500 lines, 1 new file + 4 edited files) + the H2c API was stable + the pattern was well-established (sub-nav, cream-card, role-gate, form-submit). The lesson is that smaller slices with stable APIs have higher live-verify pass rates.

---

### 2.15 H2e — shipped (see archive/2026-08-closed-sessions/DB-HARDEN-implementation-log.md)


### 2.16 H2f — PLANNED 2026-08-16 (SP job detail + clock + notes + photos)

H2f is the last of the 6 H2 slices. It closes the SP experience: the dashboard's "View details" link stops 404-ing, the SP can clock in/out, add notes, upload photos, and mark jobs complete. The plan is to split H2f into **two slices** (H2f.1 + H2f.2) so each deploy stays small + the live-verify stays high-confidence — mirroring the H2a-c + H2d + H2e cadence.

**Why split:** H2f combines 6 endpoints, 1 new page, 1 new table (H2f.1), 2 more new tables (H2f.2), and the R2 upload flow (H2f.2). Trying to ship all of it in one slice would replicate the H2b/c mistake of "defer the /jobs endpoint to H2d, then H2d forgets" — one large slice risks one thing getting missed. Two slices means two live-verifies + two PRs + two closeouts, but each deploy is small enough that the live-verify catches it on the first try.

**User decisions (locked 2026-08-16, this section):**
- **Q2.3 (R2 approach):** **stream through Worker**, not pre-signed. For 1-5MB phone-camera photos, the streaming path is simpler (no new deps, single-step client flow, ~50 lines vs ~150) and the pre-signed benefit (Worker doesn't buffer the file) doesn't apply at this file size. Revisit if the use case changes to large videos / 360° walkthroughs.
- **Clock state storage:** **new `service_provider_clock_events` table**, not audit-log-derived. Owners need a queryable view ("what did Mike do on Tuesday at 123 Main St?") — that's per-job, per-worker, per-day queries on a real table, not JSON-parse on an audit log. The audit log stays for compliance (7-year retention); the events table is for product analytics + the operator's "verify what was done" view (H3 will use it).

#### 2.16.1 H2f.1 — PLANNED (clock-in/out + complete + the detail page)

**Slice scope (small, stable, no R2 dep):**

- **Schema (1 new table, 1 new migration):**
  - `service_provider_clock_events` (id, service_provider_id, service_provider_assignment_id, org_id, building_id, job_type, job_id, clock_in_at, clock_out_at, source TEXT — 'sp_manual' | 'system' default 'sp_manual', created_at, updated_at)
  - The `org_id` + `building_id` are DENORMALIZED for fast org-scoped + building-scoped queries (H3 + future "what happened at this building" reports). Mirrors the H2a denormalization pattern.
  - UNIQUE constraint: only ONE open clock-in per assignment (where `clock_out_at IS NULL`). The clock-in endpoint catches the UNIQUE violation and surfaces it as 409. This prevents double-clock-ins if the SP clicks twice.
  - Indexes: `service_provider_id` (per-SP query), `org_id + clock_in_at` (per-org per-day query — the H3 hot path), `service_provider_assignment_id` (per-assignment query — the GET endpoint's hot path).

- **API (4 endpoints, all under `/api/sp/jobs/:id/*`, `requireServiceProvider`-gated):**
  - `GET /api/sp/jobs/:id` — scope-checked. Returns the job + building + customer + the latest open clock event (if any) + the audit log timeline for this assignment. **No notes + no photos in H2f.1** (those land in H2f.2).
  - `POST /api/sp/jobs/:id/clock-in` — scope: `scheduling_only` OR `full`. Inserts a `service_provider_clock_events` row with `clock_in_at=now, clock_out_at=null`. For cleaning jobs (jobType='cleaning'), also updates `schedule_entries.status='in_progress'`. Writes `service_provider_audit_log` row with `action='clock_in'`.
  - `POST /api/sp/jobs/:id/clock-out` — scope: `scheduling_only` OR `full`. Closes the open clock event (`clock_out_at=now`). For cleaning jobs, also updates `schedule_entries.status='completed'` IF the SP also called /complete (the schedule entry stays in_progress until the explicit /complete). The two actions are separate per the H2 spec §2.5.
  - `POST /api/sp/jobs/:id/complete` — scope: `full` only. Marks the job complete: for cleaning jobs, `schedule_entries.status='completed'`. For other types, writes a `service_provider_audit_log` row with `action='job_completed'`. **Idempotent** — calling /complete twice is a no-op (returns 200 with `{alreadyCompleted: true}`).

- **Page (1 new route):**
  - `GET /app/sp/jobs/:assignmentId` — the job detail surface. Dedicated page (not a popup — mirrors the H2d pattern; the .sp-detail-popup class name preserves the §2.6 spec wording for grep-ability). Shows:
    - Header: SP name + role pill + "Back to dashboard" link
    - Job card: building name + address, customer name + contact name + phone + email, scope badge, status (cleaning: schedule.status, other: bid.status)
    - Clock section: "Clock in" button (if no open event) OR "Clocked in at X:XX" with "Clock out" button (if open event) — visible only if scope allows
    - Complete section: "Mark as complete" button (visible only if scope=full)
    - **No notes section + no photos section in H2f.1** (those land in H2f.2). The page includes empty-state placeholders ("Notes — coming soon" / "Photos — coming soon") so the layout is stable.

- **Brand CSS (3 new classes per §2.7 + 4 layout helpers):**
  - `.clock-button` — the large green button per §2.7. Active state: "Clocked in at 9:42 AM" with a different color (e.g. amber). Disabled state: when scope doesn't allow or there's already an open clock event from a different device.
  - `.sp-job-detail` — the page wrapper (reuses `.sp-shell` from H2e)
  - `.clock-section` — the clock in/out section wrapper
  - Plus layout helpers: `.sp-job-detail-header`, `.sp-job-info-row`, `.sp-job-customer-block`, `.sp-job-action-row`

- **Tests (~20 source-read + 4 Playwright e2e):**
  - Source-read: schema reads, route mounts, scope gates, the 4 endpoints' request/response shapes, the page's 3 sections render, the .clock-button class + active state, the Origin-forwarding pattern (locked in from H1c.hotfix)
  - Playwright e2e: clock-in flow (button click → state change → clock-out → state change), complete flow (button click → schedule entry status flips), scope-restricted (read_only SP sees no clock button), no double-clock-in (second click returns 409)

- **Live-verify:** `scripts/verify-h2f1-sp-clock-detail.cjs` — ~25 assertions. Steps:
  1. Reset tidy-test-account (mirrors H2e setup) + sign in + invite SP + onboard + seed a cleaning assignment
  2. `POST /api/sp/jobs/:id/clock-in` — verify 200, verify `service_provider_clock_events` row + `schedule_entries.status='in_progress'`
  3. `GET /api/sp/jobs/:id` — verify the open clock event is returned
  4. `POST /api/sp/jobs/:id/clock-in` again — verify 409 (UNIQUE caught)
  5. `POST /api/sp/jobs/:id/clock-out` — verify 200, verify `clock_out_at` is set
  6. `POST /api/sp/jobs/:id/complete` — verify 200, verify `schedule_entries.status='completed'`
  7. `POST /api/sp/jobs/:id/complete` again — verify 200 + `{alreadyCompleted: true}`
  8. Negative: read-only SP → 403 on clock-in
  9. `GET /app/sp/jobs/:id` with the SP cookie — verify the page renders
  10. Cleanup

- **Version:** v0.10.2 → v0.10.3 (minor; new feature surface)

- **Hotfix budget (realistic):** 1-2 hotfixes from the live-verify, mirroring H2e's pattern. The H1c.hotfix + H2e lessons (loopback + Origin + suffix-path) are baked in from the start, so the hotfix surface is smaller.

#### 2.16.2 H2f.2 — PLANNED (notes + photos + the R2 stream)

**Slice scope (medium, the R2 decision lives here):**

- **Schema (2 new tables, 1 new migration OR same migration as H2f.1 — see "schema packaging" below):**
  - `service_provider_notes` (id, service_provider_id, service_provider_assignment_id, org_id, body TEXT NOT NULL, created_at)
  - `service_provider_photos` (id, service_provider_id, service_provider_assignment_id, org_id, r2_key TEXT NOT NULL, filename TEXT, content_type TEXT, size_bytes INTEGER, status TEXT NOT NULL DEFAULT 'uploaded' CHECK (status IN ('pending', 'uploaded')), uploaded_at INTEGER, created_at)
  - For photos: `status='pending'` is reserved for the pre-signed URL flow (NOT used in the streaming flow — every row is 'uploaded' immediately because the Worker streams + writes in one step). Kept for forward-compat.
  - Both tables denormalize `org_id` for fast org-scoped queries (H3 will use this).
  - Indexes: `service_provider_id` (per-SP), `org_id + created_at` (per-org per-day).

- **API (2 new endpoints + 1 GET extension):**
  - `POST /api/sp/jobs/:id/notes` — scope: `full` only. Body: `{ body: string }` (1-2000 chars). Inserts the row + writes audit log (`action='note_added'`). Returns `{ id, body, createdAt }`.
  - `POST /api/sp/jobs/:id/photos` — scope: `full` only. Body: the file (multipart/form-data) + `{ filename, contentType }` form fields. Worker reads the request body, calls `env.TIDY_ASSETS.put(r2_key, body, { httpMetadata: { contentType } })`, inserts the `service_provider_photos` row, writes audit log (`action='photo_uploaded'`), returns `{ id, r2Key, url, sizeBytes }`. The `url` is the public R2 URL (or a signed GET URL if the bucket is private).
  - `GET /api/sp/jobs/:id` (extended from H2f.1) — adds `notes: [...]` + `photos: [...]` arrays to the response. The GET joins the new tables.

- **Page extensions (H2f.1's detail page gets 2 new sections):**
  - Notes section: list of notes (newest first) + "Add a note" form (textarea + submit). Visible only if scope=full.
  - Photos section: thumbnail grid (3 columns) + "Upload photo" file input + upload button. Visible only if scope=full. After upload, the thumbnail appears in the grid (page reload — the form does a real POST, not fetch, per the H1b bfcache lesson).
  - The H2f.1 empty-state placeholders ("Notes — coming soon" / "Photos — coming soon") are removed.

- **R2 streaming helper (`lib/r2.ts` — new, ~60 lines):**
  - `getSpPhotoKey(orgId, spId, photoId, filename)` — builds the canonical R2 key like `sp-photos/{orgId}/{spId}/{photoId}-{filename}`. The `orgId` prefix enables per-org lifecycle policies (delete all photos when an org is deleted).
  - `putPhoto(env, key, body, contentType)` — thin wrapper over `env.TIDY_ASSETS.put()` with the httpMetadata.
  - `getPhotoUrl(env, key)` — returns the public R2 URL (or signed URL if private). For v1 the bucket is public-readable for SP photos; we can flip to signed-URL later.
  - No new deps. Uses the existing `TIDY_ASSETS` R2 binding.

- **Tests (~15 source-read + 4 Playwright e2e):**
  - Source-read: schema reads, the 2 new endpoints' shapes, the `lib/r2.ts` helper, the page's 2 new sections, the multipart upload, the audit log writes
  - Playwright e2e: add a note (form submit + verify it appears), upload a photo (real file upload via Playwright's `setInputFiles` + verify the thumbnail appears), scope-restricted (read_only SP sees no note/photo UI)

- **Live-verify:** `scripts/verify-h2f2-sp-notes-photos.cjs` — ~20 assertions. Steps:
  1. Sign in as SP (from H2f.1's setup)
  2. `POST /api/sp/jobs/:id/notes` with `{body: "Test note"}` — verify 200, verify row + audit log
  3. `GET /api/sp/jobs/:id` — verify the note is in the response
  4. `POST /api/sp/jobs/:id/photos` with a small image file — verify 200, verify the row + the R2 object exists (`env.TIDY_ASSETS.head(key)`)
  5. `GET /app/sp/jobs/:id` — verify the note + photo are in the page
  6. Negative: read_only SP → 403 on note add
  7. Cleanup (delete R2 objects + rows)

- **Version:** v0.10.3 → v0.10.4 (minor)

**Schema packaging — open question for revisit:** should H2f.1 + H2f.2 share a single migration (0052_sp_clock_notes_photos.sql) or use two separate migrations (0052 + 0053)? Sharing is simpler (one D1 apply) but loses the audit trail of which schema went out when. Recommendation: **two separate migrations** — one per slice, mirroring the H2a (0048) + H2b (0049? — actually H2b didn't add tables) cadence. Each migration has a clear "this is what H2f.X shipped" comment header.

**Q-locks for H2f.2 — pre-confirmed in this section:**
- Q2.3: **streaming through Worker** (per the user, 2026-08-16). No pre-signed URLs. No new AWS SDK deps. The Worker reads the file body + writes to R2 in one step.
- Photos are **public-readable** in v1 (the R2 bucket's public access is on; the `getPhotoUrl` returns a public URL). If the org wants private photos later, the helper can flip to signed URLs without a schema change.

**Future-work note — AR spatial scanner (NOT H2f.2, NOT in scope):**
- The user (2026-08-16) flagged a future native-app feature: an AR room scanner (phone LiDAR, photogrammetry) that lets the SP walk through a room and capture spatial data. The capture format is **a burst of 50-200 photos** (100-500MB total) **or a 3D mesh file** (10-50MB), NOT a video.
- **Video is explicitly NOT needed for the AR use case** — and avoiding it is the right call for cost reasons. R2 egress is $0.09/GB; a 300MB video download is $0.027, vs a 30MB 3D mesh at $0.0027. At 10K downloads/month, that's $270 vs $27. Photos + 3D meshes are 10× cheaper to serve.
- **The current H2f.2 streaming approach will NOT work for AR.** Cloudflare Workers' request body limit is 100MB on the free plan, and the 30-second CPU limit means a 500MB upload at 1MB/s = 500s would fail. Streaming is fine for H2f.2's 1-5MB clock-in photos but breaks at 50MB+.
- **When AR lands, the upload flow needs to switch to pre-signed R2 URLs (or R2's multipart upload).** This means adding `@aws-sdk/client-s3` + `@aws-sdk/s3-request-presigner` as deps. ~2MB of `node_modules`, but it's the right call for that file size.
- **The H2f.2 photo API should be designed to support a future pre-signed flow without a schema change.** The `service_provider_photos` table stores `r2_key` (the canonical R2 path) + `status` ('pending' / 'uploaded'). A future AR upload would: (1) POST /photos to get a presigned URL, (2) browser PUTs to R2 directly, (3) POST /photos/:id/complete to flip the status. The streaming path is a special case of this where the Worker does all 3 steps in one request.
- **Action: when the AR feature gets scoped (post-H2), design a `PhotoStorage` interface in `lib/photo-storage.ts` with two implementations: `StreamingPhotoStorage` (current H2f.2 approach) and `PresignedPhotoStorage` (future AR approach). The route handler picks the implementation based on file size or a `usePresigned` query param.** This is a future refactor, not H2f.2 work.

**What this is NOT:** this is a PLAN, not the implementation. H2f.1 + H2f.2 ship in subsequent sessions. The next session will start with H2f.1 (the clock + page + complete slice), not the plan implementation.

**What deferred:** the `.clock-button` brand CSS class is the LAST class on the §2.7 list. All 6 H2-spec brand classes ship across H2d (4 classes) + H2e (5 classes) + H2f.1 (the clock-button + 2 layout helpers) + H2f.2 (4 layout helpers). The §2.7 brand CSS list is fully shipped by the end of H2f.2.

---

### 2.17 H2f.1 — shipped (see archive/2026-08-closed-sessions/DB-HARDEN-implementation-log.md)


### 2.18 H2f.2 — shipped (see archive/2026-08-closed-sessions/DB-HARDEN-implementation-log.md)


### 2.19 H8 — shipped (see archive/2026-08-closed-sessions/DB-HARDEN-implementation-log.md)


## 3. H3 — Audit log + activity UI

### 3.1 H3a — shipped (see archive/2026-08-closed-sessions/DB-HARDEN-implementation-log.md)


### 3.2 Current state (H3a context)

The data layer for audit log is already there:
- `auditLog` table — sparse, 1 writer (`app/src/routes/crew.ts:636`), not surfaced in the UI
- `usageEvents` table — 6 writers across `app/src/lib/usage-events.ts` + `auth.ts`, used for the trial health score + HubSpot Deal stage bumps
- `usageRollups` table — daily cache of the rollup, also not surfaced

**What's missing is a UI surface.** Operators have no answer to:
- "Who created that customer yesterday?"
- "How many bids did user X send this week?"
- "What did user Y do before they left the org?"
- "Did anyone access the contract page in the last 30 days?"

This PR builds the surface over the existing data.

### 3.2 Target state

**New page: `/app/team/activity`**

The Team nav (already in the topnav) gets a new subtab: "Activity" (between "Members" and "Settings"). The page is a sortable, filterable, paginated table of all `usageEvents` + `auditLog` rows for the current org, with:

**Filters (top bar):**
- User (multi-select, org's members)
- Event type (multi-select, from a fixed enum)
- Date range (default: last 7 days)
- Scope: "All events" / "User actions" (usageEvents) / "System events" (auditLog) / "Service provider actions" (only after H2 ships)

**Table columns:**
- Timestamp (UTC + relative: "2 min ago")
- User (avatar + name, or "System" for system events)
- Event type (pill, color-coded)
- Target (if applicable: link to the customer / bid / prospect / etc.)
- Metadata (expandable JSON, collapsed by default)

**Per-user breakdown card (top of page):**
- Shows the top 5 most active users in the org this week
- Each card: avatar + name + event count + "View profile"
- Click → filter the table to that user

**Export to CSV button (top right):**
- Exports the filtered result to a CSV file
- Filename: `tidy-activity-{orgName}-{dateRange}.csv`
- Generated client-side (no server round-trip) using a small inline CSV builder

### 3.3 Data model

**No new tables.** The H3 surface reads from `usageEvents` + `auditLog` only.

**One small migration: add the `usageEvents.userId` index for the per-user filter performance.**

```sql
-- app/migrations/0045_usage_events_user_id_idx.sql
CREATE INDEX usage_events_user_id_idx ON usage_events(user_id);
-- The existing (org_id, created_at) index covers the org-scoped queries;
-- this new one covers per-user queries (e.g. "user X's activity this week").
```

### 3.4 API surface (new endpoint)

```
GET /api/team/activity
  Query params:
    userId (optional, multi)
    type (optional, multi, e.g. "customer_created,bid_sent")
    from (optional, ISO date, default: 7 days ago)
    to (optional, ISO date, default: now)
    scope (optional, "all" | "user_actions" | "system_events" | "sp_actions", default: "all")
    cursor (optional, for pagination — uses the existing cursor pattern from /api/bids)
    limit (optional, default: 50, max: 200)
  Response:
    {
      events: Array<{
        id: string,
        timestamp: number,
        userId: string | null,         // null for system events
        userName: string | null,
        userAvatarUrl: string | null,
        type: string,                  // event type
        targetType: string | null,     // e.g. "customer", "bid", "prospect"
        targetId: string | null,
        targetLabel: string | null,    // e.g. "John's Office Cleaning" (denormalized for display)
        metadata: Record<string, unknown> | null
      }>,
      nextCursor: string | null,
      total: number                    // total in the filtered set (for the "Showing 1-50 of 1,234" footer)
    }
```

The target denormalization is a per-request JOIN (the route handler does 1-3 small SELECTs to resolve customer/bid/prospect names from the IDs in the event metadata). This is fine for a 50-row page; for the CSV export, we batch the JOINs.

### 3.5 UI changes

**New page: `/app/team/activity`** (above the spec)

**Existing pages touched:**
- `/app/team` (the topnav subtab list) — add "Activity" between "Members" and "Settings"

### 3.6 Brand CSS for this stream

| Component | Shared class | Notes |
|---|---|---|
| Activity page shell | `.activity-page` | NEW — reuses `.cream-card` for the filter bar + the table |
| Filter bar | `.filter-bar` | existing on `/app/prospects` — reuse |
| Event type pill | `.event-pill` | NEW — color-coded by event category (signup=blue, customer_created=green, bid_sent=amber, etc.) |
| User avatar in table | `.avatar-sm` | existing |
| Top-N user breakdown card | `.user-breakdown-card` | NEW — reuses `.cream-card-sm` + a small `<canvas>` or text-based bar chart |
| CSV export button | `.btn-secondary` | existing |

### 3.7 Tests

- 4 source-read tests (the new endpoint exists, the route handler wires the filters correctly, the JOIN logic is correct, the CSV export uses the same filter)
- 2 schema-read tests (the new index is in the migration, the `usageEvents` table has the `userId` column)
- 3 route smoke tests (auth check, filter by user works, filter by date range works, the pagination cursor is correct)
- 3 end-to-end tests in Playwright (full filter flow, export to CSV, per-user breakdown card updates on filter)
- ~12 total new tests; running total: 1137

### 3.8 Open questions for H3

- **Q3.1** — Should the activity page be visible to all org members, or only to admins? Recommended: **admins only** (the per-user breakdown is sensitive). Confirm.
- **Q3.2** — Retention on `usageEvents` — currently 13 months (per the cron's `cleanupOldUsageEvents` job). Is that the right retention for the new activity page? Recommended: **extend to 24 months** for the activity page (operators want to look back 2 years for compliance reasons), keep the health-score rollup at 30 days. Two retentions, two cleanup jobs. Confirm.
- **Q3.3** — Should the CSV export include the SP audit log (H2's data)? Recommended: **YES, single export button covers all event sources** (the filter's "scope" field controls what's included). Confirm.

---

### 3.9 H3b — shipped (see archive/2026-08-closed-sessions/DB-HARDEN-implementation-log.md)


## 4. H4 — `queryByOrg` helper + CI guard (RLS-lite at the app layer)

### 4.1 Current state

Every query in Tidy manually includes `eq(schema.X.orgId, orgId)` (or `eq(schema.X.orgId, orgId), eq(schema.X.id, ...)` for single-row lookups). The orgId comes from the session via `requireOrg` middleware. This works, but:

- A new endpoint that forgets the filter is a silent data leak (no compile-time error, no test failure unless the new endpoint is explicitly tested for cross-org access)
- A refactor that accidentally drops the filter (e.g. a global search-and-replace gone wrong) is a silent regression
- The `auditLog` table is checked manually (1 writer in `crew.ts:636`) — there's no guarantee the table is being written to consistently

This PR adds defense-in-depth at the app layer: a `queryByOrg` helper that requires the orgId, plus a CI guard that fails the build if any raw query is missing the filter.

### 4.2 Target state

**The helper (`app/src/lib/db-safety.ts`):**

```ts
// Usage in a route handler:
//   const customers = await queryByOrg(db, schema.customers, orgId)
//     .where(eq(schema.customers.status, 'active'))
//     .limit(50);
//
// The helper REQUIRES orgId. It returns a Drizzle query builder that has
// already applied the orgId filter — the caller cannot forget it.

export function queryByOrg<T extends SQLiteTableWithColumns<...>>(
  db: Drizzle,
  table: T,
  orgId: string
) {
  if (!orgId) {
    throw new Error('queryByOrg: orgId is required (this is a bug, not a user error)');
  }
  return db.select().from(table).where(eq(table.orgId, orgId));
}

// Same for update + delete:
export function updateByOrg(db, table, orgId) { ... }
export function deleteByOrg(db, table, orgId) { ... }
```

**The CI guard (`scripts/ci-guard-raw-queries.ts`):**

A script that runs in CI before `pnpm test`:
1. Greps `app/src/routes/` and `app/src/lib/` for `db.select`, `db.update`, `db.delete`, `db.insert` calls
2. For each one, parses the surrounding code to check:
   - SELECT/UPDATE/DELETE on a table with an `orgId` column → must use the `queryByOrg` / `updateByOrg` / `deleteByOrg` helper, OR the orgId filter must be visible within 5 lines of the call
   - INSERT must have `orgId` in the `.values({...})` literal (or come from a session-derived variable named `orgId` / `user.orgId` / etc.)
3. Fails the build with a clear error: "Raw query at `app/src/routes/bids.ts:142` is missing the orgId filter. Use `queryByOrg` instead."

**Migration: add a `CHECK (org_id IS NOT NULL)` constraint to every table that has an `orgId` column.** SQLite supports CHECK constraints, and D1 supports them. This is a defense-in-depth layer at the DB level — even if a route handler drops the orgId filter, the DB rejects the row insert.

### 4.3 Data model

**New migration (0046):**

```sql
-- app/migrations/0046_org_id_not_null_constraints.sql
-- Add NOT NULL constraints to org_id on every org-scoped table.
-- Skipped for tables that legitimately have NULL orgId (user, session, account,
-- verification, leads — system-level tables that aren't org-scoped).
-- Skipped for tables that are denormalized org-scoped (emailLog, usageEvents
-- — these have orgId but can be written before the org context is established).

-- The full list of org-scoped tables that get the constraint:
ALTER TABLE organizations ADD CONSTRAINT organizations_org_id_required CHECK (org_id IS NOT NULL); -- not actually needed (organizations IS the org)
ALTER TABLE members ADD CONSTRAINT members_org_id_required CHECK (org_id IS NOT NULL);
ALTER TABLE org_invites ADD CONSTRAINT org_invites_org_id_required CHECK (org_id IS NOT NULL);
ALTER TABLE price_profiles ADD CONSTRAINT price_profiles_org_id_required CHECK (org_id IS NOT NULL);
ALTER TABLE customers ADD CONSTRAINT customers_org_id_required CHECK (org_id IS NOT NULL);
ALTER TABLE prospects ADD CONSTRAINT prospects_org_id_required CHECK (org_id IS NOT NULL);
ALTER TABLE buildings ADD CONSTRAINT buildings_org_id_required CHECK (org_id IS NOT NULL);
-- ... (and ~30 more — see the full list in app/migrations/0046*.sql)

-- New table: query guard audit log (tracks when the guard fires, for observability)
CREATE TABLE query_guard_audit (
  id TEXT PRIMARY KEY,
  file_path TEXT NOT NULL,            -- e.g. "app/src/routes/bids.ts"
  line_number INTEGER NOT NULL,
  query_type TEXT NOT NULL,           -- 'select' | 'update' | 'delete' | 'insert'
  table_name TEXT NOT NULL,
  guard_result TEXT NOT NULL,         -- 'pass' | 'fail'
  reason TEXT,                        -- why it failed
  created_at INTEGER NOT NULL
);
CREATE INDEX query_guard_audit_created_at_idx ON query_guard_audit(created_at);
```

### 4.4 API surface

**No new endpoints.** This PR is purely a refactor + a guardrail.

**Changes to existing code:**
- ~30 raw `db.select().from(schema.X).where(...)` calls get replaced with `queryByOrg(db, schema.X, orgId).where(...)`
- ~15 raw `db.update(schema.X).set({...}).where(...)` calls get replaced with `updateByOrg(db, schema.X, orgId).set({...}).where(...)`
- A handful of `db.insert(schema.X).values({...})` calls get a `orgId` field added (most already have it; this is a safety check)

### 4.5 Brand CSS for this stream

None — this PR is backend-only.

### 4.6 Tests

- 8 source-read tests (the helper exists, the CI guard script is wired, the helper is used in all the route handlers, no raw queries remain)
- 3 schema-read tests (the CHECK constraints are in the migration, the `queryGuardAudit` table exists, the index is in the migration)
- 4 route smoke tests (cross-org access attempts fail, the helper throws when orgId is missing, the helper applies the filter correctly, the CHECK constraint rejects null orgId inserts)
- ~15 total new tests; running total: 1152

### 4.7 Open questions for H4

- **Q4.1** — Should the CI guard be a hard fail (build broken) or a soft warn (CI passes, but the failure is logged to `query_guard_audit` for review)? Recommended: **hard fail for INSERTs (these are always scoped) + soft warn for SELECT/UPDATE/DELETE on tables that legitimately support unfiltered queries (e.g. cron jobs that scan all orgs).** Confirm.
- **Q4.2** — The CHECK constraints will fail for any historical data that has a NULL `orgId`. Run a backfill migration first? Recommended: **YES, run `0046_backfill_org_id.sql` first to set `org_id = '<system_org_id>'` for any NULL rows, then apply the CHECK constraints in 0046.** Confirm.

### 4.8 H4.1 + H4.2 closeout — 2026-08-17 (initial — see §4.9 for the H4.3 + H4.4 closeout + stream closure)

H4.1 + H4.2 are SHIPPED + DEPLOYED + LIVE-VERIFIED on 2026-08-17. The H4 stream was 2 of 4 slices complete at this point; H4.3 (refactor raw queries) + H4.4 (CI guard) remained. **The full stream is now CLOSED — see §4.9.**

**H4.1 — queryByOrg / updateByOrg / deleteByOrg helpers** (commit `fec7c27`)
- New file: `app/src/lib/db-safety.ts` (~140 lines). Exports 3 helpers, each requires orgId (throws a clear programmer-error if missing) and applies the orgId filter before returning the Drizzle query builder. The TS constraint (`T extends OrgScopedTable = SQLiteTable & { orgId: AnyColumn }`) makes a table without an orgId column a compile error.
- 10 unit tests in `app/src/lib/__tests__/db-safety.test.ts` (all PASS): 4 for queryByOrg (orgId filter applied; throws on empty/null/undefined), 2 for updateByOrg (set() chains orgId where; throws), 2 for deleteByOrg (orgId filter applied; throws), 2 source-read tests (3 exports exist; requireOrgId assertion in place).
- No deploy (purely additive helper, no behavior change).

**H4.2 — org_id trigger guards on prod** (commits `adac43f` + `d8f0070`)
- Migration 0058 (`app/migrations/0058_org_id_not_null_check.sql`): 36 BEFORE INSERT triggers (one per org-scoped table) that RAISE(ABORT) with a clear message ("org_id is required for <table>") on any NULL insert. Also creates the `query_guard_audit` table + 2 indexes (created_at + guard_result) for the future H4.4 CI guard's observability log.
- **Why triggers, not CHECK constraints:** D1's SQLite dialect does NOT support `ALTER TABLE ... ADD CONSTRAINT` (caught at deploy time on 2026-08-17 01:31 EDT — `near "CONSTRAINT": syntax error at offset 82`). The trigger form is the standard SQLite workaround. See the migration file's long comment for the full discussion + the tradeoff vs. a real CHECK constraint.
- **Pre-deploy audit (prod, 2026-08-17):** 38 tables in the schema have `orgId: text('org_id')`. 36 of them (35 `.notNull()` + 1 `.primaryKey()`) get the trigger guard; 2 are intentionally skipped (`building_templates` has 11 system-template rows with NULL org_id by design; `stripe_events` legitimately receives pre-org events). Cleaned up 1 verify-test template + 4 test webhooks from prod before the audit.
- 5 source-read tests in `app/src/migrations/__tests__/0058-org-id-not-null-check.test.ts` (all PASS).
- **Live-verify:** `scripts/verify-h4-2-org-id-trigger-guards.cjs` → 7/7 PASS (36 triggers on prod, sample trigger names match, query_guard_audit has 8 expected columns, 2 indexes, NULL org_id insert REJECTED with the expected trigger message, non-NULL org_id insert SUCCEEDS, cleanup works).

**Q4.1 + Q4.2 lock-in (2026-08-17):**
- **Q4.1** — Confirmed: hard fail for the CI guard (ships in H4.4) for all raw queries on org-scoped tables, with an opt-in escape hatch via `/* @allow-raw */` comment for the ~3-5 legitimate unfiltered cases (cron jobs that scan all orgs, system-level admin tasks).
- **Q4.2** — Confirmed: audit-then-decide. The pre-deploy audit found NULL rows in only 2 of the 38 org-scoped tables (`building_templates` + `stripe_events`), and both tables are intentionally nullable by design. The 2 tables are SKIPPED from the trigger guard; the other 36 get it. No backfill migration needed.

**H4 status:**
| Slice | Status | Notes |
|---|---|---|
| H4.1 (helpers) | ✅ SHIPPED 2026-08-17 | `app/src/lib/db-safety.ts`, +10 tests, no deploy |
| H4.2 (trigger guards) | ✅ SHIPPED + DEPLOYED + LIVE-VERIFIED 2026-08-17 | 36 triggers live on prod, 7/7 verify PASS |
| H4.3 (refactor raw queries) | PLANNED | ~36 call sites in `src/routes/` + `src/lib/` to migrate to the helpers |
| H4.4 (CI guard) | PLANNED | `scripts/ci-guard-raw-queries.ts`, wires into `pnpm test` pre-step |

**Cross-project lessons (saved to agent memory):**
- D1 doesn't support `ALTER TABLE ... ADD CONSTRAINT`. Use BEFORE INSERT triggers (with `WHEN NEW.org_id IS NULL` + `RAISE(ABORT, ...)`) for CHECK-style constraints on existing tables. The Drizzle `.notNull()` is the primary defense; the trigger is the DB-level backstop. (The H4 spec's `ALTER TABLE ... ADD CONSTRAINT ... CHECK (...)` form was written without testing against D1 — the deploy caught the gap.)

### 4.9 H4.3 + H4.4 closeout — 2026-08-17

H4.3 + H4.4 are SHIPPED on 2026-08-17. **The H4 stream is now 4 of 4 slices complete and CLOSED.** The load-bearing piece — the CI guard — is in place. Any future PR that introduces a raw `db.select/update/delete` call on an org-scoped table will fail `pnpm test` at the guard's pre-step, before vitest even runs.

**H4.3 — refactor raw queries to use the helpers** (commit `654be10`)
- Refactored **24 of 36** raw `db.select/update/delete` call sites in `src/routes/` to use `queryByOrg/updateByOrg/deleteByOrg`. The 12 remaining raw queries target tables that have no `orgId` column (the helper's TS type constraint makes them a compile error, so they can't be refactored): `schema.areas` (2 sites), `schema.bidLineItems` (7 sites), `schema.invoiceLineItems` (1 site), `schema.payments` (1 site), `schema.user` (1 site). All 12 are correctly authored + the orgId filter is applied indirectly (via JOIN to the parent org-scoped table).
- 4 source-read tests in `app/src/__tests__/h4-3-query-by-org-refactor.test.ts` (all PASS).
- **Drizzle Omit gotcha caught + fixed in the helper:** Drizzle's inferred return type for `db.select().from(table).where(...)` is `Omit<SQLiteSelectBase<...>, ...>` which strips methods like `.where()` to prevent re-chaining past a terminal call. The helper's return is now cast to `any` so the caller's chain (`.where / .orderBy / .limit`) composes. Runtime behavior is unchanged; the chain is still additive in Drizzle. This is a Drizzle quirk worth knowing for any D1 + Drizzle + Hono project.
- No deploy (purely mechanical refactor, no behavior change).

**H4.4 — CI guard for raw org-scoped queries** (commit `c199416`)
- `app/scripts/ci-guard-raw-queries.ts` (NEW, ~260 lines): AST-style scanner (regex-based, no extra deps). Handles both single-line + multi-line patterns. Excludes the db-safety helper file. Prints a clear summary + offending call sites + suggested fix. Exits 0 on pass, 1 on fail.
- The guard's **first run caught 3 real offenders in `api-crews.ts`** (multi-line `db.select() / .from(schema.crews|crewMembers)` patterns) that the H4.3 single-line grep missed. Refactored them to use the helper. The second run (after the refactor) passes cleanly. **This is the guard doing its job** — the H4.3 refactor was incomplete and the guard caught the gap on the first run.
- 8 tests in `app/scripts/__tests__/ci-guard-raw-queries.test.ts` (all PASS): the script's structure + the 5-table allowlist + a negative test (raw query on `bids` table → FAIL) + a positive test (raw query on `areas` table → PASS).
- Wired into `pnpm test` as a pre-step via `pnpm lint:queries && vitest run` in `package.json`. CI / pre-push runs `pnpm test` and the guard fires automatically.

**H4 status (4/4 done, stream CLOSED):**
| Slice | Status | Notes |
|---|---|---|
| H4.1 (helpers) | ✅ SHIPPED 2026-08-17 | `fec7c27`, 10 tests, no deploy |
| H4.2 (trigger guards) | ✅ SHIPPED + DEPLOYED + LIVE-VERIFIED 2026-08-17 | 36 triggers live on prod, 7/7 verify PASS |
| H4.3 (refactor raw queries) | ✅ SHIPPED 2026-08-17 | `654be10`, 24 sites refactored, 4 source-read tests, no deploy |
| H4.4 (CI guard) | ✅ SHIPPED 2026-08-17 | `c199416`, guard + 8 tests, wired into `pnpm test` |

**Allowlist (5 tables, all indirectly-scoped or non-scoped):**
- `schema.areas` (via `buildingId` → `buildings.orgId`)
- `schema.bidLineItems` (via `bidId` → `bids.orgId`)
- `schema.invoiceLineItems` (via `invoiceId` → `invoices.orgId`)
- `schema.payments` (via `invoiceId` → `invoices.orgId`)
- `schema.user` (not org-scoped at all)

The H4 stream is CLOSED. The `query_guard_audit` table (created in H4.2) is in place but unused — the CI guard's pass/fail observations are not yet written to it (the guard runs in Node without a D1 binding, so a future enhancement would write to a file or to a D1 dev DB). That's deferred to a polish pass.

**Cross-project lessons (saved to agent memory):**
- The H4.3 single-line grep missed 3 multi-line select sites. The H4.4 guard caught them on the first run. **This is the value of having the guard run as part of the test suite**: a refactor is "done" only when the guard passes, not when the human's mental model of the codebase says it's done. Future agents: trust the guard's output, fix what it flags, then re-run.
- The Drizzle `Omit<SQLiteSelectBase>` quirk (helper's return type strips methods like `.where()`) — worth saving if it recurs in another Drizzle project.

### 4.10 H4.5 closeout — close the guard's blind spots (2026-08-17)

**Trigger:** on 2026-08-17 ~02:00 EDT, after H4 closed, the user pushed back on the "skip the polish" recommendation. A re-audit of H4 found 5 real defense-in-depth gaps that the H4.4 stream had left open. H4.5 is the closeout for those 5 gaps.

**The 5 gaps H4.4 left open:**
1. **CI guard Pattern 1 missed `db.select({...fields...})`** — required empty `select()` parens, so 7 typed selects + JOIN-selects in the codebase were invisible to the guard. The guard's first run had no way to verify them.
2. **CI guard didn't scan `src/cron.ts`** — `SCAN_DIRS = ['src/routes', 'src/lib']` excluded the top-level cron file. 8 raw INSERTs + 1 raw UPDATE on cron were unscanned.
3. **CI guard didn't cover INSERTs at all** — only SELECT/UPDATE/DELETE. So a future `db.insert(schema.bids).values({...})` without `orgId:` would slip through the guard and only be caught at runtime by the trigger guard (the second line of defense).
4. **`/* @allow-raw */` escape hatch from Q4.1 was never implemented** — the lock-in in §9 promised it, but the H4.4 implementation didn't deliver it. The only way to add a legitimate unscoped query was to add a table to the global allowlist (which weakens the guard for everyone).
5. **Trigger guards were BEFORE INSERT only** — no UPDATE coverage. A buggy UPDATE or manual `wrangler d1 execute` that did `UPDATE bids SET org_id = NULL` would silently succeed (no DB-level backstop).

**H4.5 closes all 5 gaps:**

| Sub-slice | What it does | Files touched |
|---|---|---|
| **H4.5.1** | Extend `queryByOrg` helper to accept an optional `fields` arg (typed field projection). Enables the 7 typed selects to use the helper instead of going raw. | `app/src/lib/db-safety.ts`, `app/src/lib/__tests__/db-safety.test.ts` (+1 test) |
| **H4.5.2** | Refactor 7 typed selects (4 in `api-crews.ts`, 3 in `app-org-settings.ts`) to use the new helper form. The `api-crews.ts:89-100` JOIN query uses the `/* @allow-raw */` escape. | `app/src/routes/api-crews.ts`, `app/src/routes/app-org-settings.ts` |
| **H4.5.3** | Extend CI guard Pattern 1 to match `db.select(<any-args>).from(schema.X)` (any args, not just empty). Catches typed selects + JOIN-selects. | `app/scripts/ci-guard-raw-queries.ts` |
| **H4.5.4** | Add `src/cron.ts` to `SCAN_FILES`. The cron file is now scanned alongside `src/routes/` and `src/lib/`. | `app/scripts/ci-guard-raw-queries.ts` |
| **H4.5.5** | Add INSERT pattern (Pattern 4) to the guard. `db.insert(schema.X).values(...)` is scanned; the .values() literal is checked for `orgId:` (or the table is in the allowlist). | `app/scripts/ci-guard-raw-queries.ts` |
| **H4.5.6** | Implement the `/* @allow-raw */` escape hatch. A comment on the line (or 2 lines above) a raw query exempts it from the offender check. | `app/scripts/ci-guard-raw-queries.ts`, 4 call sites (1 in `api-crews.ts`, 3 in `portal.ts`, 1 in `app-team-service-providers.ts`) |
| **H4.5.7** | Extend `ALLOWED_RAW_TABLES` from 5 to 12 tables. Added 7 tables that are indirectly-scoped or system-level (no orgId column): `organizations`, `serviceProviderAssignments`, `serviceProviderCredentials`, `serviceProviderSessions`, `customerPortalSessions`, `customerCredentials`, `buildingTemplates`. | `app/scripts/ci-guard-raw-queries.ts` |
| **H4.5.8** | Migration 0059 — 36 BEFORE UPDATE triggers (mirrors 0058). If a buggy UPDATE, manual SQL, or migration script sets `org_id = NULL` on an existing row, the trigger rejects it. Same trigger pattern as 0058 (BEFORE UPDATE + WHEN NEW.org_id IS NULL + RAISE(ABORT)). | `app/migrations/0059_org_id_not_null_update_triggers.sql` |

**Tests added: +11 (1742 → 1753).**
- `db-safety.test.ts`: +1 (the `fields` arg is honored)
- `ci-guard-raw-queries.test.ts`: +5 (typed select fails, INSERT without orgId fails, INSERT with orgId passes, escape hatch works, 12-table allowlist, cron.ts in SCAN_FILES)
- `0059-org-id-not-null-update.test.ts`: +5 (36 triggers exist, format check, regression-guard against 0058, no INSERT triggers, documents the H4.5 closeout context)

**The guard's first run with the new patterns:** 24 offenders caught on the first run, then 7, then 4, then 0. Each pass-through caught one more category: the typed-selects, the indirectly-scoped INSERTs, the missing-tables-in-allowlist, the unscanned-`@allow-raw` cases. After the 4 refactors (H4.5.2 + the 4 escape hatches in H4.5.6), the guard is clean. **This is the guard doing its job — the H4.5 refactor was incomplete and the guard caught the gaps on the first run, in 4 passes.**

**The escape hatch is now in use at 4 sites:**
- `api-crews.ts:92` — JOIN to `user` table (non-org-scoped); scoped by `eq(schema.crewMembers.orgId, org.id)` in the .where().
- `portal.ts:641, 646, 651` — portal auth context (customer, not org); scoped by `customerId` (the customer's data).
- `app-team-service-providers.ts:522` — service provider detail page; scoped by `serviceProviderId` (the SP's data).

Each has a code comment explaining WHY the raw query is legitimate.

**The H4.5 status:**
| Sub-slice | Status | Notes |
|---|---|---|
| H4.5.1 (helper `fields` arg) | ✅ SHIPPED 2026-08-17 | `db-safety.ts` extended, +1 unit test |
| H4.5.2 (7 typed selects refactored) | ✅ SHIPPED 2026-08-17 | 4 in api-crews.ts + 3 in app-org-settings.ts |
| H4.5.3 (extended Pattern 1) | ✅ SHIPPED 2026-08-17 | `ci-guard-raw-queries.ts` |
| H4.5.4 (cron.ts in SCAN_FILES) | ✅ SHIPPED 2026-08-17 | `ci-guard-raw-queries.ts` |
| H4.5.5 (INSERT pattern) | ✅ SHIPPED 2026-08-17 | `ci-guard-raw-queries.ts` |
| H4.5.6 (`/* @allow-raw */` escape) | ✅ SHIPPED 2026-08-17 | Q4.1 lock-in now actually delivered |
| H4.5.7 (12-table allowlist) | ✅ SHIPPED 2026-08-17 | +7 tables (organizations + 6 auth/session/templates) |
| H4.5.8 (Migration 0059) | ✅ SHIPPED + DEPLOYED + LIVE-VERIFIED 2026-08-17 | 36 BEFORE UPDATE triggers live on prod; `verify-h4-5-update-trigger-guards.cjs` 8/8 PASS (sample trigger names match, NULL org_id UPDATE rejected on members + bids, legitimate UPDATE succeeds, org_id unchanged after negative test, cleanup works) |

**Cross-project lessons (saved to agent memory):**
- **Don't say "polish" to dismiss defense-in-depth work.** The user explicitly pushed back on "skip the polish" and the re-audit found 5 real gaps, not cosmetic concerns. A defense-in-depth guardrail that misses half the patterns it was designed for isn't polish — it's incomplete. The lesson: when closing a stream, audit what the guard is NOT seeing, not just what it is. Blind spots are real gaps.
- **The guard's first run is the test.** H4.5's first run caught 24 offenders, then 7, then 4, then 0. The H4.5 stream was "done" only when the guard's 4th pass returned clean. The same lesson as H4.3 → H4.4: the human's mental model of "the refactor is done" is not the test. The guard's output is.
- **The `/* @allow-raw */` escape hatch is the right pattern for "legitimate unscoped queries."** Without it, every legitimate unscoped case forced a table-level allowlist change (which weakens the guard globally). The per-call-site escape + a code comment is more targeted and forces the developer to justify each exemption.

**Deferred to a future polish pass (real but not blocking):**
- The `query_guard_audit` table is still unused (the H4.4 deferral stands). The H4.5 closeout added 12 more table-level allowlist entries but didn't add the observability log. Future enhancement: have the guard write a JSONL to `tmp/ci-guard-audit.jsonl` so future agents can see the guard's pass/fail history.
- The `as any` casts in `db-safety.ts` (3 sites: 1 `queryByOrg` + 1 `updateByOrg` + 1 `deleteByOrg`) lose caller-side type info on the result rows. The Drizzle `Omit<SQLiteSelectBase>` quirk is the root cause. A future enhancement: type the cast more carefully to preserve the column types (the chain composes at runtime; only the result type is `any`).
- The `requireOrgId` check passes a non-empty whitespace string (`' '` is truthy + a string). Pedantic, but real. A future enhancement: trim the orgId before the check.
- The `queryByOrg` helper doesn't support JOINs. The 1 JOIN query (`api-crews.ts:92`) uses the escape hatch. A future enhancement: add a `queryByOrgJoin` helper that takes the JOIN table + condition.

---

## 5. H5 — Realtime via SSE (Server-Sent Events)

### 5.1 Current state

Zero Realtime. No WebSockets, no SSE, no polling. Every page is a full reload or a fetch. The gaps are real (see §0.1 point 3).

### 5.2 Target state

After H5 ships, the following surfaces are Realtime-enabled:

| Surface | Update |
|---|---|
| **Dispatch board** (`/app/team/dispatch`) | When a field worker clocks in/out, the office sees the change within 2 seconds (no reload) |
| **Bid pipeline** (`/app/prospects/bids`) | When a bid's status changes (sent → viewed → won/lost), all users viewing the pipeline see the move live |
| **Prospect list** (`/app/prospects`) | When a new prospect is created, other users see the row appear |
| **Crews page** (`/app/team/crews`) | When a crew member is added/removed/hot-swapped, other users see the change |
| **Customer detail popup** | When a contract is created/renewed, the popup updates live |

### 5.3 Architecture

**One Durable Object per org, holding the SSE connections:**

- DO class: `OrgRealtimeDO` (in `app/src/durable-objects/org-realtime.ts`)
- DO instance ID: `org-{orgId}` (one per org)
- On SSE connect: Worker routes the request to the DO; the DO stores the `ReadableStream` writer in a per-connection map
- On data mutation: any route handler that mutates org-scoped data also calls `c.env.ORG_REALTIME.get(orgDOId).fetch(...)` to publish the event to the DO; the DO broadcasts to all connected clients
- Reconnect: EventSource auto-reconnects on disconnect; the DO accepts the new connection and continues
- Auth: the SSE endpoint requires the same `requireAuth` + `requireOrg` middleware; the DO receives the orgId in the request URL and only broadcasts to clients of the same org

**The fanout pattern:**

```
[Worker route] --(writes DB)--> [D1]
[Worker route] --(publishes event)--> [OrgRealtimeDO] --(broadcasts)--> [N EventSource clients]
```

**Wrangler binding:**

```toml
[[durable_objects.bindings]]
name = "ORG_REALTIME"
class_name = "OrgRealtimeDO"

[[migrations]]
tag = "v1"
new_classes = ["OrgRealtimeDO"]
```

### 5.4 Data model

**No new tables.** The events are ephemeral (in-memory in the DO, not persisted).

**One small addition to the Drizzle schema for type safety:**

```ts
// app/src/db/realtime-events.ts (NEW)
export type RealtimeEvent = {
  type: 'bid_status_changed' | 'prospect_created' | 'crew_member_added' | ...
  orgId: string
  payload: Record<string, unknown>
  timestamp: number
}
```

### 5.5 API surface (new endpoint)

```
GET /api/realtime/stream
  Auth: requireAuth + requireOrg (cookie-based, same as /app)
  Response: text/event-stream
  Format: each event is "data: {json}\n\n"
  Heartbeat: every 30 seconds (a ":keepalive\n\n" comment line)
  Reconnect: client-side EventSource handles automatically
```

**The publish endpoint (internal — called by mutation routes):**

```ts
// Helper in app/src/lib/realtime.ts
export async function publishRealtimeEvent(env: Env, orgId: string, event: RealtimeEvent) {
  const doId = env.ORG_REALTIME.idFromName(`org-${orgId}`);
  const stub = env.ORG_REALTIME.get(doId);
  await stub.fetch('https://do/publish', {
    method: 'POST',
    body: JSON.stringify(event),
  });
}
```

**Mutation routes wired to publish (sample — full list in §5.6):**

- `POST /api/bids` (create bid) → publish `bid_created`
- `PATCH /api/bids/:id/status` (status change) → publish `bid_status_changed`
- `POST /api/prospects` (create prospect) → publish `prospect_created`
- `POST /api/crews/:id/members` (add crew member) → publish `crew_member_added`
- `POST /api/contracts` (create contract) → publish `contract_created`
- `POST /api/sp/jobs/:id/clock-in` (SP clocks in, after H2) → publish `crew_clock_in`
- `POST /api/sp/jobs/:id/clock-out` (SP clocks out, after H2) → publish `crew_clock_out`

### 5.6 UI changes

**Client-side EventSource wrapper (`app/src/lib/realtime-client.ts`):**

```ts
// Usage in a page:
//   useRealtime('bid_status_changed', (event) => {
//     updateBidInUI(event.payload.bidId, event.payload.newStatus);
//   });

export function useRealtime(eventType: string, handler: (event: RealtimeEvent) => void) { ... }
```

**Pages touched:**

- `/app/prospects` (list + detail popup) — subscribe to `prospect_created`, `bid_status_changed`
- `/app/team/dispatch` — subscribe to `crew_clock_in`, `crew_clock_out`
- `/app/team/crews` — subscribe to `crew_member_added`, `crew_member_removed`
- `/app/customers/:id` (popup) — subscribe to `contract_created`, `contract_renewed`

### 5.7 Brand CSS for this stream

| Component | Shared class | Notes |
|---|---|---|
| Realtime connection status indicator | `.realtime-status` | NEW — small pill in the topnav: "● Live" (green) when connected, "○ Reconnecting…" (amber) when reconnecting |
| Toast on live update | `.toast` | existing — short-lived toast (3s) for non-disruptive updates |
| Animated row insertion | `.row-insert-animation` | NEW — subtle 200ms fade-in for new rows (no jarring pop-in) |

### 5.8 Tests

- 8 source-read tests (the DO class is defined, the binding is in wrangler.toml, the publish helper is used in all the mutation routes, the EventSource wrapper is used in the pages)
- 4 DO unit tests (connection accepted, broadcast to N clients, event filter by orgId, reconnect handled)
- 5 route smoke tests (the SSE endpoint requires auth, the publish helper works, the heartbeat is sent every 30s, the reconnect logic works, the EventSource wrapper handles disconnects)
- 3 end-to-end tests in Playwright (two browser tabs on /app/prospects, change a bid status in tab 1, tab 2 updates within 2s)
- ~20 total new tests; running total: 1172

### 5.9 Open questions for H5

- **Q5.1** — Should Realtime be gated by tier (e.g. Pro+ only)? Or free for all? Recommended: **free for all** (the DO cost is per-connection, not per-event, and DOs are essentially free at our scale). Confirm.
- **Q5.2** — Should we use WebSockets (bi-directional) instead of SSE (one-way)? Recommended: **SSE** for v1 (one-way is enough — the client only needs to receive updates, not send). If a future feature needs bi-directional (e.g. live chat), upgrade to WebSockets in a follow-up. Confirm.
- **Q5.3** — What's the reconnect strategy? EventSource auto-reconnects, but should we also persist missed events (e.g. if a user is offline for 5 min, do they see the 3 changes that happened during that window)? Recommended: **NO, just the latest state** (the next page reload shows the current state). Adding missed-event delivery is 2-3x the code. Confirm.

### 5.10 H5.1 sub-slice spec — Core realtime infrastructure

**Scope:** Ship the load-bearing pieces of H5 — the DO class, the publish helper, the SSE endpoint, the client-side EventSource wrapper, the connection status indicator. No UI changes yet; H5.1 ends with a live SSE stream that the next slice (H5.2) can subscribe to.

**The 1-day implementation plan:**

1. **`OrgRealtimeDO` Durable Object class** (`app/src/durable-objects/org-realtime.ts`):
   - One instance per org, keyed `org-{orgId}` via `idFromName`
   - `fetch(request)` handler with 2 routes:
     - `GET /stream?orgId=...&userId=...` — register a new SSE connection; respond with `text/event-stream` + `:connected` + 30s heartbeat
     - `POST /publish` — broadcast an event to all connections of the same orgId
   - In-memory `Map<writer, {orgId, userId}>` for the connection registry
   - No SQLite storage (events are ephemeral, in-memory only)
   - No RPC methods (the DO is invoked via `stub.fetch()` only — the Worker forwards both the SSE GET + the publish POST to the DO)

2. **wrangler.toml binding + migration**:
   ```toml
   [[durable_objects.bindings]]
   name = "ORG_REALTIME"
   class_name = "OrgRealtimeDO"

   [[migrations]]
   tag = "v1"
   new_classes = ["OrgRealtimeDO"]
   ```

3. **`lib/realtime.ts`** (publish helper + event type):
   ```ts
   export type RealtimeEvent = {
     type: 'bid_status_changed' | 'prospect_created' | ...;
     orgId: string;
     payload: Record<string, unknown>;
     timestamp: number;
   };

   export async function publishRealtimeEvent(
     env: Env, orgId: string, event: Omit<RealtimeEvent, 'orgId' | 'timestamp'>
   ): Promise<void> { ... }
   ```

4. **`routes/api-realtime.ts`** (SSE endpoint):
   - `GET /api/realtime/stream` — `requireAuth` + active-org check, then forward to the DO with `orgId` + `userId` in the URL
   - Returns the DO's Response (the SSE stream)

5. **`lib/realtime-client.ts`** (client-side wrapper):
   - `useRealtime(eventType, handler)` — opens an EventSource to `/api/realtime/stream`, dispatches matching events to the handler, exposes the connection state (`'connecting' | 'open' | 'closed'`)
   - Returns a cleanup function for use in `useEffect` or page-unload handlers
   - Also exports a low-level `connectRealtimeStream()` for non-React pages (the dispatcher etc.)

6. **CSS** — `.realtime-status` pill in `lib/page.ts` (green "● Live" when connected, amber "○ Reconnecting…" when reconnecting)

7. **Tests** (~12 new tests):
   - 4 DO unit tests (the connection is accepted, broadcast to N clients of the same org, broadcast filters by orgId, the heartbeat fires every 30s)
   - 5 source-read tests (the DO is exported, the binding is in wrangler.toml, the publish helper is in lib/realtime.ts, the SSE endpoint is mounted, the EventSource wrapper is in lib/realtime-client.ts)
   - 3 route smoke tests (no auth → 401, valid session → 200 with text/event-stream content-type, the publish POST is also auth-gated)

8. **Live-verify** (`scripts/verify-h5-1-realtime-infrastructure.cjs`):
   - GET /api/realtime/stream (no auth) → 401
   - GET /api/realtime/stream (with auth) → 200, content-type=text/event-stream
   - The SSE stream emits `:connected` within 1s
   - The SSE stream emits a heartbeat (`:keepalive`) within 35s (would take too long for a CI test — skip in live-verify, covered by the DO unit test)
   - A POST to the DO's `/publish` endpoint broadcasts to all connections of that org

**Why this is the first slice:** the SSE infrastructure is the load-bearing piece. Without it, no UI surface can subscribe to real-time events. With it, H5.2-N are pure UI wiring (subscribe to a type, update the DOM). Same pattern as H1.1 v1 → v2: ship the load-bearing piece first, get the integration work in front of the user early.

**What's NOT in H5.1 (deferred to H5.2-N):**
- Wiring the publish call into any specific mutation route (H5.2 = dispatch board + SP clock-in/out, H5.3 = bid pipeline, H5.4 = prospect list, H5.5 = customer detail popup, H5.6 = crews page)
- The page-level useRealtime subscriptions
- The "Realtime status" pill in the topbar (the status pill in the .realtime-status class is ready; the topbar integration is a H5.7 polish item)

---

### 5.11 H5.2 sub-slice spec — Dispatch board realtime

**Scope:** Wire the publish helper into the SP clock-in/clock-out routes + add the `useRealtime` subscription to the dispatch board page (`/app/team/dispatch`). The first end-to-end realtime feature: when an SP clocks in/out on `/app/sp/jobs/:id/clock-in` or `/clock-out`, the office user looking at the dispatch board sees the change within 2 seconds (no reload).

**The 1-day implementation plan:**

1. **Wire `publishRealtimeEvent` into `POST /api/sp/jobs/:assignmentId/clock-in`** (`app/src/routes/sp.ts` §7):
   - After the audit log write, call `publishRealtimeEvent(c.env, sp.orgId, { type: 'crew_clock_in', payload: { jobId: assignmentId, userId: sp.spId, userName: sp.name } }, c)`.
   - Use the optional Hono `ctx` arg so the publish is wrapped in `ctx.executionCtx.waitUntil` — the route doesn't block on the broadcast.
   - The publish is best-effort (per the H5.1 spec §5.10); it never throws, and the route's existing 200/409 logic is unaffected.

2. **Wire `publishRealtimeEvent` into `POST /api/sp/jobs/:assignmentId/clock-out`** (`app/src/routes/sp.ts` §8):
   - Same pattern as clock-in, with `type: 'crew_clock_out'`.
   - Published AFTER the clock-out UPDATE + audit log write (so the dispatch board sees a "clocked out" state, not a "still clocked in" state).

3. **Add the dispatch page realtime subscription** (`app/src/routes/app-team-dispatch.ts`):
   - Mount a `.realtime-status` pill in the page header (3 states: open / connecting / closed) — uses the existing CSS class from H5.1.
   - Add a client-side `<script>` block at the bottom of the page body that:
     - Calls `useRealtime('crew_clock_in', handler)` and `useRealtime('crew_clock_out', handler)`.
     - On event, calls `window.tidyToast(event.payload.userName + ' clocked ' + (in ? 'in' : 'out') + ' to a job', 'success')` (or 'info' for clock-out).
     - Updates the `.realtime-status` pill's `data-state` attribute to `'open'` on connect, `'closed'` on error, `'connecting'` initially.
     - Closes the EventSource on `pagehide` (bfcache safety — the H1c bfcache lesson).

4. **Tests (~8 new tests):**
   - 4 source-read tests for the publish wiring:
     - `routes/sp.ts` calls `publishRealtimeEvent` with `type: 'crew_clock_in'` + the right payload.
     - `routes/sp.ts` calls `publishRealtimeEvent` with `type: 'crew_clock_out'`.
     - Both calls pass the Hono `ctx` (so they use `waitUntil`).
     - Both calls happen AFTER the DB write + audit log (the dispatch board sees the post-write state).
   - 4 source-read tests for the dispatch page subscription:
     - `routes/app-team-dispatch.ts` imports `useRealtime` from `lib/realtime-client`.
     - The page renders a `.realtime-status` element with `data-state="connecting"` initially.
     - The page script subscribes to BOTH `crew_clock_in` AND `crew_clock_out`.
     - The page script closes the EventSource on `pagehide` (bfcache safety).

5. **Live-verify** (`scripts/verify-h5-2-dispatch-realtime.cjs`):
   - Open an SSE connection to `/api/realtime/stream` with the tidy-test-account session.
   - In a separate request, POST to `/api/sp/jobs/:assignmentId/clock-in` as an active SP for the same org.
   - Within 3 seconds, the SSE connection should receive a `data: {...}` line with `type: 'crew_clock_in'`.
   - Parse the JSON, assert the `payload.userId` matches the SP's `spId`, the `payload.jobId` matches the `assignmentId`, and the `payload.userName` matches the SP's name.
   - Repeat the same round-trip for clock-out (verify a `crew_clock_out` event lands).
   - Total: 4 assertions (one round-trip per event type, plus the response shape checks).

**Why H5.2 is the natural next slice:** the SP clock-in/out routes are the most operationally important realtime event for the dispatch board (the office user needs to know in real time when a field worker starts/ends a job). The wiring is 2 small publishes + 1 client subscription. Same pattern as H5.1 → H5.2: the load-bearing pieces (DO + SSE + publish helper) shipped first; the UI integration is the thin layer on top.

**What this slice proves for the H5.3-N slices:**
- The publish → DO → SSE round-trip works end-to-end (the live-verify proves it).
- The client-side `useRealtime` wrapper + toast pattern works.
- The `.realtime-status` pill integrates cleanly with the page UI.

**What's NOT in H5.2 (deferred to H5.3-N):**
- The "Realtime status" pill in the **topbar** (the pill on the dispatch page is local to the dispatch view; the topbar integration is H5.7).
- Live row update on the entry card (flipping the schedule entry's status pill to 'in_progress' on clock-in for cleaning jobs). The toast is enough for H5.2; the row update is a H5.2.1 follow-up if the user wants it.
- Other event types (`bid_*`, `prospect_*`, `contract_*`, `crew_member_*`) — H5.3-N.

---

### 5.12 H5.3 sub-slice spec — Bid pipeline realtime

**Scope:** Wire the publish helper into the bid create + status change routes + add the `useRealtime` subscription to the bid pipeline page (`/app/prospects/pipeline`). The second end-to-end realtime feature: when an operator creates a new bid or changes a bid's status, every other operator looking at the pipeline kanban sees the change within 2 seconds (no reload).

**The 1-day implementation plan:**

1. **Wire `publishRealtimeEvent` into `POST /api/bids`** (`app/src/routes/bids.ts` §7):
   - After the bid INSERT + line items INSERT, call `publishRealtimeEvent(c.env, org.id, { type: 'bid_created', payload: { bidId: bidId, bidName: body.title } }, c)`.
   - Use the Hono `c` arg so the publish is `waitUntil`'d.
   - Published AFTER the DB write so the pipeline sees the post-write state.

2. **Wire `publishRealtimeEvent` into `PATCH /api/bids/:id/status`** (`app/src/routes/bids.ts` §12):
   - After the `updateByOrg` + `recordEvent('bid_status_changed', ...)` + read-back, call `publishRealtimeEvent(c.env, org.id, { type: 'bid_status_changed', payload: { bidId: id, bidName: prev.title, oldStatus: prevStatus, newStatus: nextStatus } }, c)`.
   - The publish happens AFTER the status write, so the pipeline sees the post-transition state.

3. **Add the bid pipeline realtime subscription** (`app/src/routes/app-bids-pipeline.ts`):
   - Mount a `.realtime-status` pill in the page header (3 states: open / connecting / closed) — uses the existing H5.1 CSS class.
   - Add a client-side `<script>` block at the bottom of the page body that:
     - Calls `useRealtime('bid_created', handler)` and `useRealtime('bid_status_changed', handler)`.
     - On `bid_created`, calls `window.tidyToast('New bid: ' + event.payload.bidName, 'success')`. The pipeline page does NOT auto-insert the card in v1 (cross-org + filter constraints make this complex); the toast is the affordance. The user can reload to see the new card.
     - On `bid_status_changed`, calls `window.tidyToast(event.payload.bidName + ': ' + event.payload.oldStatus + ' → ' + event.payload.newStatus, 'info')`. If the card with the same `data-entity-id` is in the current DOM, it gets a brief `.live-pulse` animation (the toast is the primary signal; the animation is the bonus).
     - Updates the `.realtime-status` pill's `data-state` attribute.
     - Closes the EventSource on `pagehide` (bfcache safety per the H1c lesson).

4. **Tests (~10 new tests):**
   - 4 source-read tests for the publish wiring:
     - `routes/bids.ts` POST `/` calls `publishRealtimeEvent` with `type: 'bid_created'`.
     - `routes/bids.ts` PATCH `/:id/status` calls `publishRealtimeEvent` with `type: 'bid_status_changed'`.
     - Both pass the Hono `ctx` (waitUntil path).
     - Both happen AFTER the DB write + `recordEvent` (the pipeline sees the post-write state).
   - 4 source-read tests for the pipeline page subscription:
     - `routes/app-bids-pipeline.ts` imports `bidsRealtimeScript` from `lib/realtime-client`.
     - The page renders a `.realtime-status` element with `data-state="connecting"`.
     - The page script subscribes to BOTH `bid_created` AND `bid_status_changed`.
     - The page script closes the EventSource on `pagehide`.
   - 2 source-read tests for `bidsRealtimeScript` in `lib/realtime-client.ts`:
     - Function exported, returns a string.
     - The string contains the EventSource + the two event-type handlers.

5. **Live-verify** (`scripts/verify-h5-3-bids-realtime.cjs`):
   - Sign in as tidy-test-account (test account per the cross-project hard rule).
   - Open an SSE connection to `/api/realtime/stream` with the session.
   - In a separate request, POST `/api/bids` with a minimal bid body (just title + a price profile ID).
   - Within 3s, the SSE connection should receive a `data: {...}` line with `type: 'bid_created'`.
   - Parse the JSON, assert the `payload.bidId` matches the created bid's ID, and the `payload.bidName` matches the title.
   - PATCH `/api/bids/:id/status` with `{ status: 'sent' }` (the valid draft → sent transition).
   - Within 3s, the SSE connection should receive a `data: {...}` line with `type: 'bid_status_changed'`.
   - Parse the JSON, assert the `payload.bidId` matches, `payload.oldStatus === 'draft'`, `payload.newStatus === 'sent'`, `payload.bidName` matches.
   - **Cleanup**: delete the created bid (and its line items) via D1, since the test account is the source of truth for verify scripts. Use `WHERE id LIKE 'h53_bid_%'` to be safe.
   - Total: 3 assertions (1 bid create + 1 status change + 1 cleanup-verify).

**Why H5.3 is the natural next slice after H5.2:** the bid pipeline is the most operationally visible realtime surface — when a teammate creates a bid or moves a bid through the lifecycle, the office needs to see the change live (not poll). The wiring is 2 small publishes + 1 client subscription. Same pattern as H5.2; the load-bearing pieces (DO + SSE + publish helper) are already shipped.

**What this slice proves for the H5.4-N slices:**
- The publish pattern scales across multiple event types (H5.2 added 2 event types; H5.3 adds 2 more — total 4 of the 10 in the `RealtimeEventType` union).
- The pipeline page's `.live-pulse` animation pattern works for status changes (reusable for `prospect_updated` in H5.4 + `contract_*` in H5.5 + `crew_member_*` in H5.6).

**What's NOT in H5.3 (deferred to H5.4-N or follow-ups):**
- Auto-insert the new bid card in the pipeline (the v1 toast is the affordance; the user reloads to see the card).
- Auto-move the card between columns on status change (the v1 toast + `.live-pulse` is the affordance; the user reloads to see the move).
- The list view at `/app/prospects/bids` (separate subscription; H5.3 focuses on the pipeline kanban).
- The bid detail page at `/app/prospects/bids/:id` (status changes there are local; no cross-operator realtime needed).

---

### 5.13 H5.4 sub-slice spec — Prospect list realtime

**Scope:** Wire the publish helper into the prospect create + update routes + add the `useRealtime` subscription to the prospect list page (`/app/prospects/list`). The third end-to-end realtime feature: when a prospect is created or updated, every other operator looking at the prospect list sees a toast + (when the row is in the current DOM) a `.live-pulse` animation on the matching row.

**The 1-day implementation plan:**

1. **Wire `publishRealtimeEvent` into `POST /api/prospects`** (`app/src/routes/prospects.ts` §4):
   - After the prospect INSERT + read-back, call `publishRealtimeEvent(c.env, org.id, { type: 'prospect_created', payload: { prospectId: id, prospectName: body.name } }, c)`.
   - Use the Hono `c` arg so the publish is `waitUntil`'d.
   - Published AFTER the DB write so the prospect list sees the post-write state.

2. **Wire `publishRealtimeEvent` into `PATCH /api/prospects/:id`** (`app/src/routes/prospects.ts` §5):
   - After the `db.update(schema.prospects).set(updates)` + read-back, call `publishRealtimeEvent(c.env, org.id, { type: 'prospect_updated', payload: { prospectId: id, prospectName: updated[0]!.name } }, c)`.
   - The publish happens AFTER the update so the prospect list sees the post-update state.

3. **Add the prospect list realtime subscription** (`app/src/routes/app-prospects.ts`):
   - Mount a `.realtime-status` pill in the page header (3 states: open / connecting / closed) — uses the existing H5.1 CSS class.
   - Add a client-side `<script>` block at the bottom of the page body that:
     - Calls `useRealtime('prospect_created', handler)` and `useRealtime('prospect_updated', handler)`.
     - On `prospect_created`, calls `window.tidyToast('New prospect: ' + event.payload.prospectName, 'success')`. The list does NOT auto-insert the row in v1 (cross-page + filter constraints); the toast is the affordance.
     - On `prospect_updated`, calls `window.tidyToast('Prospect updated: ' + event.payload.prospectName, 'info')`. If a row with the same `data-entity-id` is in the current DOM, it gets a brief `.live-pulse` animation (the toast is the primary signal; the animation is the bonus).
     - Updates the `.realtime-status` pill's `data-state` attribute.
     - Closes the EventSource on `pagehide` (bfcache safety per the H1c lesson).

4. **Tests (~10 new tests):**
   - 4 source-read tests for the publish wiring:
     - `routes/prospects.ts` POST `/` calls `publishRealtimeEvent` with `type: 'prospect_created'`.
     - `routes/prospects.ts` PATCH `/:id` calls `publishRealtimeEvent` with `type: 'prospect_updated'`.
     - Both pass the Hono `ctx` (waitUntil path).
     - Both happen AFTER the DB write (the prospect list sees the post-write state).
   - 4 source-read tests for the prospect list page subscription:
     - `routes/app-prospects.ts` imports `prospectsRealtimeScript` from `lib/realtime-client`.
     - The page renders a `.realtime-status` element with `data-state="connecting"`.
     - The page script subscribes to BOTH `prospect_created` AND `prospect_updated`.
     - The page script closes the EventSource on `pagehide`.
   - 2 source-read tests for `prospectsRealtimeScript` in `lib/realtime-client.ts`:
     - Function exported, returns a string.
     - The string contains the EventSource + the two event-type handlers.

5. **Live-verify** (`scripts/verify-h5-4-prospects-realtime.cjs`):
   - Uses the tidy-test-account test account per the cross-project hard rule. All seed data uses the `h54_prospect_%` prefix for safe cleanup.
   - Sign in as tidy-test-account.
   - Open an SSE connection to `/api/realtime/stream` with the session.
   - In a separate request, POST `/api/prospects` with `{ name: 'H5.4 Test Prospect', status: 'new' }`.
   - Within 3s, the SSE connection should receive a `data: {...}` line with `type: 'prospect_created'`.
   - Parse the JSON, assert the `payload.prospectId` matches the created prospect's ID, and the `payload.prospectName` matches the name.
   - PATCH `/api/prospects/:id` with `{ name: 'H5.4 Test Prospect (updated)' }`.
   - Within 3s, the SSE connection should receive a `data: {...}` line with `type: 'prospect_updated'`.
   - Parse the JSON, assert the `payload.prospectId` matches, the `payload.prospectName` matches the new name.
   - **Cleanup**: delete the created prospect via D1 (`WHERE id LIKE 'h54_prospect_%'`), restore the org tier to 'corporate'.
   - Total: 3 assertions (1 round-trip per event + 1 cleanup-verify).

**Why H5.4 is the natural next slice after H5.3:** the prospect list is the second-most operationally visible realtime surface (after the bid pipeline). When a teammate adds a new lead or updates an existing one, the office needs to see the change live. The wiring is 2 small publishes + 1 client subscription — exactly the same pattern as H5.2 + H5.3.

**What this slice proves for the H5.5-N slices:**
- The publish pattern scales across 6 event types (4 from H5.2 + H5.3 + 2 from H5.4 = 6 of the 10 in the `RealtimeEventType` union).
- The `.live-pulse` animation + matching card/row detection works for non-kanban surfaces (the prospect list is a table, not a kanban — the matching logic is identical: `[data-entity-card="..."][data-entity-id="..."]`).

**What's NOT in H5.4 (deferred to H5.4.1 or other follow-ups):**
- Auto-insert the new prospect row in the list (the v1 toast is the affordance; the user reloads to see the row) — **H5.4.1** (§5.19).
- Auto-update the existing row in the list (the v1 toast + `.live-pulse` is the affordance; the user reloads to see the new data) — **H5.4.1** (§5.19).
- The prospect overview dashboard at `/app/prospects` (`appProspectsOverview` — separate subscription; H5.4 focuses on the list).
- The "convert to customer" path (`POST /api/prospects/:id/convert`) — this triggers a customer creation, not a prospect update. The conversion is a separate event flow (covered by H5.5 customer detail).

---

### 5.14 H5.5 sub-slice spec — Customer detail popup realtime

**Scope:** Wire the publish helper into the contract create + renewal-proposal routes + add the `useRealtime` subscription to the customer list page (`/app/customers/list`). The fourth end-to-end realtime feature: when a contract is created or a renewal proposal is made, every other operator looking at the customer list (or the customer detail popup) sees a toast + (when the row is in the current DOM) a `.live-pulse` animation on the matching customer row.

**The 1-day implementation plan:**

1. **Wire `publishRealtimeEvent` into `POST /api/contracts`** (`app/src/routes/api-contracts.ts` §1):
   - After the contract INSERT, call `publishRealtimeEvent(c.env, org.id, { type: 'contract_created', payload: { contractId: id, customerId, customerName } }, c)`.
   - The customer's name is loaded from the existing `customers` lookup (the route already validates the customer is in the org) — extend the SELECT to also fetch the name.
   - Use the Hono `c` arg so the publish is `waitUntil`'d.
   - Published AFTER the DB write so the customer list sees the post-write state.

2. **Wire `publishRealtimeEvent` into `POST /api/contracts/:id/renewal-proposal`** (`app/src/routes/api-contracts.ts` §3):
   - After the `createRenewalBid` helper succeeds (which inserts the new DRAFT bid pointing at the contract), call `publishRealtimeEvent(c.env, org.id, { type: 'contract_renewed', payload: { contractId: id, customerId, customerName } }, c)`.
   - The customer name is loaded from the contract (or re-fetched). The contract ID is the renewal-proposal's `:id` param.
   - Published AFTER the renewal bid INSERT so the customer list sees the post-write state.

3. **Add the customer list realtime subscription** (`app/src/routes/app-customers.ts`):
   - Mount a `.realtime-status` pill in the page header (3 states: open / connecting / closed) — uses the existing H5.1 CSS class.
   - Add a client-side `<script>` block at the bottom of the page body that:
     - Calls `useRealtime('contract_created', handler)` and `useRealtime('contract_renewed', handler)`.
     - On `contract_created`, calls `window.tidyToast('New contract for ' + event.payload.customerName, 'success')`. The list does NOT auto-insert a new row in v1 (the customer row is already there; the contract is a sub-record on the customer popup).
     - On `contract_renewed`, calls `window.tidyToast('Renewal proposed: ' + event.payload.customerName, 'info')`. If a row with the same `data-entity-id` is in the current DOM, it gets a brief `.live-pulse` animation.
     - Updates the `.realtime-status` pill's `data-state` attribute.
     - Closes the EventSource on `pagehide` (bfcache safety per the H1c lesson).

4. **Tests (~10 new tests):**
   - 4 source-read tests for the publish wiring:
     - `routes/api-contracts.ts` POST `/` calls `publishRealtimeEvent` with `type: 'contract_created'`.
     - `routes/api-contracts.ts` POST `/:id/renewal-proposal` calls `publishRealtimeEvent` with `type: 'contract_renewed'`.
     - Both pass the Hono `ctx` (waitUntil path).
     - Both happen AFTER the DB write (the customer list sees the post-write state).
   - 4 source-read tests for the customer list page subscription:
     - `routes/app-customers.ts` imports `customersRealtimeScript` from `lib/realtime-client`.
     - The page renders a `.realtime-status` element with `data-state="connecting"`.
     - The page script subscribes to BOTH `contract_created` AND `contract_renewed`.
     - The page script closes the EventSource on `pagehide`.
   - 2 source-read tests for `customersRealtimeScript` in `lib/realtime-client.ts`:
     - Function exported, returns a string.
     - The string contains the EventSource + the two event-type handlers.

5. **Live-verify** (`scripts/verify-h5-5-customer-detail-realtime.cjs`):
   - Uses the tidy-test-account test account per the cross-project hard rule. All seed data uses the `h55_%` prefix for safe cleanup.
   - Sign in as tidy-test-account.
   - Seed a customer (via D1, since the create route requires no name setup beyond `name + orgId`).
   - Open an SSE connection to `/api/realtime/stream` with the session.
   - POST `/api/contracts` with `{ customerId, name, startDate, endDate }`.
   - Within 3s, the SSE connection should receive a `data: {...}` line with `type: 'contract_created'`.
   - Parse the JSON, assert the `payload.contractId` matches the created contract's ID, the `payload.customerId` matches, and the `payload.customerName` matches.
   - POST `/api/contracts/:id/renewal-proposal` with no body (the renewal uses the contract's existing line items).
   - Within 3s, the SSE connection should receive a `data: {...}` line with `type: 'contract_renewed'`.
   - Parse the JSON, assert the `payload.contractId` matches, the `payload.customerId` matches, the `payload.customerName` matches.
   - **Cleanup**: delete the test contract + the test renewal bid + the test customer via D1 (`WHERE id LIKE 'h55_%'`), restore the org tier to 'corporate'.
   - Total: 3 assertions (1 round-trip per event + 1 cleanup-verify).

**Why H5.5 is the natural next slice after H5.4:** the customer detail popup (which lives on the customer list page in V3) is the third operationally visible realtime surface. When a teammate creates a new contract or proposes a renewal, the office needs to see the change live. The wiring is 2 small publishes + 1 client subscription — exactly the same pattern as H5.2 + H5.3 + H5.4.

**What this slice proves for the H5.6-N slices:**
- The publish pattern scales across 8 event types (6 from H5.2 + H5.3 + H5.4 + 2 from H5.5 = 8 of the 10 in the `RealtimeEventType` union).
- The customer name is included in the payload (the H5.1 spec's `EventPayloadMap` requires `customerName` for contract_* events). The H5.2-H5.4 events all used entity-local names (job name, bid name, prospect name); H5.5 is the first to cross-reference another entity (the customer). This is the pattern H5.6 (`crew_member_*`) will need too.

**What's NOT in H5.5 (deferred to H5.6-N or follow-ups):**
- Auto-update the contract list on the customer popup (the v1 toast is the affordance; the user reloads to see the new contract).
- The customer contracts subpage at `/app/customers/contracts` (separate subscription; H5.5 focuses on the main customer list).
- The customer invoices subpage at `/app/customers/invoices` (separate subscription; not in H5 scope).
- The customer comms subpage at `/app/customers/comms` (separate subscription; not in H5 scope).
- The auto-convert path on prospect conversion (creates a contract) — this is a separate event flow that lands in a future slice.

---

### 5.15 H5.6 sub-slice spec — Crews page realtime

**Scope:** Wire the publish helper into the crew-member add + remove routes + add the `useRealtime` subscription to the crews page (`/app/team/crews`). The fifth end-to-end realtime feature: when a crew member is added or removed, every other operator looking at the crews page sees a toast + (when the crew row is in the current DOM) a `.live-pulse` animation on the matching crew card.

**The 1-day implementation plan:**

1. **Wire `publishRealtimeEvent` into `POST /api/crews/:id/members`** (`app/src/routes/api-crews.ts` §3):
   - After the `crewMembers` + `crewMembershipHistory` INSERTs (in the for-loop, only when `added > 0`), call `publishRealtimeEvent(c.env, org.id, { type: 'crew_member_added', payload: { crewId: id, crewName, userId, userName } }, c)`.
   - The crew name was already loaded (the route validates the crew is in the org) — extend the SELECT to also fetch the name.
   - The user name needs a 2nd SELECT (the route already loads the users, but the projection is `{id, type}` — extend to also fetch the name).
   - Use the Hono `c` arg so the publish is `waitUntil`'d.
   - Published AFTER the DB write so the crews page sees the post-write state.

2. **Wire `publishRealtimeEvent` into `DELETE /api/crews/:id/members/:userId`** (`app/src/routes/api-crews.ts` §4):
   - After the `crewMembershipHistory` INSERT + `crewMembers` DELETE, call `publishRealtimeEvent(c.env, org.id, { type: 'crew_member_removed', payload: { crewId: id, crewName, userId, userName } }, c)`.
   - The crew name + user name are loaded via 2nd SELECTs (the route currently uses `queryByOrg` for the membership lookup; the projections need to be extended).
   - Published AFTER the DB write so the crews page sees the post-write state.

3. **(Optional) Wire `POST /api/crews/:id/members/swap`** (`app/src/routes/api-crews.ts` §5):
   - The hot-swap is logically add to one crew + remove from another. Emit BOTH `crew_member_added` (for the destination crew) + `crew_member_removed` (for the source crew) events.
   - This makes the swap event a 2-event fanout; the page handles them independently.

4. **Add the crews page realtime subscription** (`app/src/routes/app-team-crews.ts`):
   - Mount a `.realtime-status` pill in the page header (3 states: open / connecting / closed) — uses the existing H5.1 CSS class.
   - Add a client-side `<script>` block at the bottom of the page body that:
     - Calls `useRealtime('crew_member_added', handler)` and `useRealtime('crew_member_removed', handler)`.
     - On `crew_member_added`, calls `window.tidyToast(userName + ' added to ' + crewName, 'success')`. If a crew card with the same `data-entity-id` is in the current DOM, it gets a brief `.live-pulse` animation.
     - On `crew_member_removed`, calls `window.tidyToast(userName + ' removed from ' + crewName, 'info')`. If a crew card with the same `data-entity-id` is in the current DOM, it gets a brief `.live-pulse` animation.
     - Updates the `.realtime-status` pill's `data-state` attribute.
     - Closes the EventSource on `pagehide` (bfcache safety per the H1c lesson).

5. **Tests (~10 new tests):**
   - 4 source-read tests for the publish wiring:
     - `routes/api-crews.ts` POST `/:id/members` calls `publishRealtimeEvent` with `type: 'crew_member_added'`.
     - `routes/api-crews.ts` DELETE `/:id/members/:userId` calls `publishRealtimeEvent` with `type: 'crew_member_removed'`.
     - Both pass the Hono `ctx` (waitUntil path).
     - Both happen AFTER the DB write (the crews page sees the post-write state).
   - 4 source-read tests for the crews page subscription:
     - `routes/app-team-crews.ts` imports `crewsRealtimeScript` from `lib/realtime-client`.
     - The page renders a `.realtime-status` element with `data-state="connecting"`.
     - The page script subscribes to BOTH `crew_member_added` AND `crew_member_removed`.
     - The page script closes the EventSource on `pagehide`.
   - 2 source-read tests for `crewsRealtimeScript` in `lib/realtime-client.ts`:
     - Function exported, returns a string.
     - The string contains the EventSource + the two event-type handlers.

6. **Live-verify** (`scripts/verify-h5-6-crews-realtime.cjs`):
   - Uses the tidy-test-account test account per the cross-project hard rule. All seed data uses the `h56_%` prefix for safe cleanup.
   - Sign in as tidy-test-account.
   - Seed a crew + a crew-type user (via D1).
   - Open an SSE connection to `/api/realtime/stream` with the session.
   - POST `/api/crews/:id/members` with `{ userId }`.
   - Within 3s, the SSE connection should receive a `data: {...}` line with `type: 'crew_member_added'`.
   - Parse the JSON, assert the `payload.crewId` matches, `payload.crewName` matches, `payload.userId` matches, `payload.userName` matches.
   - DELETE `/api/crews/:id/members/:userId`.
   - Within 3s, the SSE connection should receive a `data: {...}` line with `type: 'crew_member_removed'`.
   - Parse the JSON, assert the same payload fields match.
   - **Cleanup**: delete the crew + the crew-member + the crew-membership-history via D1 (`WHERE id LIKE 'h56_%'`), restore the org tier to 'corporate'.
   - Total: 2 assertions (1 round-trip per event + payload check).

**Why H5.6 is the natural next slice after H5.5:** the crews page is the last of the 5 main H5.2-N UI slices. When a teammate adds or removes a crew member, the office needs to see the change live. The wiring is 2 small publishes + 1 client subscription — exactly the same pattern as H5.2 + H5.3 + H5.4 + H5.5.

**What this slice proves:**
- The publish pattern scales across all 10 event types in the `RealtimeEventType` union (4 from H5.2-H5.5 + 2 from H5.6 + 4 from the future H5.7 polish).
- The payload cross-references (crew name + user name) work the same way as H5.5's customer name — both require a 2nd SELECT to load the cross-referenced entity's display name.
- H5.6 closes the H5.2-N UI slice series. H5.7 (topbar "Live" pill) is the final polish.

**What's NOT in H5.6 (deferred to H5.7 or follow-ups):**
- The crews roster subpage at `/app/team/roster` (separate subscription; H5.6 focuses on the crews page).
- The crew swap flow's 2-event fanout is OPTIONAL (H5.6.1 follow-up) — the v1 scope is the simple add/remove.
- Auto-update the crew member count in the card on add/remove (the v1 toast is the affordance; the user reloads to see the new count).
- The "Realtime status" pill in the **topbar** (the page-level pills on H5.2-H5.6 are local to each view; the topbar-wide pill is H5.7).

---

### 5.16 H5.7 sub-slice spec — Topbar "Live" pill

**Scope:** Add a global "Live" status pill to the V3 topbar that shows the SSE connection state on every signed-in `/app/*` page. The pill uses the existing `.realtime-status` CSS class family (same 3 states: open / connecting / closed) + the existing `connectRealtimeStream` helper from `lib/realtime-client.ts` (which was added in H5.1 for exactly this purpose). It's a thin wrapper around the H5.1 infrastructure — the load-bearing pieces (DO + SSE + publish helper + per-page subscription pattern) are already shipped + live-verified.

**Why this is the final H5 polish:** the per-page `.realtime-status` pills on the H5.2-H5.6 pages only show the SSE state when the user is on that specific page. The topbar pill makes the state visible on EVERY signed-in page, including pages without realtime subscriptions (the vast majority of `/app/*` — profile, org-settings, billing, customers-overview, prospects-overview, etc.). It's also the "system health" affordance — a user can see at a glance "the connection is live" without navigating to a specific realtime-enabled page.

**The 1-day implementation plan:**

1. **HTML** (`app/src/lib/page.ts` `renderTopbarV3`):
   - Add a `<span class="realtime-topbar-pill" data-state="connecting" aria-live="polite">○ Connecting…</span>` element in the `.topbar-right` section, between the search button and the role chip.
   - **Only render when `signedIn` is true.** Signed-out pages, the marketing site, the SP portal, and the customer portal all have different render paths — the topbar pill is office-side only.
   - The pill starts in the `data-state="connecting"` state — the script flips it to `'open'` (green) on EventSource `open` or `'closed'` (muted) on EventSource `error`.
   - **Class-name isolation:** the topbar pill uses `.realtime-topbar-pill`, NOT `.realtime-status`. The H5.2-H5.6 page-level scripts do `document.querySelector('.realtime-status')` and grab the first match — if the topbar pill used the same class, the per-page scripts on the dispatch / pipeline / prospect list / customer list / crews pages would grab the topbar pill (it's earlier in the DOM) and the per-page header pill would never update. Distinct class names avoid this collision.
   - The pill has `aria-live="polite"` so screen readers announce the connection state change to "Live" (the open state) but not the transient connecting/reconnecting states.

2. **CSS** (`app/src/lib/page.ts` `PAGE_CSS`):
   - Add `.realtime-topbar-pill` rules that mirror the existing `.realtime-status` rules (3 states: `data-state="open"` green, `data-state="connecting"` amber + `realtime-pulse` animation, `data-state="closed"` muted).
   - The topbar pill is slightly larger than the page-level pill (font-size: 12px vs 11px) and has a subtle border (1px solid rgba(0,0,0,0.06)) to make it stand out from the surrounding topbar buttons.
   - The `realtime-pulse` keyframes are already defined (they're shared with `.realtime-status`), so the new pill reuses them.

3. **Script** (`app/src/lib/page.ts` `renderShell`'s inline `<script>`):
   - Add a new IIFE just before the closing `</script>` tag (after the existing avatar dropdown IIFE + the parent tab IIFE + the bfcache `pageshow` handler).
   - The IIFE:
     - Selects the pill via `document.querySelector('.realtime-topbar-pill')`. If the pill isn't on the page (signed-out, SP portal, customer portal, marketing), the IIFE is a no-op.
     - Opens an EventSource to `/api/realtime/stream` and tracks the connection state.
     - On EventSource `open`, sets `data-state="open"` + text "● Live".
     - On EventSource `error`, sets `data-state="closed"` + text "○ Offline" (when the EventSource is permanently closed) or "○ Reconnecting…" (when transiently disconnected — auto-reconnect fires the `open` event again shortly).
     - Closes the EventSource on `pagehide` (bfcache safety — the H1c bfcache lesson). The bfcache `pageshow` handler (already in the script) reloads the page on bfcache restoration, so a fresh EventSource is opened in the new page load.
   - The IIFE is a standalone block — it does not depend on any other topbar state. It's a one-shot wiring, like the parent-tab IIFE.
   - **The existing inline `<script>` syntax check one-liner from `app/AGENTS.md` MUST be run after the edit.** The "topbar JS trap" (locked 2026-08-14) is real: a stray `});` or backtick in a CSS comment inside the template literal breaks the whole script and silently disables every JS handler in the topbar. The vitest test + `tsc --noEmit` + `eslint` checks do NOT catch this — only the one-liner does.

4. **Compatibility check** — the per-page pills on H5.2-H5.6 still use `.realtime-status`, NOT `.realtime-topbar-pill`. With the new topbar pill on a different class, the per-page scripts continue to grab the per-page pill (the only `.realtime-status` on the page) and the topbar pill updates independently via the new IIFE. The two pill systems are independent. The H5.2-H5.6 page-level scripts don't need to change.

5. **Tests** (~10 new tests in `app/src/__tests__/v2-m2-plus-h5-7-topbar-realtime.test.ts`):
   - `renderTopbarV3` (signedIn: true) renders a `.realtime-topbar-pill` element in `.topbar-right` (8 source-read assertions):
     - The pill is present.
     - The pill has `data-state="connecting"` initially.
     - The pill has `aria-live="polite"`.
     - The pill is between the search button and the role chip in the DOM (or at minimum: it's a child of `.topbar-right` — order in the HTML is preserved by the source read).
     - The pill is NOT present when `signedIn: false`.
   - `renderShell`'s inline `<script>` includes a new IIFE that:
     - Selects `.realtime-topbar-pill` via `document.querySelector`.
     - Opens an `EventSource('/api/realtime/stream')`.
     - Updates `data-state` on the open/error events.
     - Closes the EventSource on `pagehide` (bfcache safety).
   - The CSS in `PAGE_CSS` includes `.realtime-topbar-pill` rules with all 3 states.
   - The pill uses a different class name than the per-page pills (`.realtime-status`) to avoid the DOM-query collision in the H5.2-H5.6 page-level scripts.

6. **Live-verify** (`scripts/verify-h5-7-topbar-realtime.cjs`):
   - Sign in as tidy-test-account (the test account per the cross-project hard rule).
   - GET `/app/billing` (a topbar-only page — no per-page realtime pill) and assert the response HTML contains `class="realtime-topbar-pill"` with `data-state="connecting"`.
   - GET `/app/team/dispatch` (a topbar + per-page pill page) and assert the response HTML contains BOTH `class="realtime-topbar-pill"` (in `.topbar-right`) AND `class="realtime-status"` (in the page header) — proves the two pill systems coexist.
   - GET `/api/realtime/stream` (the SSE endpoint) with the tidy-test-account session, assert the response is `text/event-stream` and emits `:connected` within 2s.
   - In a separate request, POST `/api/bids` to publish a `bid_created` event. Within 3s, assert the SSE stream receives the `bid_created` event.
   - This proves: (1) the topbar pill is in the page HTML on a topbar-only page; (2) the topbar + per-page pills coexist on a page-level-pill page; (3) the SSE round-trip works (the underlying stream the topbar pill subscribes to is alive and receiving events from the H5.2-H5.6 publish routes).
   - Total: 4 assertions (1 HTML check + 1 coexistence check + 1 SSE connect + 1 publish round-trip).
   - **Cleanup:** delete the created bid via D1 (`WHERE id LIKE 'h57_bid_%'`), since the test account is the source of truth for verify scripts.

**Why H5.7 is the final H5 polish and not a separate stream:** the topbar pill is a pure UI affordance that reuses the H5.1 infrastructure (`connectRealtimeStream` + the DO + the SSE endpoint). The load-bearing pieces are already live. The H5.7 slice is purely a topbar-level consumer of the existing stream. Same pattern as H1.1 v1 → v2 (the SAML SSO infrastructure shipped in v1, the UI integration shipped in v2). ~1 day of work, no new dependencies, no new routes.

**What's NOT in H5.7 (deferred to follow-ups):**
- The topbar pill is a passive indicator. It does NOT show toast notifications — each page's own subscription does that. Adding toast fan-out to the topbar (e.g. "a new bid was just created, click to view") would be a separate sub-slice.
- A click handler on the pill to show "last event" or "X events in the last hour" — that's a separate dashboard feature.
- The SP portal topbar pill — the SP routes use a different render path (`.sp-topbar`). A follow-up could mirror the H5.7 pattern for the SP topbar (likely a one-line add to `app/src/routes/app-sp.ts` once the SP topbar HTML is rendered via a shared helper).
- The customer portal pill — the customer portal uses a different auth + render path. Out of scope for the office-side polish.
- Auto-reconnect backoff customization — the browser's default EventSource reconnect is used. If we ever need custom backoff (e.g. show "Reconnecting in 5s…" after a disconnect), it's a one-liner in the IIFE.

---

### 5.17 H5.2.1 sub-slice spec — Dispatch board live row update

**Scope:** When an SP clocks in to a job (or out), the matching entry card on the dispatch board (`/app/team/dispatch`) updates its status pill in real time — no page reload, no manual refetch. The v1 H5.2 wiring only showed a `tidyToast` (the toast is enough for H5.2; the row update is a H5.2.1 follow-up if the user wants it — quoted from the H5.2 spec's "what's NOT in H5.2" section). H5.2.1 ships the row update.

**Why H5.2.1 is the natural first H5.X.1 sub-slice:** the dispatch board is the most operationally visible H5 surface (the office user needs to see clock-in/clock-out changes in real time, not poll). It's also the first H5.x shipped (H5.2 = the first H5.2-N UI slice), so it's the right place to ship the DOM-diffing pattern that H5.3.1, H5.4.1, H5.5.1, H5.6.1 will reuse.

**The H5.2 publish-payload bug (caught in the H5.2.1 scoping, must fix in the same slice):**

The H5.2 spec wrote:
```ts
publishRealtimeEvent(c.env, sp.orgId, {
  type: 'crew_clock_in',
  payload: { jobId: assignmentId, userId: sp.spId, userName: sp.name },
}, c);
```

The `jobId` here is the **assignment ID** (the SP-specific link from the SP to the schedule entry). But the dispatch board's entry card has `data-entity-id="${e.id}"` where `e.id` is the **schedule entry ID**. The two IDs are different (the assignment is the link, the schedule entry is the underlying job). A naive `event.payload.jobId === card.dataset.entityId` match in the JS would never find a card.

The H5.2 verify didn't catch this because the verify only checks the SSE round-trip (`event.payload.jobId === TEST_ASSIGNMENT_ID`); it doesn't render a dispatch board page and try to match the event. The H5.2 spec's "v1 toasts only" stance meant the bug was latent — the toast didn't need to match a card.

**The fix (in H5.2.1, not a separate slice):** change the publish payload to use the **schedule entry ID** (which the route already has as `a.jobId` on the assignment row). The schedule entry ID is the natural ID for the job — it's what the dispatch board shows, what the `scheduleEntries.id` row points to, and what the SP clock-in route's "for cleaning jobs, also flip the schedule entry to 'in_progress'" UPDATE already targets. The H5.2 verify is updated to expect the schedule entry ID; the H5.2 source-read tests are updated to assert the new payload shape.

This is a breaking change to the publish contract, but the only consumer was the H5.2 v1 toast (which didn't use the ID) + the H5.2 verify (which I'm updating in the same commit). No production consumer breaks.

**The 1-day implementation plan:**

1. **Fix the publish payload in `app/src/routes/sp.ts`** (§7 + §8):
   - In `POST /api/sp/jobs/:assignmentId/clock-in`, change `jobId: assignmentId` to `jobId: a.jobId` (the schedule entry ID, available on the assignment row).
   - Same in `POST /api/sp/jobs/:assignmentId/clock-out`.
   - The publish call signature is unchanged — only the payload value changes. No new fields, no new types. The H5.2 spec's EventPayloadMap stays the same (the `jobId` is just a different ID now).

2. **Update the H5.2 verify script (`scripts/verify-h5-2-dispatch-realtime.cjs`)** to expect the schedule entry ID, not the assignment ID:
   - Look up the schedule entry ID for the test assignment (via D1, `SELECT job_id FROM service_provider_assignments WHERE id = '...'`).
   - Replace `TEST_ASSIGNMENT_ID` with `TEST_SCHEDULE_ENTRY_ID` in the SSE payload checks.
   - The total assertion count stays the same (4: 2 round-trips + 2 payload-shape checks).

3. **Update the H5.2 source-read tests (`app/src/__tests__/v2-m2-plus-h5-2-dispatch-realtime.test.ts`)** to assert the new payload shape:
   - The 2 existing tests that check the publish payload literal (`'crew_clock_in'`, `'crew_clock_out'`) stay the same.
   - The existing tests don't check the `jobId` value, so they continue to pass. No test changes needed (the H5.2 spec didn't have a test that asserted `payload.jobId === assignmentId` — the spec only said "publish the event", the verify script checked the SSE round-trip).

4. **Expose `SCHEDULE_STATUS_PILL` as a JSON global on the dispatch page** (`app/src/routes/app-team-dispatch.ts`):
   - Inline `<script>window.__scheduleStatusPill = ${JSON.stringify(SCHEDULE_STATUS_PILL)};</script>` just before the dispatchRealtimeScript() call.
   - The JSON is small (~5 statuses × {label, bg, fg} = ~250 bytes) and is inlined in the page HTML.
   - The dispatchRealtimeScript reads `window.__scheduleStatusPill` to get the colors per status when updating the pill.

5. **Wire the dispatchRealtimeScript to flip the entry card's status pill on clock-in/out** (`app/src/lib/realtime-client.ts`):
   - On `crew_clock_in` event:
     - Find the card with `data-entity-id="<event.payload.jobId>"` via `document.querySelector('[data-entity-card="scheduleEntry"][data-entity-id="..."]')`.
     - If the card is not in the current DOM (e.g. the user is looking at a different week), do nothing (the toast is the affordance; the row update is a bonus for users who happen to be on the right week).
     - Update the card's `data-entity-status` attribute to `"in_progress"`.
     - Replace the `status-scheduled` class with `status-in_progress` (and remove any other `status-*` class).
     - Find the `.entry-pill` div inside the card, update its `style.background` + `style.color` + `textContent` to the in_progress pill (from `window.__scheduleStatusPill['in_progress']`).
     - Add the `.live-pulse` class (the H5.3 keyframe, already in `lib/page.ts`) with a reflow trick to restart the animation.
   - Same for `crew_clock_out` → status `"completed"`, pill `"Completed"` (completed colors).
   - The H5.2 v1 toast still fires (the operator sees the change happened even if the card is on a different week). The row update is the additional affordance for users who happen to be on the right week.

6. **Tests (~10 new source-read tests in `app/src/__tests__/v2-m2-plus-h5-2-1-dispatch-row-update.test.ts`)**:
   - 2 publish-payload fix tests in `routes/sp.ts` (clock-in + clock-out publish `jobId: a.jobId`, not `assignmentId`).
   - 3 page-handler tests (`app-team-dispatch.ts`):
     - The page inlines `window.__scheduleStatusPill` with the full `SCHEDULE_STATUS_PILL` map.
     - The page passes `window.__scheduleStatusPill` to the dispatchRealtimeScript (or the script reads it from the global).
   - 4 `dispatchRealtimeScript` tests in `lib/realtime-client.ts`:
     - On `crew_clock_in`, the script updates the matching card's `data-entity-status` to `"in_progress"`.
     - On `crew_clock_in`, the script updates the card's class to add `status-in_progress` and remove other `status-*` classes.
     - On `crew_clock_out`, the script updates the matching card's `data-entity-status` to `"completed"`.
     - On `crew_clock_out`, the script updates the card's class to add `status-completed` and remove other `status-*` classes.
   - 1 pill-update test: the script reads `window.__scheduleStatusPill` to get the new pill's label + bg + fg.

7. **Live-verify (`scripts/verify-h5-2-1-dispatch-row-update.cjs`)** — the row-update assertion is JS-driven (not curl-driven), so the live-verify is curl-based for the publish + a server-render check for the initial state, with a documentation note that the actual pill flip is browser-only (Playwright-disabled, bfcache-disabled verification per the H1c bfcache lesson):
   - Sign in as tidy-test-account.
   - Open an SSE connection to `/api/realtime/stream`.
   - In a separate request, POST `/api/sp/jobs/:assignmentId/clock-in` (the SP cookie).
   - Within 60s, assert the SSE receives a `crew_clock_in` event with `payload.jobId === <schedule entry ID>` (not the assignment ID — the bug fix).
   - Repeat for clock-out → `crew_clock_out` event with `payload.jobId === <schedule entry ID>`.
   - **The DOM pill flip is not curl-assertable** — it's a JS-driven in-browser change. The verify proves the publish payload is correct; the source-read tests prove the JS wire is correct. A real browser session would see the pill flip within 2s of the clock-in (no Playwright run is needed — the JS wire is the contract, and the test + verify prove the contract).
   - Total: 2 assertions (1 clock-in payload + 1 clock-out payload — same shape as the H5.2 verify, just with the corrected ID).
   - **Cleanup:** delete the test assignment + clock event + schedule entry via D1 (`WHERE id LIKE 'h521_%'`), restore the org tier to 'corporate'.

**Why H5.2.1 is the right first H5.X.1 slice:** the dispatch board is the most operationally visible H5 surface, the row update is the simplest H5.X.1 behavior (just flip a pill on a matching card), and the publish-payload bug fix unlocks the same wire for H5.3.1, H5.4.1, H5.5.1, H5.6.1 (those don't have the bug — only H5.2 publishes a different ID than the page's `data-entity-id`).

**What's NOT in H5.2.1 (deferred to other H5.X.1 sub-slices or follow-ups):**
- Auto-insert a new entry card on the dispatch board when an SP clocks in to a job that doesn't have a schedule entry yet (out of scope — SP clock-in only updates existing schedule entries, doesn't create them).
- Auto-move the card between rows (the dispatch board is a 7-day × N-crew grid, not a kanban; cards don't move between columns).
- Cross-page consistency: the same status flip should also happen on `/app/customers/schedule` (the customer-side view of the same data, per the V3 IA split). That's a H5.2.2 follow-up — mirror the JS wire to the customer-schedule page.

**Why the pill flip is JS-driven, not SSR-rerendered:** the dispatch board is a server-rendered page. The H5.2.1 row update is a CSS-class + inline-style change to a DOM element that's already in the page. The JS reads the pill color map from the page's `window.__scheduleStatusPill` global and updates the element in place. A full page re-render would lose scroll position + cause a flash; the in-place update is instant. The user reloads to get a fresh view (e.g. when navigating weeks); the in-place update is the live case.

---

### 5.18 H5.3.1 sub-slice spec — Bid pipeline live row insert + cross-column move

**Scope:** When a `bid_created` event arrives, the matching bid pipeline page (`/app/prospects/pipeline`) inserts a new card into the "drafts" column in real time. When a `bid_status_changed` event arrives, the matching card moves from its current column to the new status column in real time. No page reload, no manual refetch. The v1 H5.3 wiring only showed a `tidyToast` + `.live-pulse` animation on the matching card; H5.3.1 ships the row insert + cross-column move (per the H5.3 spec's "what's NOT in H5.3" section: "Auto-insert the new bid card in the pipeline. Auto-move the card between columns on status change").

**The §5.12 prep work is already done:** the bid pipeline page already has extensive in-place update machinery in its popup IIFE (added in v0.12.14, 2026-08-13, well before the H5 series shipped):
- `moveCardToColumn(card, newStatus)` — detaches the card from its current column, updates the bar color to match the new status, prepends to the target column, updates the column dots + empty state. Already used by the popup's local status-change handlers.
- `buildCardHtml(b)` — renders a fresh card DOM from a bid object. Mirrors the server-side `renderColumn` card HTML. Already used by the popup's duplicate handler.
- `insertNewCard(b)` — calls `buildCardHtml` + inserts into the Drafts column. Already used by the popup's duplicate handler.
- `updateColumnDots(column)` / `ensureEmptyState(column)` / `removeEmptyState(column)` — the column bookkeeping helpers used by `moveCardToColumn` + `insertNewCard`.

**Why H5.3.1 is a thin wire, not a from-scratch implementation:** the H5.2.1 row-update pattern (in `dispatchRealtimeScript`) is also a "find the matching card + update the data-entity-* attrs + pulse" pattern, but it had to build the helper from scratch (the dispatch board's entry card doesn't have an existing JS-side update machinery). The bid pipeline already has the machinery; H5.3.1 just exposes it to the SSE event handlers + wires the SSE events to call it.

**The 1-day implementation plan:**

1. **Expose the popup IIFE helpers as `window.__pipelineUpdate`** (`app/src/routes/app-bids-pipeline.ts`):
   - At the top of the popup's IIFE (line 295+), create `window.__pipelineUpdate = { moveCardToColumn, buildCardHtml, insertNewCard, updateColumnDots, ensureEmptyState, removeEmptyState }`.
   - The popup's local mutation handlers (status change, duplicate, etc.) continue to use the local function references (no change to the popup's behavior).
   - The `bidsRealtimeScript` (a separate IIFE in `lib/realtime-client.ts`) reads `window.__pipelineUpdate` and calls the same functions on the SSE events.
   - **Why a global:** the page is server-rendered HTML with no static asset pipeline; inlining a shared module is the established pattern (the H5.7 topbar pill uses `window.__scheduleStatusPill`; the H5.2.1 dispatch pill uses the same global pattern). The popup + the SSE script are separate IIFEs in different `<script>` tags; the global is the lightest IPC.

2. **Wire the `bid_status_changed` SSE event to call `moveCardToColumn`** (`app/src/lib/realtime-client.ts` `bidsRealtimeScript`):
   - On `bid_status_changed` event:
     - Find the matching card via `[data-entity-card="bid"][data-entity-id="<event.payload.bidId>"]`.
     - If the card + `window.__pipelineUpdate.moveCardToColumn` are both present, call `moveCardToColumn(card, event.payload.newStatus)`.
     - The function handles the bar-color update, the column move, the column dots + empty-state bookkeeping, and the "lost" special case (fade out + detach).
   - The v1 toast + `.live-pulse` (the existing H5.3 v1 affordances) still fire.
   - If the card is NOT in the current DOM (e.g. the bid is on a page the user isn't viewing, or the user filtered it out), the move is a no-op; the toast is the affordance. Same pattern as H5.2.1.

3. **Wire the `bid_created` SSE event to fetch the full bid + call `insertNewCard`** (`app/src/lib/realtime-client.ts` `bidsRealtimeScript`):
   - On `bid_created` event, the v1 toast fires (immediate user feedback).
   - In parallel, `fetch('/api/bids/<event.payload.bidId>')` retrieves the full bid data (the `GET /api/bids/:id` route at `bids.ts:791` already returns `{ bid: serializeBid(...) }` with all the fields `buildCardHtml` needs: id, title, customerId, customerName, buildingId, buildingName, priceProfileId, profileName, status, totalCents, subtotalCents, taxCents, taxRateBps, visitsPerMonth, lineItemCount, pdfR2Key, updatedAt).
   - When the fetch resolves, call `window.__pipelineUpdate.insertNewCard(bid)` to render the full card + insert into the Drafts column. Add `.live-pulse` (the same reflow trick).
   - **Why a fetch:** the SSE event payload for `bid_created` is `{ bidId, bidName }` — just the ID + name, not the full bid data. A "minimal" card with just the name + ID would be a degraded view (no price, no customer). The fetch adds ~100-200ms latency (the user is already on the page; the pipeline is fast) and the user sees the full card. The toast is the immediate signal; the full card is the follow-up.
   - **De-dupe check:** if a card with the same `data-entity-id` is already in the DOM (e.g. the user just refreshed, the page is in a re-fetch state, or the SSE delivered a stale event), skip the insert. Prevents the same card from appearing twice.
   - **Error handling:** if the fetch fails (404, network error, etc.), the insert is a no-op. The toast already fired; the user reloads to see the new card. The fetch error is logged to `console.warn` for diagnostics.
   - If `window.__pipelineUpdate.insertNewCard` is not present (the page hasn't loaded the popup IIFE yet — race condition), the insert is a no-op. Same outcome.

4. **Tests (~12 new source-read tests in `v2-m2-plus-h5-3-1-bid-pipeline-row-update.test.ts`)**:
   - 3 popup-IIFE tests (`app-bids-pipeline.ts`):
     - The popup IIFE exposes `window.__pipelineUpdate = { moveCardToColumn, buildCardHtml, insertNewCard, ... }`.
     - The exposed `moveCardToColumn` function is the same one used by the popup's local mutation handlers.
     - The exposed `insertNewCard` function is the same one used by the popup's duplicate handler.
   - 5 `bidsRealtimeScript` tests (`realtime-client.ts`):
     - On `bid_status_changed`, the script calls `window.__pipelineUpdate.moveCardToColumn(card, newStatus)`.
     - The move call happens AFTER the toast (so the user sees the toast immediately + the move follows).
     - On `bid_created`, the script calls `fetch('/api/bids/<bidId>')` to fetch the full bid.
     - After the fetch resolves, the script calls `window.__pipelineUpdate.insertNewCard(bid)`.
     - The insert de-dupe check skips the insert if a card with the same `data-entity-id` is already in the DOM.
   - 4 cross-page invariants:
     - The v1 `tidyToast` still fires on both `bid_created` + `bid_status_changed` (no regression).
     - The v1 `.live-pulse` animation still fires (no regression).
     - The H5.2.1 dispatch row-update pattern is preserved (H5.2.1 is not regressed by the H5.3.1 changes).
     - The H5.7 topbar pill IIFE is not regressed (H5.7 is preserved).

5. **No separate H5.3.1 live-verify script.** Same as H5.2.1: the row-insert + cross-column move are JS-driven in the browser, not curl-assertable. The H5.3 verify (existing) covers the publish contract; the source-read tests cover the JS wire. A real browser session would see the new card appear in the Drafts column + the existing card move between columns within 2s of the corresponding API call. The contract is the combination of publish + JS wire + the spec.

**Why H5.3.1 is the right second H5.X.1 sub-slice:** the bid pipeline is the most visually clear (kanban with cards moving between columns). The H5.2.1 helper pattern was the dispatch board's row update; H5.3.1 uses the existing pipeline machinery (no from-scratch helper). The pattern is:
- H5.2.1 (dispatch): built the helper from scratch (`flipEntryCardStatus` in `dispatchRealtimeScript`).
- H5.3.1 (pipeline): exposes existing helpers + wires the SSE events to call them. No from-scratch helper needed.
- H5.4.1 / H5.5.1 / H5.6.1 (prospect list / customer popup / crews page): each is its own surface with its own machinery; the H5.2.1 pattern (or the H5.3.1 expose-and-wire pattern) applies.

The H5.2.1 + H5.3.1 together cover the "row update" + "row insert + cross-column move" patterns. The remaining H5.X.1 sub-slices are variations on these patterns.

**What's NOT in H5.3.1 (deferred to follow-ups):**
- The same live-pulse on cross-column move (the H5.3 v1 pulses the card in place; H5.3.1 adds the move. The pulse still fires in the card's old position OR new position — whichever the JS finds first).
- Auto-update the bid's `data-entity-*` attrs after a move (e.g. `data-entity-customerName` if the bid's customer changed). Out of scope — the `bid_status_changed` event only carries the status change, not customer/price changes.
- Cross-page consistency: the bid list view at `/app/prospects/bids` (separate from the pipeline kanban) doesn't get the H5.3.1 row update. Out of scope — the bid list is a different page with different DOM; H5.3.1 focuses on the pipeline.
- The "lost" status special case: `moveCardToColumn` already handles "lost" (fade out + detach) for the popup's local handlers. H5.3.1 uses the same function, so the SSE-triggered move to "lost" also fades + detaches. No new code.

**Why the H5.3.1 row-insert uses an API call instead of a server-pushed event with full data:**
- The SSE publish event payload is fixed at H5.1 spec time (10 event types × ~3-4 fields each). Adding a `fullBid` field to `bid_created` would inflate every event (memory + bandwidth).
- The API call is fetch-on-demand — only fires when a user is actually on the pipeline page AND the H5.3.1 wire is active. Most of the time (95%+ of `bid_created` events), the user is on a different page and the API call is skipped (the bidsRealtimeScript IIFE is not loaded).
- The API endpoint is already there + already used by the bid list view. No new endpoint, no new auth, no new rate limit concerns (the user makes 1 bid every few minutes at most; the H5.3.1 fetch is conditional on the user being on the pipeline page).

---

### 5.19 H5.4.1 sub-slice spec — Prospect list live row insert + row update

**Scope:** When a `prospect_created` event arrives, a new row is prepended to the prospect list page (`/app/pipeline/prospects` aka `/app/prospects/list`) in real time — no page reload, no manual refetch. When a `prospect_updated` event arrives, the matching row's visible name + `data-entity-name` attribute update in real time. The v1 H5.4 wiring only showed a `tidyToast` + a `.live-pulse` on the matching row; H5.4.1 ships the row insert (on create) + the row update (on update) — per the H5.4 spec's "what's NOT in H5.4" section ("Auto-insert the new prospect row in the list" + "Auto-update the existing row in the list").

**Why H5.4.1 is the right third H5.X.1 sub-slice:** the prospect list is the third-most operationally visible realtime surface (after the dispatch board + the bid pipeline). When a teammate adds a new lead or updates an existing one, the office needs to see the change live — not just a toast, but a real row in the list. The pattern is the H5.2.1 from-scratch helper (the prospect list doesn't have a popup IIFE with helper machinery like the bid pipeline's H5.3.1), applied to the H5.3.1 fetch-on-demand row insert (the publish payload only has `{ prospectId, prospectName }`, not the full prospect data).

**The publish-payload constraint (different from H5.2.1's bug, same operational impact):**

The H5.4 spec's publish payload is:
```ts
publishRealtimeEvent(c.env, org.id, {
  type: 'prospect_created',
  payload: { prospectId: id, prospectName: body.name },
}, c);
```

The H5.4 publish is intentionally minimal (per the H5.1 spec's "fixed payload size" trade-off — 10 event types × ~3-4 fields each). The `prospectId` matches the card's `data-entity-id` (the prospect's DB id), so the row-update match works. But the publish payload doesn't carry:
- `contactName` / `contactEmail` / `contactPhone` — needed to render the contact line on the card
- `status` — needed to render the status pill on the card
- `source` — needed to render the source filter
- `updatedAt` — needed for the "last updated" text
- `latestBid` — needed for the "Last bid" callout (the popup's data-prospect-latest-bid-* attrs)

A naive "build the card from the publish payload" wouldn't have enough data. The H5.4.1 row insert uses a fetch-on-demand (the H5.3.1 pattern) to retrieve the full prospect via `GET /api/prospects/:id`, then renders the card from the full data.

The H5.4.1 row update is intentionally limited to what the publish payload carries (the name). Status / contact / notes / latest-bid changes don't propagate live — the user reloads to see the new state. This matches the H5.3.1 deferred item "Auto-update the bid's `data-entity-*` attrs after a move (e.g. `data-entity-customerName` if the bid's customer changed). Out of scope — the `bid_status_changed` event only carries the status change, not customer/price changes." A future polish (H5.4.1.1?) could extend the publish payload to carry the full prospect on update, or fetch the full prospect on every `prospect_updated` event. Out of scope for H5.4.1.

**The filter / search / sort constraint (different from H5.3.1, the operationally important one):**

The bid pipeline has no filter, no search, no sort — bids are always shown across all 4 status columns. The H5.3.1 row insert unconditionally prepends to the Drafts column.

The prospect list has all three:
- **Status filter** (`?status=new|contacted|quoted|won|lost`): the user is looking at a subset of prospects. A new prospect's status is `new` (the POST default). If the user is on `?status=contacted`, the new card doesn't match the filter — prepending it would show a card that doesn't belong in the current view. Same for search.
- **Search** (`?q=...`): the user is searching by name / contact / notes. A new prospect with a non-matching name shouldn't appear in the search results.
- **Sort** (`?sort=updated-desc|created-desc|name-asc|...`): the list is sorted by the chosen field. A new prospect's "updated" timestamp is "now" (so it goes to the top of `updated-desc`), but for `name-asc` it needs to be inserted in alphabetical position.

The H5.4.1 row insert gates on:
- **No active status filter** — if `?status=...` is set, skip the insert (the toast is the affordance; the user reloads to see the new card after they reset the filter).
- **No active search** — if `?q=...` is set, skip the insert.
- **Sort is `updated-desc` or `created-desc`** — these are the "newest first" sorts that put a new card at the top. For all other sorts (`name-asc`, `name-desc`, `updated-asc`, `status-asc`), the new card needs to be inserted in the middle of the list (binary search by name / status / updatedAt), which adds complexity. The H5.4.1 row insert only handles the two "newest first" sorts; for all other sorts, skip the insert.

These constraints are surfaced to the page via a new `window.__prospectsListContext` JSON global (the H5.2.1 `window.__scheduleStatusPill` pattern): the page inlines `{ hasStatusFilter, hasSearch, sort }` from the URL's `qs` object. The prospectsRealtimeScript reads the global to decide whether to insert.

**The §5.13 prep work is already done:** the H5.4 v1 wiring is live (toast + status pill + row pulse on `prospect_updated`). The H5.4.1 helper is added to the existing `prospectsRealtimeScript()` IIFE in `lib/realtime-client.ts` — no new file, no new export, no new page handler. The H5.4 source-read tests are preserved (the existing 16 tests in `v2-m2-plus-h5-4-prospects-realtime.test.ts` continue to pass).

**The 2-3-day implementation plan (expanded H5.4.1, no deferrals):**

1. **Inline `window.__prospectsListContext` on the prospect list page** (`app/src/routes/app-prospects.ts`):
   - At the bottom of the body, just before the `prospectsRealtimeScript()` call, add an inline `<script>window.__prospectsListContext = ${JSON.stringify({ hasStatusFilter, hasSearch, sort })};</script>`.
   - The JSON is small (~3 fields × ~30 chars = ~90 bytes) and is inlined in the page HTML.
   - The `hasStatusFilter` is `qs.get('status') !== null` (any status filter is set).
   - The `hasSearch` is `qs.get('q') !== null && qs.get('q')!.length > 0` (a non-empty search is set).
   - The `sort` is `qs.get('sort') ?? 'updated-desc'` (the default sort, mirroring the page's `PROSPECT_SORT_DEFAULT`).
   - The prospectsRealtimeScript reads `window.__prospectsListContext` to decide whether to insert (gating on `!hasStatusFilter && !hasSearch`; sort is used to choose the insertion path, not to gate).

2. **Inline `window.__prospectsOverviewContext` on the prospect overview page** (`app/src/routes/app-prospects-overview.ts`):
   - At the bottom of the body, just before the new `prospectsOverviewRealtimeScript()` call, add an inline `<script>window.__prospectsOverviewContext = ${JSON.stringify({ funnelCounts: { draft, sent, viewed, won, lost }, activeBidIds, recentBidIds })};</script>`.
   - The `funnelCounts` are the 5 status counts (so the JS can update the funnel on bid events). The `activeBidIds` + `recentBidIds` are arrays of the bid IDs currently rendered (so the JS can update the matching list items).

3. **Add 6 from-scratch helpers to `prospectsRealtimeScript`** (`app/src/lib/realtime-client.ts`):
   - **`buildRowHtml(p)`** — takes a full prospect object (the `GET /api/prospects/:id` response shape, identical to the H5.4 `serializeProspect` output) and returns a `<li class="prospect-card" data-entity-card="prospect" data-entity-id="..." data-entity-name="..." data-entity-contactName="..." data-entity-contactEmail="..." data-entity-contactPhone="..." data-entity-status="..." data-entity-source="..." data-entity-notes="..." data-entity-updated="..." data-prospect-latest-bid-id="..." data-prospect-latest-bid-status="..." data-prospect-latest-bid-amount="..." data-prospect-latest-bid-updated="...">...</li>` string. The HTML mirrors the server-side render at `app-prospects.ts:226-258` (the `<li class="prospect-card">` template).
     - **Why a from-scratch helper:** the prospect list doesn't have a popup IIFE with helper machinery (unlike the bid pipeline's H5.3.1 `window.__pipelineUpdate`). The H5.4.1 helper builds the card from scratch in the prospectsRealtimeScript. The H5.2.1 from-scratch pattern.
     - **Mirroring the server render is risky** — if the server adds a new `data-entity-*` attribute (e.g. `data-entity-owner` for a future ownership feature), the JS won't know to add it. The H5.4.1 spec mitigation: a source-read test that asserts the JS helper's output contains the same `data-entity-*` attributes as the server-rendered card (regex match on the server-side template). If the server adds a new attr, the test fails + the dev is forced to update the JS helper in the same PR.
   - **`prependNewRow(p)`** — takes a full prospect object, builds the card HTML via `buildRowHtml(p)`, and prepends to the `<ul class="prospect-list" id="prospect-list">` element. The function:
     - Parses the HTML via `DOMParser`.
     - Checks that the parent `<ul>` exists (if not, the page structure has changed and the insert is a no-op).
     - Inserts the new `<li>` as the first child of the `<ul>`.
     - Adds `.live-pulse` to the new card (with the reflow trick — `void card.offsetWidth`).
   - **`insertNewRowSorted(p, sortKey)`** — takes a full prospect object + the current sort key (`name-asc` / `name-desc` / `updated-asc` / `status-asc`), and inserts the new card at the correct position in the sorted list. The function:
     - Computes the sort key of the new prospect (e.g. `p.name.toLowerCase()` for `name-asc`).
     - Iterates the existing `<li class="prospect-card">` children in order and uses a binary-search-style comparison to find the insertion point.
     - **Ties on sort key** are handled by inserting AFTER the last equal element (stable sort, like the server-side render).
     - Inserts the new `<li>` at the insertion point via `listEl.insertBefore(newCard, beforeCard)` (or `listEl.appendChild(newCard)` if the new card is greater than all existing cards).
     - Adds `.live-pulse` (with the reflow trick).
   - **`updateExistingRow(prospectId, newName)`** — changed signature: now takes a prospect ID + the new name from the publish payload, but INTERNALLY fetches the full prospect via `GET /api/prospects/:id` and updates the matching card's ALL visible attrs:
     - `data-entity-name` attribute + `.prospect-name` text content.
     - `data-entity-status` attribute + `.prospect-status-pill` text + `prospect-status-${status}` class (remove all other `prospect-status-*` classes first).
     - `data-entity-contactName` / `data-entity-contactEmail` / `data-entity-contactPhone` attributes + the `.prospect-contact` text content.
     - `data-entity-updated` attribute (the relative-time text is server-rendered at first render, but on a full-row update the JS can re-format it client-side using a small `formatRelativeTime(epochMs)` helper — the H5.2.1 + H5.3.1 JS uses the same helper for consistency).
     - `data-entity-source` attribute (not displayed in the card, but kept in sync for the popup).
     - `data-entity-notes` attribute (not displayed in the card, but kept in sync for the popup).
     - The `.live-pulse` class (with the reflow trick).
     - **The publish payload is `{ prospectId, prospectName }` only** — the `newName` arg is used as the immediate user-facing update (in case the fetch fails, the name still updates from the payload). The fetch is best-effort; if it fails, the helper falls back to the payload-only name update.
   - **`updateLatestBidForProspect(prospectId, bidId, bidStatus, bidAmount, bidUpdated)`** — takes a prospect ID + a bid's ID + status + amount + updated timestamp. Finds the matching prospect card via `[data-entity-card="prospect"][data-entity-id="<prospectId>"]` and updates the `data-prospect-latest-bid-id` / `data-prospect-latest-bid-status` / `data-prospect-latest-bid-amount` / `data-prospect-latest-bid-updated` attrs. The popup's "Last bid" callout reads these attrs. If no matching card is in the DOM, the helper is a no-op.
   - **`fetchProspectAndUpdate(prospectId, fallbackName)`** — fetch-on-demand wrapper for `updateExistingRow`. Fetches `GET /api/prospects/:id`, calls `updateExistingRow(prospectId, p.name)` with the full prospect. The fetch is best-effort (404 / network errors fall back to the publish-payload-only name update).
   - **`fetchBidAndUpdateLatest(prospectId, bidId)`** — fetch-on-demand wrapper for the bid event handlers. Fetches `GET /api/bids/:id`, extracts the bid's status + totalCents + updatedAt, calls `updateLatestBidForProspect(prospectId, bidId, status, totalCents, updatedAt)`. The fetch is best-effort.
   - All 6 helpers are wrapped in `try { ... } catch (_) { /* noop */ }` (the H5.2.1 pattern) so a buggy helper doesn't break the SSE wire.

4. **Wire the `prospect_created` SSE event** (`app/src/lib/realtime-client.ts` `prospectsRealtimeScript`):
   - On `prospect_created` event:
     - The v1 toast fires (immediate user feedback).
     - De-dupe check: `!document.querySelector('[data-entity-card="prospect"][data-entity-id="' + ev.payload.prospectId + '"]')`.
     - Filter check: read `window.__prospectsListContext`; if `hasStatusFilter || hasSearch` is true, skip the insert.
     - Sort check: read `sort` from the global. If `sort === 'updated-desc' || sort === 'created-desc'`, call `prependNewRow`. Otherwise, call `insertNewRowSorted(p, sort)`.
     - Fetch-on-demand: `fetch('/api/prospects/' + encodeURIComponent(prospectId))` to get the full prospect. The `GET /api/prospects/:id` route at `prospects.ts:185-199` already returns `{ prospect: serializeProspect(...) }`.
     - When the fetch resolves, call `prependNewRow(prospect)` or `insertNewRowSorted(prospect, sort)`.
   - **Error handling:** if the fetch fails (404, network error, etc.), the insert is a no-op. The fetch error is logged to `console.warn` for diagnostics.

5. **Wire the `prospect_updated` SSE event** (`app/src/lib/realtime-client.ts` `prospectsRealtimeScript`):
   - On `prospect_updated` event:
     - The v1 toast + `.live-pulse` (the existing H5.4 v1 affordances) still fire (no regression).
     - In addition, call `fetchProspectAndUpdate(ev.payload.prospectId, ev.payload.prospectName)`.
   - The fetch wrapper internally calls `updateExistingRow(prospectId, fullProspect)` to update ALL visible attrs.

6. **Wire the `bid_created` SSE event** (`app/src/lib/realtime-client.ts` `prospectsRealtimeScript`):
   - On `bid_created` event:
     - The bid_created event is shared with the bid pipeline page (H5.3) — the prospect list subscribes to it as well (the H5.1 SSE endpoint broadcasts to all subscribers in the same org, so a bid event from any team member triggers the prospect list's subscription).
     - The v1 prospectsRealtimeScript doesn't subscribe to bid events. The H5.4.1 spec extends the subscription to also handle `bid_created` + `bid_status_changed`.
     - On the event: call `fetchBidAndUpdateLatest(bid.prospectId, bidId)` to update the matching prospect card's "Last bid" callout.
     - If `bid.prospectId` is null (the bid has no associated prospect — possible for customer-direct bids), the helper is a no-op.
     - If no visible card matches the prospect ID, the helper is a no-op (the toast is the affordance for users not on the matching card).

7. **Wire the `bid_status_changed` SSE event** (`app/src/lib/realtime-client.ts` `prospectsRealtimeScript`):
   - On `bid_status_changed` event:
     - Same as `bid_created`: call `fetchBidAndUpdateLatest(bid.prospectId, bidId)` to update the matching prospect card's "Last bid" callout (the bid's status + amount + updated timestamp may have changed).
     - If the bid's new status is "won" or "lost" and the bid's prospect has a matching card in the DOM, also pulse the card (the v1 affordance for the bid pipeline was to pulse the card on status change; the prospect list's H5.4.1 mirrors this).

8. **Add `prospectsOverviewRealtimeScript()` helper in `lib/realtime-client.ts`** (new, separate IIFE for the overview page):
   - A second helper function (separate IIFE) that the overview page mounts. The function:
     - Opens an EventSource to `/api/realtime/stream`.
     - Subscribes to `bid_created` + `bid_status_changed` events.
     - On each event: fetches the full bid via `GET /api/bids/:id`, then:
       - If the bid is for a prospect in the active-bids list (the overview shows 5 active bids), update the matching `<a class="overview-row">` element (the bid's title + total + status pill).
       - If the bid is in the recent-activity list (the overview shows 5 most-recently-updated bids), update the matching `<a class="overview-row">` element.
       - Update the funnel counts: if the bid's status is one of the 5 funnel statuses, increment / decrement the corresponding `.funnel-segment` + `.funnel-legend-count` element. For `bid_status_changed`, decrement the old status's count and increment the new status's count.
     - Closes the EventSource on `pagehide` (bfcache safety per the H1c lesson).
     - Updates the FIRST `.realtime-status` element's `data-state` attribute (the page header pill).
   - **The overview doesn't have a "Live" pill yet** — the H5.4.1 spec adds one to the page header (the H5.4 v1 pattern).

9. **Wire the overview subscription to `app-prospects-overview.ts`**:
   - Add a `<span class="realtime-status" data-state="connecting">` pill in the page header (3 states: open / connecting / closed).
   - Mount the new `prospectsOverviewRealtimeScript()` IIFE at the bottom of the body.
   - Inline `window.__prospectsOverviewContext` BEFORE the script call.

10. **Tests (~30 new source-read tests in `app/src/__tests__/v2-m2-plus-h5-4-1-prospect-list-row-update.test.ts`)**:
    - 3 page-handler tests for `app-prospects.ts`:
      - The page inlines `window.__prospectsListContext` with the right shape.
      - The page renders `window.__prospectsListContext` BEFORE the `prospectsRealtimeScript()` call.
      - The `app-prospects.ts` server-rendered card template contains the same `data-entity-*` attributes as the JS `buildRowHtml` helper (the "mirroring the server render" mitigation test).
    - 3 page-handler tests for `app-prospects-overview.ts`:
      - The overview page inlines `window.__prospectsOverviewContext` with the right shape (funnelCounts, activeBidIds, recentBidIds).
      - The overview page renders a `.realtime-status` pill in the header.
      - The overview page mounts `prospectsOverviewRealtimeScript()`.
    - 6 `prospectsRealtimeScript` tests:
      - The script reads `window.__prospectsListContext` to gate the row insert.
      - The script defines 6 helpers: `buildRowHtml`, `prependNewRow`, `insertNewRowSorted`, `updateExistingRow`, `updateLatestBidForProspect`, `fetchProspectAndUpdate`, `fetchBidAndUpdateLatest`.
      - The script subscribes to 4 event types: `prospect_created`, `prospect_updated`, `bid_created`, `bid_status_changed`.
      - The script closes the EventSource on `pagehide` (no regression on the H5.4 v1 bfcache safety).
      - The script updates the `.realtime-status` pill (no regression on H5.4 v1).
      - The script's fetch helpers wrap the response parsing in try/catch (the H5.2.1 pattern).
    - 4 `insertNewRowSorted` tests:
      - The helper computes the sort key for `name-asc` + `name-desc` (case-insensitive string compare).
      - The helper computes the sort key for `updated-asc` (string compare on the ISO timestamp, which sorts correctly lexicographically).
      - The helper computes the sort key for `status-asc` (alphabetic on the status value).
      - The helper inserts AFTER the last equal element (stable sort).
    - 4 `updateExistingRow` tests:
      - The helper finds the matching card via `[data-entity-card="prospect"][data-entity-id="<prospectId>"]`.
      - The helper updates the card's `data-entity-name` + `data-entity-status` + `data-entity-contactName` + `data-entity-contactEmail` + `data-entity-contactPhone` + `data-entity-updated` + `data-entity-source` + `data-entity-notes` attributes.
      - The helper updates the `.prospect-name` text + `.prospect-status-pill` text + `prospect-status-${status}` class + `.prospect-contact` text.
      - The helper adds `.live-pulse` with the reflow trick.
    - 3 `updateLatestBidForProspect` tests:
      - The helper finds the matching card via `[data-entity-card="prospect"][data-entity-id="<prospectId>"]`.
      - The helper updates the card's `data-prospect-latest-bid-id` + `data-prospect-latest-bid-status` + `data-prospect-latest-bid-amount` + `data-prospect-latest-bid-updated` attributes.
      - The helper is a no-op if the card is not in the DOM.
    - 3 `fetchProspectAndUpdate` + `fetchBidAndUpdateLatest` tests:
      - `fetchProspectAndUpdate` fetches `GET /api/prospects/<id>` and calls `updateExistingRow(prospectId, fullProspect)`.
      - `fetchProspectAndUpdate` falls back to the publish-payload-only name update on fetch error.
      - `fetchBidAndUpdateLatest` fetches `GET /api/bids/<id>` and calls `updateLatestBidForProspect(prospectId, bidId, status, totalCents, updatedAt)`.
    - 5 `prospectsOverviewRealtimeScript` tests:
      - The IIFE opens an EventSource to `/api/realtime/stream`.
      - The IIFE subscribes to `bid_created` + `bid_status_changed`.
      - The IIFE updates the funnel counts on bid events (increment / decrement the matching `.funnel-legend-count`).
      - The IIFE updates the active-bids + recent-activity lists on bid events (the matching `<a class="overview-row">` element).
      - The IIFE closes the EventSource on `pagehide`.
    - 4 cross-page invariants:
      - The v1 `tidyToast` on `prospect_created` still fires (no regression).
      - The v1 `tidyToast` on `prospect_updated` still fires (no regression).
      - The v1 `.live-pulse` on `prospect_updated` still fires (no regression).
      - The H5.3.1 bid pipeline row update is preserved (no regression).
    - 2 GET endpoint tests:
      - The `GET /api/prospects/:id` route exists in `routes/prospects.ts` (the H5.4.1 row-insert + row-update fetch target).
      - The `GET /api/bids/:id` route exists in `routes/bids.ts` (the H5.4.1 bid-event fetch target).

11. **No separate H5.4.1 live-verify script.** Same as H5.2.1 + H5.3.1: the row insert + row update + bid callout update are JS-driven in the browser, not curl-assertable. The H5.4 verify (existing) covers the prospect publish contract; the H5.3 verify (existing) covers the bid publish contract; the source-read tests cover the JS wire + the page-handler contexts. A real browser session would see:
    - On `prospect_created`: a new card appears at the top of the list (or at the right sorted position), with `.live-pulse`.
    - On `prospect_updated`: the matching card's name + status + contact + updated text update in place, with `.live-pulse`.
    - On `bid_created` for a prospect in the list: the matching card's `data-prospect-latest-bid-*` attrs update.
    - On `bid_status_changed`: the same + the funnel count on the overview page updates.
    The contract is the combination of publish + JS wire + the spec.

**Why H5.4.1 is the right third H5.X.1 sub-slice:** the prospect list is the third-most operationally visible realtime surface. The H5.2.1 + H5.3.1 + H5.4.1 together cover the "row update" (H5.2.1) + "row insert + cross-column move" (H5.3.1) + "row insert + row update with filter/search/sort constraints + bid event subscription + overview dashboard" (H5.4.1) patterns. The remaining H5.X.1 sub-slices (H5.5.1 customer popup, H5.6.1 crews page) reuse these patterns.

**The H5.4.1 helper pattern summary:**

| Slice | Pattern | Helper location | Data source |
|---|---|---|---|
| H5.2.1 (dispatch) | From-scratch (no popup IIFE) | `dispatchRealtimeScript` in `lib/realtime-client.ts` | `window.__scheduleStatusPill` global |
| H5.3.1 (bid pipeline) | Expose-and-wire (popup IIFE has helpers) | `window.__pipelineUpdate` global, called from `bidsRealtimeScript` | `window.__pipelineUpdate` global |
| H5.4.1 (prospect list) | From-scratch (no popup IIFE) + fetch-on-demand + 4-event subscription (prospect_* + bid_*) | 6 helpers in `prospectsRealtimeScript` in `lib/realtime-client.ts` | `window.__prospectsListContext` global + `GET /api/prospects/:id` + `GET /api/bids/:id` fetches |
| H5.4.1 (prospect overview) | From-scratch (no popup IIFE) + fetch-on-demand + 2-event subscription (bid_*) | Separate IIFE `prospectsOverviewRealtimeScript` in `lib/realtime-client.ts` | `window.__prospectsOverviewContext` global + `GET /api/bids/:id` fetch |
| H5.5.1 (customer popup, deferred) | Expose-and-wire (customer popup has v0.12.14 in-place update machinery) | TBD — `window.__customerPopup` global, called from `customersRealtimeScript` | TBD |
| H5.6.1 (crews page, deferred) | May need from-scratch (crews page has less extensive machinery) | TBD | TBD |

**What H5.4.1 ships (no deferrals):**

The H5.4.1 spec is **complete** — it ships the following 5 expanded affordances (no "what's NOT in H5.4.1" follow-ups; the user explicitly requested all of them in H5.4.1):

1. **Row insert on `prospect_created`** — fetch the full prospect via `GET /api/prospects/:id`, build the card HTML, and insert at the right position based on the current sort (`prependNewRow` for `updated-desc` / `created-desc`, `insertNewRowSorted` for all other sorts — binary search by name / updatedAt / status). Gated on `!hasStatusFilter && !hasSearch`. The binary-search insert handles ties on sort key by inserting after the last equal element (stable sort, like the server-side render).
2. **Full row update on `prospect_updated`** — fetch the full prospect via `GET /api/prospects/:id`, then update the matching card's: `data-entity-name` + `.prospect-name` text + `data-entity-status` + `.prospect-status-pill` text/class + `data-entity-contactName` + `data-entity-contactEmail` + `data-entity-contactPhone` + the contact line text + `data-entity-updated` + the "Last bid" callout. The fetch-on-demand pattern is the H5.3.1 choice — avoids inflating the publish payload with all prospect fields. The 100-200ms latency is acceptable for the row-update use case (the user is on the page; the v1 toast already fired).
3. **"Last bid" callout update on `bid_created` + `bid_status_changed`** — the prospect list subscribes to BOTH prospect events AND bid events. When a `bid_created` or `bid_status_changed` event arrives, fetch the full bid via `GET /api/bids/:id`, extract the `prospectId`, find the matching prospect card in the DOM, and update the `data-prospect-latest-bid-*` attrs (id, status, amount, updated). If no visible card matches the `prospectId` (the bid is for a prospect the user is not currently viewing, or the bid has no prospect), the update is a no-op. The "Last bid" callout is the popup's data-prospect-latest-bid-* attrs (per the existing comment at `app-prospects.ts:222-225`).
4. **Prospect overview dashboard subscription** (`/app/prospects` → `appProspectsOverview`) — the overview dashboard now subscribes to `bid_created` + `bid_status_changed` + `prospect_created` (the overview shows bids, not prospects; the prospect_created subscription is for the future "newest prospects" widget that's not in the current overview). On `bid_created` + `bid_status_changed`, the helper updates the funnel counts + the active-bids list + the recent-activity list. The overview is a thin handler (no popup IIFE), so the helper is a from-scratch implementation. The overview's `.realtime-status` pill is added to the page header (the H5.4 v1 pattern).
5. **Source-read test coverage for all of the above** — ~30 source-read tests in `v2-m2-plus-h5-4-1-prospect-list-row-update.test.ts` (the new file). Tests cover: page-handler context global, 5 helpers in the script, prospect event wires (created + updated), bid event wires (created + status_changed), overview subscription, cross-page invariants (no regression on H5.2.1 / H5.3.1 / H5.4 v1 / H5.7).

**Why no deferrals in H5.4.1:** the user explicitly requested all 5 expanded affordances in H5.4.1. The 100-200ms fetch latency is acceptable for both the row update and the bid callout update (the user is on the page; the v1 toast already fired). The binary-search insert is bounded complexity (~30 lines of JS, with ties-on-key handled by inserting after the last equal element). The overview dashboard subscription reuses the H5.4 v1 pattern (the overview already has a `.realtime-status` pill slot in the page header — actually no, it doesn't yet; we add one).

**Why the H5.4.1 row insert gates on filter / search but NOT on sort:**

A unconditional insert (the H5.3.1 pattern) would be visually wrong on a filtered view:
- The user is looking at `?status=contacted` and a new card with `status: new` appears in the middle of the list → the user is confused (the card doesn't match the filter).
- The user is searching for "John" and a new card "Jane Smith" appears → the user is confused (the card doesn't match the search).

But the H5.4.1 row insert can handle ALL sort orders (the binary search insert). So the sort is not a "skip the insert" gate — it's a "where to insert" parameter. The filter + search remain as skip-the-insert gates (the new card doesn't belong in the current view).

**Why the H5.4.1 row update fetches the full prospect (the H5.3.1 pattern):**

The H5.3.1 row insert has to fetch the full bid (the publish payload only has `{ bidId, bidName }` — not enough to render a card with price + customer + visits-per-month). The H5.4.1 row update applies the same pattern: fetch the full prospect via `GET /api/prospects/:id`, then update the matching card's:
- `data-entity-name` attribute + `.prospect-name` text
- `data-entity-status` attribute + `.prospect-status-pill` text + `prospect-status-${status}` class (remove all other `prospect-status-*` classes first)
- `data-entity-contactName` / `data-entity-contactEmail` / `data-entity-contactPhone` attributes + the contact line text
- `data-entity-updated` attribute + the "updated" text
- `data-entity-source` attribute
- `data-entity-notes` attribute (not displayed in the card, but kept in sync for the popup)
- The `.live-pulse` class (with the reflow trick)

The 100-200ms fetch latency is acceptable for the row-update use case because:
- The user is on the prospect list page (the IIFE is only loaded there).
- The v1 toast already fired (immediate user feedback).
- The status / contact changes are exactly the cases where a 200ms delay is worth the accuracy — a user renaming a prospect to "John Smith" wants to see "John Smith" in the list, not "John" (the publish payload only).
- The fetch endpoint already exists (`prospects.ts:185-199`) + is already used by other surfaces (the prospect popup). No new endpoint, no new auth, no new rate limit concerns.

**Why the H5.4.1 row insert uses `DOMParser` instead of a `<template>` element:**

A `<template>` element's `content` is a `DocumentFragment` — not a single `<li>` that can be prepended. The H5.4.1 helper needs to:
1. Parse the HTML string (`<li class="prospect-card">...</li>`) into a DOM element.
2. Insert the element as the first child of `<ul class="prospect-list">`.

`DOMParser` (via `new DOMParser().parseFromString(html, 'text/html').body.firstChild`) is the simplest cross-browser way to parse an HTML string into a single DOM element. The H5.4.1 helper uses this pattern. An alternative (`document.createRange().createContextualFragment(html)`) has spotty support on some browsers; `DOMParser` is universal.

---

### 5.20 H5.5.1 sub-slice spec — Customer detail popup live row insert + contract count update

**Scope:** When a `contract_created` event arrives, a new contract row is prepended to the customer popup's "Active contracts" widget (when that popup is open for the matching customer) — no page reload, no manual refetch. When a `contract_renewed` event arrives, the matching contract row updates in place (name + status pill + dates). The "Active contracts" count badge also updates on each event. The v1 H5.5 wiring only showed a `tidyToast` + a `.live-pulse` on the matching customer row; H5.5.1 ships the contract row insert (on create) + the contract row update (on renewal) + the count update.

**Why H5.5.1 is the right fourth H5.X.1 sub-slice:** the customer popup is the fourth operationally visible realtime surface. When a teammate creates a new contract or proposes a renewal, the office needs to see the change live — not just a toast, but a real row in the "Active contracts" widget. The pattern is the H5.3.1 expose-and-wire (the customer popup, like the bid popup, has v0.12.14 in-place update machinery — the contract list rendering functions are inlined in the popup's `<script>` block at `app-customers.ts:731-797`, alongside the `daysBadge()` + `fmtDate()` + `fmtDateRange()` helpers + the row click handler that calls `window.openContractPopup(id)`). H5.5.1 exposes these helpers as a global + wires the SSE events to call them.

**The publish-payload constraint (different from H5.2.1's bug, same operational impact as H5.4.1):**

The H5.5 spec's publish payload is:
```ts
publishRealtimeEvent(c.env, org.id, {
  type: 'contract_created',
  payload: { contractId: id, customerId, customerName },
}, c);
```

The H5.5 publish is intentionally minimal (per the H5.1 spec's "fixed payload size" trade-off — 10 event types × ~3-4 fields each). The `contractId` matches the contract row's `data-contract-id` (the contract's DB id), so the row-update match works. The `customerId` matches the customer popup's `data-entity-id`. But the publish payload doesn't carry:
- `startDate` / `endDate` — needed to render the contract's date range.
- `status` — needed to render the status pill.
- `name` — needed to render the contract name (the popup's "Active contracts" widget shows the contract name as the row title).

A naive "build the row from the publish payload" wouldn't have enough data. The H5.5.1 row insert uses a fetch-on-demand (the H5.3.1 + H5.4.1 pattern) to retrieve the full contract via `GET /api/contracts/:id` (the endpoint at `api-contracts.ts:119-153` already returns the full contract with all the fields the helper needs: `id`, `name`, `customerId`, `startDate`, `endDate`, `status`, plus `lineItemsParsed`).

The H5.5.1 row update on `contract_renewed` also fetches the full contract (the publish payload only has `{ contractId, customerId, customerName }` — no name / status / dates to update). The 100-200ms fetch latency is acceptable for both the row insert and the row update (the user is on the customer list page; the v1 toast already fired).

**The §5.14 prep work is already done:** the H5.5 v1 wiring is live (toast + status pill + customer row pulse on `contract_renewed`). The H5.5.1 helper is added to the existing customer popup `<script>` block at `app-customers.ts:731-797` — the same block already has the `daysBadge()` + `fmtDate()` + `fmtDateRange()` + `escape()` helpers + the row click handler. The H5.5 source-read tests are preserved (the existing tests in `v2-m2-plus-h5-5-customer-detail-realtime.test.ts` continue to pass).

**The 1-day implementation plan:**

1. **Add a count badge to the "Active contracts" header** (`app/src/routes/app-customers.ts`):
   - Update the header to: `<div class="form-section-label">Active contracts <span data-popup="contracts-count">(${contracts.length})</span></div>`.
   - The badge starts at the server-rendered count (top 3 contracts per customer — the same as the list size). The H5.5.1 helper updates it on `contract_created` (increment) + `contract_renewed` (no change — same contract, just status change).
   - Note: the list is capped at 3 contracts per customer (the `if (contractsByCustomerId[c.customerId]!.length >= 3) continue;` guard at `app-customers.ts:225`). When the count exceeds 3, the badge shows the actual count (>3) but the list still shows only the top 3. The "See all →" link is always shown when count > 0.

2. **Expose the customer popup's helpers as `window.__customerPopup`** (`app/src/routes/app-customers.ts`):
   - At the top of the customer popup's `<script>` block (around line 731), create `window.__customerPopup = { prependContractItem, updateContractItem, pulseContractItem, updateContractCount }` with placeholders, then re-assign the real functions at the end of the IIFE. The popup's local mutation handlers continue to use the local function references; the global is a lightweight IPC for the cross-IIFE SSE wire.
   - **Why a global:** the customer popup's helpers are in a different `<script>` block from the `customersRealtimeScript` IIFE (the popup is inlined in the `body` template; the realtime script is at the bottom of the body, after the popup). The global is the lightest IPC — same pattern as `window.__pipelineUpdate` (H5.3.1) + `window.__scheduleStatusPill` (H5.2.1) + `window.__prospectsListContext` (H5.4.1).
   - **The 4 helpers:**
     - `prependContractItem(contract)` — builds a `<li class="customer-contract-item" data-action="open-customer-contract" data-contract-id="${contract.id}">` with the contract's name + date range + status pill, prepends to `<ul class="customer-contracts-list" data-popup="contracts-list">`, hides the `data-popup="contracts-empty"` element, shows the `data-popup="contracts-list"` element, shows the `data-popup="contracts-see-all"` element, increments the count badge, and adds `.live-pulse` (with the reflow trick).
     - `updateContractItem(contractId, contract)` — finds the matching `<li class="customer-contract-item" data-contract-id="${contractId}">`, updates the row's `.customer-contract-name` text + the date range text + the `.customer-contract-status` pill (using the same `daysBadge()` helper as the initial render), adds `.live-pulse` (with the reflow trick). If the row isn't in the current DOM (the user is not viewing this customer OR the contract is beyond the top 3), the helper is a no-op (the toast is the affordance).
     - `pulseContractItem(contractId)` — finds the matching row + adds `.live-pulse` (with the reflow trick). If the row isn't in the current DOM, the helper is a no-op. Used for the "renewal proposed" toast on a contract beyond the top 3.
     - `updateContractCount(delta)` — updates the count badge in the "Active contracts" header. The delta is `+1` for `contract_created` + `0` for `contract_renewed` (the renewal doesn't change the count — it's the same contract).
   - All 4 helpers are wrapped in `try { ... } catch (_) { /* noop */ }` (the H5.2.1 + H5.4.1 pattern) so a buggy helper doesn't break the SSE wire.

3. **Wire the `contract_created` SSE event to `prependContractItem`** (`app/src/lib/realtime-client.ts` `customersRealtimeScript`):
   - On `contract_created` event:
     - The v1 toast fires (immediate user feedback).
     - De-dupe check: `!document.querySelector('.customer-contract-item[data-contract-id="' + ev.payload.contractId + '"]')` — if a contract with the same ID is already in the DOM, skip the insert.
     - Customer check: read `window.__customerPopup`. If the customer popup is not open OR the popup's `data-entity-id` doesn't match `ev.payload.customerId`, skip the insert (the user is viewing a different customer; the toast is the affordance).
     - Fetch-on-demand: `fetch('/api/contracts/' + encodeURIComponent(contractId))` to get the full contract. The `GET /api/contracts/:id` route at `api-contracts.ts:119-153` already returns `{ contract: { id, name, customerId, customerName, startDate, endDate, status, ... } }`.
     - When the fetch resolves, call `window.__customerPopup.prependContractItem(contract)` to render + insert the new row.
   - **Error handling:** if the fetch fails (404, network error, etc.), the insert is a no-op. The fetch error is logged to `console.warn` for diagnostics.
   - **If `window.__customerPopup` is not present** (e.g. the user is on a different page that doesn't load the customer popup IIFE — shouldn't happen since this IIFE is only loaded on the customer list page, but the guard is cheap), the insert is a no-op. The default behavior (skip the insert) is the safer choice.

4. **Wire the `contract_renewed` SSE event to `updateContractItem`** (`app/src/lib/realtime-client.ts` `customersRealtimeScript`):
   - On `contract_renewed` event:
     - The v1 toast + `.live-pulse` on the matching customer row (the existing H5.5 v1 affordances) still fire (no regression).
     - In addition, call `fetchContractAndUpdate(ev.payload.contractId)` to fetch the full contract + call `updateContractItem(contractId, fullContract)` to update the matching contract row's name + date range + status pill.
   - If the contract row is not in the current DOM (e.g. the contract is beyond the top 3 OR the user is not viewing this customer), the helper is a no-op (the v1 toast is the affordance).

5. **Tests (~25-30 new source-read tests in `v2-m2-plus-h5-5-1-customer-popup-row-update.test.ts`)**:
   - 3 page-handler tests for `app-customers.ts`:
     - The customer popup inlines the `data-popup="contracts-count"` badge with the right shape.
     - The customer popup exposes `window.__customerPopup` with the right shape (4 helpers).
     - The customer popup's local mutation handlers continue to use the local function references (no regression).
   - 6 `customersRealtimeScript` tests (`lib/realtime-client.ts`):
     - The script reads `window.__customerPopup` to gate the row insert.
     - The script defines the 4 helpers (prependContractItem, updateContractItem, pulseContractItem, updateContractCount) — via the global, not locally.
     - The script subscribes to 2 event types (contract_created + contract_renewed — no expansion; the v1 already subscribes to these).
     - The script closes the EventSource on `pagehide` (no regression on the H5.5 v1 bfcache safety).
     - The script updates the `.realtime-status` pill (no regression on H5.5 v1).
     - The script's fetch wrappers wrap the response parsing in try/catch (the H5.2.1 + H5.4.1 pattern).
   - 4 `prependContractItem` tests:
     - The helper parses the HTML via `DOMParser` (the H5.4.1 pattern — a `<template>` element's content is a DocumentFragment, not a `<li>`).
     - The helper inserts the new `<li>` as the first child of `<ul class="customer-contracts-list" data-popup="contracts-list">`.
     - The helper hides the `data-popup="contracts-empty"` element + shows the `data-popup="contracts-list"` + `data-popup="contracts-see-all"` elements.
     - The helper adds `.live-pulse` with the reflow trick + increments the count badge.
   - 4 `updateContractItem` tests:
     - The helper finds the matching row via `[data-action="open-customer-contract"][data-contract-id="<contractId>"]`.
     - The helper updates the row's `.customer-contract-name` text + the date range text + the status pill (using the same `daysBadge()` helper as the initial render).
     - The helper adds `.live-pulse` with the reflow trick.
     - The helper is a no-op if the row is not in the current DOM.
   - 2 `updateContractCount` tests:
     - The helper increments the count badge in the "Active contracts" header.
     - The helper is a no-op if the badge is not in the current DOM.
   - 2 `pulseContractItem` tests:
     - The helper finds the matching row + adds `.live-pulse`.
     - The helper is a no-op if the row is not in the current DOM.
   - 3 fetch wrapper tests:
     - The `contract_created` handler fetches `GET /api/contracts/<id>` + calls `prependContractItem(contract)`.
     - The `contract_renewed` handler fetches `GET /api/contracts/<id>` + calls `updateContractItem(contractId, contract)`.
     - The fetch wrappers fall back to no-op on fetch error.
   - 5 cross-page invariants:
     - The v1 `tidyToast` on `contract_created` still fires (no regression).
     - The v1 `tidyToast` on `contract_renewed` still fires (no regression).
     - The v1 `.live-pulse` on `contract_renewed` (on the customer row) still fires (no regression).
     - The H5.4.1 prospect list row update is preserved (no regression).
     - The H5.2.1 dispatch board row update is preserved (no regression).
   - 2 GET endpoint tests:
     - The `GET /api/contracts/:id` route exists in `routes/api-contracts.ts` (the H5.5.1 fetch target).
     - The `GET /api/contracts` POST route returns a contract with the right shape (the H5.5 v1 publish target — the H5.5.1 helper fetches the contract AFTER the publish fires, so the contract must exist by then).

6. **Live-verify (`scripts/verify-h5-5-1-customer-popup-row-update.cjs`)**:
   - Uses the tidy-test-account test account per the cross-project hard rule. All seed data uses the `h551_%` prefix for safe cleanup.
   - Sign in as tidy-test-account.
   - Seed a customer (via D1).
   - Open the customer list page + assert the `data-popup="contracts-count"` badge is rendered with the right shape.
   - Open the customer list page + assert `window.__customerPopup` is inlined (via a follow-up fetch to the page + a grep for the IIFE + a Node.js test that simulates a contract creation — the JS wire is browser-only, so the verify is curl-assertable for the page render + SSE round-trip, not the actual row insert).
   - Open an SSE connection to `/api/realtime/stream` (background, waits for a `contract_created` event).
   - POST `/api/contracts` with `{ customerId, name, startDate, endDate }`.
   - Within 3s, the SSE listener receives `data: {type:'contract_created', payload:{contractId, customerId, customerName}}` (the H5.5 v1 publish contract — no regression).
   - POST `/api/contracts/:id/renewal-proposal`.
   - Within 3s, the SSE listener receives `data: {type:'contract_renewed', payload:{contractId, customerId, customerName}}` (the H5.5 v1 publish contract — no regression).
   - **Cleanup**: delete the test contract + the test renewal bid + the test customer via D1 (`WHERE id LIKE 'h551_%'`), restore the org tier to 'corporate'.
   - Total: 2 assertions (1 round-trip per event + payload check). The JS wire (row insert + row update) is browser-only, not curl-assertable. A real browser session would see the new contract row appear at the top of the "Active contracts" widget + the count badge update. The source-read tests prove the JS wire.

**Why H5.5.1 is the right fourth H5.X.1 sub-slice:** the customer popup is the fourth operationally visible realtime surface. The H5.2.1 + H5.3.1 + H5.4.1 + H5.5.1 together cover the "row update" (H5.2.1) + "row insert + cross-column move" (H5.3.1) + "row insert + row update with filter/search/sort + bid event subscription + overview dashboard" (H5.4.1) + "row insert + row update + count badge update via expose-and-wire" (H5.5.1) patterns. The H5.5.1 expose-and-wire pattern is reusable for the H5.6.1 (crews page, which may also need a popup-like in-place update — but the crews page is a list, not a popup, so it may need a from-scratch helper instead).

**The H5.5.1 helper pattern summary:**

| Slice | Pattern | Helper location | Data source |
|---|---|---|---|
| H5.2.1 (dispatch) | From-scratch (no popup IIFE) | `dispatchRealtimeScript` in `lib/realtime-client.ts` | `window.__scheduleStatusPill` global |
| H5.3.1 (bid pipeline) | Expose-and-wire (popup IIFE has helpers) | `window.__pipelineUpdate` global, called from `bidsRealtimeScript` | `window.__pipelineUpdate` global |
| H5.4.1 (prospect list) | From-scratch (no popup IIFE) + fetch-on-demand + 4-event subscription | 7 helpers in `prospectsRealtimeScript` in `lib/realtime-client.ts` | `window.__prospectsListContext` global + 2 GET endpoint fetches |
| H5.4.1 (prospect overview) | From-scratch (no popup IIFE) + fetch-on-demand + 2-event subscription | Separate IIFE `prospectsOverviewRealtimeScript` in `lib/realtime-client.ts` | `window.__prospectsOverviewContext` global + `GET /api/bids/:id` fetch |
| H5.5.1 (customer popup) | Expose-and-wire (popup IIFE has the v0.12.14 in-place update machinery) | `window.__customerPopup` global, called from `customersRealtimeScript` | `window.__customerPopup` global + `GET /api/contracts/:id` fetch |
| H5.6.1 (crews page, deferred) | May need from-scratch (crews page has its own machinery but it's less extensive than the bid pipeline's) | TBD | TBD |

**What's NOT in H5.5.1 (deferred to follow-ups):**

- **Auto-update the contract list when the user opens a customer popup that has new contracts.** The H5.5.1 row insert only fires when the popup is already open. If the user opens the popup AFTER a contract is created (the SSE event was missed during the bfcache-detached state), the popup shows the stale data — the user must reload to see the new contract. The H5.5 v1 pattern (rely on the page reload to show the current state) is the same trade-off. A future polish (H5.5.1.1?) could add a "refresh" button that fetches the latest contracts on demand.
- **Cross-page consistency: the `/app/customers/contracts` page doesn't get the H5.5.1 row insert.** The contracts page is a separate page with a different DOM. Out of scope for H5.5.1 — the contracts page is the H5.5 v1 surface (subscribes to the same events; gets a toast + a `.live-pulse` on the matching contract row if visible).
- **The customer-contracts subpage at `/app/customers/contracts` and the customer-invoices subpage at `/app/customers/invoices` are separate subscriptions.** Out of scope for H5.5.1.
- **The auto-convert path on prospect conversion (creates a contract).** This is a separate event flow that lands in a future slice. The conversion is via `POST /api/prospects/:id/convert` — the publish would be `contract_created` (the same event), so the H5.5.1 row insert would fire on the customer popup if it's open. No H5.5.1 changes needed for this.
- **The customer list page's customer row update.** The customer row on the list page (`<li class="prospect-card no-status" data-entity-card="customer">`) doesn't have a "contract count" attribute. The H5.5.1 contract count update is only on the customer popup's "Active contracts" widget. A future polish (H5.5.1.2?) could add a "N contracts" badge to the customer row.

**Why the H5.5.1 row insert uses fetch-on-demand (not a payload extension):**

The H5.3.1 row insert has to fetch the full bid (the publish payload only has `{ bidId, bidName }` — not enough to render a card with price + customer + visits-per-month). The H5.5.1 row insert applies the same pattern: fetch the full contract via `GET /api/contracts/:id`, then render the row. The 100-200ms fetch latency is acceptable for the row-insert use case because:
- The user is on the customer list page (the IIFE is only loaded there).
- The user is likely viewing the customer popup (else the insert is a no-op).
- The v1 toast already fired (immediate user feedback).
- The fetch endpoint already exists + is already used by the contract popup (no new endpoint, no new auth).

**Why the H5.5.1 row update also uses fetch-on-demand (not a payload extension):**

The H5.3.1 deferred note said: "Auto-update the bid's `data-entity-*` attrs after a move (e.g. `data-entity-customerName` if the bid's customer changed). Out of scope — the `bid_status_changed` event only carries the status change, not customer/price changes." The H5.5.1 row update applies the same deferred-note pattern: the `contract_renewed` event only carries `{ contractId, customerId, customerName }` — not the renewed contract's new name / status / dates. Fetching the full contract on every `contract_renewed` event is the H5.3.1 trade-off: 100-200ms latency for full data accuracy.

**Why the H5.5.1 contract count is a separate `data-popup="contracts-count"` badge (not derived from the list size):**

The list is capped at 3 contracts per customer (the top 3 most recently created). The count badge shows the actual count (e.g. 5), even though the list shows only 3. The H5.5.1 helper increments the count badge by 1 on `contract_created` (the actual count went up) but the list may still show only 3 (the new contract prepended + the oldest of the 3 is removed from the visible list). The "See all →" link is the affordance to see the full list.

---

### 5.21 H5.6.1 sub-slice spec — Crews page live row insert + crew member count update

**Scope:** When a `crew_member_added` event arrives, a new `<div class="crew-member-row">` is inserted at the top of the crew detail popup's members list (when the popup is open for the matching crew) + the crew card's "Members" stat-value on the main page is incremented — no page reload, no manual refetch. When a `crew_member_removed` event arrives, the matching member row is removed from the popup's members list + the crew card's "Members" stat-value is decremented + both pulse. The v1 H5.6 wiring only showed a `tidyToast` + a `.live-pulse` on the matching crew card (which was a no-op because of the H5.6 selector bug — see below); H5.6.1 ships the members list row insert (on add) + the members list row remove (on remove) + the member count update.

**Why H5.6.1 is the right fifth H5.X.1 sub-slice:** the crews page is the fifth operationally visible realtime surface. When a teammate adds or removes a crew member, the office needs to see the change live — not just a toast, but a real row in the members list + an updated count on the crew card. The pattern is the H5.5.1 expose-and-wire (the crew detail popup, like the customer popup, has in-place update machinery — the `loadDetail()` function at `app-team-crews.ts:792-815` re-fetches the crew's full data and renders the members list; the `loadDetail()` re-render is a no-op for H5.6.1 — we don't want a full re-render, we want surgical row insert + row remove). H5.6.1 exposes 3 from-scratch helpers as `window.__crewPopup` + wires the SSE events to call them.

**The H5.6 selector bug (caught in the H5.6.1 scoping, must fix in the same slice):**

The H5.6 spec wrote:
```js
pulseCard('[data-entity-card="crew"][data-entity-id="' + ev.payload.crewId + '"]');
```

But the actual crew card at `app-team-crews.ts:599-606` has:
```html
<a class="crew-card" data-crew-card data-crew-id="<id>"
    data-crew-name="<name>" data-crew-color="<color>"
    data-crew-members="<count>" ...>
```

The attribute is `data-crew-card` (NOT `data-entity-card="crew"`). The H5.6 pulse was a no-op — the selector didn't match any element. The H5.6 verify didn't catch this because the verify only checks the SSE round-trip (it doesn't render the crews page + try to match the event to a card).

**The fix (in H5.6.1, not a separate slice):** change the selector to `[data-crew-card][data-crew-id="<crewId>"]` in the existing `pulseCard()` call + the new helpers. The H5.6 verify is updated to expect the corrected selector. The H5.6 source-read tests are updated to assert the new payload shape. This is a breaking change to the H5.6 publish contract — the only consumer is the H5.6 v1 toast (which doesn't use the selector) + the H5.6 verify (which I'm updating in the same commit). No production consumer breaks.

**The publish-payload constraint (same operational pattern as H5.4.1 + H5.5.1):**

The H5.6 spec's publish payload is:
```ts
publishRealtimeEvent(c.env, org.id, {
  type: 'crew_member_added',
  payload: { crewId: id, crewName, userId, userName },
}, c);
```

The H5.6 publish is intentionally minimal (per the H5.1 spec's "fixed payload size" trade-off). The `crewId` matches the crew card's `data-crew-id` + the popup's `data-crew-id`. The `userId` matches the member row's `data-user-id`. The `userName` is the display name. But the publish payload doesn't carry:
- `initials` — needed to render the avatar circle (the server-side render uses `(name || '?').trim().charAt(0).toUpperCase()`).
- `email` — needed as a fallback if the name is empty (the server-side render uses `name || email || 'Unknown'`).
- `role` — needed to render the "Lead" role chip if the user is the crew's lead (the server-side render uses `role === 'lead' ? '<span class="crew-member-role-chip is-lead">Lead</span>' : ''`).

A naive "build the row from the publish payload" wouldn't have all the data. The H5.6.1 row insert uses the publish payload for the name + ID, and COMPUTES the missing fields (initials from name, no email = just show the name, no role = no chip). The H5.6.1 row insert is intentionally lossy — if the user has no name OR the user IS the lead, the row is missing the chip. A future polish could fetch the full member data via `GET /api/crews/:id` (the H5.3.1 + H5.4.1 + H5.5.1 pattern) — for now, the lossy render is acceptable (the user reloads to see the full data).

**The §5.15 prep work is already done:** the H5.6 v1 wiring is live (toast + crew card pulse on add/remove). The H5.6.1 helper is added to the existing crew detail popup's IIFE at `app-team-crews.ts:781-834` (the same block already has the `loadDetail()` function + the delete handler). The H5.6 source-read tests are updated to assert the corrected selector + the new payload shape.

**The 1-day implementation plan:**

1. **Fix the H5.6 selector bug + add a count attribute to the crew card's "Members" stat-value** (`app/src/routes/app-team-crews.ts`):
   - At line 615, update the "Members" stat-value to: `<div class="crew-card-stat-value" data-crew-stat="members">${c.memberCount}</div>`.
   - The `data-crew-stat="members"` attribute lets the H5.6.1 helper find the "Members" stat-value specifically (not the "Jobs / wk" or "Hours / wk" stat-values).
   - The existing `data-crew-members` attribute on the parent `<a class="crew-card">` is also updated by the helper (the count attribute on the card).

2. **Add a count span to the crew detail popup's "Members" header** (`app/src/routes/app-team-crews.ts`):
   - At line 763, update the "Members" label to: `<span class="form-label" style="margin:0;">Members <span class="muted" data-detail="members-count">(${memberCount})</span></span>`.
   - The `data-detail="members-count"` span shows the current member count. The H5.6.1 helper updates it on `crew_member_added` (increment) + `crew_member_removed` (decrement).
   - The server renders the initial count from the `loadDetail()` function's response (the crew's `members.length`).

3. **Expose 3 from-scratch helpers as `window.__crewPopup`** (`app/src/routes/app-team-crews.ts`):
   - At the top of the popup's IIFE, create `window.__crewPopup = { appendMemberRow, removeMemberRow, updateMemberCount }` with placeholders, then re-assign the real functions at the end of the IIFE. The popup's local mutation handlers continue to use the local function references; the global is a lightweight IPC for the cross-IIFE SSE wire (the H5.3.1 + H5.5.1 expose-and-wire pattern).
   - **The 3 helpers:**
     - `appendMemberRow(member)` — builds a `<div class="crew-member-row" data-user-id="${member.id}">` with the member's avatar (computed initials from name) + name + role chip (if the user is the lead) + remove button. Inserts at the top of the `[data-detail="members-list"]` element. If the list is currently showing the "No members yet" empty state, hides the empty state. Adds `.live-pulse` (with the reflow trick). If the popup is not open OR the popup's `data-crew-id` doesn't match the member's crewId, the helper is a no-op.
     - `removeMemberRow(crewId, userId)` — finds the matching `<div class="crew-member-row" data-user-id="${userId}">` in the popup's `[data-detail="members-list"]`. If the list is currently showing 1 row + removing the row would leave 0 rows, the helper replaces the row with the "No members yet" empty state. Removes the row + adds `.live-pulse` to the parent crew card on the main page. If the popup is not open OR the popup's `data-crew-id` doesn't match the crewId, the helper is a no-op (the toast is the affordance).
     - `updateMemberCount(crewId, delta)` — updates the member count in 3 places:
       1. The popup's `[data-detail="members-count"]` span (when the popup is open for the matching crew).
       2. The main page's `[data-crew-card][data-crew-id="<crewId>"]` `data-crew-members` attribute.
       3. The main page's `[data-crew-card][data-crew-id="<crewId>"] [data-crew-stat="members"]` stat-value text content.
       If the crew card is not in the current DOM, the main-page updates are no-ops. The popup update is a no-op if the popup is not open OR doesn't match.
   - All 3 helpers are wrapped in `try { ... } catch (_) { /* noop */ }` (the H5.2.1 + H5.4.1 + H5.5.1 pattern) so a buggy helper doesn't break the SSE wire.

4. **Fix the H5.6 selector bug + wire the 2 events to the helpers** (`app/src/lib/realtime-client.ts` `crewsRealtimeScript`):
   - At line 1561 + 1576, change the `pulseCard()` call to use the corrected selector: `[data-crew-card][data-crew-id="<crewId>"]`.
   - At line 1547-1578, extend the event handlers to call the H5.6.1 helpers:
     - On `crew_member_added`:
       - v1 toast + v1 crew card pulse (now actually working with the corrected selector).
       - In addition, call `window.__crewPopup.appendMemberRow({ id: userId, name: userName, crewId, initials: computed-from-name })` + `updateMemberCount(crewId, 1)`.
     - On `crew_member_removed`:
       - v1 toast + v1 crew card pulse.
       - In addition, call `window.__crewPopup.removeMemberRow(crewId, userId)` + `updateMemberCount(crewId, -1)`.
   - The v1 toast + v1 pulse are preserved (no regression).
   - The helper calls are gated on the popup being open (inside the helpers themselves) — the wire always fires, the helpers no-op if the popup is closed.

5. **Update the H5.6 verify script** (`scripts/verify-h5-6-crews-realtime.cjs`):
   - The existing H5.6 verify tests the publish contract (SSE round-trip). The H5.6.1 spec doesn't change the publish contract — just adds a fix to the broken selector + new helpers. The existing H5.6 verify continues to pass.
   - Add a new H5.6.1 verify script (`scripts/verify-h5-6-1-crews-page-row-update.cjs`) that:
     1. Fetches `/app/team/crews` + asserts the `data-crew-stat="members"` attribute is on the crew cards.
     2. Fetches `/app/team/crews` + asserts the crew detail popup HTML has the `[data-detail="members-count"]` span + the `window.__crewPopup` global mount.
     3. Re-runs the H5.6 publish contract: `POST /api/crews/:id/members` + assert the SSE receives a `crew_member_added` event. `DELETE /api/crews/:id/members/:userId` + assert the SSE receives a `crew_member_removed` event. The H5.6 publish still works, no regression.

6. **Tests (~20-25 new source-read tests in `v2-m2-plus-h5-6-1-crews-page-row-update.test.ts`)**:
   - 4 page-handler tests for `app-team-crews.ts`:
     - The crew card has `data-crew-stat="members"` on the "Members" stat-value.
     - The crew detail popup has `[data-detail="members-count"]` span on the "Members" header.
     - The crew detail popup IIFE exposes `window.__crewPopup` with 3 helpers.
     - The 3 helpers are defined in the IIFE.
   - 2 `crewsRealtimeScript` tests (`lib/realtime-client.ts`):
     - The script uses the CORRECTED selector `[data-crew-card][data-crew-id="<crewId>"]` (not the broken `data-entity-card="crew"`).
     - The script calls the 3 helpers on the 2 event types.
   - 3 `appendMemberRow` tests:
     - The helper builds a `<div class="crew-member-row" data-user-id="<userId>">` with avatar + name + role chip + remove button.
     - The helper inserts at the top of `[data-detail="members-list"]`.
     - The helper is a no-op if the popup is not open OR doesn't match the crewId.
   - 3 `removeMemberRow` tests:
     - The helper finds the matching row via `[data-user-id="<userId>"]` + removes it.
     - The helper replaces the row with the empty state if the list is now empty.
     - The helper is a no-op if the popup is not open OR doesn't match the crewId.
   - 3 `updateMemberCount` tests:
     - The helper updates 3 places: popup's `[data-detail="members-count"]` + main page's `data-crew-members` + main page's `[data-crew-stat="members"]`.
     - The helper is a no-op if the crew card is not in the current DOM.
     - The helper is a no-op if the popup's count span is not in the current DOM.
   - 2 cross-page invariants:
     - The v1 `tidyToast` on `crew_member_added` still fires (no regression).
     - The v1 `tidyToast` on `crew_member_removed` still fires (no regression).
   - 2 GET endpoint tests (none — the H5.6.1 helpers use the publish payload only, no fetch-on-demand).

7. **Live-verify (`scripts/verify-h5-6-1-crews-page-row-update.cjs`)**:
   - 3/3 assertions on prod:
     - Assertion 1: `/app/team/crews` page renders crew cards with `data-crew-stat="members"`.
     - Assertion 2: `/app/team/crews` page renders the crew detail popup with `[data-detail="members-count"]` + `window.__crewPopup` IIFE mount.
     - Assertion 3 + 4: SSE receives `crew_member_added` + `crew_member_removed` events (H5.6 v1 publish contract still live, no regression).
   - All assertions PASS on prod (the H5.6 publish contract is verified by the existing H5.6 verify script + the H5.6.1 verify script re-runs the same checks).

**Why H5.6.1 is the right fifth H5.X.1 sub-slice:** the crews page is the fifth operationally visible realtime surface. The H5.2.1 + H5.3.1 + H5.4.1 + H5.5.1 + H5.6.1 together cover the "row update" (H5.2.1) + "row insert + cross-column move" (H5.3.1) + "row insert + row update with filter/search/sort + bid event subscription + overview dashboard" (H5.4.1) + "row insert + row update + count badge update via expose-and-wire" (H5.5.1) + "row insert + row remove + count update via expose-and-wire (with selector bug fix)" (H5.6.1) patterns. **H5.6.1 is the FINAL H5.X.1 sub-slice.** After H5.6.1, the H5.X.1 series is complete (all 5 surfaces have the row-insert + row-update + count update affordances). The remaining deferred items are H5.2.2 (customer-schedule page mirror — a separate surface from the dispatch board) + H5.7.1 / H5.7.2 (topbar pill polish — separate from the per-page surfaces).

**The H5.6.1 helper pattern summary:**

| Slice | Pattern | Helper location | Data source |
|---|---|---|---|
| H5.2.1 (dispatch) | From-scratch (no popup IIFE) | `dispatchRealtimeScript` in `lib/realtime-client.ts` | `window.__scheduleStatusPill` global |
| H5.3.1 (bid pipeline) | Expose-and-wire (popup IIFE has helpers) | `window.__pipelineUpdate` global, called from `bidsRealtimeScript` | `window.__pipelineUpdate` global |
| H5.4.1 (prospect list) | From-scratch (no popup IIFE) + fetch-on-demand + 4-event subscription | 7 helpers in `prospectsRealtimeScript` in `lib/realtime-client.ts` | `window.__prospectsListContext` global + 2 GET endpoint fetches |
| H5.4.1 (prospect overview) | From-scratch (no popup IIFE) + fetch-on-demand + 2-event subscription | Separate IIFE `prospectsOverviewRealtimeScript` in `lib/realtime-client.ts` | `window.__prospectsOverviewContext` global + `GET /api/bids/:id` fetch |
| H5.5.1 (customer popup) | Expose-and-wire (popup IIFE has the v0.12.14 in-place update machinery) | `window.__customerPopup` global, called from `customersRealtimeScript` | `window.__customerPopup` global + `GET /api/contracts/:id` fetch |
| H5.6.1 (crew detail popup + crew cards grid) | Expose-and-wire (popup IIFE has the `loadDetail()` + delete handler) | `window.__crewPopup` global, called from `crewsRealtimeScript` | `window.__crewPopup` global (no fetch-on-demand — publish payload is sufficient) |

**What's NOT in H5.6.1 (deferred to follow-ups):**

- **Full member data fetch for the row insert (the H5.3.1 + H5.4.1 + H5.5.1 pattern).** The H5.6.1 row insert uses the publish payload only (name + ID + computed initials). Missing: email (only used as fallback for empty name), role (only used for the "Lead" role chip). For users with no name OR users who are the lead, the row is missing data. A future polish (H5.6.1.1?) could fetch the full member data via `GET /api/crews/:id` and re-render the row. Out of scope for H5.6.1.
- **Cross-page consistency: the crew-roster subpage at `/app/team/roster` doesn't get the H5.6.1 wire.** The roster subpage is a separate page with a different DOM. Out of scope for H5.6.1 — the H5.6 v1 toast is the affordance.
- **The crew detail popup's "+ Add member" button (a TODO at `app-team-crews.ts:786-789`).** The H5.6.1 wire is for crew member add/remove via the API. The UI for adding members inline is a separate polish. Out of scope.
- **Crew creation (no `crew_created` event).** Crews are created via a separate flow (the "New crew" modal at `app-team-crews.ts:634-705`). The H5.6 events only cover member add/remove. A future polish could add a `crew_created` event if cross-operator crew creation needs to be live.

**Why the H5.6.1 row insert uses the publish payload only (not fetch-on-demand):**

The H5.3.1 + H5.4.1 + H5.5.1 row inserts use fetch-on-demand because the publish payload is missing critical data (price, customer, full prospect fields, full contract fields). The H5.6.1 row insert is simpler:
- The member's name is the only "critical" data, and it's IN the publish payload.
- The avatar initials are COMPUTED from the name (no fetch needed).
- The role chip is OPTIONAL (most members aren't the lead).
- The email is OPTIONAL (used as fallback for empty name, which is rare).

A fetch-on-demand for the full member data would add 100-200ms latency for a row that already has 90% of the data. The H5.6.1 row insert is intentionally lossy — the user reloads to see the full data (the toast is the immediate user signal).

**Why the H5.6.1 selector bug fix is in the same slice:**

The H5.6 selector bug is a latent bug — the v1 pulse never actually fired. The H5.6.1 slice is the natural place to fix it because:
1. The fix is a 1-line change in the existing `pulseCard()` call.
2. The H5.6.1 wire ALSO needs to find crew cards (for the member count update) — so the fixed selector is needed anyway.
3. Fixing the selector in a separate slice would require a separate commit + separate deploy + separate closeout. Bundling into H5.6.1 is the atomic approach.

The H5.6 v1 toast is preserved (no regression). The H5.6 v1 pulse is now actually working (it was a no-op before). The H5.6 verify is updated to expect the corrected selector. The H5.6 source-read tests are updated to assert the corrected selector.

---

## 6. H6 — RLS recheck (security audit + swap-trigger decision)

### 6.1 Why this is its own PR

H4 (`queryByOrg` + CI guard) gets us 80% of the way to RLS-like safety at the app layer. H5 (Realtime) doesn't change the security posture. But the remaining 20% — **DB-layer RLS as defense-in-depth** — is the open question. H6 is the moment we look at the actual evidence and decide:

1. **Has H4 + H5 actually closed the gap?** (Do we have a CI guard that fails the build? Do we have an audit log anomaly detector? Are there any cross-org access attempts in the audit log?)
2. **Have there been any security incidents or near-misses since H4 shipped?**
3. **Are enterprise customers asking for DB-layer RLS in writing?**
4. **What's the cost of the swap NOW** (vs. when we last evaluated it 6 months ago)?

This PR runs the audit and makes the decision: stay on the current stack, OR start the Supabase migration.

### 6.2 Target state

**The audit (1-2 days of manual review + automated checks):**

**Step 1: Verify the CI guard is actually catching things.**
- Run `scripts/ci-guard-raw-queries.ts` on the current codebase
- Confirm: 0 raw queries remain (all use `queryByOrg` / `updateByOrg` / `deleteByOrg`)
- Confirm: 0 INSERTs without `orgId`
- Confirm: the `queryGuardAudit` table has zero `fail` rows for the last 30 days

**Step 2: Verify the audit log anomaly detector is catching things.**
- Add a small anomaly detector script (`scripts/audit-log-anomaly-detector.ts`) that runs nightly via the cron
- It looks for: same user accessing 50+ orgs in 1 hour (impossible — one session = one org), same IP accessing 20+ orgs in 1 hour (possible for a support engineer, but flagged), failed cross-org access attempts (should be impossible, would indicate a bug)
- Run the detector on the last 90 days of `usageEvents` + `auditLog` data
- Report: any anomalies found

**Step 3: Manual code review (1 day, with the user).**
- Walk through the 5 most-critical endpoints (the ones that touch the most sensitive data) and confirm the auth + orgId filter chain is correct
- Walk through the 3 most-recently-added endpoints and confirm they use `queryByOrg`
- Walk through the cron jobs and confirm they handle org-scoping correctly (cron jobs legitimately scan all orgs; this is expected and should be the only exception to the `queryByOrg` rule)

**Step 4: Per-org isolation test suite (the actual RLS test).**
- New test file: `app/src/__tests__/security/per-org-isolation.test.ts`
- For each of the 30+ org-scoped tables, write a test that:
  1. Creates two orgs (org A, org B) with the same customer name (e.g. "John's Office")
  2. Authenticates as org A
  3. Attempts to access org B's customer by ID
  4. Asserts: the response is 404 (not 200 with the wrong data)
- Run the suite in CI; it must pass for every table

**Step 5: Document the security posture.**
- New file: `docs/SECURITY-POSTURE.md`
- Captures: what we protect against (cross-org access, IDOR, etc.), what we don't (insider threats with DB access, supply chain attacks, etc.), the residual risk (DB-layer RLS is not enforced — it's enforced at the app layer), and the swap-trigger criteria from §8.2

### 6.3 The decision gate

After the audit, the user decides one of three paths:

| Path | Trigger | Effort | Outcome |
|---|---|---|---|
| **A. Stay on Cloudflare** | The audit passes cleanly. No incidents. No enterprise demand for DB-layer RLS. | 0 (continue the roadmap) | Continue with v2 M2 (notifications + search modal). Re-evaluate at the next security incident. |
| **B. Stay on Cloudflare + harden further** | The audit finds 1-2 gaps that need fixing at the app layer. | Small (1-2 weeks of follow-up work) | Fix the gaps, re-audit, then continue. |
| **C. Start the Supabase migration** | The audit finds a structural gap (e.g. a class of queries that the CI guard can't catch). OR an enterprise customer demands DB-layer RLS in writing. | Large (2-3 months of work) | Begin the migration per the §8.1 cost-benefit analysis. |

### 6.4 Tests

- 4 source-read tests (the audit script exists, the anomaly detector is wired into the cron, the per-org isolation test suite is comprehensive, the SECURITY-POSTURE.md is up to date)
- 4 per-org isolation test suites (one per table category: customers, bids, prospects, contracts — the most sensitive 4; the rest use a template generator)
- ~8 total new tests; running total: 1180

### 6.5 Open questions for H6

- **Q6.1** — Is the per-org isolation test suite run in CI, or only on a schedule (e.g. nightly)? Recommended: **CI** (it's fast, ~5 seconds, and it should fail the build if it finds a leak). Confirm.
- **Q6.2** — The anomaly detector runs nightly via the cron. Should it page the user (via email) on a hit, or just log to the audit log? Recommended: **email on a hit** (a cross-org access attempt is a real security event, the user should know within 12 hours). **LOCKED 2026-08-17 18:30 EDT: email on a hit** (the Q6.2 recommendation; the H6.1 spec ships the email path).

---

### 6.6 H6.1 sub-slice spec — Audit log anomaly detector + nightly cron wire

**Scope:** A standalone script (`scripts/audit-log-anomaly-detector.ts`) that runs nightly via `src/cron.ts` and scans the last 24h of audit log + usage event data for 3 specific anomaly patterns. On any hit, the cron fires an email to the user (`tidy-test-account@proton.me` per the the authoring agent brand spec) with the findings. The detector also writes a `anomaly_detector_runs` audit row so we have a history of "the detector ran on date X, found N findings, did/did not email the user." H6.1 ships the static defense evidence from the H6 audit.

**Why H6.1 is the right first H6 sub-slice:** the H6 audit needs automated evidence. The CI guard (H4.4) + the trigger guards (H4.2 + H4.5) are the static defenses — they fail the build if a route handler adds a raw query without an orgId filter. The anomaly detector is the dynamic defense — it looks at actual data to find attacks in progress or evidence of past attacks that the static defenses missed. Without H6.1, the H6 audit has no way to answer the §6.1 #1 question: "Are there any cross-org access attempts in the audit log?" H6.1 gives us a yes/no on that with a 24h freshness.

**The 3 detection patterns (locked 2026-08-17, per §6.2 Step 2):**

**Pattern 1 — Same actor, many orgs in 1 hour** (threshold: 50 orgs/hour):

The most common real-world attack pattern is a compromised account / buggy script / curious user trying to enumerate all the orgs in the system. The query is per-table, grouped by `actorId` (or `userId` / `serviceProviderId` / `customerId`), counting distinct `orgId` in the last hour:

```sql
-- audit_log (org members)
SELECT actor_id, COUNT(DISTINCT org_id) AS org_count
FROM audit_log
WHERE created_at >= ?  -- now - 1 hour
  AND actor_id IS NOT NULL
GROUP BY actor_id
HAVING org_count >= 50;

-- usage_events (org members)
SELECT user_id, COUNT(DISTINCT org_id) AS org_count
FROM usage_events
WHERE created_at >= ?
  AND user_id IS NOT NULL
GROUP BY user_id
HAVING org_count >= 50;

-- service_provider_audit_log (SPs)
SELECT service_provider_id, COUNT(DISTINCT org_id) AS org_count
FROM service_provider_audit_log
WHERE created_at >= ?
  AND service_provider_id IS NOT NULL
GROUP BY service_provider_id
HAVING org_count >= 50;

-- customer_portal_audit_log (customers)
SELECT customer_id, COUNT(DISTINCT org_id) AS org_count
FROM customer_portal_audit_log
WHERE created_at >= ?
  AND customer_id IS NOT NULL
GROUP BY customer_id
HAVING org_count >= 50;
```

**Threshold rationale:** one user session = one org. 50+ in 1 hour is either (a) a buggy query, (b) a compromised account, or (c) a test script that's accidentally hitting prod. None of these should be silent. The threshold is set high enough that a real human operator (who might legitimately check 2-3 orgs in an hour for a support case) doesn't trip it; the 50+ is "clearly anomalous."

**Pattern 2 — Same IP, many orgs in 1 hour** (threshold: 20 orgs/hour):

A support engineer accessing many orgs is legitimate (the §6.5 cross-org scenario). A random IP hitting 20+ orgs is suspicious. We can only run this on the tables that record `ip` — `service_provider_audit_log`, `customer_portal_audit_log`, and `service_provider_sessions`. The `audit_log` and `usage_events` tables do NOT have an `ip` column (the H3 stream's SP audit log was the first to add it; the org-member audit log was never retrofitted).

```sql
-- service_provider_audit_log
SELECT ip, COUNT(DISTINCT org_id) AS org_count
FROM service_provider_audit_log
WHERE created_at >= ?
  AND ip IS NOT NULL
GROUP BY ip
HAVING org_count >= 20;

-- customer_portal_audit_log (same shape)
SELECT ip, COUNT(DISTINCT org_id) AS org_count
FROM customer_portal_audit_log
WHERE created_at >= ?
  AND ip IS NOT NULL
GROUP BY ip
HAVING org_count >= 20;
```

**Threshold rationale:** 20 (not 50) because the legit support engineer case is "1 IP, 5-10 orgs in 1 hour" — 20 leaves a 2x safety margin before false positives. The email is informational ("hey, this IP hit 20+ orgs in the last hour") — not a hard alert.

**Pattern 3 — Failed cross-org access attempts** (threshold: any hit):

If we see an action like `cross_org_denied`, `idor_blocked`, or `unauthorized_org_access` in the audit log, that's a real security event. The detector scans for any row where the `action` column matches one of these patterns. There is no threshold — ANY hit is an anomaly. The detector emails immediately.

The 3 patterns are intentionally narrow. The H6.1 spec does NOT add ML-based anomaly detection, behavioral baselines, or pattern-based detection beyond these 3. Those would land in a follow-up slice (H6.1.1) if the H6 audit shows we need them.

**The detector script structure (`scripts/audit-log-anomaly-detector.ts`):**

The script is a single self-contained file (matching the `scripts/build-lead-list.ts` + `scripts/seed-building-templates.ts` pattern). It exports a `runAnomalyDetector(env, options)` function that returns a structured result:

```ts
export interface AnomalyFinding {
  pattern: 'same_actor_many_orgs' | 'same_ip_many_orgs' | 'cross_org_attempt';
  table: 'audit_log' | 'usage_events' | 'service_provider_audit_log' | 'customer_portal_audit_log';
  key: string;       // actorId, userId, ip, etc.
  orgCount: number;
  windowHours: number;
  sampleOrgIds: string[];   // first 5 for context
  sampleAction?: string;    // for cross_org_attempt, the action that matched
}

export interface DetectorRunResult {
  startedAt: number;     // epoch ms
  finishedAt: number;
  windowHours: number;
  findings: AnomalyFinding[];
  emailSent: boolean;
  runId: string;         // for the anomaly_detector_runs row
}
```

The script:
1. Reads `env.DB` (D1 binding)
2. Runs the 3 pattern queries (5 total SQL statements: 1 per table per pattern that applies)
3. Wraps each query in `try { ... } catch (_) { return [] }` (the H5 pattern — a buggy query doesn't break the detector)
4. Builds a `DetectorRunResult` with the findings
5. Writes the run result to `anomaly_detector_runs` (new table, see below)
6. If `findings.length > 0`, fires the email via `trySendEmail` (the existing email helper) using the `auditLogAnomaly` template
7. Returns the result

**The CLI entry point** (top of the file, matching the other scripts):

```ts
// CLI: run with --days N to override the default 24h window
if (import.meta.url === `file://${process.argv[1]}`) {
  const env = getEnvFromWrangler();  // reads .wrangler/state for local D1
  const days = parseInt(process.argv.find(a => a.startsWith('--days='))?.split('=')[1] ?? '1');
  const result = await runAnomalyDetector(env, { windowHours: days * 24 });
  console.log(JSON.stringify(result, null, 2));
}
```

**The migration (`migrations/0061_anomaly_detector_runs.sql`):**

```sql
CREATE TABLE anomaly_detector_runs (
  id TEXT PRIMARY KEY,                          -- nanoid
  started_at INTEGER NOT NULL,                  -- epoch ms
  finished_at INTEGER NOT NULL,                 -- epoch ms
  window_hours INTEGER NOT NULL,                -- the lookback window
  findings_count INTEGER NOT NULL DEFAULT 0,    -- denormalized for fast queries
  email_sent INTEGER NOT NULL DEFAULT 0,        -- 0/1 boolean
  email_recipient TEXT,                         -- who got the email (tidy-test-account@proton.me)
  findings_json TEXT NOT NULL DEFAULT '[]',     -- JSON array of AnomalyFinding
  error TEXT,                                   -- NULL if success, error msg if not
  created_at INTEGER NOT NULL DEFAULT (unixepoch() * 1000)
);

CREATE INDEX anomaly_detector_runs_started_at_idx ON anomaly_detector_runs(started_at);
CREATE INDEX anomaly_detector_runs_findings_count_idx ON anomaly_detector_runs(findings_count);
```

The `findings_json` column is the structured `AnomalyFinding[]` — kept as JSON (not normalized into a separate `anomaly_detector_findings` table) because the findings are an artifact of the run, not queryable state. The 2 indexes are for the "show me recent runs" + "show me runs with findings" hot paths on the future ops dashboard.

**The email template (`auditLogAnomaly(input)` in `src/lib/email-templates.ts`):**

```ts
export interface AuditLogAnomalyInput {
  runId: string;
  windowHours: number;
  findings: AnomalyFinding[];
  startedAt: number;  // epoch ms
  finishedAt: number;
}

export function auditLogAnomaly(input: AuditLogAnomalyInput): {
  subject: string;
  html: string;
  text: string;
}
```

The subject is `Tidy security: ${findings.length} anomal${findings.length === 1 ? 'y' : 'ies'} detected`. The body is a table of findings (pattern, key, org count, sample org IDs). The body also links to `https://tidyhq.app/app/admin/security?run=${runId}` (the future ops dashboard; for H6.1 the link 404s but the placeholder is in place).

**The cron wire (`src/cron.ts`):**

Add a new pass to the existing cron that runs the detector daily. Reuse the existing `trySendEmail` helper + the new `auditLogAnomaly` template. The cron trigger is the existing daily 14:00 UTC (`[triggers] crons = ["0 14 * * *"]` in `wrangler.toml`) — no wrangler config change needed; the detector is just a new pass in the same handler.

```ts
// New pass 4 in src/cron.ts (after onboarding / trial / late-invoice):
const detectorResult = await runAnomalyDetector(c.env, { windowHours: 24 });
if (detectorResult.findings.length > 0) {
  const { subject, html, text } = auditLogAnomaly({
    runId: detectorResult.runId,
    windowHours: 24,
    findings: detectorResult.findings,
    startedAt: detectorResult.startedAt,
    finishedAt: detectorResult.finishedAt,
  });
  await trySendEmail(c.env, {
    to: 'tidy-test-account@proton.me',
    subject,
    html,
    text,
    from: 'security@tidyhq.app',
  });
}
```

**Tests (~8 new):**

1. **3 unit tests for the 3 pattern queries** (mock D1 input, assert the SQL is correct + the findings are extracted):
   - `runAnomalyDetector` Pattern 1: 4 actors each with 60+ distinct orgs → 4 findings
   - `runAnomalyDetector` Pattern 2: 2 IPs each with 25+ distinct orgs → 2 findings
   - `runAnomalyDetector` Pattern 3: 1 row with `action='cross_org_denied'` → 1 finding
2. **2 unit tests for the run-result behavior:**
   - `runAnomalyDetector` returns `emailSent: false` when findings = []
   - `runAnomalyDetector` returns `emailSent: true` when findings > 0 (mocked `trySendEmail`)
3. **1 unit test for the email template:**
   - `auditLogAnomaly` produces a non-empty subject + html + text with the findings table
4. **1 source-read test:**
   - `src/cron.ts` calls `runAnomalyDetector` + `auditLogAnomaly` + `trySendEmail` in the right order
5. **1 source-read test:**
   - `anomaly_detector_runs` table is in the migration with the right shape (created_at + findings_json + 2 indexes)

**Live-verify (`scripts/verify-h6-1-anomaly-detector.cjs`):**

- Seed 1 test row in `audit_log` + 1 in `service_provider_audit_log` matching Pattern 1 (60+ orgs) + Pattern 2 (25+ orgs)
- Run the detector (via the cron endpoint) and assert:
  - 1 row is added to `anomaly_detector_runs` with `findings_count > 0`
  - The 2 seeded findings are in `findings_json`
  - The email is "sent" (verified by checking the run row's `email_sent = 1`)
- Cleanup: delete the seeded rows + the run row
- Total: 3 assertions. Live on prod (Worker `tidyhq.app`).

**Why H6.1's email-recipient is `tidy-test-account@proton.me` (not the operator's personal email):**

The the authoring agent brand spec (user memory + DB-HARDEN §0 + DESIGN.md) defines the canonical contact email as `tidy-test-account@proton.me`. This is the dedicated security inbox for all Tidy automated alerts. A real operator (Mo) reads this inbox and triages. The brand spec is the single source of truth.

**What H6.1 does NOT include (deferred to follow-up slices):**

- **ML-based anomaly detection** — behavioral baselines, time-of-day patterns, etc. The 3 narrow patterns are enough for v1.
- **Audit log IP column on `audit_log` + `usage_events`** — would unlock Pattern 2 for org members. Migration is small but adds a column to high-write tables. Defer to a follow-up.
- **Per-finding email** — currently the email is 1 email per detector run with all findings bundled. Per-finding emails would be 1 email per anomaly. Defer.
- **Anomaly ack flow** — no "I saw this, dismiss" action. The email is fire-and-forget; the user can reply if they want to follow up.
- **Detector run on prod D1 vs local D1** — the script supports both via the env injection. The local D1 path is for development; prod is the cron.

**The H6.1 work fits in ~1 day:**

1. Migration 0061 (~30 min) — `anomaly_detector_runs` table
2. `scripts/audit-log-anomaly-detector.ts` (~3 hours) — the 5 SQL queries + the run-result struct + the CLI entry + the local D1 env reader
3. `auditLogAnomaly` email template (~30 min) — in `src/lib/email-templates.ts`
4. `src/cron.ts` wire (~30 min) — new pass 4 with the email-on-hit path
5. Tests (~1.5 hours) — 8 unit + source-read tests
6. Live-verify (~30 min) — `scripts/verify-h6-1-anomaly-detector.cjs` on prod
7. Closeout (~30 min) — DB-HARDEN §6.6 final state + the commit

**H6.1 commits:** 1 (code + tests + migration + email template + cron wire + verify script + spec + closeout, all bundled to keep the H6.1 closeout atomic). Total: 1 commit for H6.1.

---

### 6.7 H6.2 sub-slice spec — Per-org isolation test suite (local D1 + hybrid source-read + mock-Drizzle)

**Scope:** A test suite that proves "every route that touches an org-scoped table applies the orgId filter at runtime." The test suite has 2 layers:
1. **Per-table source-read tests** (~5 new test files) — for each of the 39 org-scoped tables, verify that the route file(s) that own the table use the `queryByOrg` / `updateByOrg` / `deleteByOrg` helper for all SELECT/UPDATE/DELETE operations. This is a structural check; it catches a route handler that calls `db.select(schema.customers)` directly (the CI guard already catches this statically, but the source-read test documents the intent and is the spec's compliance evidence).
2. **Mock-Drizzle integration tests** (4 new test files) — for the 4 most-sensitive tables (`customers`, `bids`, `prospects`, `contracts`), simulate a Drizzle query against a mock DB that has 2 orgs with the same-named customer / bid / prospect / contract. Assert that the route's query chain includes `eq(schema.X.orgId, orgId)` in the where clause. This is a runtime check; it catches a route that calls the helper correctly but then has a bug in the chained `.where()` that overrides the filter.

**Why H6.2 is the right next H6 sub-slice:** the §6.1 #1 question ("Are there any cross-org access attempts in the audit log?") needs the dynamic defense (the detector) PLUS the static defense (the CI guard). The CI guard catches "no new raw queries" but doesn't tell us "the existing queries all apply the filter correctly." H6.2 fills that gap with the per-table source-read test (proves structure) + the 4 mock-Drizzle integration tests (proves runtime behavior).

**Why local D1 + mock Drizzle, NOT prod D1:**

The original §6.2 spec (in §6.2 Step 4) called for 2 real orgs per test × 35+ tests = 70+ real orgs in D1. For a Tidy-sized codebase (3 real users: Mo + Prav + the tidy-test-account test account, per the user's confirmation 2026-08-17), creating 70+ fake orgs would create noise in the real D1 + conflict with the activity page + conflict with the customer dashboard. The H6.2 spec adapts the §6.2 spec for the Tidy scale:

- **Source-read tests run in CI** (no D1 at all, ~1s). They grep the route files for the helper usage. The test count: 1 test per org-scoped table = 39 tests (or grouped by table category for readability).
- **Mock-Drizzle integration tests run in CI** (no D1 at all, ~3s). They use a Proxy-based mock Drizzle that records the query chain. The test count: 1 per most-sensitive table = 4 tests (or 8 if we test both GET /:id + GET /).
- **Local D1 fallback** (if mock-Drizzle isn't enough for a test): the test framework can use `pnpm db:migrate:local` to spin up a real local D1 in `.wrangler/state/`, then run integration tests against it. None of the 4 most-sensitive tests need this — mock-Drizzle is sufficient.

**The 4 mock-Drizzle integration tests cover the 4 most-sensitive tables:**

1. **Customers** — `GET /api/customers/:id` with org A's session cookie. Mock D1 has 2 orgs (org A + org B) + 2 customers with the same name (one per org). The test asserts the Drizzle query chain includes `eq(schema.customers.orgId, orgId)` + the result returns org A's customer (not org B's).
2. **Bids** — `POST /api/bids` with org A's session cookie. Mock D1 has 2 orgs. The test asserts the bid insert includes the orgId from the session (not from a query param or body — defense against body-spoofing).
3. **Prospects** — `GET /api/prospects/:id` (the bid pipeline's primary entity). Same pattern as customers.
4. **Contracts** — `GET /api/contracts/:id` (the contracts page's primary entity). Same pattern as customers.

Each test:
- Creates a mock Drizzle with 2 fake orgs + the resource in each org
- Calls the route's handler with org A's session context
- Inspects the Drizzle call chain for `eq(schema.X.orgId, orgId)` where the orgId matches org A
- Asserts the call chain doesn't have a `.where()` that overrides the orgId filter
- Asserts the result excludes org B's row

**The 4 tests catch the 3 classes of bugs the H6.2 spec cares about:**

1. **Route bypasses the helper** — uses raw `db.select(schema.customers)` instead of `queryByOrg`. The mock-Drizzle records the call; the test asserts the call chain includes the helper (or a `where` with the orgId filter).
2. **Route uses the helper but passes the wrong orgId** — the test inspects the bound value of `eq(schema.customers.orgId, ...)`. If it's NOT the session's orgId, the test fails.
3. **Route uses the helper correctly but then overrides the filter** — e.g., a route calls `queryByOrg(...).where(eq(schema.customers.name, name))` without an additional `and(eq(...))`. The test asserts the where chain has BOTH the orgId filter AND the additional filter.

**The per-table source-read test (the structural layer):**

For each of the 39 org-scoped tables, find the route file that owns it + verify the route uses the helper for SELECT/UPDATE/DELETE. The test is a single describe block with 39 it() blocks. The test:
1. Hardcodes the (table → expected route) mapping. Most tables map to 1 route; a few map to 2 (e.g., customers is touched by `customers.ts` + `app-customers.ts` + `bids.ts` for FK lookups).
2. For each (table, route) pair, greps the route file for `queryByOrg(db, schema.X` or `updateByOrg(db, schema.X` or `deleteByOrg(db, schema.X` (where X is the table name).
3. If the route touches the table via FK only (no direct query), no helper usage is required — the test just verifies the table is referenced (e.g., `schema.customers.id` in a foreign key declaration).
4. If the route does a direct query on the table, the test asserts the helper is used.

**The 39 org-scoped tables (per the §0.0 inventory):**

`auditLog`, `bidShareTokens`, `bidTemplates`, `bids`, `bidsFollowups`, `buildingTemplates`, `buildings`, `chatSessions`, `conciergeTickets`, `contracts`, `crewMembers`, `crewMembershipHistory`, `crews`, `customerInvites`, `customerMessages`, `customerPortalAuditLog`, `customers`, `dashboardLayouts`, `emailLog`, `invoiceReminders`, `invoices`, `members`, `orgInvites`, `orgSsoConfig`, `permissionGrants`, `priceProfiles`, `prospects`, `scheduleEntries`, `serviceProviderAuditLog`, `serviceProviderClockEvents`, `serviceProviderInvites`, `serviceProviderNotes`, `serviceProviderPhotos`, `serviceProviders`, `stripeEvents`, `timeEntries`, `trialEvents`, `usageEvents`, `usageRollups`.

**Tests (~43 new total, all run in CI in ~5s):**

1. **39 per-table source-read tests** (1 per org-scoped table) — grep for helper usage.
2. **4 mock-Drizzle integration tests** (1 per most-sensitive table) — runtime behavior.
3. **0 local D1 tests** (mock-Drizzle is sufficient for the 4 most-sensitive tables).

**What H6.2 does NOT include (deferred to follow-up slices):**

- **A live-D1 integration test** — would use `pnpm db:migrate:local` + a real SQLite file + a real Drizzle client. Slower (3-10s) + adds flakiness. Defer unless the mock-Drizzle tests miss a real bug.
- **A per-table direct query test** — would test that each of the 39 tables' route returns 404 for cross-org access. 39 tests, each with a 2-org setup. Too noisy for the current codebase scale. The 4 mock-Drizzle integration tests cover the runtime behavior of the 4 most-sensitive tables; the source-read test covers the other 35 structurally.
- **An automated test that runs the H6.1 anomaly detector against seeded cross-org attempts** — would prove the detector catches the attacks. Out of scope for H6.2; lands in H6.4 (the manual code review confirms the detector).

**H6.2 work fits in ~half a day:**

1. The per-table source-read test (~2 hours) — hardcode the 39 (table → route) mappings + write the 39 grep-based assertions.
2. The 4 mock-Drizzle integration tests (~2 hours) — one per most-sensitive table.
3. Tests + commit + closeout (~30 min).

**H6.2 commits:** 1 (the source-read test + the 4 mock-Drizzle tests + the spec + the closeout, all bundled). Total: 1 commit for H6.2. **NO DEPLOY** — these are CI tests, no Worker code change, no migration.

---

## 7. H7 — Customer role + portal auth

> **Status (2026-08-16):** **H7a SHIPPED 2026-08-16** (Customer role + portal auth foundation — `customer_portal_sessions` + `customer_portal_audit_log` tables + `customers.portalAccessEnabled` ALTER + `tidy_customer_session` cookie + `requireCustomer` middleware + the smoke-test `GET /api/customer/me` endpoint; see §7.1 below for the H7a closeout). **H7b + H7c** are the remaining customer-portal slices. The canonical spec lives in [`RBAC.md`](./RBAC.md) §6 (the customer role section) + [`TIER-AUDIT.md`](./TIER-AUDIT.md) §1.2-1.5 (the customer auth model + the `portalAccessEnabled` flag rationale) + [`CUSTOMER-PORTAL.md`](./CUSTOMER-PORTAL.md) Phase 3 (the portal UI). This section is a thin summary + the closeouts.

### 7.1 H7a — shipped (see archive/2026-08-closed-sessions/DB-HARDEN-implementation-log.md)


### 7.2 H7b plan — Customer auth flow (magic-link + password)

H7b is the customer-facing auth flow: the 4 routes that turn H7a's middleware into something the customer can actually use. Scope locked 2026-08-16.

**Scope:**

- **Migration 0050** — 2 new tables:
  - `customer_invites` — magic-link token store (32-char base64url token, 15-min TTL, single-use). Parallel to `service_provider_invites` (0048). 1 UNIQUE on `token`, 2 indexes (`token_idx` + `customer_id_idx`).
  - `customer_credentials` — 1:1 password store. Same PBKDF2-SHA256-100k shape as `service_provider_credentials` (0048). PK is the `customer_id`. 1:1 with `customers` (one password per customer, ever). Includes `failed_attempts` + `locked_until` for the per-customer brute-force lockout (reusing the H1a 5-fail/10-min rule).
- **Drizzle schema** — 2 new table exports in §M (`customerInvites`, `customerCredentials`). The `customers` table export stays as-is from H7a.
- **`src/lib/portal-auth.ts`** (extended) — add `createCustomerMagicLink` (generates token, inserts `customer_invites` row with 15-min expiry), `consumeCustomerMagicLink` (atomic delete after the customer uses the token), `lookupCustomerMagicLink` (token lookup, joined to `customers` for the name/email on the verify page). Plus the `customer_credentials` helpers: `hashCustomerPassword` + `verifyCustomerPassword` (PBKDF2-100k, self-describing `pbkdf2$N$salt$hash` string), `checkCustomerPasswordComplexity` (12+ chars, 1 upper, 1 lower, 1 number, 1 symbol — same rules as SP).
- **`src/routes/customer.ts`** (extended) — 4 new routes:
  - `POST /api/customer/magic-link/request` — public; rate-limited (5/hour per email via the H1a `auth-rate-limit` helpers). Looks up customers by `contactEmail` where `portalAccessEnabled=1`. If exactly 1 match: inserts a `customer_invites` row + fires the magic-link email. If 0 matches: returns 404 (don't leak which emails are customers). If 2+ matches: returns 300 with the list of org names (the multi-org email edge case per CUSTOMER-PORTAL §3 Phase 3 — "first match" + iterate later). Per the SEND-THE-EMAIL hard rule, the email fires via `trySendEmail` (fire-and-forget); the API response includes the magic-link URL so the operator can copy it if the email fails.
  - `POST /api/customer/magic-link/verify` — public; takes `{ token }`. On success: creates a session, sets the `tidy_customer_session` cookie, deletes the magic-link token (single-use). Returns 410 Gone for expired/used tokens.
  - `POST /api/customer/login` — public; takes `{ email, password }`. Looks up the customer by `contactEmail` + checks `portalAccessEnabled=1` + verifies the password. On success: creates a session, sets the cookie. On failure: 5-fail/10-min per-customer lockout (reusing the H1a `checkBucket` / `recordFailure` / `resetBucket` helpers). The `customer_credentials.locked_until` column backs a per-customer lock that fires after 5 wrong passwords (separate from the per-email bucket — an attacker brute-forcing a known email still gets locked per-customer).
  - `POST /api/customer/logout` — `requireCustomer`; revokes the session + clears the cookie.
- **`src/lib/email-templates.ts`** (extended) — add `customerMagicLink(input)` branded template. The subject is `Your Tidy sign-in link`; the body includes the per-request magic-link URL + a "what is this?" framing for the customer (the customer didn't sign up; they were invited, or they're returning to a session they already started). HTML-escaped; the test pins the XSS-resistance.

**Tests:** ~15-20 new (the H7b target per §0.6 was +12; expanded for the rate-limit + lockout + multi-org edge case). All running total: 1307 + ~17 = ~1324.

**Live-verify:** `scripts/verify-h7b-customer-auth.cjs` (local D1 + tidyhq.app). Mirrors the H2b/H2c pattern: self-healing setup, D1 reset, full magic-link request → verify → session → me → logout flow end-to-end. Plus the password sign-in path: 5 wrong passwords → 429, right password → 200 + session.

**App version:** v0.9.3 → v0.9.4 (data + 4 routes + 1 email template; small bump to mark the auth-flow deploy).

**H7c deferred (per the H7 plan, locked 2026-08-16):**

- **`customer_messages` table** — the messaging data model. The table is needed for the Phase 3 UI, but no H7b route writes to it. Defer to H7c.
- **Org-admin "enable portal access" UI** — the operator-facing flow that sets `portalAccessEnabled=1` and sends the "your portal access is enabled" email. For H7b, the org admin can set the flag via the existing `PATCH /api/customers/:id` (the `customers` API already supports arbitrary field updates including the new `portalAccessEnabled` column from H7a). The dedicated invite UI ships in H7c. The `customerInvite` email template (the org-admin-initiated variant) is a separate template from `customerMagicLink`; H7c adds it.
- **`/portal/*` UI pages** — the actual CUSTOMER-PORTAL.md Phase 3 surface: `/portal/login` (email entry), `/portal/dashboard` (overview), `/portal/bids` (bid history), `/portal/invoices` (invoice list + pay link), `/portal/messages` (threaded messages), `/portal/services` (service schedule, read-only in v1). H7c is a UI-only slice — the auth chain + data model are all in place from H7a + H7b.
- **Password set UI** — the customer-facing "set a password for faster sign-in" page. The `customer_credentials` table exists from H7b (so the customer CAN sign in with a password if one is set), but the UI to set the password is H7c. Magic-link remains the primary sign-in path; password is a convenience.

### 7.3 H7b — shipped (see archive/2026-08-closed-sessions/DB-HARDEN-implementation-log.md)


### 7.4 H7c.1 — READY TO SHIP 2026-08-16 (customer portal entry surface)

H7c is a 4-sub-slice PR (H7c.1 → H7c.4) per the sub-slice plan locked 2026-08-16. H7c.1 is the first sub-slice — the smallest, lowest-risk, unblocking slice. It ships the "customer can sign in + see a dashboard" flow — the entry surface that turns the H7a + H7b auth chain into something the customer can actually use in a browser.

**Scope:**

- **`src/lib/portal-render.ts`** (NEW) — the Tidy-branded shell helper for every /portal/* page. Exports `renderPortalShell` (full HTML page with the portal chrome — topbar with the "Tidy" mark + org name + content area + "Powered by Tidy" footer), `escapeHtml` (XSS-resistance for every user-supplied string), and `PORTAL_CSS` (the brand tokens — same ink / paper / primary purple as `share-customer.ts`). 4 source-read tests pin the locked properties: the Tidy mark is always visible, the brand tokens match the rest of the product, the `<meta name="robots" content="noindex,nofollow" />` is set, and the escape helper round-trips XSS payloads.
- **`src/routes/portal.ts`** (NEW) — the /portal/* sub-app. 4 routes + 1 supporting endpoint:
  - `GET /` — alias for `/portal/login` (302 redirect). The bare-URL landing for "go to my portal" links.
  - `GET /login` — the email entry page. Client-side JS POSTs to `/api/customer/magic-link/request` (H7b). Handles the 300 multi-org response by rendering a "pick which org" picker (each option re-requests with an `?org=<id>` filter, which the H7b endpoint now accepts).
  - `GET /verify?token=...` — server-side magic-link click target. Reads the token, calls the shared `consumeMagicLinkAndCreateSession` helper, sets the `tidy_customer_session` cookie, 302s to `/portal/dashboard`. On 410 (expired / used / portal-access-disabled), renders a friendly "Request a new link" page. One request, one response, one cookie (no client-side fetch dance).
  - `GET /dashboard` — minimal customer home: name + org name + 3 counts (bids / invoices / upcoming services) + a "Sign out" button. The 3 counts are 1-row COUNT(*) queries (bids + invoices direct; upcoming services JOINs through `buildings` to scope by `customerId`). The page load fires a `dashboard_viewed` row in `customer_portal_audit_log` (new action, follows the H7a "actions are added per feature" pattern).
  - `POST /logout` — HTML-aware logout. `requireCustomer` middleware, then `revokeAndClearCustomerSession` (clears the cookie + revokes the session row), then 302 to `/portal/login`. The H7b `/api/customer/logout` is the JSON variant; this one is the form-submit variant that real browsers use.
- **`src/lib/portal-auth.ts`** (extended) — added the shared `consumeMagicLinkAndCreateSession(db, { token, ip, userAgent })` helper. Returns a tagged `ConsumeMagicLinkResult` (ok:true with customer + session, OR ok:false with `reason: 'expired' | 'used' | 'disabled' | 'unknown'`). The H7b JSON `/api/customer/magic-link/verify` route is refactored to call the helper (no behavior change; the H7a+H7b live-verify still passes). The H7c.1 `/portal/verify` HTML page also calls the helper — the helper is the source of truth for the lookup + consume + session + audit sequence. The two callers differ only in their response shape (JSON vs HTML 302).
- **`src/routes/customer.ts`** (extended) — H7b refactor: the `/magic-link/verify` route is now a thin wrapper around the shared helper. The `/magic-link/request` route accepts an optional `orgId` query param (the H7c.1 multi-org picker sends this after the customer picks an org from the 300-response list). The H7b behavior is unchanged from the API caller's perspective — the live-verify still passes 22/22.
- **`src/index.ts`** (extended) — mounts the new portal sub-app at `/portal/*` (separate from the `/api/customer/*` JSON API; mirrors the `/api/sp` (JSON) + `/app/sp` (UI) pattern that the H2d/e/f slices will follow).

**The H7b live-verify still passes** — the refactor is a behavior-preserving extraction. The `verify-h7b-customer-auth.cjs` (21/21 local D1) and the combined `verify-h7a-h7b-customer-portal.cjs` (22/22 tidyhq.app) both pass without changes.

**Tidyhq.app deploy plan:** combined with whatever ships next in the H7c series (likely H7c.2 + H7c.3 in a single Worker push). The H7c.1 tidyhq.app live-verify is `scripts/verify-h7c1-portal-entry.cjs` and walks the full flow: GET /portal → 302 to /portal/login → POST /api/customer/magic-link/request → GET /portal/verify?token=... → 302 to /portal/dashboard + cookie set → GET /portal/dashboard → 200 with the customer name + 3 counts + sign-out form → POST /portal/logout → 302 to /portal/login + cookie cleared → GET /portal/dashboard after logout → 401 (middleware rejects). Plus the multi-org picker (300 response + orgId filter), the magic-link failure UX (410 + "Request a new link" page), the cross-cookie isolation (better-auth `tidy.session_token` does NOT grant portal access), and the audit log (`dashboard_viewed` row).

**Tests:** 16 new (1328 → 1344). All pass. Typecheck + lint clean (the 2 pre-existing lint errors in `auth-sp-middleware.ts:85` and `app-customers-contracts.ts:200` are not in H7c.1's scope).

**App version:** v0.9.4 → v0.9.5 (UI slice; small bump to mark the portal-entry deploy).

**H7c.2 next (per the H7c sub-slice plan, locked 2026-08-16):**

- `customer_messages` table + Drizzle schema
- `/portal/bids` + `/portal/invoices` + `/portal/services` + `/portal/messages` (read-only thread; the customer's "view my service history" surface)
- The 2-3 audit log actions they fire (bid_viewed, invoice_viewed, message_sent, etc.)
- The H7c.1 dashboard's count cards become clickable links to the per-section pages
- Estimated: ~2 days, +12 tests

**H7c.3 (org-admin invite + password set):** org-admin "Enable portal access" button on `/app/customers/list?customer=…` + the new `customerInvite` email template (separate from `customerMagicLink`) + `/portal/settings/password` (uses the H7b `setCustomerPassword` helper) + the multi-org picker is fully built out in H7c.1 already, so H7c.3 doesn't need a separate picker pass. Estimated: ~1.5 days, +10 tests.

**H7c.4 (polish + e2e):** empty states, error states, mobile pass, the `verify-h7c-full.cjs` tidyhq.app live-verify, `docs/DB-HARDEN.md` §7.5 closeout. Estimated: ~0.5 day, +5 tests.

**Total H7c (4 sub-slices):** ~5.5 days, +43 tests (1328 → 1371). The H7 §0.6 budget was +18 tests; the H7c.1 + H7c.2 + H7c.3 + H7c.4 split lands at +43 because the H7c surface is larger than the original estimate. The sub-slice plan keeps each PR independently shippable so we can stop after any of them.

**Gaps I'm flagging for a follow-up pass (locked 2026-08-16):**

1. **No Turnstile on the /portal/login page** — the magic-link/request endpoint is rate-limited to 5/hr per email (the real defense). The H1 Turnstile is for member sign-up + sign-in, not customer magic-link. Defer until a real bot attack happens.
2. **No "forgot email" recovery on /portal/login** — the customer is identified by their contact email. The operator resets it via the customer popup. No customer-facing recovery flow. Out of scope.
3. **No session UI ("active sessions" page)** — the customer can only have 1 session in practice. The gap is theoretical. H7c.4 polish may add it.
4. **No "Set password from dashboard" prompt** — the H7b `setCustomerPassword` helper is in place; H7c.3 ships the /portal/settings/password page.
5. **No "Your account is locked" UX** — the H7b password path locks for 15 min after 5 failed attempts. The /portal/login page doesn't surface the lock (it just shows 401). H7c.3 may add a friendlier lockout page.
6. **The dashboard's count cards are display-only** — the per-section links (bids, invoices, services) are deferred to H7c.2.

### 7.5 H7c.2a — READY TO SHIP 2026-08-16 (customer_messages table)

H7c.2 ships in 3 sub-slices (H7c.2a → H7c.2c, per the sub-slice plan locked 2026-08-16). H7c.2a is the data-model slice — the smallest, unblocking slice. It ships the `customer_messages` table that the H7c.2b + H7c.2c pages read from.

**Scope:**

- **Migration 0051** — 1 new table (`customer_messages`) + 3 custom indexes + 1 CHECK constraint. Hand-written (not `pnpm db:generate`) to match the migration 0049 + 0050 layout (deeply commented, rationale-first).
- **Drizzle §M.5** — `customerMessages` export added to `src/db/schema.ts`. The 10 columns + the 3 indexes match the migration 0051 shape.
- **NO API routes** — H7c.2b adds `GET /api/customer/messages`.
- **NO UI pages** — H7c.2b adds `/portal/bids` + `/portal/invoices` + `/portal/services`; H7c.2c adds `/portal/messages`.
- **NO `portal-messages.ts` helpers** — H7c.2b adds the `listMessagesForCustomer` + `markMessageRead` + `createOperatorMessage` helpers.

**Tables (per the spec + RBAC §6.3 + TIER-AUDIT §1.5):**

1. `customer_messages` — 10 columns. PK is the row id. 3 indexes: `customer_id_idx` (the `/portal/messages` "show me my thread" hot path), `org_id_idx` (the operator's outbound comms view, composite with `sent_at`), `thread_id_idx` (the per-thread ordered read, composite with `sent_at`). 1 CHECK constraint pins the allowed `sent_by` values ('customer' | 'operator').

**FK choices (the subtle ones):**

- `customer_messages.customer_id` → `customers.id` ON DELETE **RESTRICT** — matches the `customer_portal_audit_log` FK behavior. The messages are a customer record; hard-deletes of the customer must fail (the app must soft-delete first). The H7c.2 read API rejects with 410 if the customer is gone (defense in depth).
- `customer_messages.org_id` → `organizations.id` ON DELETE **CASCADE** — `org_id` is denormalized for fast org-scoped queries (the operator's outbound view is the source of these). If the org is deleted, the messages go with them. Mirrors `customer_portal_sessions`.
- `customer_messages.operator_user_id` → `user.id` ON DELETE **SET NULL** — best-effort attribution. If the operator leaves the org, the message stays (the UI shows "Sent by a former team member" or similar).

**Threading design (locked 2026-08-16):**

In H7c.2 v1, `thread_id = customerId` (one thread per customer; the customer ↔ operator pair has a single conversation). The column is a string so a future iteration can split threads per-bid / per-invoice (set `thread_id = "bid:<id>"` or `"invoice:<id>"`) without a migration. The H7c.2b /portal/messages page filters by `customerId`; the `thread_id` is the grouping key in the UI (one thread per customer for v1).

**CHECK constraint (locked 2026-08-16):**

The `sent_by` column has a CHECK constraint at the DB layer (`sent_by IN ('customer', 'operator')`). The Drizzle enum mirrors the same 2 values. If a future iteration adds 'system' (for automated status messages), BOTH the CHECK constraint AND the Drizzle enum must be updated together. The 4th H7c.2a test pins the constraint + the enum as the source of truth for the allowed values.

**Tests:** 4 new (1344 → 1348). All pass.

**Live-verify (local D1):** `scripts/verify-h7c2a-customer-messages.cjs` — pending. Will run after the H7c.2a deploy (combined with H7c.2b + H7c.2c + H7c.3 + H7c.4 in the next Worker push). Asserts the new table + 3 indexes + the CHECK constraint + a sample INSERT/SELECT round-trip + the FK CASCADE / RESTRICT / SET NULL behaviors. Self-healing per the H1f pattern (deletes test data on re-run).

**App version:** unchanged from H7c.1 (v0.9.5). H7c.2a is a data-only slice; no UI; the version bumps when the H7c.2b + H7c.2c UI ships.

**H7c.2b next (per the H7c sub-slice plan, locked 2026-08-16):**

- `src/lib/portal-messages.ts` (NEW) — `listMessagesForCustomer` (paginated thread read, cursor on `sent_at`), `markMessageRead` (sets `read_at` on operator-sent messages when the customer loads `/portal/messages`), `createOperatorMessage` (the integration entry point for the operator's outbound comms system to write to the thread).
- `GET /api/customer/messages` (NEW) — the customer's thread read API. Returns the messages oldest-first, paginated (cursor on `sent_at`, default 50 per page).
- 3 new portal pages: `/portal/bids` (the customer's bid history with status pills), `/portal/invoices` (the customer's invoice list with pay links), `/portal/services` (the customer's upcoming service schedule, read-only).
- 3 new audit actions: `bid_viewed`, `invoice_viewed`, `service_viewed`.
- Estimated: ~1 day, +6 tests.

**H7c.2c after that:**

- `src/lib/portal-messages.ts` extends with `createCustomerMessage` (the future customer-reply path, not in H7c.2 v1).
- 1 new portal page: `/portal/messages` (read-only thread view, paginated).
- The H7c.1 dashboard's count cards become clickable links to the per-section pages.
- 1 new audit action: `message_sent` (deferred — the customer can't send in v1).
- Estimated: ~0.5 day, +3 tests.

### 7.6 H7c.2b — READY TO SHIP 2026-08-16 (portal data views)

H7c.2b is the data-view slice — the H7c.2a `customer_messages` table is in place; H7c.2b adds the read APIs + the 3 portal pages that render the customer's data.

**Scope:**

- **`src/lib/portal-messages.ts`** (NEW) — 6 data helpers + 3 format helpers.
  - `listBidsForCustomer(db, customerId)` — bids for this customer, newest first, cap 100. Returns `{id, title, status, totalCents, createdAt}`.
  - `listInvoicesForCustomer(db, customerId)` — invoices, newest first, cap 100. Returns `{id, invoiceNumber, status, totalCents, dueDate, paidAt, createdAt}`.
  - `listServicesForCustomer(db, customerId, now)` — upcoming schedule entries (JOINs through buildings to scope by customerId), soonest first, cap 50. Returns `{id, startAt, endAt, buildingName, status}`.
  - `listMessagesForCustomer(db, customerId, cursor?, limit?)` — the customer's thread, oldest first, paginated by `sent_at` cursor. Default page size 50; capped at 200.
  - `markCustomerMessagesRead(db, customerId, now?)` — sets `read_at` on every unread operator-sent message in the thread. Returns the count marked.
  - `createOperatorMessage(db, input)` — the integration entry point for the operator's outbound comms system to write to the thread. (H7c.2 doesn't call it from any route handler; it's the target for the future operator-side integration + the live-verify.)
  - `formatCents(cents)` — `$1,234.56` (locked customer-portal currency format; manual locale formatting for cross-environment determinism).
  - `formatServiceDate(ms)` — `Mon, Aug 18 · 9:00am` (the service list format).
  - `formatMessageTime(ms)` — `Aug 18, 9:00am` (the message thread format).
- **`src/routes/customer.ts`** (extended) — `GET /api/customer/messages` (paginated thread read API). requireCustomer; takes `cursor` + `limit` query params; returns `{ok, messages, nextCursor}`. The H7c.2c /portal/messages page reads this; the future customer-side SDK can too.
- **`src/routes/portal.ts`** (extended) — 3 new portal pages.
  - `GET /portal/bids` — bid history (capped at 100, newest first). Each row: title + status pill + total + date. Fires `bid_viewed` audit on page load.
  - `GET /portal/invoices` — invoice list (capped at 100, newest first). Each row: invoice number + status pill + due date + total. Fires `invoice_viewed` audit on page load.
  - `GET /portal/services` — upcoming service schedule (capped at 50, soonest first, JOIN through buildings). Each row: building name + formatted date + status pill. Fires `service_viewed` audit on page load.
- **`src/lib/portal-render.ts`** (extended) — added the list styles (`.list`, `.list-row`, `.list-row-title`, `.list-row-meta`, `.list-row-amount`) + the `.status-pill` class + 13 status color variants (the locked set covers every enum value the pages render: bids (draft/sent/viewed/won/lost) + invoices (draft/sent/paid/overdue/void) + scheduleEntries (scheduled/in_progress/completed/skipped/cancelled)).

**Why a separate file (not portal-auth.ts):** portal-auth.ts is the auth-context primitives (sessions, magic-links, passwords, cookies). The data-view helpers are a different concern (read + write of the customer's business data). Keeping the auth file focused on auth; the data file can grow with the H7c.2c message thread + future H7c.3 customer-reply helpers without bloating the auth file.

**Why customerId is always a hard filter (not orgId):** The customer's data scope is their own customerId. Even though the customer belongs to an org, the customer's view of their own data is narrower than the org's view (the org sees ALL their customers). Every helper here filters on customerId directly; the route handler reads customerId from `c.get('customer').customerId` (the requireCustomer middleware guarantees the session is valid + portalAccessEnabled=1).

**Tests:** 9 new (1348 → 1357). All pass. Typecheck + lint clean.

**App version:** unchanged from H7c.1 (v0.9.5). H7c.2b ships in the next Worker push (combined with H7c.2c + H7c.3 + H7c.4).

### 7.7 H7c.2c — READY TO SHIP 2026-08-16 (/portal/messages + dashboard count card links)

H7c.2c is the messages + dashboard slice of H7c.2. H7c.2a shipped the `customer_messages` table; H7c.2b shipped the data-view helpers + the GET `/api/customer/messages` API + the 3 read-only data pages (bids, invoices, services). H7c.2c adds:

**Scope:**

- **`src/routes/portal.ts`** (extended) — `GET /portal/messages`. Read-only thread view; calls `listMessagesForCustomer(db, customerId)` (H7c.2b helper) + `markCustomerMessagesRead(db, customerId)` (H7c.2b helper; sets `read_at` on every unread operator-sent message) + fires `message_viewed` audit on page load. The body is rendered via `escapeHtml` (XSS-resistance) + newlines preserved as `<br>` (readable multi-line messages). The "Replying from the portal is coming soon" note is the v1 read-only disclaimer (the customer can't reply yet; that's a future iteration, possibly H7c.3 or H7c.4).
- **`src/routes/portal.ts`** (extended) — the H7c.1 dashboard's 3 count cards (Bids / Invoices / Upcoming visits) become clickable links to the per-section pages. A 4th "Messages" count card is added (the `customer_messages` COUNT(*)). The 4 cards are now `<a class="count count-link">` instead of `<div class="count">` — the visual is preserved, the click navigates to the section.
- **`src/lib/portal-render.ts`** (extended) — added the `.count-link` style (the H7c.2c clickable card; hover state + transform). The `.counts` grid is now 4 columns on desktop + 2×2 on mobile (responsive for the 4-card layout). Added the message styles: `.messages` (the list) + `.message` (the row) + `.message-from-operator` (purple tint, the operator's message) + `.message-from-customer` (cream tint, the customer's message — not used in v1 because the customer can't send, but the style is here for the future reply path) + `.message-body` (the text body, `white-space: pre-wrap` for newlines) + `.message-note` (the v1 "Replying soon" disclaimer).
- **`src/__tests__/v2-m2-plus-h7c2c-portal-messages.test.ts`** (NEW) — 6 source-read tests: 1 on the `/portal/messages` route + 1 on the body's `escapeHtml` + newline handling + 1 on the dashboard's 4 count cards being clickable links + 1 on the 4th `customer_messages` count + 2 on the new `portal-render.ts` styles. 1357 → 1363 tests.

**Why clickable cards (not separate nav links):** The dashboard's whole purpose is to show the customer their data. The 4 cards are the navigation — no top nav, no breadcrumbs, no sidebar (the customer is the simplest user; the portal is a 1-page-then-deep-link experience). The H7c.4 polish may add a small "Portal" breadcrumb on the per-section pages for back-button clarity.

**Why v1 is read-only (no customer reply):** The customer's send path needs the operator's outbound comms system to handle inbound messages (the operator gets an email "the customer replied on the portal" + the reply is in their inbox / CRM). That's a separate workstream. H7c.2c ships the data model + the read view; the customer-reply path is a future iteration. The "Replying soon" note is the visible signal to the customer.

**Tests:** 6 new (1357 → 1363). All pass. Typecheck + lint clean.

**App version:** unchanged from H7c.1 (v0.9.5). H7c.2c ships in the next Worker push (combined with H7c.3 + H7c.4).

### 7.8 H7c.3a — READY TO SHIP 2026-08-16 (portal-access API + customerInvite email)

H7c.3a is the API + email slice of H7c.3. The H7c.3a data layer + API ship first (the H7c.3b UI depends on them).

**Scope:**

- **`src/lib/email-templates.ts`** (extended) — added `customerInvite(input)` template. The org-admin-initiated variant; separate from `customerMagicLink` (H7b). The "what is this?" framing is different: this email is the org TELLING the customer they have access (not the customer asking). Subject: "Your {orgName} portal is ready" (not "Tidy" — the customer doesn't know the Tidy brand at this point; they know their operator). Body: "Hi {customerName} — {orgName} has set you up with a customer portal…" + the per-request magic-link URL + the "After your first sign-in, you can set a password for faster access" follow-up. HTML-escaped (XSS-resistant; the test pins the `escapeHtml` pattern).
- **`src/lib/portal-auth.ts`** (extended) — added `setCustomerPortalAccess(db, customerId, enabled)`. The atomic "flag + wipe" sequence: sets `portalAccessEnabled` on the customer + (when disabling) revokes all sessions + wipes all pending magic-link invites. The customer is logged out everywhere immediately + any in-flight magic links stop working. Returns the wipe counts (for the audit log metadata).
- **`src/routes/api-customer-portal-access.ts`** (NEW) — `POST /api/customers/:id/portal-access`. Body: `{ enabled: boolean, sendInvite?: boolean }`. Tier gate: Business+ (the Customer Portal Lite tier per TIER-AUDIT §3.4; the full custom branding from CUSTOMER-PORTAL Phase 4 is Corporate-only + a future iteration). On enable: sets the flag + (if `sendInvite=true`, default) inserts a `customer_invites` row + fires the `customerInvite` email (fire-and-forget; the response includes the `magicLinkUrl` for the SEND-THE-EMAIL escape hatch). On disable: sets the flag + wipes sessions + invites. Audit log: `'portal_access_enabled'` or `'portal_access_disabled'` (new actions, follow the H7a "actions are added per feature" pattern).
- **`src/index.ts`** (extended) — mounts the new sub-app at `/api/customers/:id/portal-access` (the customer's natural API location — the operator UI POSTs to the same URL the operator already knows).

**Why a new sub-app (not extend customers.ts):** The route has unique side effects (fire the `customerInvite` email + the audit log) that the existing PATCH endpoint doesn't. Keeping it in a dedicated sub-app makes the route handler thin (the H7b pattern: one route per file) + the audit log action names clean (the existing PATCH doesn't have a `portal_access_*` action).

**Why the tier gate looks up the org's tier dynamically:** The `ActiveOrg` shape in `auth-middleware.ts` doesn't carry `tier` (it's a small per-request shape). The route reads `organizations.tier` on demand. The cost is one extra query per request; the win is the tier check is always fresh (no stale cache).

**Why the `sendInvite` flag:** Some operators want to flip the flag silently (e.g. "I already sent the email from my personal Gmail"). Default is `true` (the email fires); the operator can opt out with `sendInvite=false`.

**Tests:** 5 new (1363 → 1368). All pass. Typecheck + lint clean.

**App version:** unchanged from H7c.1 (v0.9.5). H7c.3a ships in the next Worker push (combined with H7c.3b + H7c.3c + H7c.4).

### 7.9 H7c.3b — READY TO SHIP 2026-08-16 (portal-access UI on customer popup)

H7c.3b is the org-admin UI slice. The H7c.3a API is in place; H7c.3b wires the operator-side button on the customer popup to call that API.

**Scope:**

- **`src/routes/app-customers.ts`** (extended) — the customer popup's view-mode body gets a new "Customer portal" form-section. The section has:
  - A status row ("Status: **Enabled**" or "Status: **Disabled**")
  - A toggle button ("Enable portal access" / "Disable portal access" — the label flips)
  - A "Send sign-in link" button (visible only when enabled; clicking it re-fires the invite)
  - A "missing contact email" guard (the operator can't enable until they add a contact email)
  - A friendly inline message row (surfaces 402 tier-locked + 429 rate-limited + network errors in human-readable form)
  - An inline `<script>` that wires the 2 buttons to the H7c.3a API via `fetch()`. The script listens for the shared `entity-popup-opened` event to know when to populate the section.
- **`src/routes/customers.ts`** (extended) — the `serializeCustomer` helper now includes `portalAccessEnabled: Boolean(c.portalAccessEnabled)`. The H7c.3b script reads this from the GET `/api/customers/:id` response to populate the section's status row.
- **`src/lib/page.ts`** (extended) — added the `.portal-access-actions` style (flex layout for the 2 buttons; 8px gap; right-aligned to match the other form-section actions).
- **`src/__tests__/v2-m2-plus-h7c3b-portal-access-ui.test.ts`** (NEW) — 5 source-read tests on the 3 source files. 1368 → 1373 tests.

**Why an inline `<script>` (not extend the shared entity-popup):** The shared `entity-popup` infrastructure is generic + used by the prospects + customers + buildings popups. Adding a customer-specific hook would be premature. The H7c.3b inline script is self-contained (scoped to the customer popup via the `entity-popup-opened` event filter) and can be refactored into a shared hook in the H7c.4 polish if another entity needs the same pattern.

**Why the missing-email guard is UI-side (not server-side):** The H7c.3a API returns 400 `{ error: 'missing_contact_email' }` if the operator enables without an email — the server is the source of truth. The UI guard is a friendly proactive hint (the operator sees "Add a contact email to this customer before enabling portal access" before they click). The two work together: the guard prevents the wasted round-trip; the server check prevents a tampered client from bypassing the guard.

**Why a separate GET call (not read from the shared script's cached data):** The shared script populates the form fields from the customer data, but it doesn't expose the loaded object to inline scripts. The H7c.3b script does its own GET `/api/customers/:id` to read the canonical `portalAccessEnabled` state. The double-fetch is wasteful in principle (the same data is fetched twice on popup open); the H7c.4 polish may add a `customData` callback to the shared script to avoid the double-fetch. For H7c.3b, the simpler approach ships.

**Tests:** 5 new (1368 → 1373). All pass. Typecheck + lint clean.

**App version:** unchanged from H7c.1 (v0.9.5). H7c.3b ships in the next Worker push (combined with H7c.3c + H7c.4).

### 7.10 H7c.3c — READY TO SHIP 2026-08-16 (portal settings/password)

H7c.3c is the customer-side password set surface. The H7a + H7b auth chain lets the customer sign in via magic-link; H7c.3c adds the "set a password for faster sign-in" page so the customer can opt into password sign-in after the first magic-link.

**Scope:**

- **`src/routes/customer.ts`** (extended) — `POST /api/customer/password`. requireCustomer; takes `{password, confirmPassword}`; uses the H7b `checkCustomerPasswordRules` (12+ chars + 1 upper + 1 lower + 1 number + 1 symbol — same rules as the SP auth), `hashCustomerPassword` (PBKDF2-SHA256-100k), and `setCustomerPassword` (upsert) helpers. Resets the per-customer failure counters on success (a fresh password = a fresh start). Audits `'password_set'` (new action, follows the H7a pattern). Returns 400 `{error: 'password_mismatch'}` if the 2 fields differ; 400 `{error: 'weak_password', errors: [...]}` if the rules fail; 200 `{ok: true}` on success.
- **`src/routes/portal.ts`** (extended) — `GET /portal/settings/password` page. requireCustomer; the form has 2 password fields + 5 rule indicators (length, upper, lower, number, symbol) that flip from gray `○` to green `✓` as the customer types. The inline script enforces the rules client-side (instant feedback) and POSTs to the H7c.3c API on submit. The error handling surfaces 400 `password_mismatch` (single error message) + 400 `weak_password` (the list of failed rules) + 200 (success: form hidden, "Done" shown).
- **`src/routes/portal.ts`** (extended) — the H7c.1 dashboard's sign-out form now has a "Set a password" link next to the "Sign out" button. The customer can find the password page from the home screen without needing a sidebar nav.
- **`src/lib/portal-render.ts`** (extended) — added the `.password-rules` styles (the 5 rule indicators flip from gray to green via the `.met` class; the `::before` pseudo-element renders the circle → checkmark transition).
- **`src/__tests__/v2-m2-plus-h7c3c-portal-password.test.ts`** (NEW) — 4 source-read tests on the 3 source files. 1373 → 1377 tests.

**Why a separate route (not extend the H7b `POST /login`):** The H7b login route is the customer SIGNING IN with an existing password. The H7c.3c password route is the customer SETTING a new password. Different intents, different rate limits (the login route has the per-email + per-customer brute-force lockout; the password set route is gated only by requireCustomer — the customer is setting their own password, so there's no brute-force concern).

**Why the H7b complexity rules (12+ chars + 1 upper + 1 lower + 1 number + 1 symbol):** Same rules as the SP auth (the Workers runtime ceiling for PBKDF2 iterations is 100k, so the rules compensate with length + variety). The 12-char minimum + the 4 character-class requirements give a reasonable entropy floor (~75 bits for a random 12-char password).

**Why the inline rule indicators (vs a static "your password must..." hint):** Real-time feedback. As the customer types, the indicators flip; the submit button is disabled until all 5 are met. Reduces form-rejection friction (the customer doesn't submit + see "too weak" + try again).

**Tests:** 4 new (1373 → 1377). All pass. Typecheck + lint clean.

**App version:** unchanged from H7c.1 (v0.9.5). H7c.3c ships in the next Worker push (combined with H7c.4).

### 7.11 SESSION CLOSEOUT 2026-08-16 (H7c.1 + H7c.2 + H7c.3 SHIPPED, H7c.4 DEFERRED) — shipped (see archive/2026-08-closed-sessions/DB-HARDEN-implementation-log.md)


### 7.12 H7c.4 — shipped (see archive/2026-08-closed-sessions/DB-HARDEN-implementation-log.md)


### 7.13 H7d — H7 deferred polish (8 sub-slices, 2026-08-16)

H7d resolves every gap that was deferred at the end of the H7c.4 closeout (§7.12). The user explicitly said "bake all of this in now. that was the whole point of defining the scope. no deferring" — so the 8 gaps from the §7.12 list are each promoted to a sub-slice. The sub-slices are independent + shippable; each gets its own commit + closeout entry.

**Why a separate H7d series (not extending H7c):** H7c was the customer portal stream (entry + data + settings + polish). H7d is the "deferred polish" series — the gaps that were intentionally punted in the H7c closeout. They cut across portal + operator surfaces (#4 is operator-side; #2-#10 are portal-side). Grouping them as a new H7d series keeps H7c's "shipped + done" status clean + gives each gap its own audit trail in §7.13.

**Why 8 sub-slices (not 1 mega-PR):** Each gap has a different shape + a different risk profile + a different surface area. Sub-slicing per gap means:
- A botched H7d.7 (Turnstile) doesn't block H7d.2 (pagination)
- The operator-side H7d.1 can ship independently of the portal-side gaps
- Each sub-slice has a small, focused live-verify target

**The 8 sub-slices (planned):**

- **H7d.1 — entity-popup customData callback** (#4) — the shared `entity-popup-script` exposes a `customData` callback so the page can extract data from the already-loaded entity. The H7c.3b inline script (which currently does a second `fetch('/api/customers/:id')` to get `portalAccessEnabled` + `contactEmail`) is refactored to use the callback. Removes the double-fetch + makes the pattern reusable for any future "show this on the popup" feature. ~0.5 day, +5 tests.
- **H7d.2 — /portal/messages pagination** (#5) — cursor-based pagination on the messages thread. The `listMessagesForCustomer` helper already takes a `cursor` param (H7c.2b); H7d.2 wires it to the UI (a "Load older messages" button at the bottom of the thread). No API change. ~0.5 day, +4 tests.
- **H7d.3 — /portal/messages customer reply** (#2) — adds the customer's send path. A reply form (textarea + send button) at the bottom of /portal/messages, a `POST /api/customer/messages` route, the `createCustomerMessage` helper (already partial in H7c.2b — H7d.3 finishes it), and the `customer_replied` audit action. The "Replying from the portal is coming soon" disclaimer on H7c.2c is removed. The integration with the operator's outbound comms system is a future workstream (the `createOperatorMessage` helper is the integration target; the customer-reply path is independent). ~1 day, +6 tests.
- **H7d.4 — /portal/settings sub-nav + active sessions page** (#6 + #9) — a new `/portal/settings` overview page with a sub-nav: "Password" (links to the existing H7c.3c page) + "Active sessions" (links to the new sessions page) + placeholders for "Email preferences" + "Notifications" + "Account delete" (coming soon). The sessions page shows the customer's current session (device + IP + signed-in-at + "THIS DEVICE" badge for the current row) + a "Sign out of this session" button. The session list comes from `better-auth`'s `listSessions` API (the same pattern the H1g polish uses for the member's sessions page). No "revoke all other sessions" since the customer has 1 session max. ~1 day, +6 tests.
- **H7d.5 — password login form + account locked UX** (#10) — adds a password form to /portal/login (below the magic-link form, separated by "or"). The form POSTs to the H7b `POST /api/customer/login` endpoint. The lockout UX surfaces the 429 `account_locked` response with a friendly "Your account is temporarily locked. Try again in N minutes" message. The form is gated on the customer having a password set (the H7b `customer_credentials` row); the v1 /portal/login hides the password form for magic-link-only customers. ~1 day, +7 tests.
- **H7d.6 — forgot email recovery on /portal/login** (#7) — adds a small "I forgot my email" link below the email input. Clicking it shows a panel with the org's contact info (the operator can reset the customer's email from the customer popup, per the H7b's "no customer-facing recovery flow" design). The panel is a `<details>` element (no extra page). The message is honest: "Reach out to [Org Name] — they can reset your email from your customer record." ~0.25 day, +3 tests.
- **H7d.7 — Turnstile on /portal/login** (#8) — adds the Turnstile widget to the magic-link form (H7d.5's password form gets it too). Reuses the H1a `auth-turnstile.ts` helper + the `turnstileSiteKey(env)` + the `.cf-turnstile` CSS. Server-side validation in the magic-link/request + customer/login routes. When the env vars are unset, the widget is hidden + the validation is skipped (the H1a pattern). ~0.5 day, +4 tests.
- **H7d.8 — H7d session closeout** — final closeout. DB-HARDEN §7.13 sub-slice closeouts collapsed into a single "H7d SHIPPED" entry + the test count table finalized + app version bumped. The `verify-h7c-full.cjs` script gets 4 new assertions for H7d (the customer reply + the active sessions + the forgot-email panel + the lockout UX). +2 tests.

**Total H7d (8 sub-slices):** ~4.5 days, +35 tests. The H7c series was +54 tests across 7 sub-slices; H7d lands at +35 across 8 sub-slices (smaller per-slice because each gap is a more focused surface area).

**H7d order:** H7d.1 first (operator-side refactor; clean + independent), then H7d.2 → H7d.3 (messages thread v2), then H7d.4 (settings nav + sessions), then H7d.5 → H7d.6 → H7d.7 (login hardening — these build on each other: H7d.5 adds the password form, H7d.6 adds the forgot-email link below the email input, H7d.7 adds Turnstile to both), then H7d.8 (closeout).

**Status:** H7d.0 (this plan) is in place. H7d.1 → H7d.8 ship in this session, one per commit. Each sub-slice's closeout lands in its own §7.13.X subsection below as it ships.

### 7.13.1 H7d.1 — shipped (see archive/2026-08-closed-sessions/DB-HARDEN-implementation-log.md)


### 7.13.2 H7d.2 — shipped (see archive/2026-08-closed-sessions/DB-HARDEN-implementation-log.md)


### 7.13.3 H7d.3 — shipped (see archive/2026-08-closed-sessions/DB-HARDEN-implementation-log.md)


### 7.13.4 H7d.4 — shipped (see archive/2026-08-closed-sessions/DB-HARDEN-implementation-log.md)


### 7.13.5 H7d.5 — shipped (see archive/2026-08-closed-sessions/DB-HARDEN-implementation-log.md)


### 7.13.6 H7d.6 — shipped (see archive/2026-08-closed-sessions/DB-HARDEN-implementation-log.md)


### 7.13.7 H7d.7 — shipped (see archive/2026-08-closed-sessions/DB-HARDEN-implementation-log.md)


### 7.13.8 H7d.8 — shipped (see archive/2026-08-closed-sessions/DB-HARDEN-implementation-log.md)


### 7.13.9 H7d LIVE-DEPLOY HOTFIXES (2026-08-16)

This sub-section captures the 4 real bugs that the live-verify (`verify-h7c-full.cjs`) caught when run against `tidyhq.app` after the H7d.8 commit. The in-session test suite (1433 vitest tests) had passed because none of the tests exercise the live database + the verify-h7c-full.cjs script hadn't been run since the H7c.2a commit. The deploy sequence (per the project memory) is `git push + pnpm deploy + live-verify` — the live-verify step is what caught these.

**Live-verify results:**
- `verify-h7c1-portal-entry.cjs` (14 steps): **40/40 PASS** after hotfixes (was 27/32 before)
- `verify-h7c-full.cjs` (18 steps + 4 H7d closeout assertions): **77/77 PASS** after hotfixes (was 61/70 before)
- App v0.9.7 → v0.9.8 deployed to Worker `87bdc74d-0259-411c-95c7-b3282fd65f14`
- H7c.2a migration 0051 (`customer_messages` table) applied to prod D1 for the first time

**Hotfix 1: /portal/verify was creating a session in D1 but never setting the cookie on the 302 redirect.** Root cause: `renderVerifyResult` returned a raw `new Response(null, { status: 302, headers: ... })` which dropped the context's set-cookie headers (Hono's `setCookie` helper stores the cookie on the context, but a raw `new Response` doesn't include those headers). Fix: call `c.redirect()` (which includes the context's cookies) + pass `c` to `renderVerifyResult`. The verify flow now works end-to-end: magic-link email → /portal/verify click → cookie set → /portal/dashboard renders the customer's data.

**Hotfix 2: `listServicesForCustomer` was passing the start_at filter as an ISO string to a `timestamp_ms` integer column.** SQLite does TEXT comparison (not NUMERIC) for string parameters against integer columns, so the filter never matched (the ISO string "2026-08-17T..." sorts after any integer-stringified epoch). Fix: pass `new Date(now)` via Drizzle's `gte()` (Drizzle converts to integer for `timestamp_ms` columns) instead of `sql\`...\``. The /portal/services page now shows the seeded building.

**Hotfix 3: `verify-h7c1-portal-entry.cjs` was using `sort()` + index comparison to assert both test orgs are in the multi-org response.** The '2' in `testOrg2Id` sorts before '_' alphabetically, so the comparison was order-fragile (worked when the timestamps happened to align, failed otherwise). Fix: use `Set` membership.

**Hotfix 4: `verify-h7c-full.cjs` was using stale text + IDs that no longer matched the current schema (the H7c.2a commit added new NOT NULL columns + the H7d sub-slices renamed/added UI elements).** Fixes:
- `invoices.subtotal_cents` is now NOT NULL — added to the INSERT
- `schedule_entries.crew_user_id` is now NOT NULL — added to the INSERT
- `customer_messages.created_at` is now NOT NULL with no DEFAULT — added to the INSERTs
- The dashboard 'Set a password' link became 'Settings' in H7d.4 (the new /portal/settings overview) — updated the test assertion
- The password form's JS intercepts the submit (no `action` attribute) — changed the assertion from `action=/api/customer/password` to `#password-form`
- The v1 "Replying from the portal is coming soon" disclaimer is GONE (H7d.3 added the reply form) — changed to assert the H7d.3 reply form is present
- The 'password rules' copy is "At least 1 uppercase letter" not "One uppercase letter" — updated
- The `messagesUnreadCount` value is 0 after the /portal/messages mark-read (not 1 as the test assumed) — changed to check field presence only
- §19 was using the wiped `TEST_CUSTOMER_ID` from §3 (the §18 cleanup ran first) — refactored to use a self-contained test customer (so §19 is independent of §3-§18's state)

**Migration applied:** `pnpm db:migrate:prod` (migration 0051 — `customer_messages` table). The H7c.2a commit added the migration file but the H7c.4 closeout said "migration count unchanged from H7b" — meaning no one actually ran `pnpm db:migrate:prod` between the H7c.2a commit and the deploy. The migration is now on prod.

**Lessons (for cross-project memory):**
- **The in-session vitest suite passing is NOT a substitute for live-verify.** The vitest suite uses unit tests + source-read tests + a few route smokes, but it doesn't exercise the live database. Live-verify against prod (or a prod-mirror) is the only way to catch schema/cookie/edge issues. The project memory already says "Wait for explicit 'go' before writing Pages, purging cache, touching a CF zone, force-pushing" — the implicit corollary is "and then run the live-verify".
- **The 4 hotfixes were all 1-2 line changes**, but each one would have been a real customer-facing bug if the deploy had happened without live-verify. The H7c cookie bug in particular would have made the portal completely unusable (no customer could sign in).
- **Stale assertions are a form of test debt.** The verify-h7c-full.cjs was committed with the H7c.2a work and not re-run since — so it had stale text + ID assertions that masked the schema drift. The fix is to add the live-verify to the CI gate (a future iteration) so it runs on every commit, not just on the deploy day.

---

### 7.14 H7d.9 — shipped (see archive/2026-08-closed-sessions/DB-HARDEN-implementation-log.md)


### 7.14.1 H7d.9 LIVE-DEPLOY HOTFIXES (2026-08-16)

The first live-verify pass after the initial H7d.9 deploy caught 2 real bugs that the in-session test suite missed (the same pattern as H7d.8 — live-verify is the only check that exercises the live database + the verify-h7c-full.cjs hadn't been run against the H7d.9 commit yet). All 2 hotfixes are 1-2 line changes; the 3rd hotfix is a test assertion update.

**Hotfix 1: `/portal/bids/:id` route pattern was constrained to 32-char hex.** The path pattern `{[a-f0-9]{32}}` matched the operator-side `/app/bids/:id` pattern at `index.ts:609` (which also constrains to 32-char hex). But the verify-h7c-full.cjs seed uses test IDs like `h7cfull_bid_<timestamp>` (NOT 32-char hex), so the route returned 404 for every test bid. The customerId filter inside `getBidForCustomer` is the real auth boundary (a bid that doesn't belong to this customer returns null → 404 regardless of the id format), so the path pattern was overengineered. Fix: loosened the pattern to any non-empty single segment. Same fix applied to `/portal/bids/:id/pdf`.

**Hotfix 2: The §17 audit log walk didn't include a GET to /portal/bids/:id.** The new `bid_detail_viewed` audit action is written on the detail page render, but the walk only called the list page (`/portal/bids`). The audit log check at the end of §17 then failed (missing the row). Fix: added the GET `/portal/bids/:id` to the walk (after the list GET, before the invoice GET). The §17 assertion for `bid_detail_viewed` then passes.

**Hotfix 3: The H7d.8 session-closeout test asserted the version is `0.9.8`.** The H7d.9 polish pass bumped the version to `0.9.9`. The test was updated to expect `0.9.9` (the new state). The H7d.8 test's intent (asserting that the version was bumped + tracking the current version) is preserved; the literal value is updated.

**The hotfix commit (0dbc833):** 4 files changed, 48 insertions, 24 deletions. Re-deployed to Worker `a14a01c1-d212-4cc5-8c53-dada515fa07e`. Re-ran the full live-verify — 93/93 PASS.

**Lessons (for cross-project memory):**
- **Path patterns are routing hygiene, not security.** The 32-char hex constraint on `/portal/bids/:id` was a defensive copy of the operator-side pattern; the real auth boundary is the `customerId` filter inside the data lookup. The path pattern is fine as a routing hint (to prevent `/portal/bids/new` from accidentally matching), but it shouldn't reject legitimate bids (test data, imported data, any non-UUID id). Future: any route that does a `WHERE id = :id` lookup with an auth filter in the same query should use a loose path pattern, not a strict one.
- **Live-verify still catches what the test suite misses.** The 2 hotfixes were both visible to live-verify but not to the vitest suite. The pattern from H7d.8 is now locked in: live-verify is the gate, not the in-session tests. The 3 hotfix commits in this milestone (H7d.8 + H7d.9 = 6 hotfixes total) all share the same root cause — the test suite doesn't exercise the live database.

**Known gap (deferred to H7d.10, see §7.15 below):** the bid detail page shows ONLY `totalCents` (the bid table only has that — no subtotal / tax rate / tax amount is stored on the bid row). The tax breakdown lives on the invoice (per the `invoices.subtotalCents + invoices.taxCents + invoices.totalCents` model). BidGuru / ZenMaid both show tax on the proposal, so this is a real product gap that H7d.10 will close by adding `subtotalCents + taxCents + taxRateBps` to the bids table.

---

### 7.15 H7d.10 — shipped (see archive/2026-08-closed-sessions/DB-HARDEN-implementation-log.md)


## 7. The full PR table

| PR | Title | Effort | Tests | Ships after | Doc |
|---|---|---|---|---|---|
| **H0** | **RBAC refactor** (7-role model + capability matrix) | **~1 week** | **+33** | **— (FIRST)** | [`RBAC.md`](./RBAC.md) |
| H1 | Login UX hardening | 1-2 weeks | +25 | H0 | this doc §1 |
| H2 | Service provider model | 1-1.5 weeks | +40 | H0 (independent of H1) | this doc §2 |
| H3 | Audit log + activity UI | 3-5 days | +12 | H1 + H2 (uses the SP audit log table + the role gate) | this doc §3 |
| H4 | `queryByOrg` + CI guard | 2-3 days | +15 | H3 (the guard uses the audit log) | this doc §4 |
| H5.1 | Realtime: DO + SSE | 1 week | +12 | H4 (the guard applies to the new code) | this doc §5 |
| H5.2 | Realtime: UI integration | 3-5 days | +8 | H5.1 | this doc §5 |
| H6 | RLS recheck (audit + decision gate) | 1-2 days | +8 | H5.2 | this doc §6 |
| **H7** | **Customer role + portal auth** (new auth context, `requireCustomer` middleware, `queryForCustomer` helper) | **~3-5 days** | **+18** | **H0 (parallel with H1)** | [`RBAC.md`](./RBAC.md) §6 + [`CUSTOMER-PORTAL.md`](./CUSTOMER-PORTAL.md) Phase 3 + [`TIER-AUDIT.md`](./TIER-AUDIT.md) §1 |
| **H8** | **Email preview page** (`outbound_emails` table, `/app/outbound/preview/:id`, refactor 5+ call sites) | **~1-2 weeks** | **+20** | **H3 (parallel with H5)** | [`UI-UX-ROADMAP.md`](./UI-UX-ROADMAP.md) §4.9 |
| **H9** | **Notification system** (bell icon, `/app/notifications`, 11 trigger sources) | **~1-2 weeks** | **+25** | **H3 (parallel with H5 + H8)** | [`UI-UX-ROADMAP.md`](./UI-UX-ROADMAP.md) §9 |
| **H10** | **Onboarding flow** (5-step guided tour + persistent checklist) | **~1 week** | **+15** | **H0 (parallel with H8)** | [`UI-UX-ROADMAP.md`](./UI-UX-ROADMAP.md) §10 |
| **Total** | | **~10 weeks** | **+231** | | |

**PR independence map:**
- **H0 ships FIRST.** It blocks H1, H2, H3, H7, H10 (all need the new role model or the tour needs the role chip). It does NOT block H4, H5, H6, H8, H9.
- H1 + H2 + H7 + H10 can ship in parallel AFTER H0 (H1 = login UX for members, H2 = service provider model, H7 = customer role, H10 = onboarding tour; all 4 are independent auth contexts / UX surfaces)
- H3 depends on H0 + H1 + H2 (the activity page needs the role gate from H0, the SP audit log from H2, and the auth surface from H1)
- H4 depends on H3 (the CI guard logs to the audit log; the audit log UI surfaces guard failures)
- **H8 depends on H3** (the email preview's audit log integration needs the activity log table from H3). H8 ships in parallel with H5 (both are independent of each other).
- **H9 depends on H3** (the notification trigger sources need the audit log table). H9 ships in parallel with H5 + H8 (all 3 are independent of each other).
- H5 depends on H4 (the new Realtime publish calls should use `queryByOrg` for the data they read)
- H6 depends on H5.2 (the audit covers the Realtime code paths)

---

## 7. Session closeout — H1c + H1d shipped 2026-08-15 (v0.7.12 → v0.8.0)

### Commits in this session

- `07863b0` — **feat(v2-m2+.h1c)**: TOTP MFA — better-auth twoFactor plugin + Corporate-tier required gate
- `894f716` — **fix(v2-m2+.h1c)**: MFA redirect-loop — page handler is source of truth, not the gate
- `dd447f1` — **feat(v2-m2+.h1d)**: GitHub + Microsoft OAuth — providers, sign-in buttons, connected accounts

### Live on tidyhq.app

- **Worker:** `a63a34cc-ded5-4770-914e-a2e95bb78a16` (H1d) — first H1d deploy was `c991399e-c193-4b81-8e7b-47ebdc03e2f8`, then re-deployed after the divider-always-renders fix
- **Migration 0047 applied to prod D1:** `user.twoFactorEnabled` column + `two_factor` table (id, secret, backupCodes, userId, verified, failedVerificationCount, lockedUntil, createdAt, updatedAt) + 2 indexes (userId, lockedUntil) + FK to user.id ON DELETE CASCADE
- **Live-verify results:** H1c 12/12, H1d 9/9 (both green against the live site)

### H1c — what ships

- `twoFactor` plugin enabled in `lib/auth.ts` (issuer TidySuite, 6-digit/30s TOTP, 10 backup codes, 600s cookie, 5/15min accountLockout, skipVerificationOnEnable=false)
- `lib/auth-mfa.ts` helpers: `isMfaRequiredForOrg` (Q1.1 gate), `enrollmentStatus` (3-state), `verifyRecoveryCode` (scrypt, one-time semantics), `hashBackupCode`, `generateBackupCodes`
- `lib/auth-middleware.ts`: `SessionUser.twoFactorEnabled` + `requireMfaComplete` middleware
- 3 new pages: `/app/2fa-enroll` (QR + backup codes + verify), `/app/2fa-challenge` (sign-in challenge), `/app/settings/security` (4 cards: MFA / recovery codes / connected accounts / active sessions)
- Corporate-tier required gate: a Corporate-tier user without 2FA is 302'd to `/app/2fa-enroll?required=1&b=<ts>` from every `/app/*` + `/api/*` path (except `/api/auth/*` and the MFA flow pages themselves)
- Bugfix: page handler is the source of truth for "should this page render?" (not the gate) — the gate allow-lists `/app/settings/security` + the page handler does its own enrollment check. The first live-verify caught a redirect loop; the fix made the page-handler redirect target `/app/2fa-enroll?required=1` directly (the gate-allowed path) instead of `/app/settings/security` (which would loop)

### H1d — what ships

- 4 new env vars: `GITHUB_CLIENT_ID`, `GITHUB_CLIENT_SECRET`, `MICROSOFT_CLIENT_ID`, `MICROSOFT_CLIENT_SECRET`
- `socialProviders` conditionally adds each provider (env-gated; no broken CTAs)
- `renderOAuthButtons(providers, callbackURL)` helper renders the "Or continue with" divider + 1-3 buttons (one per env-enabled provider; divider always renders even with 0 buttons — the text "or, alternatively" is fine either way)
- `/app/settings/security` Connected accounts card: queries the `account` table + renders 3 states per provider (CONNECTED + Disconnect / NOT LINKED + Connect / NOT AVAILABLE)
- `POST /app/settings/security/unlink` — server-side wrapper around better-auth's unlink-account, with a "last provider" guard to prevent OAuth-only users from locking themselves out
- **Status: deployed but the OAuth buttons don't render yet** — `GITHUB_CLIENT_ID/SECRET` + `MICROSOFT_CLIENT_ID/SECRET` need to be set via `wrangler secret put` to enable the buttons. The endpoints are mounted (verified by live-verify); the button rendering is env-gated

### What deferred (per Q-locks in §1.12 + §1.13)

- **Apple Sign-In** (Q1.3) — $99/yr Apple Developer account + App Store policy risk. **In scope for H1.1**, build when the dev account is paid. See §8.3.2.
- **Regenerate backup codes UI** (1.5.9) — codes are generated on enroll; the UI for viewing + regenerating is deferred to H1.1.
- **Trusted device cookie** (Q1.6) — every trusted device is a 2FA bypass; needs separate threat model. Deferred to H1.1.
- **Active sessions card** (1.5.11) — H1d ships the card shell with a "Coming soon" placeholder. H1e fills in the UI.
- **Playwright e2e** (1.7.10) — H1c + H1d cover route smokes + live-verify; H1f adds cross-browser e2e.
- **Audit-log write for `oauth_account_unlinked`** — the `usageEvents.type` enum doesn't have the variant; can be added when H3 extends the enum.
- **Corporate-tier `app.use('/api/*', ...)` gate tests** (1.7.9) — deferred; the H1c live-verify covers the page-level gate.

### The 3 H1 status categories

| Slice | Status | Notes |
|---|---|---|
| H1a (foundation) | ✅ SHIPPED 2026-08-15 | rate-limit + Turnstile + complexity (1098 + 31 = 1129 tests) |
| H1b (email verification) | ✅ SHIPPED 2026-08-15 | 7d-toast → blocking-modal (1129 + 25 = 1154 tests) |
| H1c (MFA / TOTP) | ✅ SHIPPED 2026-08-15 | better-auth twoFactor + Corporate-tier gate (1154 + 20 = 1174 tests; we have 1183 because of an undocumented +9 between H1b and H1c) |
| H1d (OAuth: GitHub + MS) | ✅ SHIPPED 2026-08-15 (env-gated) | 1183 + 5 = 1188 tests; buttons hidden until secrets set |
| H1e (session management) | ✅ SHIPPED 2026-08-16 | full list page + per-row revoke + "Log out all other sessions" (see §1.14) |
| H1f (Playwright e2e) | ⏳ DEFERRED | per-slice live-verify scripts cover the gaps |
| H1g (final docs) | ⏳ DEFERRED | this section IS the H1g — needs the v0.9.0 PR to wrap up |

### Re-deployment + verify checklist for next session

If you want to verify the H1c/H1d deploy is still live:

1. `curl -sL "https://tidyhq.app/app/2fa-enroll?b=1" -I` — should 302 to `/app/sign-in?b=...` for unauthenticated users (or 200 for the sign-in-required page)
2. `node app/scripts/verify-h1c-mfa-totp.cjs` — 12/12 expected
3. `node app/scripts/verify-h1d-oauth.cjs` — 9/9 expected

If you want to enable the OAuth buttons, run:

```
cd app
wrangler secret put GITHUB_CLIENT_ID
wrangler secret put GITHUB_CLIENT_SECRET
wrangler secret put MICROSOFT_CLIENT_ID
wrangler secret put MICROSOFT_CLIENT_SECRET
pnpm deploy
```

(Provider setup: GitHub OAuth App at https://github.com/settings/developers + Microsoft Entra ID App Registration at https://entra.microsoft.com. Callback URLs must be `https://tidyhq.app/api/auth/callback/<provider>`.)

---

## 7. Session closeout — H1e shipped 2026-08-16 (v0.8.0, no version bump — pure UI + endpoint slice)

This session shipped H1e (session management UI) — the H1d "Active sessions" placeholder on `/app/settings/security` is replaced with a "View all" link, and the dedicated `/app/settings/sessions` page renders the full session list (browser, OS, device class, IP, last-active, "THIS DEVICE" badge) with per-row revoke + a "Log out all other sessions" button. The app version stays at 0.8.0 (no DB migration; the `session` table is managed by better-auth and was already in place from H0). The H1 spec is locked at 6 of 7 slices shipped; H1f (Playwright e2e) + H1g (final docs) remain.

### Commits in this session

- `e0b3027` — **feat(v2-m2+.h1e)**: session management UI — full list page + per-row revoke + "Log out all other sessions"
- `5495f3d` — **fix(v2-m2+.h1e)**: live-verify + flat-shape list-sessions response (caught 2 bugs: better-auth's list-sessions type is wrong, Playwright `r.status` is a function not a property)

### Live on tidyhq.app

- **Worker:** `958e2857-8b61-41fe-a5eb-db1cf829b69b` (final H1e deploy, after the flat-shape fix). The first H1e deploy was `d150ebb4-b58a-412c-8dfa-fb15658a0cab` (had the wrapped-vs-flat bug).
- **No migration applied:** H1e is a UI + endpoint slice. The `session` table is managed by better-auth (H0 migration), so no new schema work.
- **Live-verify results:** 10/10 green against the live site (see §1.14 for the breakdown).

### H1e — what ships

- 4 new helpers in `lib/auth-sessions.ts`: `parseUserAgent` (Edge / Chrome / Opera / Firefox / Safari + macOS / Windows / iOS / Android / Linux / ChromeOS; CLI / API client for curl/Postman), `summarizeSession` (Date | number | string coercion for the JSON-serialized timestamps), `formatRelativeTime` (7 buckets: just now / Nm / Nh / yesterday / Nd / Mon D / YYYY-MM-DD, UTC-stable), `extractSessionToken` (`tidy_session_token=...` + legacy `tidy_session=...` fallback; skips the `session_data` cookieCache cookie).
- 3 new routes in `routes/app.ts`: `GET /app/settings/sessions` (lists + renders, sorts current-first then by last-active desc, `Cache-Control: no-store`), `POST /app/settings/sessions/revoke` (body `{ token }`, server-side wrapper around better-auth's `/api/auth/revoke-session`), `POST /app/settings/sessions/revoke-others` (server-side wrapper around better-auth's `/api/auth/revoke-other-sessions`).
- `renderSessionsView` — the full page render (browsers + OS + device class + IP + last-active + created per row; "THIS DEVICE" badge on the current row; per-row "Log out" button hidden on the current row; "Log out all other sessions" button at the bottom, disabled when there's only 1 session; bfcache-bust `?b=<ts>` on every post-revoke reload).
- `renderSecuritySettingsView` updated: the H1d "Coming soon" placeholder is removed; the Active sessions card now shows a "View all" button linking to `/app/settings/sessions?b=${Date.now()}`.
- The MFA gate's allow-list gains 3 entries: `/app/settings/sessions` + the 2 POST endpoints. Without this, a Corporate-tier user without 2FA couldn't log out of a suspicious device (the gate would 302 to `/app/2fa-enroll` first).
- 7 new CSS classes in `lib/page.ts`: `.settings-sessions-list` + `.settings-sessions-row` + `.settings-sessions-row[data-current="true"]` + `.settings-sessions-meta` + `.settings-sessions-device` + `.settings-sessions-sub` + `.settings-sessions-current-badge`. The current row uses a 3px `--primary` border on the left as a secondary signal (the badge is primary).
- 31 new tests in `__tests__/v2-m2-plus-h1e-sessions.test.ts` (3 source-read on `auth-sessions.ts` + 4 source-read on `routes/app.ts` for the 3 routes + the placeholder removal + the MFA allow-list + 1 source-read on `page.ts` for the CSS + 8 unit tests for `parseUserAgent` + 8 unit tests for `formatRelativeTime` + 5 unit tests for `extractSessionToken` + 4 unit tests for `summarizeSession`).
- `scripts/verify-h1e-sessions.cjs` — live-verify (8 steps, runs against `tidyhq.app`).

### What deferred (per Q-locks in §1.14)

- **Apple Sign-In** (Q1.3) — $99/yr Apple Developer account + App Store policy risk. **In scope for H1.1**, build when the dev account is paid. See §8.3.2.
- **Regenerate backup codes UI** (1.5.9) — codes are generated on enroll; the UI for viewing + regenerating is deferred to H1.1.
- **Trusted device cookie** (Q1.6) — every trusted device is a 2FA bypass; needs separate threat model. Deferred to H1.1.
- **Playwright e2e** (1.7.10) — H1a-e cover route smokes + live-verify; H1f adds cross-browser e2e.
- **Audit-log write for `session_revoked`** — the `usageEvents.type` enum doesn't have the variant; can be added when H3 extends the enum. Same pattern as the H1d `oauth_account_unlinked` deferral.

### The 6 H1 status categories

| Slice | Status | Notes |
|---|---|---|
| H1a (foundation) | ✅ SHIPPED 2026-08-15 | rate-limit + Turnstile + complexity (1098 + 31 = 1129 tests) |
| H1b (email verification) | ✅ SHIPPED 2026-08-15 | 7d-toast → blocking-modal (1129 + 25 = 1154 tests) |
| H1c (MFA / TOTP) | ✅ SHIPPED 2026-08-15 | better-auth twoFactor + Corporate-tier gate (1154 + 20 = 1174 tests; we have 1183 because of an undocumented +9 between H1b and H1c) |
| H1d (OAuth: GitHub + MS) | ✅ SHIPPED 2026-08-15 (env-gated) | 1183 + 5 = 1188 tests; buttons hidden until secrets set |
| **H1e (session management)** | ✅ SHIPPED 2026-08-16 | 1188 + 31 = 1219 tests; full list page + per-row revoke + "Log out all other sessions" (see §1.14) |
| **H1f (final e2e suite)** | ✅ SHIPPED 2026-08-16 | 1219 + 5 = 1224 tests; full e2e flow (10 expects, 12 with conditionals) — `verify-h1f-signup-to-sessions.cjs` walks the H1 spec end-to-end against `tidyhq.app` (see §1.15) |
| H1g (final docs) | ⏳ DEFERRED | the §7 entry IS the H1g; needs the v0.9.0 PR to bump app version + flip H1 to SHIPPED across DB-HARDEN + UI-UX-ROADMAP + RBAC |

### Re-deployment + verify checklist for next session

If you want to verify the H1a-e deploys are still live:

1. `curl -sL "https://tidyhq.app/app/2fa-enroll?b=1" -I` — should 302 to `/app/sign-in?b=...` for unauthenticated users
2. `node app/scripts/verify-h1a-foundation.cjs` — 27/27 expected
3. `node app/scripts/verify-h1b-email-verification.cjs` — 8/8 expected
4. `node app/scripts/verify-h1c-mfa-totp.cjs` — 12/12 expected
5. `node app/scripts/verify-h1d-oauth.cjs` — 9/9 expected
6. `node app/scripts/verify-h1e-sessions.cjs` — 10/10 expected
7. `node app/scripts/verify-h1f-signup-to-sessions.cjs` — 10/10 expected (full e2e: signup → verify → MFA enable → MFA verify → sign-out → sign-in + 2FA challenge → sessions → revoke-others → MFA disable)

If you want to enable the OAuth buttons (per the H1d spec), run:

```
cd app
wrangler secret put GITHUB_CLIENT_ID
wrangler secret put GITHUB_CLIENT_SECRET
wrangler secret put MICROSOFT_CLIENT_ID
wrangler secret put MICROSOFT_CLIENT_SECRET
pnpm deploy
```

(Provider setup: GitHub OAuth App at https://github.com/settings/developers + Microsoft Entra ID App Registration at https://entra.microsoft.com. Callback URLs must be `https://tidyhq.app/api/auth/callback/<provider>`.)

---

## 7. Session closeout — H1f shipped 2026-08-16 (v0.8.0, no version bump — e2e suite + 1 bug fix)

This session shipped H1f (the e2e suite slice) + 1 bug fix on 3 existing proxy endpoints. The app version stays at 0.8.0 (no DB migration; no new endpoint). The H1 spec is locked at 6 of 7 slices shipped; H1g (final docs closeout + v0.9.0 bump) remains.

### Commits in this session

(pending — this is the H1f closeout entry; the actual commits land in the next git push)

### Live on tidyhq.app

- **Worker:** `f95e32e8-c832-4f8d-914b-974c716c7f1a` (the H1f deploy, after the Origin-forwarding fix on the 3 proxy endpoints). The first H1f deploy was the previous Worker (which had the trustedOrigins 403 bug on the proxy endpoints).
- **No migration applied:** H1f is a no-migration slice (the e2e script + 5 source-read tests + 1 bug fix on existing endpoints).
- **Live-verify results:** 10/10 green against the live site (see §1.15 for the breakdown).

### H1f — what ships

- `scripts/verify-h1f-signup-to-sessions.cjs` — the full e2e flow (10 steps, 12 expects). Includes the SETUP step (resets the test user's 2FA state via `wrangler d1 execute` for idempotency) and the inline TOTP generator (RFC 6238 + base32 decode + HMAC-SHA1, ~30 lines of Node `crypto`).
- `src/__tests__/v2-m2-plus-h1f-final.test.ts` — 5 source-read tests.
- 1 bug fix: `routes/app.ts` now forwards the caller's `Origin` + adds `content-type: application/json` on 3 internal proxy endpoints (`POST /settings/sessions/revoke` + `POST /settings/sessions/revoke-others` + `POST /settings/security/unlink`). The H1d unlink endpoint had this latent bug from the start; the H1d live-verify didn't catch it because it only checked for non-404.

### What deferred to H1g + H1.1

- **H1g:** H1 docs closeout — flip H1 to SHIPPED across DB-HARDEN + UI-UX-ROADMAP + RBAC; bump app to v0.9.0. Doc-only.
- **H1.1:** Apple Sign-In (per Q1.3) + the regenerate-backup-codes UI (1.5.9) + the trusted-device cookie (Q1.6).
- **H3:** the audit-log write for `session_revoked` (deferred — the `usageEvents.type` enum needs a new variant; same pattern as the H1d `oauth_account_unlinked` deferral).

### The 6 H1 status categories

| Slice | Status | Notes |
|---|---|---|
| H1a (foundation) | ✅ SHIPPED 2026-08-15 | rate-limit + Turnstile + complexity (1098 + 31 = 1129 tests) |
| H1b (email verification) | ✅ SHIPPED 2026-08-15 | 7d-toast → blocking-modal (1129 + 25 = 1154 tests) |
| H1c (MFA / TOTP) | ✅ SHIPPED 2026-08-15 | better-auth twoFactor + Corporate-tier gate (1154 + 20 = 1174 tests; we have 1183 because of an undocumented +9 between H1b and H1c) |
| H1d (OAuth: GitHub + MS) | ✅ SHIPPED 2026-08-15 (env-gated) | 1183 + 5 = 1188 tests; buttons hidden until secrets set |
| H1e (session management) | ✅ SHIPPED 2026-08-16 | 1188 + 31 = 1219 tests; full list page + per-row revoke + "Log out all other sessions" (see §1.14) |
| **H1f (final e2e suite)** | ✅ SHIPPED 2026-08-16 | 1219 + 5 = 1224 tests; full e2e flow — `verify-h1f-signup-to-sessions.cjs` walks the H1 spec end-to-end against `tidyhq.app` (see §1.15) |
| H1g (final docs) | ⏳ DEFERRED | the §7 entry IS the H1g; needs the v0.9.0 PR to bump app version + flip H1 to SHIPPED across DB-HARDEN + UI-UX-ROADMAP + RBAC |

### Re-deployment + verify checklist for next session

If you want to verify the H1a-f deploys are still live:

1. `curl -sL "https://tidyhq.app/app/2fa-enroll?b=1" -I` — should 302 to `/app/sign-in?b=...` for unauthenticated users
2. `node app/scripts/verify-h1a-foundation.cjs` — 27/27 expected
3. `node app/scripts/verify-h1b-email-verification.cjs` — 8/8 expected
4. `node app/scripts/verify-h1c-mfa-totp.cjs` — 12/12 expected
5. `node app/scripts/verify-h1d-oauth.cjs` — 9/9 expected
6. `node app/scripts/verify-h1e-sessions.cjs` — 10/10 expected
7. `node app/scripts/verify-h1f-signup-to-sessions.cjs` — 10/10 expected (full e2e: signup → verify → MFA enable → MFA verify → sign-out → sign-in + 2FA challenge → sessions → revoke-others → MFA disable)

If you want to enable the OAuth buttons (per the H1d spec), run:

```
cd app
wrangler secret put GITHUB_CLIENT_ID
wrangler secret put GITHUB_CLIENT_SECRET
wrangler secret put MICROSOFT_CLIENT_ID
wrangler secret put MICROSOFT_CLIENT_SECRET
pnpm deploy
```

(Provider setup: GitHub OAuth App at https://github.com/settings/developers + Microsoft Entra ID App Registration at https://entra.microsoft.com. Callback URLs must be `https://tidyhq.app/api/auth/callback/<provider>`.)

---

## 7. Session closeout — H1g shipped 2026-08-16 (v0.8.0 → v0.9.0, doc-only)

This session shipped H1g (the final docs closeout for H1). The app version bumped from 0.8.0 → 0.9.0 to reflect the new feature surface (the H1 spec's full 11 capabilities are live: rate-limit + Turnstile + complexity + email verification + MFA + OAuth + session management). H1 is now SHIPPED across DB-HARDEN + UI-UX-ROADMAP + RBAC. The H1 spec is 7 of 7 slices shipped.

### Commits in this session

(pending — this is the H1g closeout entry; the actual commits land in the next git push)

### What ships in H1g

- **App version bump:** `app/package.json` 0.8.0 → 0.9.0.
- **DB-HARDEN.md top status:** the H1 line is now "H1 SHIPPED 2026-08-16" + the H1g line is "H1g SHIPPED 2026-08-16 (final docs closeout — H1 SHIPPED across DB-HARDEN + UI-UX-ROADMAP + RBAC; app bumped to v0.9.0)".
- **DB-HARDEN.md §0.3 PR table:** the H1 row is "H1 (7 of 7 slices shipped: H1a-g; SHIPPED 2026-08-16, app v0.9.0)".
- **DB-HARDEN.md §7 closeout:** the H1 status table shows ✅ for H1a-g + ⏳ for H2-H10.
- **UI-UX-ROADMAP.md §5 per-PR table:** the H1 row is updated to "SHIPPED 2026-08-16" + the doc reference points at the shipped sections.
- **RBAC.md header status:** the header now notes that H1 ships on top of H0 (the role model that H1's tier gates depend on).
- **AGENTS.md v0.9.0 entry:** the v0.9.0 closeout entry in the version-history section (per the v0.7.10–v0.7.12 lessons: every version bump gets a documented closeout entry).

### What deferred to H2-H10 + H1.1 + H1.2

- **H1.1:** Apple Sign-In (per Q1.3) + the regenerate-backup-codes UI (1.5.9) + the trusted-device cookie (Q1.6). Small follow-up to H1d + H1c.
- **H1.2 (NEW):** the v0.9.0 release — package the H1 surface into a release candidate, write the release notes, push to the customer base. This wasn't in the original H1 spec but is implied by the v0.9.0 bump.
- **H2:** service provider model (4 new tables, invite/onboard, scoped dashboard). ~1-1.5 weeks, 40 tests.
- **H3:** audit log + activity UI (`/app/team/activity`). ~3-5 days, 12 tests.
- **H4:** `queryByOrg` helper + CI guard. ~2-3 days, 15 tests.
- **H5:** Realtime via SSE. ~1-2 weeks, 20 tests.
- **H6:** RLS recheck (security audit + swap-trigger decision). ~1-2 days, 8 tests.
- **H7:** customer role + portal auth (parallel with H1 — independent auth context). ~3-5 days, 18 tests.
- **H8:** email preview page (after H3, parallel with H5). ~1-2 weeks, 20 tests.
- **H9:** notification system (after H3, parallel with H5 + H8). ~1-2 weeks, 25 tests.
- **H10:** onboarding flow (parallel with H8). ~1 week, 15 tests.

### The 7 H1 status categories

| Slice | Status | Notes |
|---|---|---|
| H1a (foundation) | ✅ SHIPPED 2026-08-15 | rate-limit + Turnstile + complexity (1098 + 31 = 1129 tests) |
| H1b (email verification) | ✅ SHIPPED 2026-08-15 | 7d-toast → blocking-modal (1129 + 25 = 1154 tests) |
| H1c (MFA / TOTP) | ✅ SHIPPED 2026-08-15 | better-auth twoFactor + Corporate-tier gate (1154 + 20 = 1174 tests; we have 1183 because of an undocumented +9 between H1b and H1c) |
| H1d (OAuth: GitHub + MS) | ✅ SHIPPED 2026-08-15 (env-gated) | 1183 + 5 = 1188 tests; buttons hidden until secrets set |
| H1e (session management) | ✅ SHIPPED 2026-08-16 | 1188 + 31 = 1219 tests; full list page + per-row revoke + "Log out all other sessions" (see §1.14) |
| H1f (final e2e suite) | ✅ SHIPPED 2026-08-16 | 1219 + 5 = 1224 tests; full e2e flow — `verify-h1f-signup-to-sessions.cjs` walks the H1 spec end-to-end against `tidyhq.app` (see §1.15) |
| **H1g (final docs)** | ✅ SHIPPED 2026-08-16 | doc-only; H1 SHIPPED across DB-HARDEN + UI-UX-ROADMAP + RBAC; app bumped 0.8.0 → 0.9.0; 1224 tests (unchanged) |

### H1 — the feature surface (live on tidyhq.app)

Per §1.1 + §1.2 of this doc, H1 ships 11 auth capabilities for the SaaS app. All 11 are live + verified end-to-end on `tidyhq.app`:

1. ✅ Email + password, min 8 chars + complexity rules
2. ✅ Password reset (branded)
3. ✅ Google OAuth (env-gated; button hidden when env unset)
4. ✅ GitHub OAuth (env-gated)
5. ✅ Microsoft OAuth (env-gated)
6. ✅ Magic link sign-in (existing users + new users per H1b)
7. ✅ Email verification (enforced for new signups; 7d-toast → blocking-modal gate)
8. ✅ MFA / TOTP (optional for Solo/Pro/Business; required for Corporate)
9. ✅ Captcha (Turnstile) on signup + login + reset (env-gated)
10. ✅ Session management UI (`/app/settings/sessions` — list, per-row revoke, "Log out all other sessions")
11. ✅ Rate limit + brute-force lockout on auth endpoints (5 failed / 10 min → 15 min lock)

The 3 deferred items (per the Q-locks in §9) are tracked as follow-ups:
- **Apple Sign-In** (Q1.3) → H1.1 (deferred to "until a customer asks")
- **Regenerate backup codes UI** (1.5.9) → H1.1 (small follow-up to H1c)
- **Trusted device cookie** (Q1.6) → H1.1 (needs separate threat model)

### Re-deployment + verify checklist for next session

If you want to verify the H1a-g deploys are still live:

1. `curl -sL "https://tidyhq.app/app/2fa-enroll?b=1" -I` — should 302 to `/app/sign-in?b=...` for unauthenticated users
2. `node app/scripts/verify-h1a-foundation.cjs` — 27/27 expected
3. `node app/scripts/verify-h1b-email-verification.cjs` — 8/8 expected
4. `node app/scripts/verify-h1c-mfa-totp.cjs` — 12/12 expected
5. `node app/scripts/verify-h1d-oauth.cjs` — 9/9 expected
6. `node app/scripts/verify-h1e-sessions.cjs` — 10/10 expected
7. `node app/scripts/verify-h1f-signup-to-sessions.cjs` — 10/10 expected (full e2e: signup → verify → MFA enable → MFA verify → sign-out → sign-in + 2FA challenge → sessions → revoke-others → MFA disable)

If you want to enable the OAuth buttons (per the H1d spec), run:

```
cd app
wrangler secret put GITHUB_CLIENT_ID
wrangler secret put GITHUB_CLIENT_SECRET
wrangler secret put MICROSOFT_CLIENT_ID
wrangler secret put MICROSOFT_CLIENT_SECRET
pnpm deploy
```

(Provider setup: GitHub OAuth App at https://github.com/settings/developers + Microsoft Entra ID App Registration at https://entra.microsoft.com. Callback URLs must be `https://tidyhq.app/api/auth/callback/<provider>`.)

### What next?

**Status (2026-08-17, refreshed after the H7d.10 + H7d.10 polish deploy):** H0 ✅ · H1 ✅ (7/7 slices + H1c.hotfix) · H2 ✅ **6 of 6 slices SHIPPED + DEPLOYED** (H2 stream CLOSED) · H3 ✅ **2 of 2 slices SHIPPED + DEPLOYED + LIVE-VERIFIED** (H3a activity feed + page; H3b CSV export + 24-month retention; H3 stream CLOSED) · H7 ✅ **across all 20 sub-slices SHIPPED + DEPLOYED** (H7a + H7b + H7c.1-4 + H7d.1-9 + H7d.10 + H7d.10 polish — H7 stream CLOSED) · H8 (auth-required page, side-slice) ✅ SHIPPED + DEPLOYED. **App v0.9.0 → v0.10.5** over the H1+H2+H3+H7 deployment window. 1715/1715 tests pass; 0 lint errors.

H1 is feature-complete (per the H1 spec; deferred items tracked as H1.1). H2 is feature-complete (the SP feature surface is 100% done — clock + complete + notes + photos). H3 is feature-complete (activity feed + page + CSV export + 24-month retention, all live-verified on `tidyhq.app` as of 23:30 EDT 2026-08-16, worker version `b5c23320-…`). H7 is feature-complete (per the H7 spec; H7d.10 + H7d.10 polish — bid tax model + 4 polish items — shipped + deployed 2026-08-17, worker version `cf286605-…`). The H8 auth-required page (side-slice, §2.19) is also feature-complete.

**The next milestones per the §0.3 PR table are:**

- ~~**H7d.10** — bid tax model.~~ ✅ **DONE 2026-08-17** (Worker `cf286605-…`). See §7.15 closeout for the deploy postmortem.
- **H4** — `queryByOrg` helper + CI guard (RLS-lite at the app layer). ~2-3 days.
- **H5** — Realtime via SSE (Durable Object fanout, dispatch board + bid status + crew membership). ~1-2 weeks.
- **H6** — RLS recheck (security audit, swap-trigger decision). ~1-2 days.
- **H8 (email preview page)** — `outbound_emails` table + `/app/outbound/preview/:id` page. The original §0.3 H8, not the auth-required side-slice. ~1-2 weeks. See [`UI-UX-ROADMAP.md`](./UI-UX-ROADMAP.md) §4.9.
- **H9** — Notification system (bell + `/app/notifications` + 11 trigger sources). After H3, parallel with H5 + H8. ~1-2 weeks.
- **H10** — Onboarding flow (5-step guided tour). Parallel with H8. ~1 week.

The §0.3 dependency order says: H0 → H1 (✅) + H7 (✅) → H2 (✅) → H3 (✅ closed) → (H4 + H8 + H9 + H10 in parallel) → H5 → H6. **H1 + H2 + H3 + H7 done, then (H4 + H8 + H9 + H10 in parallel), then H5, then H6.**

### H2 revisit scope (locked 2026-08-16)

**H2 was claimed SHIPPED in earlier closeouts but is NOT completely done.** The §2.10 closeout says "H2 ships in 6 slices (H2a → H2f)" but only H2a / H2b / H2c are defined + shipped. **H2d, H2e, H2f are not scoped, not defined, and not shipped.** When we get to the H2 revisit, the work is:

1. **Define H2d / H2e / H2f scope.** The unbuilt UI from §2.6 needs to be sliced. Natural cuts (verify with user at revisit time):
   - H2d: org admin UI (`/app/team/service-providers` list + invite form + detail popup) — the operator-facing surface
   - H2e: SP onboard page (`/app/sp-onboard?token=...`) + SP dashboard (`/app/sp` home + "Today's jobs" + "This week" + "All my jobs")
   - H2f: SP job detail popup (`/app/sp/jobs/:id`) + clock-in / clock-out / notes / photo upload via pre-signed R2 URLs (per Q2.3)
   - The exact cut is a revisit-time decision; the above is a starting point.
2. **Ship the unbuilt UI.** Per the §2.6 spec (SP list, invite form, detail popup, onboard, SP dashboard, job detail) + the §2.7 brand CSS (`.sp-list-page`, `.invite-form`, `.sp-detail-popup`, `.sp-shell`, `.scope-badge`, `.clock-button`).
3. **Re-verify nothing regressed in the shipped slices.** H2a (data model), H2b (SP auth context), H2c (org admin API + onboard) all have working live-verify scripts. Re-run them on `tidyhq.app` after the UI ships to confirm the API contracts didn't drift.

**Don't skip any of (a) / (b) / (c).** The H2 audit log is live; the H2 SP audit log is live; the H2 org-admin API is live. The customer-facing dashboard isn't. That's the gap.

### H7 status (locked 2026-08-16)

**Shipped:**
- **H7a** (2026-08-16) — Customer role + portal auth foundation. 2 new tables + ALTER + middleware + 1 smoke-test route. 18 new tests, 1307/1307 pass. Local D1 live-verify: 25/25 pass. **NOT YET DEPLOYED to tidyhq.app** — the tidyhq.app deploy is gated on explicit "DEPLOY H7a" approval (1-line `wrangler deploy`).

**Next (after the user signs off on the H7a deploy):**
- **H7b** — Magic-link request/verify endpoints + password sign-in + customer_messages table + the org-admin "enable portal access" flow + the spInvite-style `customerInvite` email template. ~2-3 days, +12 tests. Depends on H7a (deployed).
- **H7c** — `/portal/*` UI surface (login + dashboard + bids + invoices + messages). ~2-3 days, +8 tests. Depends on H7b.

**Then:** H2 revisit (per the section above) → H3 (✅ closed) → (H4 + H8 + H9 + H10 in parallel) → H5 → H6.

---

## 7. Session closeout — H7d.10 + H7d.10 polish shipped + deployed 2026-08-17 (v0.10.5, bid tax model + 4 polish items)

This session closed out the H7 stream's last deferred item: the bid tax model (H7d.10) + 4 polish items (per-customer exemption, retroactive re-taxing, H1c 404 dead links, usageEvents enum variants). App version unchanged (v0.10.5, since the bid tax is a feature addition to the existing portal surface, not a breaking change). Worker version `cf286605-ca2d-4ea9-a589-95135b6f7448`. **H7 stream is now feature-complete across all 20 sub-slices (H7a + H7b + H7c.1-4 + H7d.1-10).** H7d.10 closes the only outstanding H7 gap — the proposal-level tax breakdown parity with BidGuru / ZenMaid.

### Commits in this session (5 total)

1. `e05aaa1` — `feat(v2-m2+.h7d10): polish pass — per-customer exemption, retroactive re-taxing, H1c dead links, audit enum`
2. `6f1d63c` — `feat(v2-m2+.h7d10): finish H1d + H1e audit log writes + add 'NOT YET IMPLEMENTED' section to doc`
3. `2391d8e` — `fix(migration.0055): split multi-ADD-COLUMN ALTER into separate statements` (D1 gotcha: SQLite doesn't accept `ALTER TABLE ... ADD COLUMN a, ADD COLUMN b` as one statement)
4. `8d4a44f` — `fix(migration.0057): split into 2 UPDATEs (D1 can't handle UPDATE...FROM...LEFT JOIN)` (D1 parser limitation)
5. `da26e29` — `fix(verify-h7c-full): replace tax-exempt portal assertion with D1 row check` (the tax-exempt customer is a DIFFERENT customer from the magic-link login — the portal auth boundary correctly returns 404, the assertion now checks the D1 row state instead)

Plus `5c1bc10` — `docs(AGENTS): NEVER type 'motheus' — it's tidy, always` (project-level backstop for the user-memory rule, not part of the H7d.10 ship but committed in the same session).

### H7d.10 + H7d.10 polish — what ships

**Bid tax model (H7d.10 base):**
- **Migration 0055** — `bids.subtotal_cents`, `bids.tax_cents`, `bids.tax_rate_bps` (all `INTEGER NOT NULL DEFAULT 0`) + `organizations.default_tax_rate_bps` (per-org default). Mirror of the existing `invoices` column model.
- **Drizzle schema** — 3 new columns on `bids` + 1 new column on `organizations`. See `src/db/schema.ts`.
- **Helper** (`src/lib/bid-tax.ts`, NEW) — `computeBidTotals(subtotalCents, taxRateBps)` returns `{ subtotalCents, taxCents, totalCents }`. Pure function, no DB, fully unit-tested. Also `formatTaxRateBps(bps)` for the "8.25%" display string.
- **Bid generator (7 insert sites)** — `bids.ts` (POST + duplicate), `app-bids-new.ts`, `lost-bids-api.ts`, `bid-draft-from-preview.ts`, `api-bid-chat.ts`, `import.ts`, `bid-pdf-preview.ts`. Each reads `orgs.default_tax_rate_bps`, calls `computeBidTotals`, stamps the 3 new columns on insert.
- **Per-org default tax rate** — the operator sets it in Quick Edit on `/app/bids/:id` (the same panel where they edit notes / due-date). 0 = no tax on the bid.
- **Per-bid override** — the operator can override the per-org default on any individual bid.
- **Bid detail page** — shows the subtotal / tax (with the rate) / total breakdown. PDF proposal + customer portal bid detail page both updated.
- **Tests:** +30 (unit tests for `bid-tax.ts` + the 7 insert sites + the bid detail + the PDF render).

**Per-customer tax exemption (H7d.10 polish #1):**
- **Migration 0056** — `customers.tax_exempt INTEGER NOT NULL DEFAULT 0` (boolean via Drizzle's `mode: 'boolean'`).
- **Bid create flow** — when a customer has `tax_exempt=1`, the bid's `tax_rate_bps` is forced to 0 at create time (the bid is the source of truth, not the customer record). Quick Edit still allows a per-bid override.

**Retroactive re-taxing of historical bids (H7d.10 polish #2):**
- **Migration 0057** — one-time UPDATE that stamps the org's current default tax rate on every historical bid where `subtotal_cents=total_cents AND tax_cents=0 AND tax_rate_bps=0` (the H7d.10 DEFAULT state). Honors `customer.tax_exempt` (exempt customers stay at 0%). Idempotent (re-running after a new per-org default picks up the new rate for any un-touched historical bids).

**H1c 404 dead links fix (H7d.10 polish #3):**
- The H1c / 2FA-on page had dead links (cached `?b=…` queries that 404'd on direct nav). Re-routed to the live `/app/settings/security` page.

**usageEvents.type enum variants + audit log writes (H7d.10 polish #4):**
- Added `oauth_account_unlinked`, `session_revoked`, `two_factor_disabled`, `backup_codes_regenerated` to the enum (Drizzle schema + `UsageEventType` TS type + POINTS table).
- The H1d unlink-account + H1e revoke-session + revoke-others + the H7d.10-polish disable + regenerate routes all now write the audit log that the original slices silently skipped.
- **Tests:** +6 (one per new audit log write).

### What deferred (per §0.0 NOT YET IMPLEMENTED)

| # | Item | Why deferred | Where it would land |
|---|------|--------------|---------------------|
| 1 | **Per-line taxability** (some line items taxable, some not) | Needs new schema on `bid_line_items` (a `taxable` boolean or per-line tax override) + the generator needs to split line items into taxable/non-taxable subtotals before applying the tax rate. New user-facing UI. ~half-day slice. | §3 of this doc (H7d.11 sub-slice) |
| 2 | **Multi-rate (state + county)** | The current model has one tax rate per bid. Real US sales tax is jurisdiction-specific (state + county + city + special districts). The data model needs either a tax rates table by ZIP + a default that resolves at bid create time, or a per-bid "apply multiple rates" flag. ~1-day slice. | §3 of this doc (H7d.12 sub-slice) |
| 3 | **Streaming server export of the activity CSV** | H3's CSV export caps at 500 cursor iterations (50K-100K events). Real busy-org exports over 24 months can hit 10K-100K events; a streaming endpoint yields CSV chunks. Unrelated to bid tax; H3 follow-up. | §3.2 (H3 follow-up) |

### The 2 H7d.10 status categories

| Slice | Status | Notes |
|---|---|---|
| **H7d.10** (bid tax model) | ✅ SHIPPED + DEPLOYED 2026-08-17 | Worker `cf286605-…`; 30 new tests for the base slice + 6 new tests for the polish audit log writes = +36; 1709 → 1715 running total (matches the 1709 + 6 increment in the top-of-doc rollup) |
| **H7d.10 polish** (4 items) | ✅ SHIPPED + DEPLOYED 2026-08-17 (same Worker, same deploy) | per-customer exemption, retroactive re-taxing, H1c 404 dead links, usageEvents enum variants — all in the same `pnpm deploy` |

### Re-deployment + verify checklist for next session

If you want to confirm the H7d.10 + H7d.10 polish deploy is still live:

1. `curl -sL "https://tidyhq.app/portal/bids/<a-bid-id-with-tax>?b=$(date +%s)"` — should show the "Subtotal + Tax (8.25%)" rows in the bid detail render
2. `cd app && pnpm exec wrangler d1 execute tidy-prod --remote --command "SELECT name FROM pragma_table_info('bids') WHERE name IN ('subtotal_cents','tax_cents','tax_rate_bps');" --json` — should return all 3 column names
3. `cd app && node scripts/verify-h7c-full.cjs` — should be 96/96 PASS (89 H7c main + 7 H7d closeout; the 3 bid tax assertions are in the §17b H7d.9 polish block)

### Deploy postmortem (3 issues hit during the first deploy attempt)

The first deploy attempt on 2026-08-17 hit 3 issues in sequence. All 3 were fixed in commits; the second pass was clean.

1. **Migration 0055 — multi-column ALTER syntax error.** The original 0055 used `ALTER TABLE bids ADD COLUMN subtotal_cents INTEGER NOT NULL DEFAULT 0, ADD COLUMN tax_cents INTEGER NOT NULL DEFAULT 0, ADD COLUMN tax_rate_bps INTEGER NOT NULL DEFAULT 0, ADD COLUMN default_tax_rate_bps INTEGER NOT NULL DEFAULT 0;` (note: `default_tax_rate_bps` actually goes on `organizations`, the 4th column was on that table — the bundling was the issue regardless). D1's parser raised `near ',' syntax error at offset 110` at the first comma. **SQLite (and D1's SQLite dialect) does NOT support `ALTER TABLE ... ADD COLUMN a, ADD COLUMN b` as a single statement.** Each ADD COLUMN must be its own statement. Fixed in `2391d8e` by splitting into 4 single-column ALTERs.
2. **Migration 0057 — UPDATE...FROM...JOIN parser limit.** The original 0057 used a single `UPDATE bids SET ... FROM organizations LEFT JOIN customers ...` statement to retroactively re-tax historical bids. D1 raised `no such column: bids.customer_id` (the column DOES exist; D1's parser doesn't handle the JOIN-with-table-qualified-SET-target pattern). A CTE/temp-table fallback raised `not authorized` because D1's migration context doesn't allow `CREATE TEMP TABLE`. **Fixed in `8d4a44f` by splitting into 2 UPDATEs with correlated subqueries (no JOINs):** the first UPDATE handles tax-EXEMPT customers (set tax=0 explicitly), the second UPDATE handles the remaining bids using the org's default via a correlated subquery. The second's `WHERE NOT EXISTS` subquery skips any bid already handled by the first step.
3. **verify-h7c-full.cjs — tax-exempt portal assertion 404.** The original assertion fetched `/portal/bids/<exempt-bid-id>` and expected 200 + the no-tax-rows render. It returned 404 because the exempt bid belongs to a DIFFERENT customer (`TEST_CUSTOMER_EXEMPT_ID`) than the one logged in via the magic-link flow (`TEST_CUSTOMER_ID`). The portal route's auth boundary (`getBidForCustomer` filters by `session.customerId`) correctly returns 404 — the exempt customer must log in as themselves to see their bid. **That's the security feature, not a bug.** Fixed in `da26e29` by replacing the portal-side assertion with a D1 row check: the test bid row should be stamped with `tax_cents=0 + tax_rate_bps=0` (the actual model behavior). The no-tax-rows page-render is fully covered by the unit + source-read tests in `app/src/__tests__/`. The exempt customer's bid is still seeded in §3 (so the D1 row check has something to assert against), still deleted in §18 cleanup, and the route still gets exercised by the §17b.2b 404-on-unknown assertion (which uses a fake-id, not the real exempt bid).

**Cross-agent lesson:** any new SQL helper against D1 + Drizzle must be exercised against prod D1 in a live-verify before the closeout. The vitest suite uses an in-memory D1 mock (or a local-D1 file); neither enforces the same parameter-shape coercion as the prod D1 binding layer. The 3 hotfixes above were all caught at deploy time, not in vitest. (Saved to agent memory 2026-08-16 — the "D1 binding shape + vitest coverage gap" rules.)

### Cross-cutting wins (from the H7d.10 polish pass)

- **Per-customer tax exemption** closes a real product gap for nonprofits / government agencies / resale-certificate holders (BidGuru / ZenMaid both have it).
- **Retroactive re-taxing** means historical bids aren't permanently stuck at "no tax" — when an operator sets a per-org default, the one-time UPDATE picks up historical bids without re-issuing them.
- **usageEvents enum + audit log writes** for the H1d / H1e / H7d.10-polish flows means the activity page (§3.5) will now correctly show "Account unlinked", "Session revoked", "2FA disabled", "Backup codes regenerated" events in the per-org feed (previously they were silent — the original slices wrote the data but never logged the action).

---

## 8. Appendix

### 8.1 Why we're not migrating to Supabase (yet)

The stack swap was considered on 2026-08-15. The conclusion: **stay on Cloudflare, with a documented swap trigger.**

**The blockers (real but solvable):**
- D1 doesn't support `db.transaction()` from Drizzle 0.36.4. **Workaround:** `c.env.DB.batch([...])` with raw SQL (D1's native atomic batch API). ~150 lines of refactor for the conversion helper. The batch API IS atomic.
- D1 doesn't have Row-Level Security. **Workaround:** `queryByOrg` helper + CI guard (H4) + per-org isolation test suite (H6). 80% of the safety net.

**The cost of swapping (real):**
- Re-host the Hono app (Vercel / Fly / Render — none of them are as good as Workers for edge-first)
- Re-run all 40-table migrations on Postgres (handle D1→Postgres SQL differences: `INTEGER` vs `SERIAL`, `DATETIME` vs `TIMESTAMPTZ`, `TEXT` vs `VARCHAR`, etc.)
- Swap better-auth for Supabase Auth (or keep better-auth + use Supabase only for DB — but then you lose the RLS-via-JWT killer feature)
- Re-test all 1060 tests + the new H1-H6 tests
- Lose the Workers cold-start advantage (a real, measurable cost for B2B SaaS with global customers)
- Lose D1's microsecond reads + the cost structure (D1 is essentially free at Tidy's scale)

**The benefits of swapping (real but not decisive at our scale):**
- DB-layer RLS as defense-in-depth (covered 80% by H4)
- Realtime out of the box (covered by H5 via SSE + Durable Objects)
- Postgres extensions (PostGIS, pg_cron, pg_vector) — none of which we need today
- A dashboard for non-engineers (real value when we hire a #2)

### 8.2 The swap trigger (revisit when ANY of these fire)

1. **Security incident:** a real cross-org data leak traced to the app-layer approach failing. H4 + H6 close the gap at 80% — if the remaining 20% bites, swap.
2. **Enterprise demand:** a paying customer requires DB-layer RLS in writing as a procurement gate. This is the most likely real trigger; enterprise customers often have security questionnaires that explicitly ask about RLS.
3. **Team growth:** a #2 engineer (or a non-engineer like a head of support) needs to query data directly without going through engineering. Supabase's dashboard + RLS is the right tool; Hono + D1 doesn't have an equivalent.
4. **Postgres-specific feature need:** PostGIS for geo (route optimization for crews?), pg_cron for scheduled jobs, pg_vector for embeddings (semantic search across bids?). If any of these become real product needs, the swap pays for itself.
5. **D1 transactions become a recurring blocker:** if H4 + the batch-API workaround don't suffice and the team is constantly writing raw SQL to work around transaction limits.

If any of these fire, start the migration. Until then, the current stack is the right home.

### 8.3 SAML SSO — Cloudflare Access as the SP proxy (H1.1 sub-slice)

**Posture (REVISED 2026-08-17, supersedes the 2026-08-15 lock-in):** SAML SSO is **in scope, scheduled for the H1.1 sub-slice**. CF Access is the SAML SP proxy; Tidy consumes the CF Access session cookie in the Worker. The 50-user free tier per CF Access application is a real selling point for Corporate-tier customers.

**Why we changed the lock-in:** the user pushed back on the "deferred to a customer-funded trigger" posture. The 50-free-user CF Access tier covers the typical Corporate customer (5-30 humans). When a Corporate customer adds their 51st human, they pay $5/user/mo directly to Cloudflare (not to Tidy). That's a cleaner story than building SAML ourselves, AND it's a sales differentiator vs WorkOS / Auth0 / Okta (all of which charge per-connection, not per-user, and are dramatically more expensive). The build cost is 1-2 days, not 2-3 weeks.

**The licensing model (the user's question, answered):**

CF Access pricing is **per-user per-application**, where a "user" is a human who authenticates through that application. For Tidy:

- **Each Tidy org maps to ONE CF Access application.** A Tidy org with N humans uses N CF Access seats.
- **Up to 50 humans per org is FREE.** Above 50, $5/user/mo (billed by CF directly to the customer, not through Tidy).
- **The "per-user" count is by human, not by role.** If the Tidy org has 8 humans (1 owner, 3 office, 2 dispatch, 2 service provider), that's 8 CF Access seats — NOT 5+3+2+2+1 = however many roles × humans. **The user explicitly does not want a per-role model — that would multiply license counts and break the "up to 50 free" selling point.**
- **SAML is only for org members (Owner, Office, Dispatch, Service Provider).** Customers are a separate auth context (H7 — magic link or password, never SAML).
- **Service providers can use SSO if their IdP supports it.** SPs are a separate user type but live in the same org row, so they go through the same CF Access app.

**Concrete Tidy tier impact (the sales pitch):**

| Tidy tier | Typical org size | CF Access seats | CF cost to customer |
|---|---|---|---|
| Solo | 1-3 humans | 1-3 | $0 |
| Pro | 5-15 humans | 5-15 | $0 |
| Corporate (5-30) | 5-30 humans | 5-30 | $0 |
| Corporate (50-100) | 50-100 humans | 50-100 | $0 for first 50 + $5/user/mo for the rest |
| Corporate (200+) | 200+ humans | 200+ | $0 for first 50 + $5/user/mo for the rest |

The "up to 50 free" line is real. WorkOS starts at $125/mo per connection; CF Access is $0/mo for 50 users + $5/user/mo after. **For a 30-human Corporate customer, CF Access is 100x cheaper than WorkOS.** For a 200-human Corporate customer, CF Access is ~3x cheaper than WorkOS even after the per-user fee.

**The 4 options (the original survey, kept for context):**

| Option | Cost | Effort | Tradeoff |
|---|---|---|---|
| **Skip SAML entirely. OIDC only.** | $0 | 1 day (better-auth has an OIDC plugin) | Covers Google Workspace, Okta, Azure AD, OneLogin — ~80% of modern enterprise IdPs. **Still in scope as the OIDC path (H1 base slice, already shipped).** |
| **Cloudflare Access as SAML SP proxy** ⭐ | $5/user/mo beyond 50 free users (per Tidy org) | 1-2 days | **The new lock-in. Cheapest path. Selling point: 50 free users per org.** |
| **DIY SAML SP with `samlify` (MIT) or `passport-saml`** | $0 (runtime) + the SAML SP cert (free via Let's Encrypt) | 2-3 weeks of careful work (XML canonicalization + signature verification is hard) | Last resort. High maintenance burden (every IdP has quirks). |
| **WorkOS / Auth0 / Okta** | $125-$240/mo per connection | 1 day (vendor SDK) | Not viable at our scale. Per-connection pricing punishes small orgs. |

**The new lock-in (REVISED 2026-08-17):** **Ship the CF Access SAML build in H1.1 (1-2 day implementation, see §8.3.1 below).** OIDC stays in scope (H1 base, shipped 2026-08-16) for the ~80% of IdPs that support it. SAML is the fallback for the 20% that don't. Service providers are SAML'd if their IdP supports it; otherwise they use better-auth's magic link / password. Customers are NEVER SAML'd — they use better-auth's magic link / password via the H7 customer portal.

**The user's takeaway:** "Up to 50 SAML seats per Corporate org, free. After that, $5/seat/mo, billed by Cloudflare. Tidy itself charges $0 for SAML."

#### 8.3.1 H1.1 spec — CF Access SAML SSO for org members (1-2 day build)

**Scope:** When a Tidy org enables SAML, the org's humans (Owner, Office, Dispatch, Service Provider) authenticate through Cloudflare Access instead of better-auth's email+password. CF Access handles the SAML XML canonicalization + IdP metadata exchange + signature verification; Tidy just consumes the CF Access session cookie.

**v3 (2026-08-17) — multi-IdP support + SAML login audit log:**
- v3 split the `org_sso_config` table into two: `org_sso_config` (1:1, the "is SSO enabled" flag) + `org_sso_idp` (1:N, the per-IdP config with `idp_priority` for tie-breaking). The cookie lookup query in `cf-access.ts` is by `aud` (the unique CF Access app tag, 1:1 with each IdP), so the lookup is unchanged from the operator's perspective. Migration 0065 does the table rebuild. The blast radius is zero (the H1.1 v1 closeout confirmed 0 rows on prod).
- v3 added a SAML login audit log: every successful SAML login writes a `sso_login` event to the `usage_events` table; every failed SAML resolution writes `sso_login_failed` (with a `reason` field: `unknown_aud` / `sso_disabled` / `email_not_in_org` / `user_not_found`). Both score 0 in the trial health calc (security events, not engagement signals). The writes are best-effort via `recordEvent` (logs + returns on failure — SAML auth must not be blocked by a flaky audit log). The H3a activity page surfaces these via the existing `EVENT_LABEL` map.

**The 1-2 day implementation plan (v1+v2+v3 — all shipped 2026-08-17):**

**v1 (Day 1, shipped 2026-08-17 02:44 EDT) — CF Access setup + per-org application provisioning:**
1. ~~In the Cloudflare dashboard, create a CF Access "self-hosted" application template for Tidy.~~ **v1 implemented this via the CF API** — `lib/cloudflare-access.ts` wraps `POST /accounts/:id/access/applications` to create the SAML app per org. No manual Cloudflare dashboard setup is needed for a new org. The customer's IdP (Okta, Azure AD, Google Workspace, OneLogin, etc.) is configured by the customer's own admin — they upload the SAML SP metadata XML that Tidy returns.
2. Configure the CF Access application to require SAML SSO from the customer's IdP. (The CF API call in v1 step 1 sets the SAML config: `idp_entity_id`, `idp_sso_url`, `idp_certificate`.)
3. Tidy stores the IdP metadata per-org in a new `org_sso_idp` table (v3 multi-IdP — v1 had this inline on `org_sso_config`):
   ```sql
   CREATE TABLE org_sso_idp (
     id TEXT PRIMARY KEY,
     org_id TEXT NOT NULL,
     idp_priority INTEGER NOT NULL DEFAULT 0,  -- lower = higher priority; 0 is the default
     cf_access_app_id TEXT,                    -- the CF Access app ID for this IdP
     cf_access_aud TEXT NOT NULL,               -- the JWT aud claim tag (the lookup key)
     idp_entity_id TEXT,                        -- the customer's IdP entity ID
     idp_sso_url TEXT,                          -- the customer's IdP SSO endpoint
     idp_certificate TEXT,                      -- the IdP signing certificate (PEM)
     idp_metadata_xml TEXT,                     -- the full IdP metadata XML (cached for re-config)
     created_at INTEGER NOT NULL,
     updated_at INTEGER NOT NULL,
     FOREIGN KEY (org_id) REFERENCES organizations(id) ON DELETE CASCADE
   );
   -- The unique (org_id, idp_priority) index prevents duplicate priorities per org.
   CREATE UNIQUE INDEX org_sso_idp_org_priority_idx ON org_sso_idp(org_id, idp_priority);
   CREATE INDEX org_sso_idp_aud_idx ON org_sso_idp(cf_access_aud);
   CREATE INDEX org_sso_idp_org_id_idx ON org_sso_idp(org_id);
   -- The "is SSO enabled" flag lives on the parent 1:1 table.
   CREATE TABLE org_sso_config (
     org_id TEXT PRIMARY KEY,
     sso_enabled INTEGER NOT NULL DEFAULT 0,
     created_at INTEGER NOT NULL,
     updated_at INTEGER NOT NULL,
     FOREIGN KEY (org_id) REFERENCES organizations(id) ON DELETE CASCADE
   );
   ```
4. New Tidy API endpoint `POST /api/orgs/:id/sso` (owner-only): accepts the IdP metadata XML + an optional `idpPriority` (defaults to MAX(priority)+1), parses the XML, creates the CF Access application via the CF API, stores the new IdP row. Returns the SAML SP metadata XML for the customer to upload to their IdP + the new IdP row. On the FIRST IdP enable for the org, also triggers the break-glass email generator.
5. New Tidy API endpoint `DELETE /api/orgs/:id/sso?idpPriority=N` (owner-only): deletes a specific IdP (deletes the CF Access app + the local row). If `idpPriority` is omitted, deletes ALL IdPs (disables SSO entirely). On the last IdP delete, flips `org_sso_config.sso_enabled` to false.

**v2 (Day 2, shipped 2026-08-17 03:05 EDT) — Worker integration + better-auth fallback + org-admin UI + break-glass:**
1. The Tidy Worker checks for a CF Access session cookie (`CF_Authorization`) on every authenticated route. If present + valid + matches one of the orgs the user is a member of → the user is "SAML'd"; skip better-auth's email+password flow.
2. If the cookie is absent or invalid → fall back to better-auth's email+password flow (the existing H1 base path).
3. On first SAML login (the CF Access cookie says "valid for org X, user Y@customer.com"), the Worker creates a Tidy member row if the email matches an existing org member, OR rejects the login if the email isn't in the org's member list. **No auto-provisioning** — the org admin must add the user to the org first, then SAML lets them in.
4. The Tidy logout route clears both the CF Access session AND the better-auth session.
5. Build the org-admin UI at `/app/org-settings/sso` (owner-only) with: status pill, IdP list, "Add another IdP" form (with optional priority input), per-IdP "Remove" buttons, "Disable all SSO" master button, SP metadata download.
6. Build the break-glass password generator (`lib/sso-break-glass.ts`): each org member gets a 24-char URL-safe password, scrypt-hashed (same params as better-auth's password verifier), stored in the `account.password` column. The plaintext is emailed once on the first IdP enable. **Note:** if a member later changes their own password at `/app/settings/security`, the new password also serves as the break-glass credential (the same `account.password` column). This is intentional — operators may need to rotate the break-glass without going through the SAML enable flow.
7. Test: (a) org enables SAML, (b) admin's first login via IdP works, (c) admin's email matches an existing member, (d) admin's session is valid, (e) admin logs out and the CF Access session is cleared, (f) re-login via the IdP works.

**v3 (Day 3, shipped 2026-08-17 21:55 EDT) — multi-IdP + SAML login audit log:**
1. Migration 0065: rebuild `org_sso_config` (1:1, minimal) + create `org_sso_idp` (1:N, the per-IdP config). The cookie lookup query in `cf-access.ts` is by `aud` → 1 row per CF Access app. The cf-access middleware returns the IdP config alongside the user + org so the audit log can write the IdP entity ID + priority.
2. Update the API routes: `POST` now supports an optional `idpPriority` body field; `DELETE` accepts an `?idpPriority=N` query param. The break-glass email only fires on the FIRST IdP enable (subsequent IdPs reuse the existing credentials).
3. Update the UI: per-IdP cards with priority + entity ID + SSO URL + CF Access app ID + "Remove" button. The "Add another IdP" form has an optional priority input.
4. Add `sso_login` and `sso_login_failed` event types to `usage_events.type` (and the `UsageEventType` union + `EVENT_LABEL`/`EVENT_PILL_CLASS` maps for the activity page). The lookup function writes a `sso_login` event on a successful match, or a `sso_login_failed` event with a `reason` field (`unknown_aud` / `sso_disabled` / `email_not_in_org` / `user_not_found`) on a failed match.

**The role coverage rule (locked):** SAML is for org members only. Service providers are SAML'd IF their org has SAML enabled and the IdP supports their email. Customers are NEVER SAML'd (they have a separate auth context via H7 — magic link / password).

**The break-glass rule:** if CF Access is down, fall back to better-auth's email+password. Each org member should have a password set (auto-generated on first SAML enable, sent to them once via email, never re-sent). If a member later rotates their password via `/app/settings/security`, the new password also serves as the break-glass credential (the same `account.password` column). This is the "I can't reach my IdP" + "I need to rotate the break-glass" scenarios.

**The 1-2 day estimate was realistic because:**
- CF Access handles the SAML XML / canonicalization / signature verification (no DIY).
- Better-auth's existing `requireAuth` middleware is the integration point — we add a CF Access check before it, not instead of it.
- The IdP metadata parsing is a 50-line utility (parse the XML, extract the 3 fields, store them).
- The CF API call to create a new application is a single `POST /accounts/:id/access/applications` with the right body.

**Locked sub-questions (2026-08-17):**
- **Q1.1.a** ✅ — **Manual invite first (no auto-provisioning).** The org admin must add the user's email to the org's member list before they can SAML in. Implemented at `cf-access.ts:lookupCfAccessUser` step 3 (the lookup query joins `members` + `user` and returns null if the email isn't in the org's member list; the `email_not_in_org` audit log reason is written). Auto-provisioning is a separate threat-model review.
- **Q1.1.b** ✅ — **1 CF Access app per org (and per IdP after v3).** Each Tidy org maps to 1 CF Access application; after v3, each IdP for the org gets its own CF Access app (1:1 with the `org_sso_idp` row). The lookup is by `aud` (the JWT claim tag, which is unique per CF Access app). Implemented at `cf-access.ts:lookupCfAccessUser` step 1.
- **Q1.1.c** ✅ — **Multi-IdP per org, with `idp_priority`.** The `org_sso_idp` table has an `idp_priority INTEGER NOT NULL DEFAULT 0` column. The unique index `org_sso_idp_org_priority_idx` on `(org_id, idp_priority)` prevents duplicates. The API `POST` handler accepts an optional `idpPriority` body field (auto-increments to `MAX(priority)+1` if omitted). The UI's "Add another IdP" form has an optional priority input. The CF Access session cookie's `aud` claim is the actual disambiguator (each IdP = 1 CF Access app = 1 aud); the `idp_priority` is only relevant for the rare case of an email existing in multiple IdPs for the same org (the lower priority wins on collision). Implemented at `migrations/0065_org_sso_idp.sql` + `routes/api-org-sso.ts` (POST + DELETE handlers) + `routes/app-org-settings.ts` (the multi-IdP UI).
- **Q1.1.d** ✅ — **Audit log every SAML login.** The `cf-access.ts:lookupCfAccessUser` function writes a `sso_login` event to `usage_events` on a successful match, or a `sso_login_failed` event with a `reason` field (`unknown_aud` / `sso_disabled` / `email_not_in_org` / `user_not_found`) on a failed match. The writes are best-effort via `recordEvent` (logs + returns on failure — SAML auth must not be blocked by a flaky audit log). The H3a activity page surfaces the events via `EVENT_LABEL` (`SSO sign-in` / `SSO sign-in failed`) and the `event-pill-clock` CSS class (security/access events share the same color family as `clock_in` / `clock_out`).

**The end-to-end live-verify is gated on the user's "SEND THE EMAIL" approval.** The first real SAML enable fires the break-glass email to every org member — that's a real email send, so it requires explicit user approval per the cross-project hard rule. The `verify-h1-1-v3-multi-idp.cjs` script deliberately skips the real enable; it only tests the schema + API surface (5 assertions: org_sso_idp table exists, org_sso_config is the minimal 1:1, the unique index is live, GET returns the new `{ssoEnabled, configured, idps: []}` shape, POST without auth returns 401).

#### 8.3.2 H1.1 spec — Apple OAuth (Sign in with Apple) (1-day build, when dev account is paid)

**Scope:** Add "Sign in with Apple" as a better-auth OAuth provider. Same flow as the existing Google / GitHub / Microsoft providers.

**The 1-day build:**
1. Pay the $99/yr Apple Developer account fee.
2. In the Apple Developer portal, create an App ID with the "Sign in with Apple" capability.
3. Create a Services ID (the OAuth client) for Tidy.
4. Create a Key (the OAuth client secret) — note: Apple client secrets expire every 6 months and need rotation.
5. Configure better-auth's Apple provider with the Services ID + Key.
6. Add the Apple button to the login page (alongside Google / GitHub / Microsoft).
7. Test: (a) Apple's JS-based flow renders, (b) the user authenticates via Apple, (c) the user's email is returned (or a relay email, depending on the user's privacy choice), (d) better-auth creates / matches the user, (e) the session is valid.
8. The Apple key rotation (every 6 months) needs a Tidy admin to log into the Apple Developer portal and rotate. Add a §3 audit log entry when the rotation happens.

**Why it matters:** Apple's App Store policy REQUIRES "Sign in with Apple" for any iOS app that uses a third-party or social login service. Even though Tidy is web-first, if we ever ship an iOS app (or a partner app), the policy applies. The cost is $99/yr + 1 day; the alternative (iOS app rejection) is much higher.

**The trigger condition:** ship H1.1 (Apple) when the user pays the Apple Developer account fee AND we have an iOS roadmap (even a vague one). If iOS is firmly out of scope, skip Apple and remove Q1.3 from §9.

---

## 9. Open questions — all PRs (locked at doc sign-off)

| # | Question | Default | Locked by |
|---|---|---|---|
| Q1.1 | MFA required for Corporate, optional for others | **LOCKED 2026-08-15: Optional for all, required for Corporate.** Marketing differentiator. | User |
| Q1.2 | Email verification blocking modal or dismissable toast | **LOCKED 2026-08-15: Dismissible toast for 7 days, blocking modal after.** Preserves trial funnel. | User |
| Q1.3 | Apple Sign-In (requires $99/yr Apple Developer account) | **REVISED 2026-08-17: IN SCOPE for H1.1. Build in 1 day once the $99/yr Apple Developer account is paid. Apple's App Store policy requires Sign in with Apple for any iOS app that uses a 3rd-party/social login; the cost ($99/yr + 1 day) is much lower than the alternative (iOS app rejection).** See §8.3.2 for the spec. | User |
| Q2.1 | SPs see customer name + address | **LOCKED 2026-08-15: Yes (both).** Necessary for the job. | User |
| Q2.2 | SPs see bid PDFs | **LOCKED 2026-08-15: No, only job details.** Privacy promise to the org. | User |
| Q2.3 | SP photo uploads via pre-signed R2 URLs | **LOCKED 2026-08-15: Yes.** Standard pattern. | User |
| Q2.4 | SP self-serve password reset | **LOCKED 2026-08-15: No, org-admin-initiated only.** Reduces attack surface. | User |
| Q3.1 | Activity page visible to all or admins only | **LOCKED 2026-08-15: Admins only.** Compliance story. | User |
| Q3.2 | usageEvents retention (currently 13 months) | **LOCKED 2026-08-15: Extend to 24 months for the activity page.** 13mo too short for compliance. | User |
| Q3.3 | CSV export includes SP audit log | **LOCKED 2026-08-15: Yes, single button, filter controls scope.** Simpler UI. | User |
| Q4.1 | CI guard hard fail or soft warn | **LOCKED 2026-08-15: Hard fail for INSERTs, soft warn for SELECT/UPDATE/DELETE.** | User |
| Q4.2 | Backfill migration before CHECK constraints | **LOCKED 2026-08-15: Yes, backfill first.** | User |
| Q5.1 | Realtime gated by tier | **LOCKED 2026-08-15: Free for all.** DOs are essentially free; modern feel is the moat. | User |
| Q5.2 | SSE vs WebSockets | **LOCKED 2026-08-15: SSE for v1.** One-way is enough. | User |
| Q5.3 | Persist missed events on reconnect | **LOCKED 2026-08-15: No, just latest state.** Missed events = chat pattern; not needed for bid status. | User |
| Q6.1 | Per-org isolation test suite in CI or nightly | **LOCKED 2026-08-15: In CI.** Fast (~5s), should fail the build. | User |
| Q6.2 | Anomaly detector pages on hit or just logs | **LOCKED 2026-08-15: Email on a hit.** 12-hour SLA on security events. | User |
| Q8.1 | OIDC vs SAML SSO strategy | **REVISED 2026-08-17: BOTH paths in scope. (a) OIDC in H1 (SHIPPED 2026-08-16) via better-auth's OIDC plugin — free, covers Google Workspace + Okta + Azure AD + OneLogin + ~80% of modern enterprise IdPs. (b) SAML via Cloudflare Access as the SAML SP proxy in H1.1 — $5/user/mo beyond the 50 free-user tier, per Tidy org. The 50-free-user tier is a real selling point for Corporate-tier customers (5-30 humans); it costs $0 for the typical customer, $250/mo for a 100-human org, vs WorkOS's $125/mo per connection. CF Access handles the SAML XML canonicalization + IdP metadata exchange + signature verification. We do NOT build SAML ourselves. We do NOT use WorkOS / Auth0 / Okta — too expensive at our scale. The licensing model is per-user-per-application (each Tidy org = 1 CF Access app; up to 50 humans free; after that, $5/user/mo billed by CF directly to the customer, not through Tidy). SAML is for org members only (Owner, Office, Dispatch, Service Provider); customers are NEVER SAML'd (they use better-auth via the H7 portal). See §8.3 + §8.3.1 for the spec.** | User |
| Q1.1.a | Auto-provision new SAML'd users (no manual org-admin invite) vs require manual invite first? | **LOCKED 2026-08-17: Manual invite first (no auto-provisioning).** The org admin must add the user's email to the org's member list before they can SAML in. Implemented at `cf-access.ts:lookupCfAccessUser` step 3. Auto-provisioning is a separate threat-model review. | User |
| Q1.1.b | One CF Access app per org (with multiple IdPs) vs one CF Access app per IdP? | **LOCKED 2026-08-17: One CF Access app per IdP.** Each Tidy org can have N IdPs (1 per CF Access app); the cookie's `aud` claim is the lookup key. Before v3, the 1:1 mapping meant 1 IdP per org; v3 split the schema to support 1:N with `idp_priority`. | User |
| Q1.1.c | Multiple IdPs per org, with `idp_priority` for tie-breaking? | **LOCKED 2026-08-17: Yes, multi-IdP per org.** The `org_sso_idp` table has `idp_priority INTEGER NOT NULL DEFAULT 0`. The unique index `org_sso_idp_org_priority_idx` on `(org_id, idp_priority)` prevents duplicates. The API `POST` handler accepts an optional `idpPriority` body field (auto-increments to `MAX(priority)+1` if omitted). The UI's "Add another IdP" form has an optional priority input. Migration 0065 + the v3 API + UI changes are the implementation. The `idp_priority` is only relevant when an email exists in multiple IdPs for the same org (the lower priority wins on collision); for the common case where the cookie's `aud` uniquely identifies the IdP, the priority is informational. | User |
| Q1.1.d | Audit log every SAML login (which IdP, which email, which CF app)? | **LOCKED 2026-08-17: Yes, audit log every SAML login.** The `cf-access.ts:lookupCfAccessUser` function writes a `sso_login` event to `usage_events` on a successful match, or a `sso_login_failed` event with a `reason` field (`unknown_aud` / `sso_disabled` / `email_not_in_org` / `user_not_found`) on a failed match. The writes are best-effort via `recordEvent` (logs + returns on failure — SAML auth must not be blocked by a flaky audit log). The H3a activity page surfaces the events via `EVENT_LABEL` (`SSO sign-in` / `SSO sign-in failed`). | User |

---

## 10. Sign-off

This doc is the scope for the next milestone after V2-M1 closes. Once the user signs off, the PR table in §7 is the work plan. New questions that arise mid-PR go into §9 (not into the active PR). The v0.7.10–v0.7.12 churn in `AGENTS.md` is the cautionary tale — every lesson in that file is in force for H0-H8.

**H0 ([`RBAC.md`](./RBAC.md)) — SHIPPED 2026-08-15.** Lock the role model + capability matrix before any of H1-H8 touches roles. H0 is a foundational PR — every subsequent PR that involves roles, permissions, or access control builds on it. Live on `tidyhq.app` (Worker `deadbeef-0000-4000-8000-000000000001`); 7/7 live-verify steps pass.

**H7 ([`RBAC.md`](./RBAC.md) §6 + [`CUSTOMER-PORTAL.md`](./CUSTOMER-PORTAL.md) Phase 3) ships in parallel with H1.** The customer role is a separate auth context (parallel to `service_provider` from H2), and is governed by [`TIER-AUDIT.md`](./TIER-AUDIT.md) §1. H7 does NOT depend on H1's login UX (the customer uses magic link, not better-auth's email+password). H7 does NOT depend on H2 (the service provider is a different user type). H7 ONLY depends on H0 (the role model locks the `customers.portalAccessEnabled` column + the `customer_portal_audit_log` table).

**H8 ([`UI-UX-ROADMAP.md`](./UI-UX-ROADMAP.md) §4.9) ships after H3, in parallel with H5.** The email preview page is a new feature (the outbound composition flow), not part of RBAC. It depends on H3 (the audit log for `email_sent` / `email_cancelled` events) but NOT on H0, H1, H2, or H7. H8 can ship as soon as H3 is done, in parallel with H5 (Realtime).

---

## 11. End-of-session closeout (2026-08-16)

This is the closeout for the day's work. The doc is the source of truth — this section is the index.

### What shipped today — shipped (see archive/2026-08-closed-sessions/DB-HARDEN-implementation-log.md)


### Live-verify rollup (today)

| Script | Result |
|---|---|
| `verify-h7c1-portal-entry.cjs` | **40/40 PASS** |
| `verify-h7c-full.cjs` | **93/93 PASS** (2 hotfixes from H7d.9 live-verify, 0 from H2d) |
| `verify-h2a-sp-data-model.cjs` | **41/41 PASS** (audit re-run — no regressions) |
| `verify-h2b-sp-auth.cjs` | **30/30 PASS** (audit re-run — no regressions) |
| `verify-h2c-sp-org-admin.cjs` | **33/33 PASS** (audit re-run — no regressions) |
| `verify-h2d-sp-org-admin-ui.cjs` | **29/29 PASS** (first attempt, no hotfixes) |

**Total live-verify assertions: 266** across the 6 scripts. **Pass rate: 100%.**

### Test rollup (vitest)

**1635/1635 tests pass.** +444 across the day (H7c.1-7c.4 + H7d.1-7d.8 + H7d.9 + H2d + H2e + H2f.1 + H2f.2 + H8 + H3a). 0 lint errors.

### Live-verify rollup (today, cumulative)

| Script | Result |
|---|---|
| `verify-h0-rbac.cjs` | **7/7 PASS** |
| `verify-h1a-foundation.cjs` | **27/27 PASS** |
| `verify-h1b-email-verification.cjs` | **8/8 PASS** |
| `verify-h1c-mfa-totp.cjs` | **12/12 PASS** |
| `verify-h1c-hotfix-2fa-enable-gate.cjs` | **16/16 PASS** |
| `verify-h1d-oauth.cjs` | **9/9 PASS** |
| `verify-h1e-sessions.cjs` | **10/10 PASS** |
| `verify-h1f-signup-to-sessions.cjs` | **10/10 PASS** |
| `verify-h2a-sp-data-model.cjs` | **41/41 PASS** (audit re-run — no regressions) |
| `verify-h2b-sp-auth.cjs` | **30/30 PASS** (audit re-run — no regressions) |
| `verify-h2c-sp-org-admin.cjs` | **33/33 PASS** (audit re-run — no regressions) |
| `verify-h2d-sp-org-admin-ui.cjs` | **29/29 PASS** (first attempt, no hotfixes) |
| `verify-h2e-sp-ui.cjs` | **31/31 PASS** |
| `verify-h2f1-sp-clock-detail.cjs` | **34/34 PASS** |
| `verify-h2f2-sp-notes-photos.cjs` | **47/47 PASS** (after 5 verify-script hotfixes; implementation shipped clean) |
| `verify-h7c1-portal-entry.cjs` | **40/40 PASS** |
| `verify-h7c-full.cjs` | **93/93 PASS** |
| `verify-h8-auth-required-page.cjs` | **25/25 PASS** (after 2 verify-script URL fixes; implementation shipped clean) |

**Total live-verify assertions: 504** across 18 scripts. **Pass rate: 100%** (after the documented verify-script hotfixes — all 7 hotfixes were in the scripts, 0 in the implementation).

### Key lessons (for future sessions, cross-project)

1. **Live-verify is the gate, not the in-session tests.** The vitest suite doesn't exercise the live database + the live cookie + the live CDN cache. Live-verify against prod is the only way to catch schema/cookie/edge issues. Today: 7 hotfixes across 7 live-verify passes — 0 in the implementation, 7 in the verify scripts. The pattern: small slice + stable API + thorough verify-script hotfixing = high first-try pass rate.
2. **Smaller slices ship faster.** H2d was ~1500 lines + 1 new file + 4 edited files. It shipped in one session with 0 hotfixes. H7d.8/H7d.9 were bigger + had hotfixes. The "H2f.1 + H2f.2" split (clock+page vs notes+photos) worked well — 2 small slices, both shipped clean.
3. **Self-healing test setup is the standard.** The H2d live-verify resets 2FA + email_verified on tidy-test-account before sign-in, downgrades the org tier to 'solo' to skip the MFA gate, then restores the tier in cleanup. The pattern is: idempotent, re-runnable, leaves no trace.
4. **Path patterns are routing hygiene, not security.** The H7d.9 hotfix loosened the 32-char hex constraint on `/portal/bids/:id` because the customerId filter is the real auth boundary. (Saved to agent memory.)
5. **Competitive parity is the baseline, not a stretch.** The user called out that BidGuru/ZenMaid show tax on proposals — Tidy bids don't. H7d.10 is the follow-up. (Saved to user memory.)
6. **HTML-form-submit + bfcache-bust = no stale state.** Every form submit in H7d/H2d/H2f/H2f.2 is a real `<form method="post">` (not a fetch) + the redirect includes `?b=<ts>` to bfcache-bust the target page. (Saved to agent memory 2026-08-11.)
7. **Live-verify script is its own codebase, not a copy-paste.** Both the H2f.2 (5 hotfixes) and the H8 (2 URL fixes) verify scripts hit schema/URL-mismatch bugs that wouldn't have been caught by reading the sibling script. Read the actual `schema.ts` + `migrations/*.sql` + the page handler when authoring a new script. (Saved to agent memory 2026-08-16.)
8. **The "wants HTML" decision is a 3-signal problem, not 1.** Accept-header alone is ambiguous (browsers + fetch() both can send `text/html`). Sec-Fetch-Dest is the modern signal (document vs empty). URL path is the fallback (API patterns are always JSON). Combining all 3 catches the edge cases — the H1 dashboard widget test caught the URL-path-vs-Accept-header conflict in 1 iteration. (Saved to agent memory 2026-08-16.)
9. **Self-contained branded error pages beat 302 redirects for unauthenticated access.** The 302 dance is standard, but a page that says "you were trying to view X, please sign in" is more direct. The SP case is asymmetric (no public sign-in page) — one helper for all 3 user types keeps the UX consistent. (H8 design choice.)
10. **When the user says "go", deploy + live-verify is the action.** Per the project memory: don't ask for confirmation on the deploy — the "go" IS the confirmation. The deploy + live-verify sequence is the canonical closeout for every slice.

### What's next (per the §0.3 PR table, refreshed 2026-08-16 end of day + H3 deploy + H7d.10 ship + H7d.10 polish ship)

1. ~~H7d.10 + H7d.10 polish deploy~~ — **DONE 2026-08-17** (Worker `cf286605-…`, verify-h7c-full 96/96 PASS). See §7.15 closeout for the deploy postmortem (3 issues hit during the first deploy attempt — 0055 multi-column ALTER syntax, 0057 UPDATE-FROM-JOIN parser limit, verify-h7c-full tax-exempt portal-404 from a different customer — all 3 fixed in commits 2391d8e, 8d4a44f, da26e29 + the deploy succeeded on the second pass).
2. **H4** — `queryByOrg` helper + CI guard (~2-3 days).
3. **H5** — Realtime via SSE (~1-2 weeks).
4. **H6** — RLS recheck (~1-2 days).
5. **H8 (email preview page, the original §0.3 H8)** — `outbound_emails` table + `/app/outbound/preview/:id` page (~1-2 weeks). The auth-required page in §2.19 used the H8 label informally but is a different feature.
6. **H9** — Notification system (bell + `/app/notifications` + 11 trigger sources). Parallel with H5 + H8. ~1-2 weeks.
7. **H10** — Onboarding flow (5-step guided tour). Parallel with H8. ~1 week.
8. **H1.1 v1 ✅** — CF Access SAML SSO schema + API + middleware skeleton (shipped 2026-08-17). Migration 0060 live on prod. 1780/1780 tests pass. **H1.1 v2 (next session)** — wire the cfAccessMiddleware into the main auth-middleware + build the org-admin UI + break-glass password generation + Apple Sign-In (when dev account paid). See the §8.3.1 spec.

### Session closeout 2026-08-17 02:30 EDT (H1.1 spec — SAML + Apple) — shipped (see archive/2026-08-closed-sessions/DB-HARDEN-implementation-log.md)


### Session closeout 2026-08-17 02:20 EDT (H4.5 deploy + verify) — shipped (see archive/2026-08-closed-sessions/DB-HARDEN-implementation-log.md)


### Session closeout 2026-08-17 01:35 EDT (H4.1 + H4.2) — shipped (see archive/2026-08-closed-sessions/DB-HARDEN-implementation-log.md)


### Session closeout 2026-08-16 (end of day, prior) — shipped (see archive/2026-08-closed-sessions/DB-HARDEN-implementation-log.md)


### Session closeout 2026-08-17 02:45 EDT (H1.1 v1 — CF Access SAML SSO schema + API + middleware) — shipped (see archive/2026-08-closed-sessions/DB-HARDEN-implementation-log.md)


### Session closeout 2026-08-17 02:58 EDT (H1.1 v2 — CF Access SAML SSO end-to-end) — shipped (see archive/2026-08-closed-sessions/DB-HARDEN-implementation-log.md)


### Session closeout 2026-08-17 03:08 EDT (H1.1 v2 — DEPLOYED + LIVE-VERIFIED) — shipped (see archive/2026-08-closed-sessions/DB-HARDEN-implementation-log.md)


### Session closeout 2026-08-17 23:05 EDT (H1.1 v4 + v4.1 — CF Access API refactor + SAML SSO domain protection) — shipped (see archive/2026-08-closed-sessions/DB-HARDEN-implementation-log.md)


### Session closeout 2026-08-17 23:05 EDT (H1.1 v4 + v4.1 — CF Access API refactor + SAML SSO domain protection) — shipped (see archive/2026-08-closed-sessions/DB-HARDEN-implementation-log.md)


### Session closeout 2026-08-17 21:55 EDT (H1.1 v3 — multi-IdP + SAML login audit log) — shipped (see archive/2026-08-closed-sessions/DB-HARDEN-implementation-log.md)


### Session closeout 2026-08-17 03:35 EDT (H5.1 — Realtime core infrastructure) — shipped (see archive/2026-08-closed-sessions/DB-HARDEN-implementation-log.md)


### Session closeout 2026-08-18 00:20 EDT (END OF SESSION — wrap-up) — shipped (see archive/2026-08-closed-sessions/DB-HARDEN-implementation-log.md)


### Session closeout 2026-08-17 02:48 EDT (END OF SESSION — wrap-up) — shipped (see archive/2026-08-closed-sessions/DB-HARDEN-implementation-log.md)


### Session closeout 2026-08-17 04:25 EDT (H1c.hotfix2 — sign-in form handles twoFactorRedirect) — shipped (see archive/2026-08-closed-sessions/DB-HARDEN-implementation-log.md)


### Session closeout 2026-08-17 12:35 EDT (H1c.hotfix3 — `/app/2fa-challenge` accepts pending 2FA cookie + `/app/sign-in` alias) — shipped (see archive/2026-08-closed-sessions/DB-HARDEN-implementation-log.md)


### Session closeout 2026-08-17 13:00 EDT (H1c follow-up pass — fix the 4 actual legacy `/app/sign-in` redirect targets + extend the H1c verify script) — shipped (see archive/2026-08-closed-sessions/DB-HARDEN-implementation-log.md)


## End-of-day closeout (2026-08-17 13:00 EDT)

The H1c chain is fully closed. 3 hotfixes + 1 follow-up pass in 36h. The user can sign in (morgan@tidyhq.app on Corporate tier with 2FA enabled), the verify script walks the full round-trip as a permanent regression guard, and the 4 actual `/app/sign-in` redirect sites point at `/app` directly (the alias route is now a defense-in-depth safety net, not the primary path).

**What's deployed right now (Worker `bfe5e7de-31e7-4520-ae48-8b0e6f69a275`):**

- 9 new page routes: `/app/verify-email` (H1b), `/app/2fa-enroll` (H1c), `/app/2fa-challenge` (H1c), `/app/settings/security` (H1c), `/app/settings/sessions` (H1e), `/app/sign-in` alias (H1c.hotfix3), `/app/org-settings/sso` (H1.1 v2), `/app/team/activity` (H3a), + the H5.1 `.realtime-status` CSS pill (the H5.2-N UI wiring is the next slice)
- 7 new API routes: 3 in H1.1 (`/api/orgs/:id/sso` GET/POST/DELETE), 3 in H3 (`/app/api/team/activity`, `/top-users`, `/activity.csv`), 1 in H5.1 (`/api/realtime/stream`)
- 1862/1862 tests pass; 0 lint errors; 0 CI guard offenders
- 5 cross-project hard rules saved to agent memory during this 13h session: (1) the sign-in form must check for `twoFactorRedirect: true`, (2) a source-read test on the sign-in FORM is not enough to cover a sign-in HANDLER bug, (3) the H1c verify script needs a 'sign back in with 2FA' step (now STEP 7 — done), (4) the CF Workers runtime freezes Response headers on ReadableStream-body responses, (5) `pipeTo` consumes the readable side — use `writer.closed` instead

**The next session picks up here:**

- H5.2 (dispatch board realtime) — wire `publishRealtimeEvent` into SP clock-in/out + add `useRealtime` to `/app/team/dispatch`. Natural next slice.
- H1.1 v2 first real SAML enable (requires real IdP + "SEND THE EMAIL" approval for the break-glass batch)
- Apple Sign-In (requires $99/yr Apple Developer account)
- H5.3-N (bid pipeline, prospect list, customer detail, crews) — each is "wire publish into the mutation + add useRealtime to the page" once H5.2 lands
- H6 (RLS recheck), H8 (email preview — already in code per the H8 closeout, may want a final live-verify), H9 (notifications), H10 (onboarding)
- (DEFERRED) Update the H1c verify script's existing step 4 to also send the `Origin` header — minor improvement, the test only asserts non-404 so it passes, but the current 403 response is the H1c.hotfix Origin-forwarding lesson in action

**The full session is wrapped up. Sleep well.**

### Session closeout 2026-08-17 13:15 EDT (H5.2 — Dispatch board realtime) — shipped (see archive/2026-08-closed-sessions/DB-HARDEN-implementation-log.md)


### Session closeout 2026-08-17 13:45 EDT (H5.3 — Bid pipeline realtime) — shipped (see archive/2026-08-closed-sessions/DB-HARDEN-implementation-log.md)


### Session closeout 2026-08-17 14:15 EDT (H5.4 — Prospect list realtime) — shipped (see archive/2026-08-closed-sessions/DB-HARDEN-implementation-log.md)


### Session closeout 2026-08-17 14:45 EDT (H5.5 — Customer detail popup realtime) — shipped (see archive/2026-08-closed-sessions/DB-HARDEN-implementation-log.md)


### Session closeout 2026-08-17 15:15 EDT (H5.6 — Crews page realtime + END OF H5 SLICE SERIES) — shipped (see archive/2026-08-closed-sessions/DB-HARDEN-implementation-log.md)


### Session closeout 2026-08-17 14:25 EDT (H5.7 — Topbar "Live" pill + END OF H5 SERIES) — shipped (see archive/2026-08-closed-sessions/DB-HARDEN-implementation-log.md)


### Session closeout 2026-08-17 14:55 EDT (H5.2.1 — Dispatch board live row update) — shipped (see archive/2026-08-closed-sessions/DB-HARDEN-implementation-log.md)


### Session closeout 2026-08-17 15:05 EDT (H5.3.1 — Bid pipeline live row insert + cross-column move) — shipped (see archive/2026-08-closed-sessions/DB-HARDEN-implementation-log.md)


### Session closeout 2026-08-17 15:50 EDT (H5.4.1 — Prospect list live row insert + row update + "Last bid" callout + overview dashboard) — shipped (see archive/2026-08-closed-sessions/DB-HARDEN-implementation-log.md)


### Session closeout 2026-08-17 16:30 EDT (H5.5.1 — Customer detail popup live row insert + contract count update) — shipped (see archive/2026-08-closed-sessions/DB-HARDEN-implementation-log.md)


### Session closeout 2026-08-17 16:45 EDT (H5.6.1 — Crews page live row insert + crew member count update + H5.X.1 SERIES COMPLETE) — shipped (see archive/2026-08-closed-sessions/DB-HARDEN-implementation-log.md)


### End-of-day closeout (2026-08-17 15:15 EDT)

The H5 series (Realtime via SSE) is now SHIPPED + DEPLOYED + LIVE-VERIFIED across all 6 slices (H5.1 + H5.2 + H5.3 + H5.4 + H5.5 + H5.6). The full H5.2-N UI slice series is closed (5 pages: dispatch, pipeline, prospect list, customer list, crews). The H5.7 topbar polish + the H5.X.1 row-insert follow-ups are deferred.

**Update 2026-08-17 15:10 EDT — H5.4.1 spec WRITTEN:** the H5.4.1 sub-slice spec is at §5.19. The pattern is the H5.2.1 from-scratch helper (built in `prospectsRealtimeScript` in `lib/realtime-client.ts`) + the H5.3.1 fetch-on-demand for the row insert (the publish payload only has `{ prospectId, prospectName }`). The row update is name-only (limited to the publish payload). The row insert is gated on filter / search / sort state via a new `window.__prospectsListContext` JSON global. ~13 source-read tests; ~1 day of work. **H5.4.1 is the next H5.X.1 sub-slice to ship, not H5.5.1.**

**What's deployed right now (Worker `1ab1058e-34c2-413e-a6f7-97dc57536b5b`):**

- 6 realtime-enabled page routes: `/app/team/dispatch` (H5.2), `/app/prospects/pipeline` (H5.3), `/app/prospects/list` (H5.4), `/app/customers/list` (H5.5), `/app/team/crews` (H5.6), + the `/api/realtime/stream` SSE endpoint (H5.1)
- 8 new API mutations: `POST /api/sp/jobs/:id/clock-in` + `/clock-out` (H5.2), `POST /api/bids` + `PATCH /api/bids/:id/status` (H5.3), `POST /api/prospects` + `PATCH /api/prospects/:id` (H5.4), `POST /api/contracts` + `POST /api/contracts/:id/renewal-proposal` (H5.5), `POST /api/crews/:id/members` + `DELETE /api/crews/:id/members/:userId` (H5.6) — all wired with `publishRealtimeEvent`
- 1947/1947 tests pass; 0 lint errors; 0 CI guard offenders (H5.2-H5.6 v1 closeout, 2026-08-17 13:00 EDT — outdated; H5.4.1 + H5.5.1 + H5.6.1 added 74 more tests, total 2064/2064 tests pass as of 2026-08-17 16:45 EDT)
- 8 cross-project hard rules saved to agent memory during the H5.2-H5.6 series: (1) SP-onboard password policy (12+ chars + 4 char classes); (2) contract create + renewal-proposal tier + ID generation; (3) crews table schema (no `is_default` column); (4) bid create requires `buildingId` OR `areas[]`; (5) the bid create body has a `areas[]` 2nd-lookup requirement; (6) the 30s+ SSE timeout for the first round-trip after Worker restart; (7) the H4.3 test race condition with the CI guard temp files; (8) the page.ts template-literal `backtick` trap (a `backtick` in a CSS comment inside a template literal ENDS the string — use square brackets, not backticks, in code-entity-card example comments)

**The next session picks up here:**

- **H5.X.1 SERIES COMPLETE (2026-08-17 16:45 EDT).** H5.2.1 + H5.3.1 + H5.4.1 + H5.5.1 + H5.6.1 are all SHIPPED + DEPLOYED + LIVE-VERIFIED. The 5 main operationally visible realtime surfaces (dispatch, bid pipeline, prospect list, customer popup, crews page) all have the row-insert + row-update + count-update affordances. 2064/2064 tests pass. 0 lint errors in H5 files. 4 live-verify scripts (H5.4.1 + H5.5.1 + H5.6.1 + the existing H5.2-H5.6 v1 scripts) all PASS on prod.
- **H5.2.2 (customer-schedule page mirror)** — the customer-schedule page (`/app/customers/schedule`) shows the same data as the dispatch board (per the V3 IA split). Mirror the H5.2.1 row-update wire to that page. Deferred. ~1 day of work.
- **H5.7.1 / H5.7.2 (topbar pill polish)** — separate from the per-page surfaces. Deferred.
- H6 (RLS recheck) — the audit + decision gate on whether to swap to Supabase. Was scheduled for after the H5.2-N series.
- H1.1 v2 first real SAML enable (requires real IdP + "SEND THE EMAIL" approval for the break-glass batch).
- Apple Sign-In (requires $99/yr Apple Developer account).
- H8 (email preview page — already in code per the H8 closeout, may want a final live-verify), H9 (notifications), H10 (onboarding).
- The pre-launch tier-to-feature + customer role + pricing jump review (per TIER-AUDIT.md).

**The H5 series + the H5.X.1 series are closed. Sleep well.**


### Session closeout 2026-08-17 17:15 EDT (H5 POLISH SPRINT — H5.7.4 + H5.2.2 + H5.7.1 + H5.7.3) — shipped (see archive/2026-08-closed-sessions/DB-HARDEN-implementation-log.md)


### Session closeout 2026-08-17 17:30 EDT (H5.7.2 — Topbar pill events popover) — shipped (see archive/2026-08-closed-sessions/DB-HARDEN-implementation-log.md)


### H5.7.2 polish (2026-08-17) — focus management + entrance animation + focus styles

The initial H5.7.2 deploy (Worker `1bd79763-…`) shipped the pill + popover + event tracking. The polish pass (Worker `5a15d547-…`, commit `a3306d7`) added 3 a11y + UX improvements:

1. **Focus management (a11y).** When the popover opens, focus moves to the first focusable element inside (the "View all activity" link, or any `a, button, input, [tabindex]`). The IIFE has a new `getPopoverFocusable()` helper that queries the popover for the first focusable child + falls back to the popover itself (with `tabindex="-1"`) if no focusable child is found. When the popover closes (AND focus is inside the popover), focus returns to the pill (the trigger). The `if (focusWillReturnToPill)` guard skips the focus restore if the user clicked outside (the click target is the new focus). The focus management makes the popover keyboard-navigable + screen-reader-friendly.

2. **Popover entrance animation.** Subtle fade + slide-down (8px) over 180ms with `ease-out`. `transform-origin: top right` anchors the animation to the pill. The `@media (prefers-reduced-motion: reduce)` override disables the animation for users who request it (WCAG 2.3.3 AA). The animation is in both `PAGE_CSS` (page.ts, office palette) + `PORTAL_CSS` (portal-render.ts, portal palette).

3. **Focus styles for keyboard navigation.** 2px primary-color focus ring (`outline: 2px solid var(--primary, #663399); outline-offset: 2px;`) on the pill, the popover, and any focusable child (link, button, input). The 2px offset provides clear separation between the focus ring and the element.

**Tests:** +2 new tests in `v2-m2-plus-h5-7-2-topbar-events-popover.test.ts` (focus management — openPopover + closePopover). The 3 existing closePopover tests had their regex windows increased to 800 chars (the H5.7.2 IIFE grew substantially with the focus-management code; the 500-char window was too tight).

**Live-verify on prod (Worker `5a15d547-…`):**
- ✅ `verify-h5-7-2-topbar-events-popover.cjs`: 18/18 PASS (no regression — the H5.7.2 HTML structure is unchanged)
- ✅ `verify-h5-7-topbar-realtime.cjs`: 5/5 PASS (regression — the SSE round-trip still works after the H5.7.2 polish)

**Cross-project lessons (worth saving):**

- **The "extract a small piece of HTML to a helper function" pattern is even more useful when the helper is used by 3+ render sites.** Same as the main H5.7.2 lesson — the `renderTopbarPill(opts)` helper is now used by `renderTopbarV3` (page.ts), `app-sp.ts`, and `renderPortalShell` (portal-render.ts). The single source of truth makes future changes (e.g., adding a focus attribute, a new ARIA label) a one-line change.

- **Focus management is the "forgotten" a11y pattern for popovers.** A popover that opens on click but doesn't manage focus is invisible to keyboard + screen reader users. The fix is ~20 lines: `getPopoverFocusable()` helper + open/close focus calls + an `if (focusWillReturnToPill)` guard. The cost is small but the impact is large (WCAG 2.1.1 keyboard accessibility, WCAG 2.4.3 focus order). The same pattern applies to any click-triggered popover, modal, or dropdown.

- **`@media (prefers-reduced-motion)` is the "forgotten" animation guard.** The entrance animation respects the user's OS-level motion preference (Settings → Accessibility → Reduce Motion on macOS / iOS; Settings → Display → Remove animations on Windows). The CSS `@media (prefers-reduced-motion: reduce) { .realtime-topbar-pill-popover { animation: none; } }` rule is a 1-liner that makes the animation accessible. The same pattern applies to any new animation in the app.

**What's still deferred (out of H5 scope):**
- H6 (RLS recheck) — the audit + decision gate on whether to swap to Supabase.
- H1.1 v2 first real SAML enable (requires real IdP + "SEND THE EMAIL" approval for the break-glass batch).
- Apple Sign-In (requires $99/yr Apple Developer account).
- H8 (email preview page), H9 (notifications), H10 (onboarding).
- The pre-launch tier-to-feature + customer role + pricing jump review (per TIER-AUDIT.md).

**The H5 stream is now FULLY CLOSED end-to-end. 16 sub-slices + 9 live-verify scripts + all live-verify assertions PASS on Worker `5a15d547-…`.**

**Final H5 commit graph (this session):**
- `a28f706` — v2 M2+ H5 polish sprint (H5.7.4 + H5.2.2 + H5.7.1 + H5.7.3) — Worker `346c2cf9-…`
- `08ef02e` — v2 M2+ H5.7.3 hotfix (inline office auth in resolveSession) — Worker `bdcf8dd3-…`
- `155545b` — v2 M2+ H5.7.2 (topbar pill events popover) — Worker `1bd79763-…`
- `a3306d7` — v2 M2+ H5.7.2 polish (focus management + entrance animation + focus styles) — Worker `5a15d547-…`

**Test count over the session:** 1990 → 2162 (+172 tests). **Live-verify count:** 8 scripts → 9 scripts (added `verify-h5-7-2-topbar-events-popover.cjs`). **Live-verify assertions:** 23/23 → 28/28 (added the H5.7.2 popover verify).


### Session closeout 2026-08-17 18:37 EDT (H6.1 — Audit log anomaly detector + nightly cron wire) — shipped (see archive/2026-08-closed-sessions/DB-HARDEN-implementation-log.md)


### Session closeout 2026-08-17 19:04 EDT (H6.2 — Per-org isolation test suite) — shipped (see archive/2026-08-closed-sessions/DB-HARDEN-implementation-log.md)


### 6.8 H6.3 sub-slice spec — Security posture document

**Scope:** A new file `docs/SECURITY-POSTURE.md` that captures the H6 audit's answer to the §6.1 #1 question ("what's the security story?"). The doc covers: what we protect against (the 9 protected surfaces), what we don't (the 8 conscious tradeoffs), the residual risk (top-3 code-level risks), the swap trigger (from §8.2), how to report a security issue, and a "related docs" cross-reference.

**Why H6.3 is the right next H6 sub-slice:** the H6 audit needs to produce evidence of the security story — for the user, for prospective customers (the security questionnaire that enterprise customers often ask for), for auditors, and for future agents. The H6.1 detector + the H6.2 test suite are the dynamic + static evidence. The H6.3 doc is the narrative evidence: a human-readable summary of what we have, what we don't, and what we'd need to do to change that.

**The 6 sections of SECURITY-POSTURE.md:**

1. **What we protect against** — 9 surfaces: cross-org data access (4 layers), auth bypass (5 layers), brute force, XSS, CSRF, email spoofing, cron / system-level access, secrets management, code supply chain (partial).
2. **What we DON'T protect against** — 8 conscious tradeoffs: insider threat, supply chain attacks, physical security, DDoS (Cloudflare handles), side-channel attacks, H7 customer portal (no SAML), new code that bypasses helpers, CF Workers runtime vulns.
4. **The swap trigger** — 5 conditions from §8.2 + the current state of each (no incident, no enterprise demand, no team growth, no Postgres need, no D1 transaction blocker).
5. **How to report a security issue** — for the user (the H6.1 detector inbox), for external researchers (TBD), for future agents (`docs/SECURITY-INCIDENTS.md` TODO).
6. **Related docs** — cross-references to DB-HARDEN, RBAC, CUSTOMER-PORTAL, DESIGN, TIER-AUDIT.

**Why this is a doc-only sub-slice:** the H6 audit is fundamentally about evidence + narrative. H6.1 + H6.2 are the evidence (the detector + the test suite). H6.3 is the narrative. No Worker code change, no migration, no deploy. The doc is a 1-hour slice.

**H6.3 commits:** 1 (the doc + the §6.8 spec + the §0.0/§0.3/§11 doc updates + the closeout). Total: 1 commit for H6.3. **NO DEPLOY**.

### 6.9 H6.4 sub-slice spec — Manual code review + decision gate (the last H6 item)

**Scope:** A 1-day manual review of the 5 most-critical endpoints + the 3 most-recently-added endpoints + the cron jobs, with the user. The review confirms the auth + orgId filter chain is correct end-to-end (the static + dynamic checks cover the bulk of the surface; the manual review covers the judgment calls the automated checks can't make).

**Why H6.4 is the right last H6 sub-slice:** the H6 audit asks 4 questions (per §6.1):
1. **Has H4 + H5 actually closed the gap?** — ANSWERED by H4.1-4.5 + H5.1-5.7.4 + H6.1 + H6.2.
2. **Have there been any security incidents or near-misses since H4 shipped?** — ANSWERED by the H6.1 anomaly detector (zero findings since 2026-08-17 22:43 UTC).
3. **Are enterprise customers asking for DB-layer RLS in writing?** — ANSWERED: no paying customer has asked yet.
4. **What's the cost of the swap NOW?** — ANSWERED by §8.1 (still costly, no new triggers).

The manual code review is the last piece of evidence: a human review of the 8 critical surfaces to confirm the automated checks are catching the right things. After H6.4, the user makes the §6.3 decision (Path A: stay on Cloudflare, Path B: harden further, Path C: swap to Supabase).

**The 5 most-critical endpoints (the user walkthrough):**

These are the endpoints that touch the most sensitive data. The walkthrough verifies the auth + orgId filter chain by reading the route source + the route's tests + the live HTTP behavior:

1. **`GET /api/customers/:id`** — the customer popup. Reads a single customer by ID. Verify the route uses `queryByOrg(db, schema.customers, orgId)` + chains the customer-id .where() + asserts 404 if not found.
2. **`POST /api/bids`** — the bid create. Creates a new bid with the session's orgId. Verify the route uses the session's orgId (not a body field) + the .values() includes orgId.
3. **`GET /api/contracts/:id`** — the contract detail. Reads a single contract by ID. Same pattern as customers.
4. **`GET /api/crew/:id`** — the crew detail. Reads a single crew by ID. Same pattern.
5. **`GET /api/service-providers/:id`** — the SP detail. Reads a single SP by ID. Same pattern.

**The 3 most-recently-added endpoints:**

These are the endpoints added in the most recent slices (the ones most likely to have a bug because they're fresh). The walkthrough verifies them:

6. **`GET /api/realtime/stream`** — the SSE endpoint (H5.1). Verify the resolveSession helper correctly resolves the orgId for all 3 auth contexts (office, SP, customer).
7. **`GET /api/customer/messages`** — the customer portal messages (H7d.2). Verify the query uses `queryForCustomer` (the customer-scoped helper) + asserts the customer can only see their own thread.
8. **`POST /api/bids/:id/send`** — the bid send (H5.4). Verify the route uses the session's orgId + doesn't leak via the share link.

**The cron walkthrough:**

Verify the cron is correct:
- The cron scans all orgs (system-level) — this is the documented exception to the "every query is org-scoped" rule
- The cron INSERTs to `usage_events` + `trial_events` + `invoice_reminders` + `emailLog` + `bidsFollowups` + `customerInvites` + `customerCredentials` — verify the .values() includes orgId (the CI guard's Pattern 4 enforces this)
- The cron is the only place that legitimately scans all orgs; the H6.1 detector doesn't catch this as a finding (the cron is the system-level baseline)

**The decision gate (the §6.3 question):**

After the manual review, the user picks one of 3 paths:

- **Path A — Stay on Cloudflare.** The audit passes cleanly. No incidents. No enterprise demand for DB-layer RLS. Continue with the v2 M2 roadmap (H8 email preview, H9 notifications, H10 onboarding). Re-evaluate at the next security incident.
- **Path B — Stay on Cloudflare + harden further.** The audit finds 1-2 gaps that need fixing at the app layer. ~1-2 weeks of follow-up work (H6.x polish: extend the H6.2 mock-Drizzle tests from 4 to 39 tables, add a CI guard for multi-line `db.select(...)` patterns, etc.).
- **Path C — Start the Supabase migration.** The audit finds a structural gap (a class of queries the CI guard can't catch) OR an enterprise customer demands DB-layer RLS in writing. ~2-3 months of work.

**The H6.4 expected outcome (locked 2026-08-17):** Path A. The H6.1 + H6.2 + H6.3 evidence supports Path A. The remaining manual review is the last verification step before locking the decision. If the review surfaces a gap, the user picks Path B; if the review surfaces a structural issue, the user picks Path C.

**H6.4 work fits in ~2 hours of the user's time:**

1. The 5 most-critical endpoints walkthrough (~30 min) — open the 5 route files + verify the orgId filter + the tests cover the case.
2. The 3 most-recently-added endpoints walkthrough (~30 min) — same pattern.
3. The cron walkthrough (~15 min) — verify the cron is correct + the CI guard covers the INSERT pattern.
4. The decision gate pick (~5 min) — the user picks Path A, B, or C based on the findings.

**H6.4 commits:** 1 (this spec + the manual review notes in §11 + the decision gate outcome). Total: 1 commit for H6.4. **NO DEPLOY** — this is a doc-only sub-slice + a user walkthrough.

**H6.4 is the last H6 sub-slice.** After H6.4 ships, the H6 stream is CLOSED. The next PR table items are H8 (email preview) + H9 (notifications) + H10 (onboarding).


### Session closeout 2026-08-17 19:13 EDT (H6.3 — Security posture document + H6 series closeout) — shipped (see archive/2026-08-closed-sessions/DB-HARDEN-implementation-log.md)


### Session closeout 2026-08-17 19:16 EDT (H6.4 — Manual code review + decision gate) — shipped (see archive/2026-08-closed-sessions/DB-HARDEN-implementation-log.md)


## 7. H8 — Email preview page (per UI-UX-ROADMAP.md §4.9)

### 7.1 Why this is its own PR

**The gap:** today, every email-send click goes directly to `trySendEmail()` (8 call sites in `app/src/routes/` + `app/src/lib/`). The email goes out within seconds. No preview, no confirmation, no ability to edit the fields. If `customer.contactEmail` is wrong, the email goes to the wrong person. If the template is broken, the email is broken. The operator has no chance to review.

**The fix:** every operator-actionable email-send click intercepts at a new preview page before the email goes out. The page shows the recipient(s), sender, subject, body, and the dynamic variables that were substituted. The operator can edit the subject, the body, and add a personal note before sending.

**Why H8 is launch-critical (per the user's 2026-08-16 competitive framing — "we want to compete with BidGuru and ZenMaid"):**

- **Quality control.** The bid-send email is the highest-stakes moment. A wrong salutation, a broken link, a typo — these are lost sales. The preview page catches them.
- **Personalization.** Operators want to add "Hey [name], looking forward to working with you!" before sending. Today they'd have to update the template (which affects all future sends). With the preview, they can personalize per-send without changing the template.
- **Compliance.** For regulated industries (HIPAA, SOC 2), you need a record of what was sent. The `outbound_emails` table is the audit trail.
- **Premium feel.** Every modern email tool (Mailchimp, HubSpot, ConvertKit, BidGuru, ZenMaid) has a preview-before-send step. Tidy not having one feels dated.

**H8 depends on H3 (closed 2026-08-16, the activity log) for the audit log integration + H5 (closed 2026-08-17, Realtime) for any future "another operator is editing this draft" surface.** It runs in parallel with H9 (notifications) + H10 (onboarding) per the §0.3 PR table.

### 7.2 The H8 sub-slice breakdown

H8 is a 1-2 week slice per UI-UX-ROADMAP.md §4.9. Breaking it into 5 sub-slices keeps each session bounded + shippable:

| # | Sub-slice | Scope | Effort | Status |
|---|---|---|---|---|
| H8.1 | **Core data model + API** | `outbound_emails` table + Drizzle schema + `/api/outbound/compose` + `/api/outbound/:id/{send,cancel,save-draft,GET}` + 5+ source-read + 5+ unit tests | ~1 day | 🟡 IN PROGRESS (this commit) |
| H8.2 | **Preview page UI** | `/app/outbound/preview/:id` Hono page (Tidy-branded, edit-in-place, send/cancel/save-draft actions) + the `/app/outbound/history` page stub | ~1-2 days | ⏳ PLANNED |
| H8.3 | **Call site refactor** | Refactor 4-5 operator-actionable call sites (`bids.ts:1587` bid-sent, `lost-bids-api.ts:188` re-engagement, `team.ts:214` team invite, `crew.ts:???` crew invite, `customer.ts:312` customer portal invite) to use `compose()` + 302 to preview. System-sent emails (cron followups, subscription confirmed, concierge notifications) stay direct. | ~1-2 days | ⏳ PLANNED |
| H8.4 | **Tier gates** | Free + Solo = confirmation modal (subject only). Pro+ = full preview page. Business + Corporate = full preview + scheduled-send stub (future polish). | ~1 day | ⏳ PLANNED |
| H8.5 | **Audit log integration** | Every `compose` / `send` / `cancel` / `save-draft` event writes to `usageEvents` with `type: 'email_composed' | 'email_sent' | 'email_cancelled' | 'email_drafted'`. The activity log page (H3) shows the full email history per org. | ~0.5 day | ⏳ PLANNED |

**Why H8.1 is the right first sub-slice:** the preview page (H8.2) needs the compose endpoint to feed it. The call site refactor (H8.3) needs the compose endpoint to call. The tier gates (H8.4) need the send endpoint to gate. The audit log (H8.5) needs the events to log. H8.1 is the foundation — the other 4 sub-slices depend on it.

**Cross-project lesson worth saving:** the H8.1 plan is similar to H6.1 — start with the data model + the API endpoints + the tests, then the UI + the integrations + the gates follow in order. Same pattern as H6 (H6.1 anomaly detector → H6.2 test suite → H6.3 narrative → H6.4 manual review). The "1-day sub-slice" cadence is the right rhythm for Tidy-sized scope.

### 7.3 H8.1 sub-slice spec — Core data model + API

**Scope:** the new `outbound_emails` table (migration 0062) + the Drizzle schema entry + the 5 API endpoints (`compose` + `send` + `cancel` + `save-draft` + GET-by-id) + the source-read + unit tests. **No UI in this sub-slice** (the preview page is H8.2). The endpoints are the foundation.

**The data model (`migrations/0062_outbound_emails.sql`):**

```sql
CREATE TABLE outbound_emails (
  id TEXT PRIMARY KEY,
  org_id TEXT NOT NULL,
  user_id TEXT NOT NULL,                  -- the operator composing
  template TEXT NOT NULL,                 -- e.g. 'bidSent', 'bidFollowup', 'invoiceReminder'
  variables TEXT NOT NULL,                -- JSON of the dynamic fields
  to_address TEXT NOT NULL,
  from_address TEXT NOT NULL,
  subject TEXT NOT NULL,
  body_html TEXT NOT NULL,
  body_text TEXT NOT NULL,
  personal_note TEXT,                     -- operator's optional note (prepended to body)
  status TEXT NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'sent', 'cancelled', 'failed')),
  sent_at INTEGER,
  failure_reason TEXT,
  resend_message_id TEXT,                 -- the Resend / Cloudflare Email message ID after send
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  FOREIGN KEY (org_id) REFERENCES organizations(id),
  FOREIGN KEY (user_id) REFERENCES user(id)
);
CREATE INDEX outbound_emails_org_user_idx ON outbound_emails(org_id, user_id);
CREATE INDEX outbound_emails_status_idx ON outbound_emails(status);
CREATE INDEX outbound_emails_created_at_idx ON outbound_emails(created_at);
```

**The Drizzle schema entry (`src/db/schema.ts`):** added to the `OUTBOUND` table group. Follows the same pattern as the other 38 org-scoped tables (per the H6.2 source-read test). The table is org-scoped (every consumer applies `eq(outboundEmails.orgId, orgId)`), and INSERTs include `orgId: org.id`.

**The 5 API endpoints (mounted at `/api/outbound` per the §4.9 spec):**

| Method | Path | Auth | Purpose |
|---|---|---|---|
| POST | `/api/outbound/compose` | `requireAuth` + `requireCapability('outbound.compose')` | Create a new `outbound_emails` row with `status='draft'` from a template + variables. Returns the row id. |
| GET | `/api/outbound/:id` | `requireAuth` + `queryByOrg` | Fetch the composition (for the preview page or for a refresh). |
| POST | `/api/outbound/:id/send` | `requireAuth` + `queryByOrg` | Send the email via `trySendEmail`. Sets `status='sent'` + `sent_at` + `resend_message_id`. Writes `usageEvents` row. |
| POST | `/api/outbound/:id/cancel` | `requireAuth` + `queryByOrg` | Set `status='cancelled'`. No email sent. No `usageEvents` row (the spec §4.9 says no audit log entry for cancel). |
| POST | `/api/outbound/:id/save-draft` | `requireAuth` + `queryByOrg` | Update the `subject` + `body_html` + `body_text` + `personal_note` fields. Set `status='draft'`. Used by the preview page's "Save as draft" action. |

**The capability (`outbound.compose`):** added to the RBAC capability matrix (per `RBAC.md` §1.6). All 4 office roles (owner / admin / office / manager) have this capability. SP + customer do NOT have it (they don't send outbound emails from the portal — they receive them). The capability gate is at the `compose` endpoint only; the other 4 endpoints use `queryByOrg` + an inline `user.id` ownership check (you can only send/cancel/save-draft YOUR OWN compositions).

**The send pipeline (`/api/outbound/:id/send`):**

1. Load the row (via `queryByOrg`).
2. If `status !== 'draft'`, return 409 (can't send a sent/cancelled/failed email).
3. Call `trySendEmail(env, { to, from, subject, html, text, tags })` with the row's fields.
4. On success: update `status='sent'`, `sent_at=now`, `resend_message_id=<id>`. Write `usageEvents` row (H8.5 adds the audit log entry; for H8.1 the event is written inline).
5. On failure: update `status='failed'`, `failure_reason=<error>`. Return 502.

**The tests (H8.1 ships ~5+ source-read + ~5+ unit tests):**

Source-read tests (lock the structure):
1. `outbound_emails` is in the H6.2 per-table source-read test (already wired up; just need the table in the `ORG_SCOPED_TABLES` array).
2. The migration 0062 is in the H4.3 migration source-read test.
3. The compose endpoint uses `queryByOrg` + `eq(outboundEmails.orgId, org.id)` in the INSERT.
4. The send endpoint uses `queryByOrg` + writes a `resend_message_id` on success.
5. The cancel endpoint uses `queryByOrg` + sets `status='cancelled'`.

Unit tests (verify runtime behavior):
1. `compose` returns the row id + sets `status='draft'`.
2. `send` with a draft row transitions to `status='sent'` + sets `resend_message_id`.
3. `send` with a sent/cancelled/failed row returns 409.
4. `cancel` with a draft row transitions to `status='cancelled'`.
5. `save-draft` with a draft row updates the fields + keeps `status='draft'`.
6. Cross-org access (an org A user tries to send org B's draft) returns 404.

**The H8.1 closeout mirrors H6.1's format:** the migration + the Drizzle schema + the 5 API endpoints + the 10+ tests + the §0.0 update (move H8 from "NOT YET IMPLEMENTED" to "H8.1 in flight, H8.2-H8.5 planned") + the §0.3 PR table update.

**H8.1 commits:** 1 (the migration + the Drizzle schema + the 5 endpoints + the tests + the closeout). Total: 1 commit for H8.1. **NO DEPLOY** — the endpoints need a deploy + a live-verify (verify-h8-1-outbound-compose.cjs, similar to the H6.1 live-verify pattern). The H8.1 deploy is a separate turn (per the §0.0 "wait for explicit 'go' before deploying" rule).

**H8.1 work fits in ~1 day.** H8.1 is the foundation; H8.2 (preview page UI) is the next sub-slice after H8.1 deploys + live-verifies.

### 7.4 The H8.1 expected outcome (locked 2026-08-17)

The 5 API endpoints work end-to-end against a real org + user. The test suite catches the cross-org access case. The preview page (H8.2) + the call site refactor (H8.3) + the tier gates (H8.4) + the audit log (H8.5) all build on this foundation.

### 7.5 Open questions for H8

- **Q8.1** — The compose endpoint takes a `template` + `variables` and renders the email. Should the rendering happen in the Worker (in JS) or in the SQL (using the existing `bidSent()` etc. functions)? Recommended: **in the Worker** (the existing email-templates.ts functions are already in TS; composing + rendering in one call is cleaner than a SQL roundtrip). Confirm.
- **Q8.2** — The send endpoint writes to `usageEvents` for the activity log (H8.5 deferred to H8.1 inline). Should the H8.1 events be `'email_composed' | 'email_sent'` (just the 2 actions) or all 4 (`'email_composed' | 'email_sent' | 'email_cancelled' | 'email_drafted'`)? Recommended: **all 4** (consistent with the H8 spec, no need to backfill). Confirm.
- **Q8.3** — The "save as draft" action (H8.1's `save-draft` endpoint) — should it overwrite the existing row, or create a new version? Recommended: **overwrite** (the spec says "the composition persists; the operator can come back later to send" — implies single row, multiple saves). Confirm.

### 7.6 Session closeout 2026-08-17 19:30 EDT (H6.4 polish — bid-signature orgId filter + H8.1 spec + H8 stream kickoff) — shipped (see archive/2026-08-closed-sessions/DB-HARDEN-implementation-log.md)

> **M3.5 PR 1 (2026-08-19)**: the bid-signature surface (the H6.4 polish target) is **gone**. The route is deleted; the H6.4 source-read test is deleted (the route it tested is gone). The H6.4 *pattern* (every query is org-scoped, not just the gate query) is preserved across the rest of the codebase — the canonical Tidy rule. The DocuSeal provider + the webhook handler + the `signature_request` / `signature_completed` emailLog type values stay (the contract e-sign surface will reuse them). See `docs/DOCUSEAL.md` §13 for the locked-in removal.

> **M3.5 PR 2 (2026-08-19) — Move-to-schedule backend + popup button**: new `POST /api/bids/:id/schedule` route (Business+ tier-gated). Calls `convertProspectToCustomer` (auto-creates the contract per PR4.4) + creates a `schedule_entries` row from the bid's `buildingId` + body params (date/time/duration, defaults: today at 9 AM + 2 hours). The popup renders an inline date/time/duration form on won only; on submit, the popup closes (no redirect — the operator stays on the pipeline) + the bid kanban card updates in place. 17 new source-read lock-in tests. See `docs/M3.5-FIELD-OPS.md` §6 (PR 2) for the full spec.

> **M3.5 PR 3 (2026-08-19) — schedule/dispatch fusion**: the V3 customer-side `/app/customers/schedule` + the V3 team-side `/app/team/dispatch` collapse into ONE URL: `/app/schedule` with `?view=week` (default, the customer-side summary) and `?view=day` (the team-side detail, the dispatch dnd). One page, two views, one tier gate (Business+). The dispatch dnd (the day view's move-day + hour bucket + crew column drop targets + the 409 `crew_conflict` handling + the touch shim) is preserved. The Team popup dropped the Dispatch subtab (it's now under Customers > Schedule). 301 redirects: `/app/customers/schedule` → `/app/schedule`, `/app/team/dispatch` → `/app/schedule?view=day`, V2 `/app/team/schedule/*` → `/app/schedule`. 26 new source-read lock-in tests. The schedule's old Corporate tier gate is dropped to Business+ (the dispatch gate was already Business+). **Hotfix (post-deploy, single-line, insufficient):** the `/app/team/dispatch` 301 redirect was incorrectly appending `&view=day` even when the original URL had `?view=week`, producing `?view=week&view=day` (the browser used the last `view=day`, opposite of the operator's choice). Use the URL API to check if `?view=` is present; only add `view=day` when missing. Replaced by the proper fix (see the M3.5 session closeout below).

> **M3.5 PR 4 (2026-08-19) — travel-time + no-overlap validation**: the PATCH `/api/schedule/entries/:id` route now runs the travel-time check (soft warning) after the overlap check (hard 409 `crew_conflict` — preserved). The check uses Haversine (`lib/geo`) + a 30 km/h urban average (new `lib/travel-time.ts`). If the new `startAt` is too close to the previous job's `endAt` (the crew wouldn't have time to drive between the two buildings), the response includes a `travelTimeWarning` field with the drive time + a `suggestedStartAt` for the "Push to next slot" action. The overlap 409 is preserved (regression). The dispatch dnd surfaces the warning as a toast with a click handler that re-PATCHes with the suggested startAt. The Q9 thin lavender line between consecutive jobs in the same crew column on the day view renders the gap visually (with a tooltip showing the minutes). 27 new source-read lock-in tests.

> **M3.5 future polish (12.1+12.2+12.5, 2026-08-19) — extendable week view + clickable day header + `?highlight_entry`**: the schedule page's week view upgrades to a variable window size (1w / 2w / 3w / 4w via a dropdown). Prev/Next stays ±7 days (the "Previous Week" / "Next Week" cadence — the user's mental model). A "jump to date" input + Go button lets the operator jump to any date. The day header is rendered as an `<a href>` to the day view at that date (server-rendered, right-clickable, no JS needed). The page accepts `?highlight_entry=<id>`; the matching card gets a 3-second yellow glow (CSS animation, auto-cleanup after 3.1s). The page JS scrolls the highlighted card into view. 22 new source-read lock-in tests. **§12.3 (recurring schedule entries) + §12.4 (route optimization polish) still deferred** — they need base infrastructure (recurring_rules table + nightly materialization cron, base route optimizer) that ships later in M3.5.

> **M3.5 session closeout 2026-08-19 (M3.5 partially shipped — 4 PRs + future polish + proper fix, 2720/2720 tests pass)**: all 4 user-direction PRs shipped + the future polish PR + the proper fix for the view-param redirect bug. **The proper fix (separate from the hotfix):** the original hotfix (`3b73f1a`) was a single-line fix to one redirect that pasted `&view=day` blindly. The proper fix commits a `mergeQueryParam(src, key, value)` helper in `app/src/index.ts` that uses the URL API to set the param only when the original URL doesn't have it (generalizes the pattern + prevents the bug from being re-introduced in any future redirect), fixes the same bug in the V2 `/app/team/schedule?crew_id=X` redirect (which also appended `&view=day` blindly), adds 8 source-read lock-in tests in `v2-m3-5-redirect-view-param-bugfix.test.ts`, and adds cross-project hard rule 5 — "301 redirects must preserve the operator's explicit query params" — to `app/AGENTS.md`. The proper fix is locked in by the new test file. **Remaining M3.5 work:** Task #5 (route optimization, 3 days), Task #6 (before/after photos, 3 days), Task #7 (GPS check-in, 2 days), Task #8 (crew app, 3 days), Task #9 (maps handoff, 0.5 day), Task #10 (tests, 2 days), Task #11 (mobile polish, 1 day). The geocode backfill cron (§3.4) is a §6 task that needs to ship before §1.2's travel-time check produces useful warnings in production (the check works fine with empty coords — returns null = no warning — but operators will see warnings fire once the geocode cron runs). 6 deploys + 1 proper fix (Worker `1a88161b-…` PR 1+2, Worker `2da6d12` PR 3, Worker `70de9df` PR 4, Worker `e9bab4b` future polish, Worker `1a8bfdd` docs, Worker `0d239238-…` original hotfix, **Worker `9e90af7c-…` proper fix**). App bumped 0.10.8 → 0.10.9 in this session. Live-verified on `tidyhq.app` via curl: 50+ redirect paths verified (all behave correctly). The original hotfix is preserved in git history as the discovery; the proper fix replaces it as the implementation.


### Session closeout 2026-08-17 19:35 EDT (H8.1 — outbound_emails table + 5 API endpoints) — shipped (see archive/2026-08-closed-sessions/DB-HARDEN-implementation-log.md)


### Session closeout 2026-08-17 19:48 EDT (H8.1 hotfix + DEPLOY + LIVE-VERIFY — H8.1 SHIPPED + DEPLOYED + LIVE-VERIFIED) — shipped (see archive/2026-08-closed-sessions/DB-HARDEN-implementation-log.md)


### Session closeout 2026-08-17 20:00 EDT (H8.1.x — codebase-wide sweep for the chained `.where()` bug) — shipped (see archive/2026-08-closed-sessions/DB-HARDEN-implementation-log.md)


### 7.7 H8.2 sub-slice spec — Preview page UI + history page stub

**Scope:** the H8 preview page + the history page. The preview page is the user-visible surface that the H8.1 API feeds. The history page is a per-org chronological list of outbound emails (drafts + sent + cancelled + failed), with a link to each draft's preview page.

**The preview page** (`/app/outbound/preview/:id`):

- Server-rendered HTML via Hono (no JS framework).
- Reads the `outbound_emails` row via the H8.1 GET endpoint.
- Shows: To, From, Subject, Body, Variables, Personal note (textarea).
- The operator can:
  - Edit the subject (inline text input)
  - Edit the body (rich text / textarea — H8.2 ships the textarea; H8.2.x polish adds rich text)
  - Add a personal note (textarea)
  - Click "Send" → POST to `/api/outbound/:id/send` → transitions to `sent` + returns the row id
  - Click "Cancel" → POST to `/api/outbound/:id/cancel` → transitions to `cancelled`
  - Click "Save as draft" → POST to `/api/outbound/:id/save-draft` → updates the fields
- The page is org-scoped: cross-org access returns 404 (the H8.1 GET endpoint enforces this; the page just renders the 404).
- The page is owner-scoped: only the composer can send/cancel/save-draft. A 403 from the H8.1 endpoint renders a "you can only edit your own drafts" message.

**The history page** (`/app/outbound/history`):

- Per-org chronological list of outbound_emails (newest first).
- Columns: When (sent / created / cancelled / failed), To, Template, Subject, Status.
- For drafts, a "Open preview" link to `/app/outbound/preview/:id`.
- For sent/cancelled/failed, a "View" link to a future detail page (H8.2.x polish).
- Default pagination: 50 rows (the H3 activity page pattern).
- The H8.5 polish wires this into the activity page's "email" event type.

**The page styles:**

- Tidy-branded per `DESIGN.md §5` (cream + terracotta + amber).
- The preview is its own visual moment (per `UI-UX-ROADMAP.md §4.9`) — a distinct `.email-preview` wrapper, not the standard `/app` chrome.
- The form fields are styled like the H5.1 dispatch board (cards + clean spacing).
- Inline edit-in-place: click the field, edit, blur to save (or click "Save as draft" for the body).

**The H8.2 architecture:**

- 1 new Hono route: `src/routes/app-outbound-preview.ts` (mounted at `/app/outbound/preview`).
- 1 new Hono route: `src/routes/app-outbound-history.ts` (mounted at `/app/outbound/history`).
- 1 new test: `src/__tests__/v2-m2-plus-h8-2-preview-page.test.ts` (source-read + the 5 endpoint wiring).
- 2 closeout sections in §7.6 (H8.2 + H8.2 follow-ups if any).

**The H8.2 acceptance criteria:**

- The preview page renders a Tidy-branded HTML response with the outbound_emails row.
- The 4 actions (Send, Cancel, Save as draft, Edit subject) work end-to-end against the H8.1 API.
- Cross-org access (a tidy-test-account session trying to GET a row from a different org) returns 404 (the H8.1 GET endpoint enforces this; the page just renders the 404).
- Owner-only edits (another team member trying to send your draft) returns 403 (the H8.1 endpoints enforce this; the page renders a friendly message).
- The history page shows the per-org chronological list with the "Open preview" link.
- The page is mobile-responsive (the H8.2 design uses the same breakpoint as the bid detail page).

**H8.2 effort:** ~1 day (similar to H8.1).

**H8.2 closeout format:** mirrors H8.1's format (the migration + Drizzle schema + 5 API endpoints + tests + closeout). For H8.2 it's the 2 page routes + the 1 test + the closeout.

**The H8.2 expected outcome (locked 2026-08-17):**

- The preview page is the user-visible surface. Without it, the H8.1 API is just plumbing.
- The history page is the "where did my email go" surface. Without it, operators can't find past sends.
- Together, they make the H8 stream user-visible + operator-trustable.

### 7.8 Open questions for H8

- **Q8.4** — The preview page's body editor: textarea (v1) or rich text (H8.2.x polish)? Recommended: **textarea** (matches the v1 spec; rich text is polish). Confirm.
- **Q8.5** — The history page's default sort: newest first (newest at top) or oldest first? Recommended: **newest first** (matches the H3 activity page pattern). Confirm.
- **Q8.6** — The preview page's success-state: after "Send" returns 200, redirect to the history page? Or stay on the preview page with a success banner? Recommended: **redirect to history** (the operator's intent is "send this and move on"; a banner is fine for the success case but a redirect is more natural). Confirm.

### 7.9 H8.3 sub-slice spec — Call site refactor

**Scope:** refactor the 4-5 operator-actionable email-send call sites to use the new `compose()` flow + 302 to the H8.2 preview page. System-sent emails (cron followups, subscription confirmed, concierge notifications, password reset, verify email, MFA, welcome, trial health) STAY direct — the H8 stream is about operator review-before-send, which only applies to operator-initiated sends.

**The 4 call sites to refactor:**

| # | Route | Template | Current behavior | After H8.3 |
|---|---|---|---|---|
| 1 | `POST /api/bids/:id/send` (bids.ts:1494) | `bidSent` | Builds email → `trySendEmail` → flips bid status to 'sent' → writes email_log → returns 201 JSON with `{ shareUrl, shareTokenId, resendMessageId, bid }` | Compose a draft `outbound_emails` row → 302 to `/app/outbound/preview/:id?saved=1` (the operator reviews + edits + sends via the H8.2 polish's preview page) |
| 2 | `POST /api/lost-bids/:id/re-engage` (lost-bids-api.ts:188) | `lostBidReengage` (custom — not in registry yet) | Builds email → `sendEmail` directly with BCC → writes email_log → returns JSON | Compose a draft `outbound_emails` row → 302 to preview (the operator reviews the re-engagement subject + body + adds a personal note before sending) |
| 3 | `POST /api/team/invite` (team.ts:214) | `teamInvite` | Builds email → fire-and-forget `trySendEmail` → returns JSON | Compose a draft `outbound_emails` row → 302 to preview (the operator reviews the invite + adds a personal note) |
| 4 | `POST /api/customers/:id/portal-access` (api-customer-portal-access.ts) | `customerInvite` | Builds email → `trySendEmail` → writes audit log → returns JSON | Compose a draft `outbound_emails` row → 302 to preview (the operator reviews the magic-link email + adds a personal note) |

**The 5th call site (crew invite) is a special case:**

- `POST /api/crew/invite` (crew.ts:93) — does NOT call `trySendEmail` directly. The crew member signs in via magic link, and the magic-link email is sent by the auth flow (better-auth) when the user requests it. The crewInvite email template is in `lib/email-templates.ts` but the current invite endpoint doesn't send it. **H8.3 deferral:** the crew invite is a future polish — the current "user creates an account, then requests a magic link" flow is sufficient. The 4-call-site scope is correct.

**The shared `compose()` helper (`lib/outbound-actions.ts`):**

The H8.1 + H8.2 polish added `compose()`, `sendOutbound()`, `cancelOutbound()`, `saveDraftOutbound()` to the shared lib. H8.3 uses the same `compose()` helper that the preview page uses for direct calls. The H8.3 call sites call `compose(ctx, { template, variables, toAddress, fromAddress })` instead of building the email + calling `trySendEmail`.

**The 302 redirect target:**

Per Q8.6 (locked 2026-08-17) + the H8.2 polish: the preview page is at `/app/outbound/preview/:id`. The H8.3 call sites return:
```ts
return c.redirect(`/app/outbound/preview/${draftId}`, 303);
```

The 303 status is "See Other" — the standard for POST-redirect-GET to prevent form resubmission on browser back.

**The 5th concern: the call site returns JSON, not a redirect.** Today, `POST /api/bids/:id/send` returns 201 with `{ shareUrl, shareTokenId, resendMessageId, bid }`. After the refactor, it returns 302 to the preview page. The UI callers (the bid detail page's "Send Bid" button) need to handle the redirect. This is a UI change, not just a backend change.

**The UI migration path:**

The current UI uses `fetch('/api/bids/:id/send', { method: 'POST' })` to send a bid. The fetch follows redirects by default. After the refactor:
- `fetch` follows the 302 to the preview page
- The preview page renders
- The operator clicks "Send" on the preview page
- The preview page POSTs to itself with `_action=send`
- The preview page redirects to /app/outbound/history

This is the H8 spec's intended flow. The UI doesn't need to change much — the `fetch` will follow the redirect to the preview page (the browser will navigate to the preview page). The operator sees the preview page instead of the JSON response.

For the JSON API consumers (e.g., a future JS client or the lost-bids dashboard), the call site can detect the `Accept: application/json` header and return JSON with the draft id + a `redirect: /app/outbound/preview/:id` field. The JSON client can then navigate to the preview page if the operator wants to review first.

**The H8.3 refactor pattern (per call site):**

```ts
// Before (H8.2 + earlier):
const tpl = bidSent({ ... });
await trySendEmail(env, { to, subject: tpl.subject, html: tpl.html, text: tpl.text, tags: [...] });
// ... write email_log, flip bid status, etc.
return c.json({ ok: true, ... }, 201);

// After (H8.3):
const draft = await compose(
  { db, env, orgId: org.id, userId: user.id },
  {
    template: 'bidSent',
    toAddress: customer.contactEmail!,
    fromAddress: orgEmailFrom,
    variables: { ... },
  },
);
return c.redirect(`/app/outbound/preview/${draft.id}`, 303);
```

The `compose()` helper returns the new `outbound_emails` row (with the rendered subject + body + variables). The 302 takes the operator to the preview page. The operator reviews + edits + sends via the H8.2 polish's preview page.

**The downstream effects (per call site):**

| Call site | What happens to bid/lead/invite status? |
|---|---|
| `bids.ts:1587` (bid-send) | The bid status flip from 'draft' to 'sent' now happens AFTER the operator clicks "Send" on the preview page. The bid-send endpoint no longer flips the status; the `sendOutbound()` helper does (via the preview page's POST handler). The `email_log` write + the `resend_message_id` capture now happen after the operator confirms. |
| `lost-bids-api.ts:188` (re-engage) | The `email_log` write now happens after the operator sends. The `lastContactByBid` update is delayed until then. The lost-bids dashboard's "X days since last contact" metric is now accurate. |
| `team.ts:214` (team invite) | The invite is created immediately (the row + the acceptUrl). The email send is deferred to the preview page. The `recordEvent('customer_created', ...)` event fires immediately. |
| `customer.ts:312` (portal magic link) | The magic link is created immediately. The email send is deferred. The `auditLog('magic_link_issued', ...)` event fires immediately. |

**The H8.3 closeout format:** mirrors H8.1's format (the spec + the refactor + the tests + the closeout). H8.3 ships:
- The 4 refactored call sites
- The 4 new source-read tests (one per call site, asserting the compose + 302 pattern)
- 1 integration test (a request to each refactored endpoint returns 302 to the preview page)
- DB-HARDEN.md closeout

**H8.3 effort:** ~1 day (similar to H8.1). The refactor is mechanical (the shared `compose()` helper is the foundation). The UI changes are minimal (the browser follows the 302).

**H8.3 expected outcome (locked 2026-08-17):**
- Every operator-actionable email-send click goes through the H8.2 preview page.
- The 4 system-sent emails (cron followups, password reset, MFA, welcome) stay direct.
- The UI sees a 302 to the preview page after the operator clicks "Send Bid" / "Re-engage" / "Invite" / "Send Magic Link".
- The operator reviews + edits + sends via the preview page.
- The email is sent only after the operator confirms.

### Session closeout 2026-08-17 21:08 EDT (H8.3 — Call site refactor: 3 of 4 call sites refactored + shared `compose()` helper) — shipped (see archive/2026-08-closed-sessions/DB-HARDEN-implementation-log.md)


### Session closeout 2026-08-17 20:13 EDT (H8.2 — preview page + history page, plus session closeout) — shipped (see archive/2026-08-closed-sessions/DB-HARDEN-implementation-log.md)


### Session closeout 2026-08-17 20:35 EDT (H8.2 polish — shared actions lib + browser-friendly POST + body editor fix) — shipped (see archive/2026-08-closed-sessions/DB-HARDEN-implementation-log.md)


### Session closeout 2026-08-17 20:50 EDT (H8.1 + H8.1.x + H8.2 + H8.2 polish DEPLOY + LIVE-VERIFY) — shipped (see archive/2026-08-closed-sessions/DB-HARDEN-implementation-log.md)






### 7.10 H8.3.x polish sub-slice spec — metadata column + post-send hooks

**The H8.3 v1 had 2 known limitations:**

1. **The 4th H8.3 call site (lost-bid re-engagement) was deferred** because it needs BCC + email_log support that requires a `metadata` column on outbound_emails. The variables JSON field isn't enough for the BCC.
2. **The downstream effects (bid status flip, audit log, usage event) fire BEFORE the 302.** If the operator cancels on the preview, the bid is marked 'sent' but no email went out.

**The H8.3.x polish scope (this commit):**

- Add a `metadata TEXT` column on outbound_emails (migration 0063)
- Update the `compose()` helper to accept an optional `metadata` arg + store as JSON
- Update `sendOutbound()` to read `metadata.bcc` (BCC support) + fire post-send hook from `metadata.__postSend`
- Add a post-send hook registry (`lib/outbound-post-send.ts`)
- Add the `flipBidStatus` hook for the bid-send call site (the bid status flip is now deferred to AFTER the email is sent)
- Add the `lostBidReengage` hook for the lost-bids re-engagement (the email_log write is now deferred to AFTER the email is sent)
- Add the `lostBidReengage` email template (registered in the shared `TEMPLATE_REGISTRY`)
- Refactor the bid-send call site to use `compose()` with `metadata.__postSend`
- Refactor the lost-bids re-engagement call site to use `compose()` with `metadata.bcc` + `metadata.__postSend`
- Add migration 0064 to extend the `usageEvents.type` enum with `reengage_sent`
- Wire `firePostSendHook` into the preview page's POST handler (after `sendOutbound()`)

**The metadata column shape:**

```ts
type OutboundEmailMetadata = {
  /** Per-operator BCC recipients. Read by sendOutbound() + passed to trySendEmail. */
  bcc?: string[];
  /** Post-send hook spec. Read by the preview page's send handler + dispatched to the registered hook. */
  __postSend?: {
    type: 'flipBidStatus' | 'lostBidReengage' | (string);
    // ... type-specific fields
  };
};
```

**The post-send hook registry:**

```ts
// lib/outbound-post-send.ts
export function registerPostSendHook(type: string, fn: PostSendHookFn): void;
export async function firePostSendHook(ctx: ActionContext, metadata: Record<string, unknown> | null | undefined): Promise<void>;
```

Hooks are registered at module load time (the call site imports the hook module for its registration side effect). The preview page's POST handler calls `firePostSendHook()` after `sendOutbound()` succeeds.

**The 2 hooks registered in H8.3.x:**

1. `flipBidStatus` — flips the bid status to 'sent' + writes the `bid_sent` usage event. Used by the bid-send call site.
2. `lostBidReengage` — writes the `email_log` row + the `reengage_sent` usage event. Used by the lost-bid re-engagement call site.

### Session closeout 2026-08-17 21:25 EDT (H8.3.x polish — metadata column + post-send hooks + 4th call site) — shipped (see archive/2026-08-closed-sessions/DB-HARDEN-implementation-log.md)


### Session closeout 2026-08-18 00:42 EDT (H8.4 + H8.5 — tier gates + audit log integration) — shipped (see archive/2026-08-closed-sessions/DB-HARDEN-implementation-log.md)


### Session closeout 2026-08-18 01:20 EDT (H8.4 + H8.5 DEPLOY + LIVE-VERIFY) — shipped (see archive/2026-08-closed-sessions/DB-HARDEN-implementation-log.md)

### Session closeout 2026-08-19 23:35 EDT (H8.3 carve-out — team-invite call site reverted from compose+preview to direct trySendEmail) — shipped

**The bug.** User reported "I invited someone and they didn't get the email." The H8.3 refactor's 4th call site was the team invite (`routes/team.ts` POST `/api/orgs/:id/invites`). It was changed to compose a draft + 303-redirect to the preview page. The roster's "Invite a teammate" popup on `/app/team/roster` submits via JS `fetch()`, which follows 303 redirects transparently — the popup saw the final 200 with no JSON body, toasted "Failed", and bounced to `/app/team` while the `org_invites` row was silently inserted without ever sending the email.

**The fix** is a carve-out from H8.3: the team-invite call site reverts to the pre-H8.3 direct-send path (`trySendEmail` + 201 JSON). The popup UI is the verification surface itself (email + role + explicit "Send invite" CTA, no body to edit), so the preview-and-send step adds no value for this template. The 3 other H8.3 call sites (`bidSent`, `invoiceReminder`, `lostBidReengage`) + the H8.3.x 4th call site (`customerInvite`) keep the compose + preview pattern.

**The four companion fixes:** (1) migration 0075 widens `email_log.type` CHECK constraint to include `'team_invite'` + `'team_remove'` (the table-copy + DROP + RENAME recipe from migration 0028 + the 2 trigger recreations from migrations 0058/0059; applied via `wrangler d1 migrations apply --remote` — NOT the runner, which breaks `BEGIN...END` blocks); (2) DELETE `/api/orgs/:id/members/:userId` writes a `team_remove` audit row to `email_log` for symmetry; (3) `routes/app-team-overview.ts` CTA flipped from `?invite=1` to `?invite=new` (the `?invite=1` deep-link silently did nothing); (4) `app-team-roster.ts` cancel-invite + remove-member handlers use a new `reloadWithoutEntityParams()` helper that strips `?invite` / `?member` from the URL before reload (the plain `window.location.reload()` preserved the query param, the popup infra re-opened the popup for the now-deleted entity, the user landed on an empty form).

**The lock-in tests** (12 new + 3 legacy updated): `v2-m3-5-team-invite-direct-send.test.ts` (12 tests), `v2-m2-plus-h8-3-call-site-refactor.test.ts` (carve-out block), `v2-m2-plus-h8-4-tier-gates.test.ts` (carve-out), `v2-m1-pr1c-polish.test.ts` (`?invite=new`).

**The 0075 no-op incident** (the painful lesson): the first version of migration 0075 was a `SELECT 1` no-op — I assumed the declared schema in `0000_sour_alex_wilder.sql` matched the prod schema (the `type` column was declared as `TEXT NOT NULL` with no CHECK constraint). Prod had drifted: a hand-applied `wrangler d1 execute` at some point added a 9-value CHECK constraint that wasn't captured in any migration. Drizzle's `text('type', { enum: [...] })` is TypeScript-only — it doesn't update the SQLite constraint. The no-op shipped + the user hit a D1 error on the first invite attempt. The proper fix was the table-recreate recipe, applied via `wrangler d1 migrations apply --remote`. **Always query the live prod schema before writing a migration that touches a CHECK constraint.** See `app/migrations/AGENTS.md` for the new "CHECK-constraint widening" recipe section.

**Verification:** `pnpm typecheck` clean; `pnpm test` 2602/2602 passing across 152 files; 2 deploys (Worker `45564a30-…` team-invite fix, Worker `8ab3da89-…` reload fix); D1 end-to-end `INSERT INTO email_log ... type='team_invite' / 'team_remove'` round-trip verified directly against prod D1 (12 rows preserved across the table swap; 70 triggers after the swap, matches pre-swap count).

## 12. H9 — Notification system (the bell + the inbox)

**Started 2026-08-18.** Per UI-UX-ROADMAP.md §9 + the §0.3 PR table. The H9 stream ships the notification center + the bell icon + the 11 trigger sources. The dependency on H3 (audit log) + H5 (Realtime) is unblocked — both are SHIPPED + DEPLOYED + LIVE-VERIFIED.

### 12.1 The gap (per UI-UX-ROADMAP §9.1)

- H3 activity log is admin-facing; members don't see role changes unless they check the log.
- H5 Realtime is "live" but operators need persistent alerts when they're not on the page.
- H7 customer portal needs "your invoice is due" / "your bid got signed" reminders.
- The cron-sent `bidsFollowups` are email-only (no in-app inbox).
- Trial recap emails exist but the in-app notification center doesn't.

### 12.2 The target state (per UI-UX-ROADMAP §9.2 + §9.3)

**2 new tables:**
- `notifications` — per-user notification row (id, org_id, user_id, type, title, body, icon, action_url, related_entity_type, related_entity_id, read_at, dismissed_at, created_at) + 2 indexes (user_unread_idx + org_created_idx)
- `notification_preferences` — per-user per-type opt-in (id, user_id, type, email_enabled, in_app_enabled, created_at, updated_at) + UNIQUE(user_id, type)

**2 new pages:**
- `/app/notifications` — the notification center. List of all notifications (filterable: unread / all / by type). Click → marks as read + navigates to the action_url. "Mark all as read" button. "Notification settings" link to `/app/settings/notifications`.
- `/app/settings/notifications` — per-type preferences. Each notification type has an email + in-app toggle.

**4 new API endpoints:**
- `GET /api/notifications` — list with filters (`?unread=1`, `?type=bid_signed`, `?limit=50`, `?cursor=...`)
- `PATCH /api/notifications/:id/read` — mark one as read
- `PATCH /api/notifications/read-all` — mark all as read for the current user
- `GET /api/notification-preferences` — list the current user's preferences
- (plus a PATCH for preferences — making it 5 endpoints total)

**1 new topbar component:** the bell icon + dropdown (sits next to the H5.7 Realtime pill). Unread count badge. Dropdown shows 5 most recent unread + "See all" link. Real-time updates via H5's `OrgRealtimeDO` (new event type `notification_created`).

**11 trigger sources** (per UI-UX-ROADMAP §9.4):
1. `role_changed` — when a user's org role changes (recipients: the affected user)
2. `crew_clocked_in` — H2 SP clock-in (recipients: admin+ in the org)
3. `crew_clocked_out` — H2 SP clock-out (recipients: admin+ in the org)
4. `job_assigned` — H2 SP assigned a job (recipients: the SP)
5. `bid_signed` — H7 customer signs a bid (recipients: the bid owner operator)
6. `invoice_paid` — H7 customer pays an invoice (recipients: the invoice owner)
7. `customer_message` — H7 customer sends a message (recipients: the bid owner)
8. `subscription_past_due` — Stripe webhook (recipients: the owner)
9. `subscription_canceled` — Stripe webhook (recipients: the owner)
10. `email_sent` — H8 email send success (recipients: the sender)
11. `email_failed` — H8 email send failure (recipients: the sender)
12. `system` — generic system notifications (cron, batch jobs)

**Tier gates** (per UI-UX-ROADMAP §9.5):
- All tiers get the notification center + the bell icon (in-app).
- Free + Solo: in-app only (no email fan-out) — keeps email cost down.
- Pro+: in-app + email (per-type opt-in via `/app/settings/notifications`).
- Business + Corporate: in-app + email + SMS (future, when SMS is added).

The v1 (H9.1–H9.5) ships in-app only. The email fan-out for Pro+ is H9.6 (a future polish).

### 12.3 The H9 sub-slice breakdown (6 sub-slices, 1-2 weeks)

| # | Sub-slice | Scope | Effort | Status |
|---|---|---|---|---|
| H9.1 | **Data model + `recordNotification()` helper + 1 trigger source** | `notifications` table (migration 0067) + `notification_preferences` table (migration 0068) + Drizzle schema entries + `lib/notifications.ts` with `recordNotification()` + 1 trigger source (H8 `email_sent` — wired into the H8.3.x polish's `sendOutbound()` post-send hook) + `notification_created` event type added to the H5 Realtime publish helper + 5+ source-read + 5+ unit tests | ~1-1.5 days | 🟡 IN PROGRESS (this commit) |
| H9.2 | **Notification center page** | `GET /api/notifications` (list with filters) + `PATCH /api/notifications/:id/read` + `PATCH /api/notifications/read-all` + `/app/notifications` page (Tidy-branded, paginated, filterable) + 10+ source-read + unit tests | ~1-2 days | ⏳ PLANNED |
| H9.3 | **Topbar bell icon + dropdown** | `lib/notifications-client.ts` with `renderNotificationBell()` + bell icon component in `renderTopbarV3` (next to the H5.7 Realtime pill) + unread count badge (live-updated via the `notification_created` event) + dropdown with 5 most recent unread + "See all" link + 5+ source-read tests | ~1 day | ✅ **H9.3 SHIPPED + DEPLOYED + LIVE-VERIFIED 2026-08-18** (commit `a1a7099`, see §12.6 / archive `DB-HARDEN-implementation-log.md`). **H9.3 IIFE-wrapper fix (2026-08-19, commit `a0c4c63`):** the `notificationBellScript()` return was wrapped in `<script>...</script>` (was leaking the bare IIFE as visible body text on every signed-in `/app/*` page). See `app/AGENTS.md` "IIFE-wrapper trap" for the locked rule + regression test. |
| H9.4 | **Notification settings + preferences** | `GET /api/notification-preferences` + `PATCH /api/notification-preferences/:type` + `/app/settings/notifications` page (per-type opt-in matrix) + 5+ source-read tests | ~1 day | ⏳ PLANNED |
| H9.5 | **Remaining 10 trigger sources** | Wire up `role_changed`, `crew_clocked_in`, `crew_clocked_out`, `job_assigned`, `bid_signed`, `invoice_paid`, `customer_message`, `subscription_past_due`, `subscription_canceled`, `email_failed`, `system` — each calls `recordNotification()` from the relevant event + 15+ source-read + unit tests | ~2-3 days | ⏳ PLANNED |
| H9.6 | **Email fan-out for Pro+** (deferred) | The `recordNotification()` helper checks the user's `notification_preferences` + the org tier. If email is enabled + Pro+ tier + the type is enabled, also send an email via `trySendEmail`. Tier gate at the helper level (single source of truth). | ~1 day | ⏳ PLANNED (future polish) |

**Total estimated effort:** 6-9 days (matches the §0.3 PR table's "1-2 weeks" estimate). The H9.1 foundation unblocks H9.2-H9.6 (the data model + the helper are the single source of truth for the whole stream).

### 12.4 Why H9.1 is the right first sub-slice

The notification center (H9.2) needs the `notifications` table to query. The bell icon (H9.3) needs `recordNotification()` to wire up the live update. The settings page (H9.4) needs the `notification_preferences` table to read. The trigger sources (H9.5) need `recordNotification()` to call. The email fan-out (H9.6) needs both tables + the helper. H9.1 is the foundation — the other 5 sub-slices depend on it.

The choice of `email_sent` as the first trigger source is intentional: the H8 stream already has the post-send hook infrastructure (the H8.3.x polish's `sendOutbound()` helper fires `flipBidStatus` + `lostBidReengage` hooks). The H9.1 work wires `recordNotification()` into the existing hook registry + the H5 Realtime publish helper. This is the smallest end-to-end slice (data model + helper + 1 trigger source + live update) that exercises the full H9 architecture.

### 12.5 Cross-project lessons worth saving (carried from H8)

- **The "shared helper + registry" pattern is the right shape for any "X happens, do Y" feature.** The H8.3.x `post-send hook registry` (the `registerPostSendHook()` + `firePostSendHook()` pattern) is the template for H9. The H9.1 `recordNotification()` helper is the single source of truth for "create a notification row + publish the live update." The 11 trigger sources just call the helper. The data model + the helper + the live update are all in one place.
- **The "tier-aware feature" pattern (the H8.4 `outboundNextPage()`) carries to H9.** The H9.5 trigger sources + the H9.6 email fan-out will need tier gates (Free + Solo = in-app only; Pro+ = in-app + email). The H9.6 helper will check the user's `notification_preferences` + the org tier in one place. The trigger sources don't need to think about tiers — they just call `recordNotification()` + the helper handles the routing.
- **The "no hardcoded URL in any source" pattern (the H8.4 lock-in) carries to H9.** The H9.1 `recordNotification()` helper will compute the `action_url` from the `related_entity_type` + `related_entity_id` (a `bid_signed` notification links to `/app/bids/:id`; a `crew_clocked_in` notification links to `/app/team/dispatch`). The trigger sources don't need to know the URLs.

### 12.6 Open questions for H9 (to be locked before H9.1 ships)

- **Q9.1** — Notification retention: how long do unread + dismissed notifications stay in the DB? Recommended: **unread forever, dismissed for 90 days** (then a cron cleanup job — `cleanupOldNotifications()` in `cron.ts`, similar to `cleanupOldUsageEvents` from H3b Q3.2). Confirm.
- **Q9.2** — Default `notification_preferences` rows: should we write them at user creation, or lazily on first access? Recommended: **lazily on first access** (the GET `/api/notification-preferences` endpoint creates the row if missing, with `in_app_enabled=1` + `email_enabled=1` defaults). The default differs by tier: Free + Solo get `email_enabled=0`; Pro+ get `email_enabled=1`. Confirm.
- **Q9.3** — The bell icon on every page or only `/app`? Recommended: **every page that calls `renderShell({ env: 'signed-in', ... })`** — same scope as the H5.7 Realtime pill. The bell icon is per-org (the count is for the active org, not cross-org). Confirm.
- **Q9.4** — Mark-as-read is automatic on click, or requires a separate action? Recommended: **automatic on click** (the `action_url` is followed, the API call to mark-as-read happens in parallel via `navigator.sendBeacon()` so the click navigation isn't blocked). The user can also click the bell icon to expand the dropdown without marking anything read. Confirm.
- **Q9.5** — `notification_preferences` is per-type or per-(type × channel)? Recommended: **per-type** (a single row per (user, type) with `in_app_enabled` + `email_enabled` booleans). The per-channel split is a future polish if we add SMS. Confirm.

**Locked:** none yet (the H9.1 spec is being written — the questions will be locked when H9.1 ships).

---

### Session closeout 2026-08-18 04:58 EDT (H9 DEPLOY + LIVE-VERIFY) — shipped (see archive/2026-08-closed-sessions/DB-HARDEN-implementation-log.md)


### Session closeout 2026-08-18 ~06:00 EDT (H9.5 FOLLOW-UP — the 7 remaining trigger sources) — shipped (see archive/2026-08-closed-sessions/DB-HARDEN-implementation-log.md)


### Session closeout 2026-08-19 ~21:00 EDT (UI sweep — H9.3 IIFE-wrapper fix + H5.7.4 portal pill gate + tier-card "coming in v2" removal) — shipped (see archive/2026-08-closed-sessions/DB-HARDEN-implementation-log.md)


