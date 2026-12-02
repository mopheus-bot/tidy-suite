# UI-UX-ROADMAP.md — Design surface + per-PR UI changes + premium feel

> **Status (2026-08-15):** PLAN, locked. This is the canonical design doc for the v2 M2+ scope. It captures the design surface that emerges from [`RBAC.md`](./RBAC.md) H0, [`archive/DB-HARDEN.md`](./archive/2026-08-closed-sessions/DB-HARDEN.md) H1-H7, and [`TIER-AUDIT.md`](./TIER-AUDIT.md) (the 12 locked tier fixes). New design surface = 3 dashboards, 4 new subtabs, role chips, capability matrix, premium feel. Plus the **NEW H8: email preview page** (every email-send click intercepts at a preview page before the email goes out).
>
> **Author:** Morgan Getkin (AI-assisted; AI-assisted; direction: 2026-08-15).
> **Supersedes:** the design notes scattered across [`archive/IA-V3.md`](./archive/IA-V3.md), [`DESIGN.md`](./DESIGN.md), and the per-H doc "UI changes" sections. This doc is the umbrella for all design refinements.
> **Pairs with:** [`RBAC.md`](./RBAC.md) (H0 — the role model that drives the role chips + capability matrix); [`archive/DB-HARDEN.md`](./archive/2026-08-closed-sessions/DB-HARDEN.md) (H1-H7 — every PR ships a UI surface; this doc says what each surface looks like); [`TIER-AUDIT.md`](./TIER-AUDIT.md) (the 12 tier fixes; the empty states + tier-aware CTAs come from this doc); [`CUSTOMER-PORTAL.md`](./CUSTOMER-PORTAL.md) (Phase 3 — the customer portal chrome + wow moment); [`archive/IA-V3.md`](./archive/IA-V3.md) (the topnav structure; this doc adds the new subtabs + role-aware filtering); [`DESIGN.md`](./DESIGN.md) (the brand tokens; this doc adds the new role chips, capability matrix, email preview styles); [`AGENTS.md`](../AGENTS.md) (Tidy V3 route↔file convention + the v0.7.10–v0.7.12 lessons).
> **Brand:** Tidy / TidySuite. Not TidySuite.
> **Distribution:** INTERNAL — not for client distribution.

## 0. Context (read first)

### 0.1 Why this doc exists

Tidy's v2 M1 (overview polish + re-engagement + crews + contracts) shipped. The v2 M2+ scope is captured in [`RBAC.md`](./RBAC.md), [`archive/DB-HARDEN.md`](./archive/2026-08-closed-sessions/DB-HARDEN.md), and [`TIER-AUDIT.md`](./TIER-AUDIT.md). That work introduces a substantial new design surface:

- **3 separate "dashboards"** (one per user type): `/app/*` (org), `/app/sp/*` (service provider), `/portal/*` (customer)
- **4 new subtabs** in `/app`: Activity, Service Providers, Security, Sessions
- **Role chips + capability matrix** (visible in topbar + settings profile)
- **Realtime indicators** (live status, presence, animated row updates)
- **Tier-aware empty states + onboarding** (every empty state is an upgrade prompt)
- **NEW H8: email preview page** (every email-send click intercepts at a preview page — the user reviews the recipient, subject, body, variables, and edits before sending)

This doc captures the design for all of it. It's distinct from [`archive/IA-V3.md`](./archive/IA-V3.md) (which is the topnav + subtab structure) — this doc says "how the design feels" vs. "what tabs exist."

### 0.2 What this doc is NOT

- **NOT the topnav structure.** The topnav + subtab list is in [`archive/IA-V3.md`](./archive/IA-V3.md). This doc adds the new subtabs (Activity, Service Providers, Security, Sessions) but doesn't restate the existing topnav.
- **NOT the brand tokens.** Colors, typography, spacing tokens are in [`DESIGN.md`](./DESIGN.md) §5. This doc references the tokens but doesn't redefine them.
- **NOT the implementation spec.** The implementation (code, data model, API endpoints) is in the per-H docs ([`RBAC.md`](./RBAC.md) for H0, [`archive/DB-HARDEN.md`](./archive/2026-08-closed-sessions/DB-HARDEN.md) for H1-H8). This doc is the design surface, not the code spec.
- **NOT the marketing copy.** The marketing site copy is in [`PRODUCT.md`](./PRODUCT.md) and the `app/public/` HTML files. This doc only references what UI surfaces back the marketing claims.
- **NOT a redesign.** Tidy has a brand + design system. This doc is refinement within the existing system, not a visual overhaul.

### 0.3 Lock-in posture

Once the user signs off on this doc, the design surface for H0-H8 is locked. New design decisions mid-PR go into a follow-up issue, not into the active PR. The v0.7.10–v0.7.12 churn in `AGENTS.md` is the cautionary tale — every lesson in that file is in force for H0-H8.

### 0.4 Brand CSS for this milestone

Every new UI component in this doc uses the locked brand tokens from `app/src/lib/page.ts` PAGE_CSS — **no hard-coded hexes**. The new component classes are:

| Component | Shared class | Notes |
|---|---|---|
| Role chip | `.role-chip` | Color-coded by role level (owner=indigo, admin=violet, manager=blue, accountant=teal, member=neutral, crew=amber, viewer=gray) |
| Capability matrix row | `.cap-matrix-row` | Green check / red X per capability, grouped by category |
| Realtime status indicator | `.realtime-status` | Small pill in topnav: "● Live" (green) when connected, "○ Reconnecting…" (amber) when reconnecting |
| Email preview wrapper | `.email-preview` | Distinct from `.auth-shell` and `/app` chrome; the preview is its own visual moment |
| Email preview field | `.email-field` | Read-only by default, becomes editable on click |
| Service provider dashboard shell | `.sp-shell` | Mobile-first, single column, large touch targets |
| Customer portal shell | `.portal-shell` | Branded, friendly, more whitespace than `/app` |
| Scope badge | `.scope-badge` | "Read-only" / "Scheduling" / "Full" pill on SP job cards |
| Tier-aware empty state | `.empty-state-tier` | Shows the upgrade path inline with the empty state |
| Activity event pill | `.event-pill` | Color-coded by event category (signup=blue, customer_created=green, bid_sent=amber, etc.) |

---

## 1. The 3 dashboards (org, SP, customer)

Tidy now has 3 separate "dashboards," one per user type. Each has its own chrome, IA, and UX patterns.

### 1.1 `/app/*` — the org dashboard (existing, refined)

**User:** any of the 7 roles (owner, admin, manager, accountant, member, crew, viewer). Different roles see different subtabs (per §3.1 below).

**Chrome:** the existing topnav + 4 parent tabs (Prospects, Customers, Team, Settings) + hover-popups with subtab lists. After H0 + H1-H7, the topnav has 4 NEW subtabs: Activity, Service Providers, Security, Sessions.

**Key new surfaces:**
- **Topbar role chip** (per §3.2): shows the user's role in the topbar, click → capability matrix popup
- **Realtime status indicator** (per H5): "● Live" in the topbar
- **Realtime updates on bid lists, prospect lists, dispatch board, crews page** (per H5)
- **Tier-aware empty states** (per §4.7): every empty state shows the upgrade path

**New pages (post-H1-H3):**
- `/app/team/activity` — the audit log (admin+ only, per H3)
- `/app/team/service-providers` — the SP list + invite (owner+admin, per H2)
- `/app/settings/security` — MFA setup, backup codes, OAuth connections (per H1)
- `/app/settings/sessions` — active sessions list (per H1)

### 1.2 `/app/sp/*` — the service provider dashboard (NEW, post-H2)

**User:** a service provider (the new external user type, parallel to `member`). NOT a member of the org — separate auth context (cookie `tidy_sp_session`, middleware `requireServiceProvider`).

**Chrome:** mobile-first, single column, large touch targets. The clock in/out button is the most prominent element on the screen.

**Key pages:**
- `/app/sp` — the dashboard. Clock in/out at top (200x200px green button). Today's jobs as cards. This week's schedule. "All my jobs" with search/filter.
- `/app/sp/jobs/:id` — job detail. Building name, job type, scope badge ("Read-only" / "Scheduling" / "Full"), clock-in button (if scope allows), notes (if scope allows), photos (if scope allows), "Mark complete" (if scope allows).
- `/app/sp/profile` — SP's own profile. Name, role, current jobs count, recent activity.

**Key UX patterns:**
- **One action per screen.** The most common action (clock in/out) is the biggest button.
- **Touch-first.** All buttons are at least 44x44px. Form fields are 16px font (no iOS zoom).
- **No tables on phone.** Cards instead of tables. List views are vertical.
- **Offline-tolerant.** The clock-in tap is queued if the network is down; syncs when back online (per H5's DO + the durable pattern).

### 1.3 `/portal/*` — the customer portal (NEW, post-H7 + CUSTOMER-PORTAL.md Phase 3)

**User:** a customer (the new external user type, NOT in `members`). Magic-link or password auth. Cookie `tidy_customer_session`.

**Chrome:** branded, friendly, more whitespace than `/app`. The customer is a "casual" user — they log in once a week or once a month to pay an invoice or check on a service.

**Key pages:**
- `/portal/login` — email entry → magic link OR password. Simple, single field.
- `/portal/onboard?token=...` — set password after the first invite link click.
- `/portal/dashboard` — 3 cards: "Your bids" / "Your invoices" / "Your service schedule" — each with a count + a CTA.
- `/portal/bids` — bid history with status (pending, viewed, signed, declined). Click a bid → bid detail with the PDF + the sign CTA.
- `/portal/bids/:id/sign` — native e-sign (per CUSTOMER-PORTAL.md Phase 2). Customer signs in the browser, SVG capture, pdf-lib burn, audit chain.
- `/portal/invoices` — invoice list. "Pay" button on each → Stripe Payment Link redirect.
- `/portal/messages` — message thread with the operator. Polling for new messages every 30s (SSE upgrade later).
- `/portal/services` — read-only view of the recurring service schedule.

**Key UX patterns:**
- **Wow moment on first login.** Animated logo reveal, "Welcome [name]!" message, 3-step tooltip tour ("Here's your bids", "Here's your invoices", "Here's your schedule"). Auto-dismisses on completion.
- **1 click to pay.** The "Pay" button on the invoice list hits a pre-generated Stripe Payment Link. No multi-step checkout.
- **Branded welcome email** on the first magic link click. Sets the tone: "You're in the right place."
- **Phone-first.** Customers use their phone. The portal is designed for one-handed use, with the most common action (pay invoice / sign bid) as the primary CTA.

---

## 2. The 4 new `/app` subtabs (per H0-H3)

### 2.1 `/app/team/activity` (H3)

**User:** admin+ only (per Q3.1 in [`archive/DB-HARDEN.md`](./archive/2026-08-closed-sessions/DB-HARDEN.md)). Regular members can see their own activity at `/app/settings/profile` but not the full org log.

**Layout:** sortable, filterable, paginated table.

**Filter bar (top):**
- User (multi-select, org's members)
- Event type (multi-select, from a fixed enum)
- Date range (default: last 7 days)
- Scope: All events / User actions (usageEvents) / System events (auditLog) / Service provider actions (after H2)

**Table columns:**
- Timestamp (UTC + relative: "2 min ago")
- User (avatar + name, or "System" for system events)
- Event type (pill, color-coded)
- Target (if applicable: link to the customer / bid / prospect / etc.)
- Metadata (expandable JSON, collapsed by default)

**Per-user breakdown card (top of page):**
- Top 5 most active users in the org this week
- Each card: avatar + name + event count + "View profile"
- Click → filter the table to that user

**Export to CSV button (top right):**
- Filename: `tidy-activity-{orgName}-{dateRange}.csv`
- Generated client-side using a small inline CSV builder

### 2.2 `/app/team/service-providers` (H2)

**User:** owner+admin only (per `requireCapability('service_providers.manage')` from H0).

**Layout:** list of SPs with filters + an "Invite service provider" button (top right).

**Table columns:**
- Name + email + phone
- Role (cleaner / plumber / electrician / other)
- Status (invited / active / deactivated, with a color-coded pill)
- Assignments count (e.g. "3 jobs")
- Last login
- Actions (View detail / Deactivate)

**Detail popup** (per SP):
- Profile (name, email, phone, role)
- Assignments list (with scope per assignment)
- Audit log (login history, clock-in/out times, notes added, photos uploaded)
- Deactivate button (with confirmation modal)

**Invite form** (modal):
- Email, name, phone, role
- Jobs to assign (multi-select)
- Scope per job (read-only / scheduling-only / full)
- Send button → email + service_provider_credentials row created

### 2.3 `/app/settings/security` (H1)

**User:** all members (each user manages their own security).

**Layout:** 4 cards, one per security surface.

**Card 1: Two-factor authentication**
- Toggle (off / on)
- When off: "Add an extra layer of security to your account" + a "Enable 2FA" button
- When on: shows the TOTP setup, the QR code, the backup codes, a "Regenerate backup codes" button, a "Disable 2FA" button

**Card 2: Backup codes**
- List of 10 one-time codes (each usable once if you lose your TOTP device)
- "Show codes" button (the codes are hidden by default)
- "Regenerate codes" button (with confirmation)

**Card 3: Connected accounts (OAuth providers)**
- List of OAuth providers linked to this user (Google, Apple, GitHub, Microsoft — per H1)
- "Connect" button per unlinked provider
- "Disconnect" button per linked provider (with confirmation)

**Card 4: Password**
- "Change password" link → opens the change-password form

**Banner (for Corporate tier only, per Q1.1 in [`archive/DB-HARDEN.md`](./archive/2026-08-closed-sessions/DB-HARDEN.md)):**
- "Your org requires MFA. [Set it up now →]"

### 2.4 `/app/settings/sessions` (H1)

**User:** all members.

**Layout:** list of active sessions + a "Log out all other sessions" button.

**Table columns:**
- Device (browser + OS, e.g. "Chrome on macOS")
- IP address (with a "Show full IP" hover)
- Last active (relative: "2 min ago")
- Location (city, state — from IP geolocation, optional)
- Actions ("Log out this session")

---

## 3. Role chips + capability matrix (H0)

### 3.1 Role-aware topnav

**Today:** the topnav shows all 21 subtabs to every logged-in user, regardless of role. A `viewer` sees "Settings > Billing" even though they can't access it.

**After:** the topnav shows only the subtabs the user's role can access. A `viewer` sees "Customers > List" (read-only) but not "Customers > Invoices" (accountant-only). A `crew` user sees no `/app` subtabs at all (their home is `/app/sp`).

**The implementation:** read the role from the session, filter the `PROSPECTS_SUBTABS` / `CUSTOMERS_SUBTABS` / `TEAM_SUBTABS` exports in `app/src/lib/page.ts` against the capability matrix from [`RBAC.md`](./RBAC.md) §1.4. 1 helper function + a UI pass.

### 3.2 Role chip in the topbar

**Today:** the topbar shows the org name + a "switch org" dropdown. Nothing else.

**After:** the topbar shows the org name + a small **role pill** (e.g. `[Admin]` next to the org name). Color-coded per the role matrix (owner=indigo, admin=violet, manager=blue, accountant=teal, member=neutral, crew=amber, viewer=gray). Click → opens the capability matrix popup (§3.3).

**The implementation:** a new topbar component that reads `c.get('org').role` and renders the pill. ~30 lines.

### 3.3 Capability matrix popup

**The page:** `/app/settings/profile` gets a "View permissions" button. Click → opens a popup showing the capability matrix for the user's role (green check / red X per capability, grouped by category: Customers, Bids, Contracts, Invoices, Crews, Service Providers, Members, Billing).

**The data:** the `CAPABILITY_MATRIX` from [`RBAC.md`](./RBAC.md) §1.4.

**For roles with custom grants** (the `permission_grants` table from H0): the popup shows a "Custom grants" section listing the overrides.

**The 403 teachable moment:** when a user gets a 403 from a route, the error response includes a link to the capability matrix popup, plus a "Request access" button (creates a `permission_request` row that an admin can review and act on — future enhancement).

### 3.4 Role-change modal

**On `/app/team/roster`:** each member row gets a "Change role" button (owner-only; gated to `members.update_role` from H0). Click → opens a confirmation modal showing the 7 roles + a one-line description each. Confirm → POSTs the PATCH to `/api/orgs/:id/members/:userId/role`. The change is logged to `auditLog` (per H3).

---

## 4. The 8 + 1 design enhancement recommendations

These are concrete UI/UX enhancements, each tied to a specific H PR. Per the author direction 2026-08-15, the 9th (email preview) is captured here as H8.

### 4.1 Role-aware topnav (H0, ~2 days)

See §3.1 above. The topnav becomes a "what can I do here" learning surface.

### 4.2 Role chip in the topbar (H0, ~1 day)

See §3.2 above. Every user always knows what role they are.

### 4.3 Capability matrix popup (H0, ~2 days)

See §3.3 above. The 403 errors become a teachable moment.

### 4.4 Service provider dashboard as mobile-first (H2, ~1 week)

See §1.2 above. Mobile-first design, one action per screen, big touch targets.

### 4.5 Customer portal "wow" moment (H7 + CUSTOMER-PORTAL.md Phase 3, ~3 days)

See §1.3 above. Branded welcome, animated logo reveal, 3-step tooltip tour.

### 4.6 Realtime presence + live indicators (H5, ~1 week)

**The topbar:** gets a small "● Live" indicator (green when connected, amber when reconnecting). Click → shows the connection status (which DO instance, latency, last event received).

**The bid list:** when a bid's status changes (sent → viewed → won/lost), all users viewing the pipeline see the move live. The row animates (200ms ease-in-out, slight background highlight that fades).

**The dispatch board:** when a field worker clocks in via mobile, the office sees them as clocked-in within 2 seconds. The crew card has a "● clocked in" indicator with a live timer.

**The prospect list:** when a new prospect is created, other users see the row fade in.

**Presence avatars:** "John and Sarah are viewing this bid" — small avatars next to live viewers. Helps with the "are they going to make that change?" question.

### 4.7 Tier-aware empty states + onboarding (TIER-AUDIT fixes, ~2 days)

**Today:** empty states are generic ("No bids yet. Click here to create one.").

**After:** empty states are tier-aware. A Free user with 0 customers sees "You're on the Free plan — 15 customers max. [Upgrade to Solo for 20 customers →]". A Business user with 0 contracts sees "Business includes contracts + scheduling. [Create your first contract →]". Each CTA goes to `/app/settings/billing` with the relevant upgrade path pre-filled. (Per v3 pricing revision 2026-08-18: Free expanded to 15 customers.)

**The 5 most common empty states to start with:**
1. `/app/prospects` — no prospects → "Add your first prospect"
2. `/app/customers` — no customers → "Add your first customer"
3. `/app/team/crews` — no crews → "Create your first crew"
4. `/app/customers/contracts` — no contracts → "Create a recurring contract"
5. `/app/team/service-providers` — no SPs → "Invite your first service provider"

### 4.8 The 4 design principles (cross-cutting)

These are not PRs; they're principles that apply to every UI change going forward:

**a) Mobile-first, not mobile-friendly.** Every new page is designed phone-first. Tables are the fallback for desktop, not the default.

**b) One action per screen.** The "next obvious thing" is always the most prominent button. No buried CTAs. Clock in/out is the biggest button on the SP dashboard. Pay invoice is the biggest button on the customer portal.

**c) Real-time over polling.** If the data can change while the user is looking at it, show it live (post-H5). Polling is the fallback, not the default.

**d) Explain the permission, don't just deny it.** A 403 is a teachable moment. The error message should say "You can read customers but not delete them" + a link to the capability matrix + a button to request access (post-H0).

### 4.9 NEW: Email preview page (H8, ~1-2 weeks)

**The gap:** today, every email-send click goes directly to `trySendEmail()` (5+ call sites in `app/src/routes/`). The email goes out within seconds. No preview, no confirmation, no ability to edit the fields. If `customer.contactEmail` is wrong, the email goes to the wrong person. If the template is broken, the email is broken. The operator has no chance to review.

**The fix:** every email-send click intercepts at a new preview page before the email goes out. The page shows the recipient(s), sender, subject, body, and the dynamic variables that were substituted. The operator can edit the subject, the body, and add a personal note before sending.

**The flow:**

1. User clicks "Send bid" (or "Send re-engagement" or "Send invoice" or any other email-sending action)
2. The route POSTs to `/api/outbound/compose` (creates a new `outbound_emails` row with status=`draft`)
3. The route 302-redirects to `/app/outbound/preview/:compositionId`
4. The preview page shows: To, From, Subject, Body, Variables, Personal note (textarea)
5. User can edit subject (inline), body (rich text), add a personal note
6. User clicks "Send" → POSTs to `/api/outbound/:id/send` → email goes out → status=`sent` → audit log entry
7. User clicks "Cancel" → POSTs to `/api/outbound/:id/cancel` → composition discarded (no audit log entry)
8. User clicks "Save as draft" → status=`draft` (the composition persists; the operator can come back later to send)

**The data model:**

```sql
-- app/migrations/0050_outbound_emails.sql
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
  updated_at INTEGER NOT NULL
);
CREATE INDEX outbound_emails_org_user_idx ON outbound_emails(org_id, user_id);
CREATE INDEX outbound_emails_status_idx ON outbound_emails(status);
CREATE INDEX outbound_emails_created_at_idx ON outbound_emails(created_at);
```

**The new API endpoints:**

```
POST   /api/outbound/compose                # create a composition from a template
GET    /app/outbound/preview/:id            # the preview page (Hono route)
POST   /api/outbound/:id/send               # send the email
POST   /api/outbound/:id/cancel             # discard
POST   /api/outbound/:id/save-draft         # mark as draft
GET    /api/outbound/:id                    # fetch the composition (for refresh)
GET    /app/outbound/history                # the outbound history page (per H3 integration)
```

**The 5+ call sites to refactor:**

| Call site | Current | New |
|---|---|---|
| `bids.ts:1496` (bid sent) | `trySendEmail()` direct | `compose()` → 302 to preview |
| `bids.ts:???` (bid followup, per cron) | `trySendEmail()` direct | `compose()` → cron batches + sends (no preview for cron) |
| `lost-bids-api.ts:188` (re-engagement) | `sendEmail()` direct | `compose()` → 302 to preview |
| `team.ts:214` (team invite) | `trySendEmail()` direct | `compose()` → 302 to preview |
| `crew.ts:???` (crew invite, H2) | TBD | `compose()` → 302 to preview |
| `stripe-webhook.ts:450` (subscription confirmed) | `trySendEmail()` direct | `compose()` → send direct (system email, no preview) |
| `concierge.ts:105` (concierge notification) | `trySendEmail()` direct | `compose()` → send direct (internal email) |

**The exceptions** (system emails, no preview): the cron-sent followups, the subscription confirmed emails, the concierge notifications, the white-glove signup internals. These are sent without preview because the operator isn't composing them — the system is.

**The tier gates:**

| Tier | Preview surface |
|---|---|
| Free + Solo | Confirmation modal: "Are you sure you want to send this email to [recipient]?" with the subject line. No body edit. |
| Pro | Full preview page (per §4.9). Subject + body editable. Personal note. Send / Cancel / Save as draft. |
| Business + Corporate | Full preview + scheduled send (future: "send tomorrow at 9am") + draft templates. |

**The audit log integration (H3):** every `compose` / `send` / `cancel` / `save-draft` event writes to `usageEvents` with `type: 'email_composed' | 'email_sent' | 'email_cancelled' | 'email_drafted'`. The activity log page (H3) shows the full email history per org.

**Why this is launch-critical:**

- **Quality control.** The bid-send email is the highest-stakes moment. A wrong salutation, a broken link, a typo — these are lost sales. The preview page catches them.
- **Personalization.** Operators want to add "Hey [name], looking forward to working with you!" before sending. Today they'd have to update the template (which affects all future sends). With the preview, they can personalize per-send without changing the template.
- **Compliance.** For regulated industries (HIPAA, SOC 2), you need a record of what was sent. The `outbound_emails` table is the audit trail.
- **Premium feel.** Every modern email tool (Mailchimp, HubSpot, ConvertKit) has a preview-before-send step. Tidy not having one feels dated.

**The marketing line for Pro+:** "Preview every email before it goes out. Edit the subject, add a personal note, save drafts. Every send is logged for compliance."

---

## 5. The per-PR UI change summary

| PR | UI changes | Doc reference |
|---|---|---|
| **H0** | Role chip in topbar, capability matrix popup, role-aware topnav, role-change modal, capability matrix data in profile | This doc §3 + [`RBAC.md`](./RBAC.md) §1.7 |
| **H1** ✅ SHIPPED 2026-08-16 (app v0.9.0) | New `/app/settings/security` page, `/app/settings/sessions` page, MFA setup wizard, OAuth connection UI, complexity rules in sign-up, captcha widget | This doc §2.3 + §2.4 + [`archive/DB-HARDEN.md`](./archive/2026-08-closed-sessions/DB-HARDEN.md) §1.5, §1.9, §1.11–§1.16 |
| **H2** | New `/app/team/service-providers` page, SP detail popup, SP invite form, new `/app/sp/*` dashboard (mobile-first), scope badges, SP photo upload | This doc §1.2 + §2.2 + [`archive/DB-HARDEN.md`](./archive/2026-08-closed-sessions/DB-HARDEN.md) §2.6 |
| **H3** | New `/app/team/activity` page, filter bar, per-user breakdown cards, event pills, CSV export | This doc §2.1 + [`archive/DB-HARDEN.md`](./archive/2026-08-closed-sessions/DB-HARDEN.md) §3.5 |
| **H5** | Realtime status indicator in topbar, "Updated 2 seconds ago" labels, animated row insertions, presence avatars on live viewers | This doc §4.6 + [`archive/DB-HARDEN.md`](./archive/2026-08-closed-sessions/DB-HARDEN.md) §5.6 |
| **H7** | New `/portal/*` chrome, branded welcome, animated logo reveal, 3-step tooltip tour, mobile-first portal layout, pay-invoice 1-click, sign-bid native flow | This doc §1.3 + [`CUSTOMER-PORTAL.md`](./CUSTOMER-PORTAL.md) Phase 3 |
| **H8** | New `/app/outbound/preview/:id` page, email composition table, preview UI with editable fields, send/cancel/save-draft actions, outbound history page, audit log integration | This doc §4.9 + [`archive/DB-HARDEN.md`](./archive/2026-08-closed-sessions/DB-HARDEN.md) H8 spec |
| **TIER-AUDIT fixes** | Tier-aware empty states on the 5 most common surfaces, decoupled AI display ("75 AI drafts/mo" instead of bid count), concrete support SLA widget, removed "Package deals" row, renamed "Concierge support" to "Onboarding + support" | This doc §4.7 + [`TIER-AUDIT.md`](./TIER-AUDIT.md) §5 |

---

## 6. H8 — the email preview PR (new)

**Scope (~1-2 weeks):**

- New migration 0050 (the `outbound_emails` table)
- New API: `/api/outbound/compose` + `/api/outbound/:id/send` + `/api/outbound/:id/cancel` + `/api/outbound/:id/save-draft` + `/api/outbound/:id` (read) + `/app/outbound/history` (the history page)
- New page: `/app/outbound/preview/:compositionId` (the preview UI)
- Refactor 5+ call sites to use the new flow (bids, lost-bids, team invites, crew invites, etc.)
- The system emails (cron followups, subscription confirmations, concierge notifications) keep the direct `trySendEmail()` path (no preview)
- The tier gates (Free/Solo = confirmation modal, Pro+ = full preview, Business+ = drafts + scheduled send future)
- The audit log integration (compose/send/cancel/save-draft events)
- The outbound history page (per H3 — the org's email log)
- The "Permission to edit" rule: the operator composing the email can edit before sending; once sent, the email is locked (audit trail)

**Ships after H3** (so the audit log is in place when the outbound history is built). Can ship in parallel with H5 (Realtime) since they're independent.

**Tests:** +20 (compose flow, send flow, cancel flow, draft flow, the 5+ refactored call sites, the audit log entries, the tier-gated preview vs. modal).

**Running total after H8:** 1231 (post-H7) + 20 = 1251 tests.

---

## 7. Open questions (locked at doc sign-off)

| # | Question | Default | Locked by |
|---|---|---|---|
| U1 | §1.3 — Should the customer portal wow moment (animated logo + tooltip tour) be on by default, or opt-in? | **LOCKED 2026-08-15: On by default, can be dismissed permanently per user.** | User |
| U2 | §3.1 — Should the role-aware topnav hide subtabs entirely, or show them as disabled? | **LOCKED 2026-08-15: Hide entirely.** Showing disabled subtabs is a learnability tax (the user wonders "why is this grayed out?"). Hiding is cleaner. | User |
| U3 | §3.3 — Should the capability matrix popup be a separate page or a modal? | **LOCKED 2026-08-15: Modal** (saves navigation, faster to close). The "View permissions" button on `/app/settings/profile` opens the modal. | User |
| U4 | §4.5 — Should the customer portal tooltip tour auto-advance or wait for user click? | **LOCKED 2026-08-15: Wait for user click.** Auto-advancing can be skipped; user-initiated is more deliberate. | User |
| U5 | §4.6 — Realtime presence avatars: show on all pages, or only on bid / prospect / customer detail? | **LOCKED 2026-08-15: Bid / prospect / customer detail only.** Presence on the topnav would be noisy; presence on detail pages is useful (e.g. "John is editing this bid — be careful"). | User |
| U6 | §4.7 — Which 5 empty states get the tier-aware treatment in v1? | **LOCKED 2026-08-15: prospects, customers, crews, contracts, service providers** (the 5 with the highest LTV impact). | User |
| U7 | §4.9 — Should the email preview support attachments (e.g. attaching a PDF bid)? | **LOCKED 2026-08-15: Yes, optional.** The bid-send email already includes a PDF link; an explicit "attach PDF" option is for future use. v1: no attachment, just the body. | User |
| U8 | §4.9 — Should the email preview have a "send test" option (send to yourself first)? | **LOCKED 2026-08-15: Yes, on Pro+.** Pro+ gets a "Send test to me" button. The test email uses the operator's own address. | User |

**Status: ALL 8 LOCKED 2026-08-15.** This doc is the canonical UI/UX refinement plan for H0-H10. The 9 enhancements (§4.1-§4.9) + the 4 design principles (§4.8) + the 10 design surface components (§0.4) all reference this doc.

---

## 8. Sign-off

This doc is the canonical UI/UX refinement plan for H0-H10. Once the user signs off:
1. Update [`archive/DB-HARDEN.md`](./archive/2026-08-closed-sessions/DB-HARDEN.md) to add H8-H10 to the PR table
2. The 8 open questions in §7 need defaults locked (U1-U8) ✓ done
3. Then H0 (RBAC) starts — H0 ships the role chip, capability matrix, role-aware topnav, role-change modal (per §3)
4. H1-H7 ship their UI surfaces per the §5 table
5. H8 ships the email preview page (the new feature)
6. H9 ships the notification system (the bell icon + /app/notifications)
7. H10 ships the onboarding flow (the 5-step guided tour)
8. The 4 design principles in §4.8 apply to every UI change going forward

The premium-product feel is the goal. The 9 enhancements (8 from the previous turn + email preview) + H9 (notifications) + H10 (onboarding) collectively take Tidy from "functional SaaS" to "premium product." The marketing line: "Role-based access control. Mobile-first service provider dashboard. Branded customer portal. Preview every email before it goes out. Live updates across the team. Notification center. Guided onboarding. Built for the modern cleaning business."

---

## 9. H9 — Notification system (the bell + the inbox)

**Added 2026-08-15.** Notifications are the connective tissue for several H features (H3 activity log, H5 Realtime, H7 customer portal). Without a notification center, the "premium" feel is incomplete.

### 9.1 The gap

- **H3 activity log** is great for admins, but a member won't see a role change unless they check the log
- **H5 Realtime** (the "● Live" indicator) is great for live updates, but operators need persistent alerts when they're not on the page
- **H7 customer portal** needs "your invoice is due" reminders, "your bid got signed" alerts
- **Marketing** — trial recap emails exist (per `email-templates.ts`), but the in-app notification center doesn't
- **The cron-sent `bidsFollowups`** are the closest thing today, but they're email-only

### 9.2 The target state

**New table: `notifications`** (migration 0051)

```sql
CREATE TABLE notifications (
  id TEXT PRIMARY KEY,
  org_id TEXT NOT NULL,
  user_id TEXT NOT NULL,                  -- the recipient
  type TEXT NOT NULL,                     -- 'role_changed' | 'bid_signed' | 'invoice_due' | 'crew_assigned' | 'customer_message' | 'system'
  title TEXT NOT NULL,
  body TEXT NOT NULL,
  icon TEXT,                              -- heroicon name
  action_url TEXT,                        -- e.g. '/app/team/roster'
  related_entity_type TEXT,               -- 'bid' | 'customer' | 'crew' | 'invoice'
  related_entity_id TEXT,
  read_at INTEGER,                        -- epoch ms; null = unread
  dismissed_at INTEGER,                   -- epoch ms; null = not dismissed
  created_at INTEGER NOT NULL
);
CREATE INDEX notifications_user_unread_idx ON notifications(user_id, read_at);
CREATE INDEX notifications_org_created_idx ON notifications(org_id, created_at);
```

**New table: `notification_preferences`** (per-user, per-type settings)

```sql
CREATE TABLE notification_preferences (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  type TEXT NOT NULL,                     -- the notification type
  email_enabled INTEGER NOT NULL DEFAULT 1,
  in_app_enabled INTEGER NOT NULL DEFAULT 1,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  UNIQUE(user_id, type)
);
```

### 9.3 The new pages

- **`/app/notifications`** — the notification center. List of all notifications (filterable: unread / all / by type). Click → marks as read + navigates to the action_url. "Mark all as read" button. "Notification settings" link to `/app/settings/notifications`.
- **Bell icon in the topnav** — shows the unread count. Click → opens a dropdown with the 5 most recent unread + a "See all" link. Real-time: the count updates via H5's DO.
- **`/app/settings/notifications`** — per-type preferences. Each notification type has an email + in-app toggle.

### 9.4 The trigger sources (which events create notifications)

| Source event | Notification type | Recipients |
|---|---|---|
| H0 role change | `role_changed` | The user whose role changed |
| H2 SP clock in/out | `crew_clocked_in` / `crew_clocked_out` | The dispatch manager (admin+) |
| H2 SP assigned a job | `job_assigned` | The SP |
| H3 audit log entry (per-type filterable) | varies | The user who needs to know |
| H7 customer signs a bid | `bid_signed` | The bid owner (operator) |
| H7 customer pays an invoice | `invoice_paid` | The invoice owner |
| H7 customer sends a message | `customer_message` | The bid owner |
| Stripe webhook (subscription past_due) | `subscription_past_due` | The owner |
| Stripe webhook (subscription canceled) | `subscription_canceled` | The owner |
| H8 email send success | `email_sent` | The sender |
| H8 email send failure | `email_failed` | The sender |
| System (cron, batch job) | `system` | The user(s) the system message targets |

### 9.5 Tier gates

- All tiers get the notification center + the bell icon
- Free + Solo: in-app only (no email) — keeps email cost down
- Pro+: in-app + email (per-type opt-in via `/app/settings/notifications`)
- Business + Corporate: in-app + email + SMS (future, when SMS is added)

### 9.6 The implementation

- ~1-2 weeks
- Tables: 2 new (`notifications`, `notification_preferences`)
- Pages: 2 new (`/app/notifications`, `/app/settings/notifications`)
- API: 4 new endpoints (`GET /api/notifications`, `PATCH /api/notifications/:id/read`, `PATCH /api/notifications/read-all`, `GET /api/notification-preferences`)
- Topbar: 1 new component (the bell icon + dropdown)
- Integration: 11+ trigger sources (per §9.4) — each writes a row on the relevant event
- Real-time: H5's `OrgRealtimeDO` broadcasts notification events; the bell icon updates live
- Tests: +25 (the trigger sources, the API, the preferences, the bell dropdown, the unread count)

### 9.7 Why this is critical for the launch

Every modern B2B SaaS has a notification center. Without it:
- Operators miss role changes (the user is confused when they can't access a feature they used to)
- Field workers miss job assignments (they show up at the wrong time)
- Customers miss bid signatures (the operator doesn't follow up)
- The "premium" feel is broken (the app feels like a 2010 SaaS, not a 2025 SaaS)

**Priority: HIGH. Ships after H3 (so the audit log is in place) and in parallel with H5 (so the Realtime updates work).**

---

## 10. H10 — Onboarding flow (the guided tour)

**Added 2026-08-15.** First-time user experience is the trial conversion moment. Without structured onboarding, trial conversion suffers.

### 10.1 The gap

- There are 3 email templates (`welcomeEmail`, `onboardingDay3`, `onboardingDay7`) but no structured in-app onboarding
- The first-time user lands on `/app/team/overview` with 0 data and no guidance
- The "what do I do now?" moment is the trial conversion moment
- The customer portal wow moment (§1.3, §4.5) is the pattern; we need the same pattern for the org app

### 10.2 The target state

A 5-step in-app guided tour (the "Premium" pattern from Intercom, Notion, Linear):

1. **"Add your first customer"** — CTA: open the new-customer form. Dismissable + skippable.
2. **"Create your first price profile"** — CTA: open the calculator. The price profile is what the bid uses to calculate the price.
3. **"Generate your first bid"** — CTA: open the bid form. The bid is the core product surface.
4. **"Preview + send the bid"** — CTA: opens the bid → the H8 email preview page. The operator reviews the email + sends.
5. **"Set up your team"** — CTA: opens the team page. Optional — solo operators skip this.

**The tour is dismissable + resumable:**
- Each step has a "Got it" button → marks step complete, advances to next
- Each step has a "Skip tour" button → marks all steps as skipped, hides the tour
- The tour state is in `localStorage` (per-browser) + a `user_onboarding_state` table (per-user, cross-device)
- If the user dismisses after step 2, the next time they sign in the tour resumes from step 3
- After all 5 steps are complete (or skipped), the tour is gone

### 10.3 The new table

```sql
CREATE TABLE user_onboarding_state (
  user_id TEXT PRIMARY KEY,
  tour_step INTEGER NOT NULL DEFAULT 0,    -- 0 = not started, 5 = complete
  dismissed_at INTEGER,                   -- epoch ms; null = not dismissed
  completed_at INTEGER,                   -- epoch ms; null = not completed
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
```

### 10.4 The new components

- **`OnboardingTour` component** — the modal that walks through the 5 steps
- **`OnboardingChecklist` component** — a small persistent widget in the topnav that shows the 5 steps with checkmarks (so the user can see their progress even when not in the tour)
- **`useOnboardingTour` hook** — reads/writes the tour state, fires the right step on the right page

### 10.5 The implementation

- ~1 week
- Tables: 1 new (`user_onboarding_state`)
- Components: 2 new (`OnboardingTour`, `OnboardingChecklist`)
- Hook: 1 new (`useOnboardingTour`)
- The 5 steps are tied to specific routes (`/app/customers`, `/app/prospects/calculator`, `/app/prospects/bids/new`, etc.)
- Tests: +15 (the tour steps, the dismissable state, the resumable state, the checklist widget, the route-tied steps)

### 10.6 Tier gates

- All tiers get the onboarding tour
- The "Set up your team" step (step 5) is only shown to orgs with > 1 user (skip for solo operators)
- Pro+ orgs get an extra step: "Set up MFA" (the H1 security step)
- Business+ orgs get an extra step: "Configure your customer portal" (the H7 step)

### 10.7 Why this is critical for the launch

Trial conversion is the single biggest lever for growth. The current "no in-app guidance" is a conversion killer. A new user who doesn't know what to do in the first 5 minutes is a user who churns. The 5-step tour is the difference between a 10% trial conversion and a 25% trial conversion.

**Priority: HIGH. Ships in parallel with H8 (the email preview) — both improve trial conversion.**
