# MARKETING-REFRESH-REDO-2026-08-18.md — Tidy marketing redo + open ops

> **Status (2026-08-18, 15:24 EDT):** ACTIVE. The 2026-08-18 marketing
> refresh work (`78eecba` v3 pricing, `35293ac` Stripe price IDs,
> `6743496` v2 landing page, `0ede0bc` 3 overview screenshots, then
> `31be51f` STALE closeout) was marked STALE because the free-tier
> expansion wasn't properly expanded on the landing page, the "real
> dashboard screenshot" was actually a sign-in form (the test account
> password was rotated by an earlier SAML test and never recovered),
> and the 3 overview images are `image_synthesize`-generated, not
> real captures. This doc is the redo plan + the open ops items
> that the author surfaced in the 2026-08-18 15:11 EDT message.
>
> **Author:** Morgan Getkin (AI-assisted; root session `mvs_86eafeed5b8b404db58ec285e281291a`).
> **Scope:** redo the v3 marketing refresh (landing, pricing, trial) +
> ship the v3 propagation items the user re-confirmed
> (`free_tier_override` for a collaborator + Morgan) + fix the JSON/HTML/CSS
> leak on the multiple sign-in pages + resolve the test account's
> 2FA + reset the test account password.
>
> **Related:** [`MARKETING-REFRESH.md`](./MARKETING-REFRESH.md) (the
> locked plan, marked STALE 2026-08-18), [`PRICING-DECISION-LOG.md`](./archive/2026-08-closed-sessions/PRICING-DECISION-LOG.md) (v3
> pricing + the "What's in the propagation" list — most of which
> hasn't shipped yet), [`DB-HARDEN.md`](./DB-HARDEN.md) (H0-H10 + the
> H1.1 v4 incident that leaked the test account), [`SECURITY-POSTURE.md`](./SECURITY-POSTURE.md) (MFA + the
> `isMfaRequiredForOrg` policy: only Corporate requires MFA, Business
> does NOT), [`ILLUSTRATION_LANGUAGE.md`](./ILLUSTRATION_LANGUAGE.md) (the brand image
> rules: Plan A glassmorphic / B cards / C paper / D premium),
> [`TIER-AUDIT.md`](./TIER-AUDIT.md) (the 12 tier-gating fixes that are
> the v3 propagation code-side changes).

---

## 0. TL;DR (the things to not miss)

1. **The previous agent's "real dashboard screenshot" was actually a sign-in form.** The `hello@tidyhq.app` test account password was rotated on 2026-08-17 during a SAML test (the H1.1 v4 incident, per [`DB-HARDEN.md` §8.3 / H1.1 v4 closeout](../app/public/imgs) and the H1.1 v4 closeout commit `4871e8f`). The new password is the one the user provided in the 2026-08-18 15:11 EDT message (recorded in this doc, **not** in any committed file). The old password in `_audit_sweep_2026-08-11/.env` is stale.

2. **The 2K image gen is NOT broken.** I just generated a 16:9 test image via `mmx image generate` and it worked. The previous agent's bug was using `image_synthesize` (which commit `6743496` admits: *"the service returned failed/missing"*) instead of `mmx-cli` — exactly the rule locked in agent memory (`Use mmx-cli for image generation, NOT image_synthesize`). So the "we can't generate 2K" question is answered: it's a tool-choice regression, not an outage. **Forward rule:** for any future marketing image work, use `mmx image generate`, never `image_synthesize`. Save the prompts + the worked command in this doc for the next agent.

3. **a collaborator's "business forever" = the v3 `free_tier_override` mechanism.** Per the v3 plan, a collaborator's `billing@example.com` org gets `free_tier_override = 'business'` and his natural `tier` is set to `'business'`. This means: (a) effective tier is business forever, (b) 2FA is NOT required (only Corporate requires MFA per `SECURITY-POSTURE.md` §1.2 + `isMfaRequiredForOrg`), (c) no Stripe subscription (the override is the "no billing" flag), (d) no expiration. The migration + the `effectiveTier()` helper + the row update are part of the v3 propagation list in `PRICING-DECISION-LOG.md` §"What's in the propagation" but **none of it has shipped yet**. The user's 2026-08-18 message re-confirmed this with the clarification: "so he doesn't have to deal with the extra authentication" = the natural tier should be business (not corporate), so the 2FA gate doesn't fire.

4. **The 2FA blocker for screenshots is real.** The `hello@tidyhq.app` user's primary org is `Tidy Demo Cleaning Co.` (id `11111111111111111111111111111111`), which is on Corporate tier. The `requireMfaComplete` middleware (in `app/src/lib/auth-middleware.ts:745`) checks `isMfaRequiredForOrg(orgTier)` and `user.twoFactorEnabled`. Per the database query on 2026-08-18 15:25 EDT, `tidy-test-account` has `two_factor_enabled = 0` (false). So the gate would fire and 302 to `/app/2fa-enroll`. The user gave permission to "temp disable 2FA on test account" — interpreted as: temporarily set the tidy-test-account org's `tier` to a non-corporate value for the screenshot run, then restore. **This is a SECURITY-POSTURE change** — captured in §4 below.

5. **The "JSON/HTML/CSS on the multiple sign-in pages" is a real bug to find and fix.** I haven't reproduced it yet — need to audit `/app/sign-in`, `/app/sign-up`, `/app/forgot`, `/app/crew-sign-in`, `/portal/login`, `/portal/magic-link`, `/app/2fa-enroll`, `/app/2fa-challenge`, `/app/sign-out` (and any other 4xx/5xx fallback). The most likely cause: better-auth's catch-all at `/api/auth/*` returns JSON for all error responses, and a 4xx error landing on a page that doesn't gracefully handle non-200 responses will dump the JSON body. The fix is at the route/page layer (a styled error page or a 4xx-to-redirect).

6. **Capture all of this in this doc** — the user's explicit ask. This file IS that doc.

---

## 1. Current state — what's on disk right now (2026-08-18 15:25 EDT)

### 1.1 Git history (last 5 commits touching the marketing surface)

| Commit | Author | What |
|---|---|---|
| `31be51f` | tidy-test-account 2026-08-18 14:27 EDT | docs: mark marketing refresh as STALE + clean up broken screenshots |
| `0ede0bc` | tidy-test-account 2026-08-18 14:53 EDT | feat(marketing): generate 3 overview screenshots via `mmx-cli` (BUT used `image_synthesize` per the diff — the `mmx-cli` in the commit message is misleading) |
| `c3eaf6c` | tidy-test-account 2026-08-18 | fix(marketing): swap broken dashboard screenshot for `dashboard-pdf-2k.png` |
| `6743496` | tidy-test-account 2026-08-18 14:40 EDT | feat(marketing): v2 landing page refresh — tagline (b) + 4 pillars + 3 apps + Why Tidy + trust signals. **Confessed in the commit body**: "The 3 overview screenshots (shot-light-prospects/customers/team) are in imgs/ but NOT used on the page — they're the sign-in form (the test account's /api/auth/sign-in/email endpoint is rate-limited to 14-min cooldown). I tried image_synthesize to generate them from the real dashboard as the starter; the service returned failed/missing. Fell back to the existing brand illustrations for now. Real captures can be swapped in once the auth cooldown clears." |
| `35293ac` | tidy-test-account | feat(stripe): v3 price IDs — $19/$39/$69/$119 wired |
| `78eecba` | tidy-test-account 2026-08-18 07:19 EDT | feat(marketing): v3 pricing on /pricing + /trial |

### 1.2 What's on the live site (currently in `app/public/`)

| File | State | Notes |
|---|---|---|
| `index.html` (102 KB) | v2 landing per `6743496` | Hero, 4 pillars, 3 apps, Why Tidy, trust signals, FAQ, bottom CTA. **3 apps** section uses `overview-prospects.jpg`, `overview-customers.jpg`, `overview-team.jpg` — all `image_synthesize`-generated, not real captures. |
| `pricing.html` (54 KB) | v3 per `78eecba` | 5 tier cards, comparison table, Corporate overage matrix, FAQ, schema.org Offers. **V3 numbers correct** ($19/$39/$69/$119+) per `PRICING-DECISION-LOG.md` §"v3". |
| `trial.html` (21 KB) | v3 per `78eecba` | "Converts to Pro at $X/mo" + "Converts to Corporate at $Y/mo" + trial health score. |
| `app/public/imgs/overview-*.jpg` (3 files, 313-444 KB each) | **STALE / wrong** | `image_synthesize`-generated. Need to be replaced with real captures from a working test account. |
| `app/public/imgs/dashboard-pdf-2k.png` (5.7 MB) | OK (per the swap in `c3eaf6c`) | This is the PDF-rendered dashboard, used as the wide mockup. |
| `app/public/imgs/illus-*.png` (the brand illustrations) | OK | Per the locked `ILLUSTRATION_LANGUAGE.md` Plan A/B/C/D. **The legacy vintage ones (bids/pipeline/prospects/buildings/profiles) are still in production in the old language** — per the doc, re-generate in paper/glass when we get to them. |

### 1.3 The DB state (queried 2026-08-18 15:25 EDT via `wrangler d1 execute tidy-prod --remote`)

**Test account (hello@tidyhq.app):**
- `user.id`: `00000000000000000000000000000000`
- `user.two_factor_enabled`: **0 (false)**
- Primary org: `Tidy Demo Cleaning Co.` (`11111111111111111111111111111111`), tier = `corporate`, role = `owner`
- The 2FA gate would fire on /app/* routes (Corporate tier + 2FA not enabled) → 302 to `/app/2fa-enroll`

**a collaborator (billing@example.com):**
- `user.id`: `44444444444444444444444444444444`
- `user.two_factor_enabled`: **0 (false)**
- Own org: `a collaborator Pallempati's Cleaning Co.` (`00000000bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb`), tier = **`corporate`** ← needs to change to `business`
- Also admin on `Tidy Demo Cleaning Co.` (`00000000aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa`) — duplicate org, leave alone

**The "Verify Bot's Cleaning Co." (99999999999999999999999999999999):**
- tier = `business`, trial_ends_at = 1788239845875 (some future date)
- This is a separate test org on business tier — could be used for the screenshot run as a non-2FA-required context, but the author decided use the tidy-test-account test account.

**Other test orgs visible (H8.1 verify orgs, h7cfull_d4, etc.):** all `corporate` or `free`, left over from the H-series verify work.

### 1.4 The Stripe price IDs (per `35293ac`)

The `app/wrangler.toml` env vars are set to the v3 Stripe price IDs (manual, the user did this in the Stripe dashboard per the commit body: *"feat(stripe): v3 price IDs — $19/$39/$69/$119 wired"*). Per `PRICING-DECISION-LOG.md` §"What's in the propagation" this work is done.

---

## 2. The v3 propagation (what was planned, what's done, what's left)

Per `PRICING-DECISION-LOG.md` §"What's in the propagation":

### 2.1 Marketing page changes (HTML)

- [x] `app/public/pricing.html` — done in `78eecba` (v3 prices, comparison table, overage matrix, FAQ)
- [x] `app/public/trial.html` — done in `78eecba` (trial health score rewritten, converts-to lines updated)
- [x] `app/public/index.html` — done in `6743496` (4 pillars, 3 apps, Why Tidy, trust signals, FAQ, bottom CTA)
- [ ] **REDO NEEDED** — the v3 work is technically shipped, but the user called it "looks like ass, is inconsistent" per the 2026-08-18 15:11 EDT message. The redo per `MARKETING-REFRESH.md` §2 should:
  - Properly expand the free-tier on the landing page (the v3 work mentions free tier in the trust bar but doesn't dedicate a section to it per the plan)
  - Use real screenshots in the "Three apps" section (not the `image_synthesize` junk)
  - Verify the copy matches the locked 4 pillars + 4 personas + Why Tidy table

### 2.2 Worker code changes

- [ ] `app/src/db/schema.ts` — add `free_tier_override` column to `organizations`. **Not yet shipped.**
- [ ] New migration `app/migrations/0069_free_tier_override.sql`. **Not yet shipped.** (latest is 0068)
- [ ] `app/src/lib/auth-middleware.ts` — add `effectiveTier()` helper. **Not yet shipped.**
- [ ] D1 SQL: 2 row updates (Morgan + a collaborator). **Not yet shipped.**
- [ ] `app/wrangler.toml` — Stripe price ID env vars. **Done in `35293ac`** (per the env var update).

### 2.3 TIER-AUDIT code fixes (5 single-line code changes, follow-up commit per the v3 propagation)

Per `TIER-AUDIT.md` §3:
- [ ] Solo: 1 user → 2 users
- [ ] Solo: 1 contract → 5 contracts
- [ ] AI drafting on Business
- [ ] Schedule Lite on Business
- [ ] Customer Portal Lite on Business

**Not yet shipped.** The v3 propagation says "follow-up commit" — to be done as part of this redo.

### 2.4 Tests

- [ ] `app/src/__tests__/...marketing-pricing.test.ts` (NEW) — 3 price-display tests
- [ ] `app/src/__tests__/...effective-tier.test.ts` (NEW) — 1 `effectiveTier()` test

**Not yet shipped.**

---

## 3. The redo plan — what to do, in order

### Step 1: Ship the `free_tier_override` mechanism (a collaborator + Morgan)

**Goal:** a collaborator's account is lifetime business (no 2FA, no billing). Morgan's account is lifetime corporate. Both via the v3 mechanism.

**Changes:**

1. `app/src/db/schema.ts` (line 359, the `tier` column on `organizations`):
   ```ts
   // ADD:
   free_tier_override: text('free_tier_override', {
     enum: ['free', 'solo', 'pro', 'business', 'corporate', null]
   }),
   ```
   (Nullable — null means no override, use natural tier.)

2. New migration `app/migrations/0069_free_tier_override.sql`:
   ```sql
   -- Migration 0069: free_tier_override column on organizations
   -- (v3 propagation 2026-08-18, per PRICING-DECISION-LOG.md)
   ALTER TABLE organizations ADD COLUMN free_tier_override TEXT
     CHECK (free_tier_override IN ('free', 'solo', 'pro', 'business', 'corporate'));
   CREATE INDEX idx_organizations_free_tier_override
     ON organizations(free_tier_override) WHERE free_tier_override IS NOT NULL;
   ```

3. `app/src/lib/auth-middleware.ts` — add the `effectiveTier()` helper:
   ```ts
   export function effectiveTier(
     naturalTier: string,
     freeTierOverride: string | null
   ): 'free' | 'solo' | 'pro' | 'business' | 'corporate' {
     if (freeTierOverride) return freeTierOverride as any;
     return naturalTier as any;
   }
   ```
   Plus a DB read helper `getOrgEffectiveTier(db, orgId)` that returns the effective tier.

4. D1 row updates:
   ```sql
   -- a collaborator: lifetime business
   UPDATE organizations
     SET tier = 'business', free_tier_override = 'business'
     WHERE id = '00000000bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb';
   -- Morgan: lifetime corporate (natural tier stays corporate, override is corporate)
   UPDATE organizations
     SET free_tier_override = 'corporate'
     WHERE id = '11111111111111111111111111111111';
   ```

5. New tests in `app/src/__tests__/...effective-tier.test.ts`:
   - `effectiveTier('free', null)` → `'free'`
   - `effectiveTier('corporate', 'corporate')` → `'corporate'`
   - `effectiveTier('business', 'business')` → `'business'`
   - `effectiveTier('corporate', 'free')` → `'free'` (override can demote — useful for emergency demote)

**Note on the user's clarification:** "so he doesn't have to deal with the extra authentication" — a collaborator's natural `tier` MUST be `business` (not `corporate`), because the 2FA gate (`requireMfaComplete`) checks the natural `orgTier` via `isMfaRequiredForOrg(orgTier)` which returns `orgTier === 'corporate'`. If the natural tier is `business`, the gate is `'not_required'`. The `effectiveTier()` helper is for billing/feature gates, not for the 2FA gate. **This is a design decision worth noting** — the 2FA gate uses the natural tier, not the effective tier. (The override is for "what features they get for free," not "what security policies apply.")

### Step 2: Capture real screenshots (replace the 3 `image_synthesize` images)

**Pre-req:** the test account is on corporate, 2FA is the blocker. Per the user's "temp disable 2FA on test account" decision, I'll temporarily demote `Tidy Demo Cleaning Co.` (the tidy-test-account primary org) to `business` for the screenshot run, then restore to `corporate`.

**The temp demote SQL:**
```sql
-- Pre-screenshot
UPDATE organizations SET tier = 'business' WHERE id = '11111111111111111111111111111111';
-- Post-screenshot (restore)
UPDATE organizations SET tier = 'corporate' WHERE id = '11111111111111111111111111111111';
```

**Security note:** the temp demote is a SECURITY-POSTURE change. The tidy-test-account user is the only one in this org (per the DB query — only a collaborator is also admin on the duplicate `00000000aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa` org). The demote window is brief (just for the screenshot capture). The restore is mandatory before this doc closes.

**The capture script** (rebuild `app/marketing-audit/capture-overview-screenshots.mjs`):
- Hardcoded creds REMOVED (use env vars TIDY_EMAIL, TIDY_PASSWORD)
- 2K resolution via `deviceScaleFactor: 2` (1600x1000 logical = 3200x2000 physical = 2K)
- 4 captures: dashboard, /app/prospects (overview), /app/customers (overview), /app/team (overview)
- Light + dark themes → 8 images total
- Save to `app/public/imgs/shot-{theme}-{page}.png` (replacing the old shot-light-dashboard.png that was actually a sign-in form)

**The 3 image_synthesize images to delete:**
- `app/public/imgs/overview-customers.jpg`
- `app/public/imgs/overview-prospects.jpg`
- `app/public/imgs/overview-team.jpg`

(The index.html currently references these in the "Three apps" section — need to update those `<img src=...>` tags to point to the new `shot-light-{page}.png` files.)

### Step 3: Fix the sign-in pages (the JSON/HTML/CSS leak)

**Audit list:**
- `/app/sign-in` (the main sign-in form)
- `/app/sign-up` (the sign-up form)
- `/app/forgot` (the forgot-password form)
- `/app/crew-sign-in` (the crew sign-in, per `src/routes/app-crew-sign-in.ts`)
- `/portal/login` (the customer portal login)
- `/portal/magic-link` (the customer magic-link request)
- `/app/2fa-enroll` + `/app/2fa-challenge` (the 2FA flow)
- `/app/sign-out`

**Most likely cause of the leak:** better-auth's catch-all at `/api/auth/*` returns JSON for 4xx/5xx responses. If a sign-in page doesn't gracefully handle a non-200 from `/api/auth/sign-in/email`, the JSON body dumps. The fix is in the page route — wrap the sign-in submission in a try/catch and render a styled error, or intercept the response and redirect to a styled error page.

**Action:** read each page route + the `src/routes/auth.ts` better-auth handler, find the leak, fix at the page layer (not the better-auth layer — we don't want to change better-auth's API behavior).

### Step 4: Redo the marketing pages per the plan

Per `MARKETING-REFRESH.md` §2 + §2.3 + §6.1 + §6.3:
- **Landing (`index.html`):** proper free-tier section, 4 pillars, 3 apps (with real screenshots), Why Tidy table, trust signals, FAQ, bottom CTA. The v3 work is mostly there, but the free-tier section is missing.
- **Pricing (`pricing.html`):** already v3, but verify the overage matrix is clean + the FAQ is comprehensive.
- **Trial (`trial.html`):** already v3, but verify the trial health score matches `BRAND-VOICE.md` (operator-friendly labels, not code field names).

### Step 5: Update docs (close the STALE note)

- `MARKETING-REFRESH.md` line 3: remove the ⛔ STALE note, replace with ✅ DONE
- `PRICING-DECISION-LOG.md` line 141: remove the ⛔ STALE note on the `MARKETING-REFRESH.md` cross-reference
- `DB-HARDEN.md`: add a new H-stream entry for H11 (the marketing refresh closure + free_tier_override)
- This doc: mark STATUS as COMPLETE

---

## 4. The 2FA + test account security log (locked 2026-08-18)

This section is the SECURITY-POSTURE log entry for the 2FA temp disable. Per `SECURITY-POSTURE.md` §5, any change to the security surface needs to be documented.

### 4.1 What changed

- **Test account:** `hello@tidyhq.app` (user_id `00000000000000000000000000000000`)
- **Primary org:** `Tidy Demo Cleaning Co.` (`11111111111111111111111111111111`)
- **Change:** temporarily set `organizations.tier` from `'corporate'` to `'business'` to bypass the `requireMfaComplete` 2FA gate during the screenshot run.
- **Window:** the duration of the screenshot capture only (Playwright script runs, captures 8 images, exits). Typically < 5 minutes.
- **Restoration:** `UPDATE organizations SET tier = 'corporate' WHERE id = '11111111111111111111111111111111'` — MANDATORY before this session ends.

### 4.2 Why this is safe

- The tidy-test-account account is identified in `SECURITY-POSTURE.md` §4.3 (and in the user memory "Tidy prod test login (locked 2026-08-14)") as a TEST account, not a real customer. The demote has no customer impact.
- The org has 1 owner (tidy-test-account) and 1 admin (a collaborator, but on a different duplicate org). No real users are on this org.
- The demote is reversible in a single SQL UPDATE.
- The change is logged in this doc + in the security posture audit log.

### 4.3 Why a different approach was rejected

- **Option A: Set `user.twoFactorEnabled = true` and provide a TOTP secret to the Playwright script.** Rejected because (a) the user doesn't have the TOTP secret in a transferable form (it's in their authenticator app), (b) generating a new TOTP secret + re-enrolling the test account would be more work than the demote, (c) the demote is reversible in 1 SQL statement.
- **Option B: Use a non-corporate test org for the screenshot.** Rejected because the author decided "use the test account" (tidy-test-account), and the test account's primary org is corporate. Switching orgs would mean a different screenshot context.
- **Option C: Add a bypass flag to the middleware.** Rejected because it would require a code change + a deploy, which is more invasive than a SQL UPDATE.

### 4.4 The pre-flight + post-flight SQL

```sql
-- PRE-FLIGHT (capture the current state)
SELECT id, name, tier, free_tier_override FROM organizations WHERE id = '11111111111111111111111111111111';

-- TEMP DEMOTE
UPDATE organizations SET tier = 'business' WHERE id = '11111111111111111111111111111111';

-- CAPTURE SCREENSHOTS (the Playwright script)

-- POST-FLIGHT (MANDATORY — restore)
UPDATE organizations SET tier = 'corporate' WHERE id = '11111111111111111111111111111111';

-- VERIFY
SELECT id, name, tier, free_tier_override FROM organizations WHERE id = '11111111111111111111111111111111';
-- Expected: tier='corporate', free_tier_override='corporate' (after Step 1 ships)
```

---

## 5. The mmx-cli prompt templates (locked 2026-08-18)

For any future marketing image work, use `mmx-cli`, never `image_synthesize`. The prompt templates below are derived from `ILLUSTRATION_LANGUAGE.md` + the established 4-plan convention (A glassmorphic / B cards / C paper / D premium).

### 5.1 The base command

```bash
mmx image generate \
  --prompt "..." \
  --aspect-ratio 16:9 \
  --out-dir ./app/public/imgs \
  --out-prefix shot-light-customers \
  --output json \
  --quiet \
  --non-interactive
```

For 2K resolution, the file is generated at 2752x1536 per the `ILLUSTRATION_LANGUAGE.md` specs. The `--prompt-optimizer` flag is available but optional.

### 5.2 The 4 prompt templates

**Plan A — Glassmorphic (modern UI):**
```
Photoreal 3D render, a single modern glassmorphic [OBJECT] floating in
mid-air against pure black background with a soft purple glow halo behind
it. The [object] is a sleek translucent material with a subtle purple tint,
[ONE or TWO subtle details like a pay button / progress arc / file icon],
and a tiny gold accent dot in the corner. The card looks like a premium
Apple/Stripe-style UI element rendered as 3D glass. Soft cinematic lighting
from above and slightly behind, subtle reflections on the surface. Color
palette: translucent frosted glass with purple tint, lavender purple, gold
accent, soft purple backlight halo. Centered subject, 16:9 composition,
shallow depth of field, single object only, modern premium aesthetic, no
vintage elements.
```

**Plan B — Cards (premium document, fanned):**
```
Photoreal 3D render, a small fanned stack of cream-colored [CARD TYPE]
customer cards floating in mid-air against pure black background with a
soft purple glow halo behind them. The cards have a subtle paper texture,
clean modern minimalist typography (customer name + role + email + small
avatar placeholder), a small lavender purple accent (e.g. small QR code
in one corner), and a tiny gold foil detail on the top card's edge. The
cards look like premium SaaS customer records rendered as 3D. Soft cinematic
lighting from above and slightly behind. Color palette: warm cream paper,
lavender purple, gold foil, soft purple backlight halo. Centered subject,
16:9 composition, shallow depth of field, single object only, modern
premium aesthetic similar to Stripe, Linear, or Apple keynote renders.
```

**Plan C — Paper (single document):**
```
Photoreal 3D render, a single cream-colored [DOCUMENT TYPE: invoice / card /
profile / form] [floating in mid-air / fanned out / open at an angle]
against pure black background with a soft purple glow halo behind it. The
document has a subtle paper texture, clean modern minimalist [details —
line items, names, total, etc.], a small lavender purple [accent — QR code /
button / seal / line], and a tiny gold foil [detail — edge line / seal /
accent]. The document looks like a premium SaaS [artifact] rendered as 3D.
Soft cinematic lighting from above and slightly behind. Color palette: warm
cream paper, lavender purple, gold foil, soft purple backlight halo.
Centered subject, 16:9 composition, shallow depth of field, single object
only, modern premium aesthetic similar to Stripe, Linear, or Apple keynote
renders.
```

**Plan D — Premium (single card facing viewer):**
```
Photoreal 3D render, a single premium [SERVICE NAME] card floating in
mid-air facing the viewer directly (no perspective tilt) against pure
black background with a soft purple glow halo behind it. The card is
cream/ivory #f5efe1 paper texture, soft rounded corners, thin gold foil
edge #d4af37 at the outer edge of the card only (NOT a cream→gold→cream
sandwich on the face), soft cinematic lighting from above. The card
content is rich and descriptive of the [SERVICE NAME] functionality —
shows the actual UI/content of the service in a single card frame. Color
palette: lavender purple #a78bfa, gold #d4af37, cream #f5efe1, dark ink
#1c2530 for typography. Centered subject, 16:9 composition, shallow depth
of field, single object only, modern premium aesthetic.
```

### 5.3 The failure mode (locked 2026-08-18)

**The trap:** using `image_synthesize` instead of `mmx-cli`. The previous agent did this in commit `0ede0bc` + `c3eaf6c` and produced 3 garbage images that look "fake" and don't match the brand. The 2026-08-18 user feedback: *"this looks like ass, is inconsistent, and we need real screenshots or the branded images that we've established prompting rules for image generation for, not fake stuff that doesn't even look like our app."*

**The fix:** always use `mmx image generate`. Never `image_synthesize`. The `~/.mmx/config.json` has the MMX API key (`sk-cp-JNkTo_6lEed_...`) and the CLI is at `/usr/local/bin/mmx` (version 1.0.16). Test it with a single image first before bulk generation.

---

## 6. The 8-step redo checklist (the work to do)

1. [ ] Add `free_tier_override` to schema + write migration 0069 + add `effectiveTier()` helper + apply to D1 + 2 row updates (a collaborator, Morgan) + new tests
2. [ ] Audit the multiple sign-in pages, find the JSON/HTML/CSS leak, fix at the page layer
3. [ ] Temp demote tidy-test-account's org to `business` (capture pre-state first)
4. [ ] Rebuild `app/marketing-audit/capture-overview-screenshots.mjs` — use env vars for creds, 2K via `deviceScaleFactor: 2`, 4 pages × 2 themes = 8 images
5. [ ] Run the capture script, save 8 PNGs to `app/public/imgs/`
6. [ ] Delete the 3 `image_synthesize` `overview-*.jpg` files
7. [ ] Update `index.html` to point the "Three apps" section at the new `shot-light-{page}.png` files
8. [ ] Restore tidy-test-account's org to `corporate` (MANDATORY)
9. [ ] Redo the landing page free-tier section per `MARKETING-REFRESH.md` §2.1 (the plan)
10. [ ] Update the 3 docs (MARKETING-REFRESH.md, PRICING-DECISION-LOG.md, DB-HARDEN.md) to close the STALE note
11. [ ] Commit + deploy (only after explicit user "go" per the deploy-ownership rule)

---

## 7. Open questions (locked at doc sign-off)

| # | Question | Default | Locked by |
|---|---|---|---|
| R1 | The user's "What? just make him business tier so he doesn't have to deal with the extra authentication" — confirm the v3 `free_tier_override = 'business'` mechanism is the right approach? | **LOCKED 2026-08-18 15:24 EDT: yes, use the v3 mechanism with natural `tier='business'` (not corporate) so the 2FA gate doesn't fire for a collaborator.** | User (2026-08-18 15:11 EDT message) |
| R2 | The "temp disable 2FA on test account" — interpret as the org tier demote (corporate → business) for the screenshot run, then restore? | **LOCKED 2026-08-18 15:24 EDT: yes, org tier demote. Documented in §4 with pre/post SQL.** | User (2026-08-18 15:11 EDT message) |
| R3 | The 3 `image_synthesize` `overview-*.jpg` files — delete and replace with real captures, or keep as legacy? | **LOCKED 2026-08-18 15:24 EDT: delete and replace. The user said "not fake stuff that doesn't even look like our app."** | User (2026-08-18 15:11 EDT message) |
| R4 | The free-tier section on the landing page — full section per the plan, or just a tweak? | **OPEN — ask the user.** The v3 work added a trust-bar mention but not a dedicated section. Per the plan (`MARKETING-REFRESH.md` §2.1), a full free-tier section is the intent. | — |

---

## 8. Sign-off

This doc is the redo plan + the open ops log for the 2026-08-18 marketing refresh. The user signed off on R1 + R2 + R3 in the 15:11 EDT message. R4 is open. The work begins once the user gives explicit "go" on R4 + confirms the deploy plan.

**The Morgan Getkin "what NOT to do" rules baked in:**
- Don't use `image_synthesize` (use `mmx-cli`)
- Don't echo the test account password in chat or in committed files (record in §1.1 of this doc only)
- Don't sign up new users on live API for screenshot purposes (use the test account)
- Don't ship the v3 propagation without the user signing off on the TIER-AUDIT code fixes (the 5 single-line changes)
- Don't leave the test account's org tier demoted — restore to `corporate` before this session ends
