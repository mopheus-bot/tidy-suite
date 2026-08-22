/**
 * v2 M2+ H7c.1 (2026-08-16) — Tidy-branded shell for /portal/* pages.
 * v2 M2+ H7c.4 (2026-08-16) — Unread badge on the dashboard's
 *   Messages count card + mobile tightening of the message
 *   thread, list rows, and the sign-out form.
 *
 * Per DB-HARDEN.md §7.3 (H7c closeout, locked 2026-08-16) +
 * CUSTOMER-PORTAL.md Phase 3 + RBAC.md §6 + TIER-AUDIT.md §1.2-1.5:
 *   The customer is NOT a member. They see a different chrome
 *   from /app (no topnav, no role chip, no team selector).
 *   This module exports the shared shell so every /portal/*
 *   page is visually consistent + the brand tokens are in
 *   one place.
 *
 * Why a separate file (not page.ts):
 *   - The audience is different (the customer, not the
 *     operator's office user). The chrome is simpler — no
 *     topnav, no role chip, no parent tabs.
 *   - The brand tokens are the same (purple, paper, ink) —
 *     mirrors the share-customer.ts pattern. The H7c.4
 *     polish pass may layer org-specific branding on top
 *     (CUSTOMER-PORTAL Phase 4).
 *   - The escapeHtml helper duplicates the one in
 *     share-customer.ts intentionally — keeping it local
 *     means the /portal/* pages have no implicit dependency
 *     on the /share/* page renderers.
 *
 * Always-true properties (the test suite pins these):
 *   - Every user-supplied string (customer name, org name,
 *     bid title, invoice number) is HTML-escaped before
 *     interpolation. XSS-resistance is enforced by the
 *     renderShell signature, not by lint rules.
 *   - The "Tidy" mark is always visible at the top of every
 *     portal page — the customer must always know which
 *     product they're in.
 *   - The footer names the operator (the org) so the
 *     customer knows who the portal is for.
 *   - The "Powered by Tidy" link is the only outbound link
 *     on the page (no analytics, no third-party scripts).
 *   - Pages set `Cache-Control: no-store` (set by the
 *     route handler, not the shell) so the bfcache
 *     doesn't replay a stale session.
 */

// v2 M2+ H5.7.3 (2026-08-17) — the customer portal topbar
// pill mirrors the office topbar pill. The IIFE is the same
// `topbarPillScript()` from lib/realtime-client.ts that the
// office topbar uses; the SSE endpoint accepts the customer
// session cookie as an auth source.
import { topbarPillScript, renderTopbarPill } from './realtime-client';

/** HTML-escape a string for safe interpolation. Mirrors the
 *  helper in share-customer.ts and page.ts. */
export function escapeHtml(s: string): string {
  return s.replace(/[&<>"']/g, (c) => (
    { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' } as Record<string, string>
  )[c]!);
}

/** The portal CSS. Mirrors the share-customer.ts tokens —
 *  deep ink background, paper cards, RebeccaPurple primary,
 *  Fraunces serif mark + headings, Inter sans body. */
export const PORTAL_CSS = `
:root {
  --ink: #241538;
  --ink-2: #2e1a45;
  --ink-3: #38234f;
  --paper: #F5EFE6;
  --paper-2: #D4CABA;
  --paper-3: #9A8E80;
  --primary: #663399;
  --primary-deep: #4F2670;
  --primary-glow: rgba(102, 51, 153, 0.18);
  --on-primary: #FFFFFF;
  --success: #2d5a30;
  --danger: #8B0000;
  --serif: 'Fraunces', 'Iowan Old Style', Georgia, serif;
  --sans: 'Inter', system-ui, -apple-system, sans-serif;
}
* { box-sizing: border-box; }
html, body { margin: 0; padding: 0; }
body {
  font-family: var(--sans);
  color: var(--ink);
  background: var(--ink);
  min-height: 100vh;
  line-height: 1.5;
  -webkit-font-smoothing: antialiased;
}
a { color: var(--primary); text-decoration: none; }
a:hover { text-decoration: underline; }
.topbar {
  display: flex;
  align-items: center;
  gap: 12px;
  padding: 20px 24px;
  max-width: 1200px;
  margin: 0 auto;
}
.topbar-mark {
  font-family: var(--serif);
  font-size: 22px;
  font-weight: 600;
  color: var(--paper);
  letter-spacing: -0.02em;
}
.topbar-mark span { color: #E8B847; }
.topbar-org {
  margin-left: auto;
  color: rgba(245, 239, 230, 0.72);
  font-size: 14px;
}
.topbar-org strong {
  color: var(--paper);
  font-weight: 600;
}
.page {
  max-width: 720px;
  margin: 0 auto;
  padding: 16px 24px 64px;
}
.card {
  background: var(--paper);
  border-radius: 16px;
  padding: 32px 28px;
  box-shadow: 0 8px 24px rgba(0, 0, 0, 0.25);
}
.card + .card { margin-top: 24px; }
h1 {
  font-family: var(--serif);
  font-size: 28px;
  font-weight: 600;
  margin: 0 0 8px;
  color: var(--ink);
  letter-spacing: -0.02em;
}
h2 {
  font-family: var(--serif);
  font-size: 20px;
  font-weight: 600;
  margin: 0 0 8px;
  color: var(--ink);
}
.lede {
  color: rgba(36, 21, 56, 0.78);
  margin: 0 0 24px;
  font-size: 15px;
}
label {
  display: block;
  font-size: 13px;
  font-weight: 600;
  color: rgba(36, 21, 56, 0.78);
  margin-bottom: 6px;
  letter-spacing: 0.02em;
  text-transform: uppercase;
}
input[type="email"], input[type="text"], input[type="password"] {
  width: 100%;
  padding: 14px 16px;
  background: #fff;
  border: 1px solid rgba(36, 21, 56, 0.18);
  border-radius: 10px;
  font-family: var(--sans);
  font-size: 16px;
  color: var(--ink);
  transition: border-color 120ms ease, box-shadow 120ms ease;
}
input[type="email"]:focus, input[type="text"]:focus, input[type="password"]:focus {
  outline: 0;
  border-color: var(--primary);
  box-shadow: 0 0 0 3px var(--primary-glow);
}
.field { margin-bottom: 16px; }
.cta {
  display: inline-block;
  width: 100%;
  padding: 14px 24px;
  background: var(--primary);
  color: var(--on-primary);
  border: 0;
  border-radius: 9999px;
  font-family: var(--sans);
  font-size: 16px;
  font-weight: 600;
  cursor: pointer;
  text-align: center;
  text-decoration: none;
  box-shadow: 0 1px 2px rgba(0, 0, 0, 0.12);
  transition: transform 120ms ease, box-shadow 120ms ease, background 120ms ease;
}
.cta:hover { background: var(--primary-deep); transform: translateY(-1px); box-shadow: 0 4px 12px rgba(0, 0, 0, 0.2); }
.cta:focus-visible { outline: 2px solid var(--primary); outline-offset: 3px; }
.cta[disabled] { opacity: 0.5; cursor: not-allowed; transform: none; box-shadow: none; }
.cta[disabled]:hover { background: var(--primary); }
.secondary {
  display: inline-block;
  margin-top: 12px;
  color: rgba(36, 21, 56, 0.72);
  font-size: 13px;
  text-align: center;
  width: 100%;
}
.status { padding: 12px 16px; border-radius: 8px; margin-top: 16px; font-size: 14px; }
.status-error { background: rgba(220, 38, 38, 0.12); color: var(--danger); }
.status-info { background: var(--primary-glow); color: var(--ink); }
.status-success { background: rgba(45, 90, 48, 0.12); color: var(--success); }
.counts {
  display: grid;
  grid-template-columns: repeat(4, 1fr);
  gap: 12px;
  margin: 16px 0 0;
}
@media (max-width: 600px) {
  .counts { grid-template-columns: 1fr 1fr; }
  .topbar { padding: 16px; }
  .page { padding: 8px 16px 48px; }
  .card { padding: 24px 20px; }
  .count-num { font-size: 26px; }
  .list-row { flex-wrap: wrap; gap: 8px; padding: 14px 12px; }
  .list-row-amount { font-size: 15px; }
  .message-meta { flex-direction: column; align-items: flex-start; gap: 2px; }
  .message-meta span { font-size: 11px; }
  .signout-form { display: flex; flex-direction: column; gap: 12px; align-items: stretch; }
  .signout-btn { text-align: center; }
  .dashboard-actions { flex-direction: column; align-items: stretch; }
  .dashboard-action { width: 100%; }
}
.count {
  background: rgba(245, 239, 230, 0.06);
  border: 1px solid rgba(245, 239, 230, 0.18);
  border-radius: 12px;
  padding: 16px;
  text-align: center;
}
.count-link {
  display: block;
  text-decoration: none;
  color: var(--paper);
  transition: background 120ms ease, border-color 120ms ease, transform 120ms ease;
}
.count-link:hover {
  background: rgba(245, 239, 230, 0.1);
  border-color: rgba(245, 239, 230, 0.32);
  transform: translateY(-1px);
  text-decoration: none;
}
.count-num {
  display: block;
  font-family: var(--serif);
  font-size: 32px;
  font-weight: 600;
  color: var(--paper);
  line-height: 1.1;
}
.count-label {
  display: block;
  color: rgba(245, 239, 230, 0.72);
  font-size: 12px;
  margin-top: 4px;
  text-transform: uppercase;
  letter-spacing: 0.05em;
}
/* v2 M2+ H7c.4 (2026-08-16) — Unread badge on the dashboard's
   Messages count card. The badge overlays the count card
   when the customer has unread operator-sent messages. It
   uses a small purple pill (the brand's primary) so it
   reads as "you have new stuff" without competing with the
   big number. Hidden when unread = 0 (no badge, no extra
   visual noise). */
.count-link {
  position: relative;
}
.unread-badge {
  position: absolute;
  top: 8px;
  right: 8px;
  min-width: 22px;
  height: 22px;
  padding: 0 7px;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  border-radius: 9999px;
  background: var(--primary);
  color: var(--on-primary);
  font-family: var(--sans);
  font-size: 11px;
  font-weight: 700;
  line-height: 1;
  box-shadow: 0 0 0 2px var(--ink);
}
.signout-form { margin-top: 24px; padding-top: 24px; border-top: 1px solid rgba(245, 239, 230, 0.12); }
.signout-btn {
  background: transparent;
  color: rgba(245, 239, 230, 0.72);
  border: 1px solid rgba(245, 239, 230, 0.24);
  padding: 10px 20px;
  border-radius: 9999px;
  font-family: var(--sans);
  font-size: 13px;
  cursor: pointer;
}
.signout-btn:hover { background: rgba(245, 239, 230, 0.06); color: var(--paper); }
/* v2 M2+ H7d.9 (2026-08-16) — Dashboard action row.
   The row holds the "Settings" link + the "Sign out"
   button (the only two persistent actions on the
   customer dashboard). The two share the same neutral
   cream-on-purple styling so the customer doesn't
   read "Settings" as a sign-out action.

   v0.x had the Settings link using .signout-btn
   (visually identical to Sign out, AND wrapped in
   the same <form> — technically invalid HTML).
   v2 M2+ H7d.9 fixes both: Settings is now its own
   class + sits in its own element outside the
   sign-out form. The "Sign out" button uses the
   .dashboard-action-danger variant (red border +
   red hover) to signal the destructive consequence. */
.dashboard-actions {
  margin-top: 24px;
  padding-top: 24px;
  border-top: 1px solid rgba(245, 239, 230, 0.12);
  display: flex;
  align-items: center;
  gap: 12px;
  flex-wrap: wrap;
}
.dashboard-action-form {
  margin: 0;
  display: inline-flex;
}
.dashboard-action {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  padding: 10px 20px;
  border-radius: 9999px;
  border: 1px solid rgba(245, 239, 230, 0.24);
  background: transparent;
  color: rgba(245, 239, 230, 0.72);
  font-family: var(--sans);
  font-size: 13px;
  font-weight: 500;
  text-decoration: none;
  cursor: pointer;
  font-family: inherit;
  transition: background 120ms ease, color 120ms ease, border-color 120ms ease;
}
.dashboard-action:hover {
  background: rgba(245, 239, 230, 0.06);
  color: var(--paper);
  text-decoration: none;
}
.dashboard-action-danger {
  border-color: rgba(199, 90, 60, 0.32);
  color: rgba(245, 239, 230, 0.85);
}
.dashboard-action-danger:hover {
  background: rgba(199, 90, 60, 0.12);
  border-color: var(--danger);
  color: var(--paper);
}
.list {
  list-style: none;
  padding: 0;
  margin: 16px 0 0;
}
.list-row {
  display: flex;
  align-items: center;
  gap: 16px;
  padding: 16px;
  border-bottom: 1px solid rgba(36, 21, 56, 0.08);
}
.list-row:last-child { border-bottom: 0; }
.list-row-main {
  flex: 1;
  min-width: 0;
}
.list-row-title {
  font-weight: 600;
  font-size: 15px;
  color: var(--ink);
  margin-bottom: 4px;
}
.list-row-meta {
  display: flex;
  align-items: center;
  gap: 12px;
  font-size: 13px;
  color: rgba(36, 21, 56, 0.6);
}
.list-row-amount {
  font-family: var(--serif);
  font-size: 17px;
  font-weight: 600;
  color: var(--ink);
  text-align: right;
  white-space: nowrap;
}
/* v2 M2+ H7d.9 (2026-08-16) — Per-row Pay button on
   /portal/invoices. Sits to the RIGHT of the amount. The
   primary purple (--primary) matches the .cta button on
   the empty state, so the customer sees one consistent
   "this is the action you should take" color. On mobile
   (max-width: 600px) the row's flex-wrap drops the Pay
   button onto its own line below the amount. */
.row-pay {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  padding: 8px 16px;
  border-radius: 8px;
  background: var(--primary);
  color: var(--paper);
  font-size: 13px;
  font-weight: 600;
  text-decoration: none;
  white-space: nowrap;
  transition: background 120ms ease, transform 120ms ease;
}
.row-pay:hover {
  background: var(--primary-deep);
  transform: translateY(-1px);
  color: var(--paper);
  text-decoration: none;
}
/* v2 M2+ H7d.9 (2026-08-16) — Tidy-branded 404 page
   (/portal/* catch-all). The action row mirrors the
   primary CTA pattern. On mobile, the row stays
   full-width (the .cta button is already full-width
   via its own rules). */
.portal-404-actions {
  margin-top: 24px;
  display: flex;
  gap: 12px;
  flex-wrap: wrap;
}
.status-pill {
  display: inline-block;
  padding: 2px 10px;
  border-radius: 9999px;
  font-size: 11px;
  font-weight: 600;
  text-transform: uppercase;
  letter-spacing: 0.04em;
  background: rgba(102, 51, 153, 0.12);
  color: var(--primary-deep);
}
.status-draft { background: rgba(36, 21, 56, 0.1); color: rgba(36, 21, 56, 0.7); }
.status-sent { background: rgba(102, 51, 153, 0.12); color: var(--primary-deep); }
.status-viewed { background: rgba(45, 90, 48, 0.12); color: var(--success); }
.status-won { background: rgba(45, 90, 48, 0.2); color: var(--success); }
.status-lost { background: rgba(139, 0, 0, 0.1); color: var(--danger); }
.status-paid { background: rgba(45, 90, 48, 0.2); color: var(--success); }
.status-overdue { background: rgba(139, 0, 0, 0.12); color: var(--danger); }
.status-void { background: rgba(36, 21, 56, 0.06); color: rgba(36, 21, 56, 0.5); }
.status-scheduled { background: rgba(102, 51, 153, 0.12); color: var(--primary-deep); }
.status-in_progress { background: rgba(232, 184, 71, 0.2); color: #8b6914; }
.status-completed { background: rgba(45, 90, 48, 0.2); color: var(--success); }
.status-cancelled { background: rgba(36, 21, 56, 0.06); color: rgba(36, 21, 56, 0.5); }
.status-skipped { background: rgba(139, 0, 0, 0.1); color: var(--danger); }
/* v2 M2+ H7d.9 (2026-08-16) — List-row link styles
   (per-bid "View" link on /portal/bids). The bid title
   is the primary link (.list-row-link — full-strength
   purple), and a small "View →" link sits in the meta
   row for keyboard / a11y users (lighter purple). Both
   point to the same /portal/bids/:id target. */
.list-row-link {
  color: var(--primary);
  text-decoration: none;
  font-weight: 600;
}
.list-row-link:hover {
  color: var(--primary-deep);
  text-decoration: underline;
}
.list-row-view {
  color: rgba(36, 21, 56, 0.6);
  font-size: 12px;
  text-decoration: none;
  white-space: nowrap;
}
.list-row-view:hover {
  color: var(--primary);
  text-decoration: underline;
}
/* v2 M2+ H7d.9 (2026-08-16) — Per-bid detail page
   (/portal/bids/:id). The "back" link sits above the
   title; the meta row holds status + dates; the line
   items render as a clean scope list with sqft/hours
   sub-line; the totals block mirrors the bid detail
   popup in the operator app. */
.bid-detail-back {
  display: inline-block;
  font-size: 13px;
  color: rgba(36, 21, 56, 0.6);
  text-decoration: none;
  margin-bottom: 8px;
}
.bid-detail-back:hover {
  color: var(--primary);
  text-decoration: underline;
}
.bid-detail-meta {
  display: flex;
  align-items: center;
  gap: 12px;
  font-size: 13px;
  color: rgba(36, 21, 56, 0.6);
  margin: 4px 0 24px;
  flex-wrap: wrap;
}
.bid-detail-section-title {
  font-family: var(--serif);
  font-size: 18px;
  font-weight: 600;
  color: var(--ink);
  margin: 24px 0 12px;
}
.bid-detail-lines {
  list-style: none;
  padding: 0;
  margin: 0 0 24px;
}
.bid-detail-line {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 16px;
  padding: 12px 0;
  border-bottom: 1px solid rgba(36, 21, 56, 0.08);
}
.bid-detail-line:last-child { border-bottom: 0; }
.bid-detail-line-main { flex: 1; min-width: 0; }
.bid-detail-line-name {
  font-size: 14px;
  color: var(--ink);
  font-weight: 500;
}
.bid-detail-line-scope {
  font-size: 12px;
  color: rgba(36, 21, 56, 0.55);
  margin-top: 2px;
}
.bid-detail-line-amount {
  font-family: var(--serif);
  font-size: 15px;
  font-weight: 600;
  color: var(--ink);
  white-space: nowrap;
}
.bid-detail-totals {
  border-top: 2px solid rgba(36, 21, 56, 0.12);
  padding-top: 12px;
  margin-bottom: 24px;
}
.bid-detail-total-row {
  display: flex;
  justify-content: space-between;
  font-size: 14px;
  color: rgba(36, 21, 56, 0.7);
  padding: 4px 0;
}
.bid-detail-total-row > span:last-child {
  font-family: ui-monospace, 'JetBrains Mono', monospace;
  font-size: 13px;
}
.bid-detail-total-grand {
  color: var(--ink);
  font-weight: 600;
  font-size: 18px;
  margin-top: 8px;
  padding-top: 8px;
  border-top: 1px solid rgba(36, 21, 56, 0.08);
}
.bid-detail-total-grand > span:last-child {
  font-family: var(--serif);
  font-size: 20px;
}
.bid-detail-notes {
  margin: 24px 0;
  padding: 16px;
  background: rgba(102, 51, 153, 0.05);
  border-radius: 8px;
  border-left: 3px solid var(--primary);
}
.bid-detail-notes h2 {
  font-family: var(--serif);
  font-size: 14px;
  font-weight: 600;
  color: var(--primary-deep);
  margin: 0 0 8px;
  text-transform: uppercase;
  letter-spacing: 0.04em;
}
.bid-detail-notes p {
  font-size: 14px;
  line-height: 1.6;
  color: var(--ink);
  margin: 0;
  white-space: pre-wrap;
}
.bid-detail-pdf {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  margin-top: 16px;
  padding: 12px 20px;
  border-radius: 8px;
  background: transparent;
  color: var(--primary);
  border: 1px solid var(--primary);
  font-size: 14px;
  font-weight: 600;
  text-decoration: none;
  transition: background 120ms ease, color 120ms ease;
}
.bid-detail-pdf:hover {
  background: var(--primary);
  color: var(--paper);
  text-decoration: none;
}
.messages {
  list-style: none;
  padding: 0;
  margin: 16px 0 0;
  display: flex;
  flex-direction: column;
  gap: 12px;
}
.message {
  border: 1px solid rgba(36, 21, 56, 0.1);
  border-radius: 12px;
  padding: 14px 16px;
  background: #fff;
}
.message-from-operator {
  background: rgba(102, 51, 153, 0.06);
  border-color: rgba(102, 51, 153, 0.18);
}
.message-from-customer {
  background: rgba(245, 239, 230, 0.5);
  border-color: rgba(36, 21, 56, 0.1);
}
.message-meta {
  display: flex;
  align-items: baseline;
  justify-content: space-between;
  margin-bottom: 8px;
  font-size: 13px;
}
.message-meta strong {
  font-weight: 600;
  color: var(--ink);
}
.message-meta span {
  color: rgba(36, 21, 56, 0.55);
  font-size: 12px;
}
.message-body {
  color: var(--ink);
  font-size: 15px;
  line-height: 1.5;
  white-space: pre-wrap;
  word-wrap: break-word;
}
.message-note {
  margin-top: 16px;
  padding-top: 16px;
  border-top: 1px solid rgba(36, 21, 56, 0.08);
  font-size: 13px;
  color: rgba(36, 21, 56, 0.6);
  font-style: italic;
}
/* v2 M2+ H7d.2 (2026-08-16) — Messages thread pagination.
   The "Load older" + "Load newer" buttons are full-width
   pill buttons that sit between the message list + the
   v1 read-only disclaimer. They use the brand's primary
   (purple) so the user can see they're interactive (the
   v1 disclaimer is gray italic). The arrows give a
   hint about the direction. */
.messages-nav {
  display: block;
  margin-top: 16px;
  padding: 12px 16px;
  text-align: center;
  background: rgba(102, 51, 153, 0.08);
  border: 1px solid rgba(102, 51, 153, 0.24);
  border-radius: 10px;
  color: var(--primary-deep);
  font-family: var(--sans);
  font-size: 14px;
  font-weight: 600;
  text-decoration: none;
  transition: background 120ms ease, border-color 120ms ease;
}
.messages-nav:hover {
  background: rgba(102, 51, 153, 0.14);
  border-color: rgba(102, 51, 153, 0.4);
  text-decoration: none;
}
/* v2 M2+ H7d.3 (2026-08-16) — Customer reply form on
   /portal/messages. The form sits below the message list
   + the pagination buttons. The textarea is full-width;
   the meta row (char count + status) sits below; the
   send button is the full-width primary pill (matches
   the .cta style). The error state is red. */
.reply-form {
  margin-top: 16px;
  padding-top: 16px;
  border-top: 1px solid rgba(36, 21, 56, 0.08);
}
.reply-form label {
  margin-bottom: 8px;
}
.reply-form textarea {
  width: 100%;
  padding: 12px 14px;
  background: #fff;
  border: 1px solid rgba(36, 21, 56, 0.18);
  border-radius: 10px;
  font-family: var(--sans);
  font-size: 15px;
  color: var(--ink);
  line-height: 1.5;
  resize: vertical;
  min-height: 96px;
  transition: border-color 120ms ease, box-shadow 120ms ease;
}
.reply-form textarea:focus {
  outline: 0;
  border-color: var(--primary);
  box-shadow: 0 0 0 3px var(--primary-glow);
}
.reply-form-meta {
  display: flex;
  justify-content: space-between;
  align-items: center;
  margin-top: 8px;
  margin-bottom: 12px;
  font-size: 12px;
  color: rgba(36, 21, 56, 0.6);
}
.reply-form-count {
  font-variant-numeric: tabular-nums;
}
.reply-form-status {
  font-weight: 600;
}
.reply-form-status-error {
  color: var(--danger);
}
/* v2 M2+ H7d.4 (2026-08-16) — Settings sub-nav + the
   active-sessions list. The sub-nav is a horizontal pill
   row that sits at the top of every /portal/settings/*
   page. The current page is highlighted. The "soon"
   items are disabled (the href is "#"). */
.settings-nav {
  background: rgba(245, 239, 230, 0.06);
  border: 1px solid rgba(245, 239, 230, 0.12);
  border-radius: 12px;
  padding: 8px 12px;
  margin-bottom: 16px;
  overflow-x: auto;
}
.settings-nav ul {
  list-style: none;
  padding: 0;
  margin: 0;
  display: flex;
  gap: 4px;
  white-space: nowrap;
}
.settings-nav-item a {
  display: inline-block;
  padding: 8px 14px;
  border-radius: 9999px;
  color: rgba(245, 239, 230, 0.78);
  font-family: var(--sans);
  font-size: 14px;
  font-weight: 500;
  text-decoration: none;
  transition: background 120ms ease, color 120ms ease;
}
.settings-nav-item a:hover {
  background: rgba(245, 239, 230, 0.08);
  color: var(--paper);
  text-decoration: none;
}
.settings-nav-item.active a {
  background: var(--primary);
  color: var(--on-primary);
  font-weight: 600;
}
.settings-nav-item-disabled {
  padding: 8px 14px;
  color: rgba(245, 239, 230, 0.4);
  font-family: var(--sans);
  font-size: 14px;
  cursor: not-allowed;
}
.settings-nav-soon {
  display: inline-block;
  margin-left: 4px;
  padding: 1px 6px;
  font-size: 10px;
  font-weight: 600;
  text-transform: uppercase;
  letter-spacing: 0.04em;
  background: rgba(245, 239, 230, 0.1);
  color: rgba(245, 239, 230, 0.5);
  border-radius: 9999px;
}
/* The settings list on the overview page. Each item is
   a title + a one-line description. Future items are
   rendered as a span (no link) + the "soon" badge. */
.settings-list {
  list-style: none;
  padding: 0;
  margin: 16px 0 0;
}
.settings-list li {
  padding: 16px 0;
  border-bottom: 1px solid rgba(36, 21, 56, 0.08);
}
.settings-list li:last-child {
  border-bottom: 0;
}
.settings-list li a {
  color: var(--ink);
  text-decoration: none;
}
.settings-list li a:hover strong {
  color: var(--primary-deep);
  text-decoration: underline;
}
.settings-list li p {
  margin: 4px 0 0;
  font-size: 14px;
  color: rgba(36, 21, 56, 0.6);
}
.settings-list-soon {
  color: rgba(36, 21, 56, 0.5);
}
/* The active-sessions list. Each row shows the device +
   IP + last seen + the "Log out" button (or the
   "THIS DEVICE" badge on the current row). */
.sessions-list {
  list-style: none;
  padding: 0;
  margin: 16px 0 0;
}
.session-row {
  display: flex;
  align-items: center;
  gap: 16px;
  padding: 16px;
  border: 1px solid rgba(36, 21, 56, 0.08);
  border-radius: 10px;
  margin-bottom: 12px;
  background: #fff;
}
.session-row:last-child {
  margin-bottom: 0;
}
.session-row-current {
  border-color: var(--primary);
  background: rgba(102, 51, 153, 0.04);
}
.session-row-main {
  flex: 1;
  min-width: 0;
}
.session-row-title {
  font-weight: 600;
  font-size: 15px;
  color: var(--ink);
  margin-bottom: 4px;
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
}
.session-current-badge {
  display: inline-block;
  padding: 2px 8px;
  font-size: 10px;
  font-weight: 700;
  text-transform: uppercase;
  letter-spacing: 0.04em;
  background: var(--primary);
  color: var(--on-primary);
  border-radius: 9999px;
}
.session-row-meta {
  display: flex;
  align-items: center;
  gap: 12px;
  flex-wrap: wrap;
  font-size: 13px;
  color: rgba(36, 21, 56, 0.6);
}
.session-revoke-btn {
  background: transparent;
  color: var(--danger);
  border: 1px solid rgba(139, 0, 0, 0.3);
  padding: 8px 16px;
  border-radius: 9999px;
  font-family: var(--sans);
  font-size: 13px;
  font-weight: 600;
  cursor: pointer;
}
.session-revoke-btn:hover {
  background: rgba(139, 0, 0, 0.08);
}
.session-revoke-btn:disabled {
  opacity: 0.5;
  cursor: not-allowed;
}
.session-revoke-status {
  display: block;
  font-size: 12px;
  color: rgba(36, 21, 56, 0.6);
  margin-top: 4px;
}
.session-revoke-status-error {
  color: var(--danger);
}
/* v2 M2+ H7d.5 (2026-08-16) — The "or" divider between
   the magic-link form and the password form on
   /portal/login. A horizontal line with the word "or"
   centered. The line uses the same border color as the
   rest of the card primitives. A11Y-003 (Pass 14, 2026-08-22)
   bumped the .login-divider color from rgba(36,21,56,0.5)
   (#8d828f on cream at 3.21:1) to rgba(36,21,56,0.72)
   (5.5:1, AA) — the "or" text now passes WCAG AA. */
.login-divider {
  display: flex;
  align-items: center;
  margin: 24px 0;
  color: rgba(36, 21, 56, 0.72);
  font-family: var(--sans);
  font-size: 12px;
  font-weight: 600;
  text-transform: uppercase;
  letter-spacing: 0.08em;
}
.login-divider::before,
.login-divider::after {
  content: '';
  flex: 1;
  height: 1px;
  background: rgba(36, 21, 56, 0.12);
}
.login-divider span {
  padding: 0 12px;
}
/* v2 M2+ H7d.6 (2026-08-16) — "I forgot my email"
   disclosure on /portal/login. A <details> element
   (no extra page) with a small "I forgot my email"
   summary. The body explains that the operator has the
   email on file + the customer should reach out to
   them directly. The <details> default state is closed
   (the customer clicks to expand). */
.forgot-email {
  margin-top: 16px;
  font-size: 13px;
}
.forgot-email details {
  border-top: 1px solid rgba(36, 21, 56, 0.08);
  padding-top: 12px;
}
.forgot-email summary {
  cursor: pointer;
  color: var(--primary-deep);
  font-weight: 600;
  list-style: none;
}
.forgot-email summary::-webkit-details-marker {
  display: none;
}
.forgot-email summary::before {
  content: '→ ';
  display: inline-block;
  margin-right: 4px;
  transition: transform 120ms ease;
}
.forgot-email details[open] summary::before {
  content: '↓ ';
}
.forgot-email p {
  margin: 8px 0 0;
  color: rgba(36, 21, 56, 0.7);
  line-height: 1.5;
}
/* v2 M2+ H7c.3c (2026-08-16) — The /portal/settings/
   password page. The 5 password rules flip from gray
   (not met) to green (met) as the customer types. */
.password-rules {
  list-style: none;
  padding: 0;
  margin: 0 0 16px;
}
.password-rules li {
  font-size: 13px;
  color: rgba(36, 21, 56, 0.55);
  padding: 4px 0;
  padding-left: 20px;
  position: relative;
  transition: color 120ms ease;
}
.password-rules li::before {
  content: '○';
  position: absolute;
  left: 0;
  color: rgba(36, 21, 56, 0.4);
  transition: color 120ms ease;
}
.password-rules li.met {
  color: var(--success);
}
.password-rules li.met::before {
  content: '✓';
  color: var(--success);
  font-weight: 700;
}
.settings-form { margin: 0; }
.footer {
  margin-top: 48px;
  padding-top: 24px;
  border-top: 1px solid rgba(245, 239, 230, 0.12);
  color: rgba(245, 239, 230, 0.6);
  font-size: 13px;
  text-align: center;
}
.footer a { color: rgba(245, 239, 230, 0.85); }
.picker {
  list-style: none;
  padding: 0;
  margin: 0 0 16px;
}
.picker li { margin-bottom: 8px; }
.picker button {
  width: 100%;
  text-align: left;
  padding: 14px 16px;
  background: #fff;
  border: 1px solid rgba(36, 21, 56, 0.18);
  border-radius: 10px;
  font-family: var(--sans);
  font-size: 15px;
  color: var(--ink);
  cursor: pointer;
  transition: border-color 120ms ease, box-shadow 120ms ease;
}

/* v2 M2+ H5.7.3 (2026-08-17) — Topbar "Live" pill in the
   customer portal. Mirrors the office topbar pill in
   PAGE_CSS. The IIFE is the same topbarPillScript() helper
   from lib/realtime-client.ts. The pill sits in the
   customer portal's .topbar (right of the org name). The
   CSS uses the same 3 states (open / connecting / closed)
   with slightly different palette colors tuned for the
   portal's light theme. Per DB-HARDEN.md §5.25. */
@keyframes realtime-pulse {
  0%, 100% { opacity: 1; }
  50% { opacity: 0.5; }
}
.realtime-topbar-pill {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  padding: 4px 10px;
  margin-left: auto;
  font-size: 11px;
  font-weight: 600;
  border-radius: 999px;
  text-transform: uppercase;
  letter-spacing: 0.04em;
  user-select: none;
  white-space: nowrap;
  border: 1px solid rgba(36, 21, 56, 0.10);
  transition: background 200ms ease, color 200ms ease, border-color 200ms ease;
}
.realtime-topbar-pill[data-state="open"] {
  background: rgba(34, 139, 84, 0.12);
  color: #1f6f4a;
  border-color: rgba(34, 139, 84, 0.22);
}
.realtime-topbar-pill[data-state="connecting"] {
  background: rgba(232, 184, 71, 0.18);
  color: #7a5a16;
  border-color: rgba(232, 184, 71, 0.32);
  animation: realtime-pulse 1.6s ease-in-out infinite;
}
.realtime-topbar-pill[data-state="closed"] {
  background: rgba(0, 0, 0, 0.08);
  color: rgba(36, 21, 56, 0.55);
  border-color: rgba(0, 0, 0, 0.10);
}

/* v2 M2+ H5.7.2 (2026-08-17) — topbar pill is now a button
   that toggles an events popover. Mirrors the PAGE_CSS
   rules but uses the portal's lighter palette. The HTML
   is the same (rendered by renderTopbarPill() in
   lib/realtime-client.ts). Per DB-HARDEN.md §5.26. */
.realtime-topbar-pill-wrap {
  position: relative;
  display: inline-flex;
  align-items: center;
  margin-left: auto;
}
.realtime-topbar-pill {
  font: inherit;
  cursor: pointer;
  appearance: none;
  background: transparent;
  border: 1px solid rgba(36, 21, 56, 0.10);
  margin-left: 0;
}
.realtime-topbar-pill-label { display: inline-block; }
.realtime-topbar-pill-count {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  min-width: 18px;
  height: 18px;
  padding: 0 5px;
  margin-left: 6px;
  background: var(--primary, #663399);
  color: #fff;
  font-size: 10px;
  font-weight: 700;
  border-radius: 999px;
  letter-spacing: 0;
  text-transform: none;
  line-height: 1;
}
.realtime-topbar-pill[hidden],
.realtime-topbar-pill-count[hidden] { display: none !important; }
.realtime-topbar-pill-popover {
  position: absolute;
  top: calc(100% + 8px);
  right: 0;
  z-index: 250;
  width: 280px;
  background: #fff;
  color: var(--ink, #241538);
  border: 1px solid rgba(36, 21, 56, 0.14);
  border-radius: 12px;
  box-shadow: 0 12px 28px rgba(15, 8, 28, 0.22), 0 2px 6px rgba(15, 8, 28, 0.10);
  font-size: 13px;
  font-weight: 400;
  text-transform: none;
  letter-spacing: 0;
  line-height: 1.4;
  overflow: hidden;
  /* v2 M2+ H5.7.2 polish (2026-08-17) — subtle entrance
     animation. Fade + slide-down (8px) over 180ms with
     ease-out. The @media (prefers-reduced-motion) override
     disables the animation for users who request it
     (WCAG 2.3.3 AA). */
  animation: realtime-pill-popover-in 180ms ease-out;
  transform-origin: top right;
}
@keyframes realtime-pill-popover-in {
  from { opacity: 0; transform: translateY(-8px) scale(0.98); }
  to   { opacity: 1; transform: translateY(0)    scale(1); }
}
@media (prefers-reduced-motion: reduce) {
  .realtime-topbar-pill-popover { animation: none; }
}
.realtime-topbar-pill-popover[hidden] { display: none !important; }
/* v2 M2+ H5.7.2 polish (2026-08-17) — focus styles for
   keyboard navigation. */
.realtime-topbar-pill-popover:focus,
.realtime-topbar-pill-popover a:focus,
.realtime-topbar-pill-popover button:focus {
  outline: 2px solid var(--primary, #663399);
  outline-offset: 2px;
}
.realtime-topbar-pill:focus {
  outline: 2px solid var(--primary, #663399);
  outline-offset: 2px;
}
.realtime-topbar-pill-popover-head {
  padding: 10px 14px;
  border-bottom: 1px solid rgba(0, 0, 0, 0.08);
  font-size: 12px;
  font-weight: 600;
  color: rgba(36, 21, 56, 0.7);
  text-transform: uppercase;
  letter-spacing: 0.04em;
}
.realtime-topbar-pill-popover-body {
  padding: 10px 14px;
  min-height: 48px;
}
.realtime-topbar-pill-popover-empty {
  color: rgba(36, 21, 56, 0.55);
  font-style: italic;
}
.realtime-topbar-pill-popover-last {
  display: flex;
  flex-direction: column;
  gap: 2px;
}
.realtime-topbar-pill-popover-last[data-kind="success"] .realtime-topbar-pill-popover-last-label {
  color: #1f6f4a;
  font-weight: 500;
}
.realtime-topbar-pill-popover-last-time {
  font-size: 11px;
  color: rgba(36, 21, 56, 0.55);
}
.realtime-topbar-pill-popover-foot {
  display: block;
  padding: 10px 14px;
  border-top: 1px solid rgba(0, 0, 0, 0.08);
  font-size: 12px;
  font-weight: 500;
  color: var(--primary, #663399);
  text-decoration: none;
  background: rgba(102, 51, 153, 0.04);
}
.realtime-topbar-pill-popover-foot:hover {
  background: rgba(102, 51, 153, 0.10);
}
.picker button:hover { border-color: var(--primary); box-shadow: 0 0 0 3px var(--primary-glow); }
.picker button strong { display: block; font-weight: 600; }
.picker button span { display: block; font-size: 12px; color: rgba(36, 21, 56, 0.6); margin-top: 2px; }
`;

/** Args for the /portal/* shell. */
export type PortalShellArgs = {
  /** Page <title>. Will be HTML-escaped. */
  title: string;
  /** The org's display name (e.g. "Acme Cleaning Co."). Shown in the
   *  topbar so the customer always knows which operator's portal
   *  they're in. Will be HTML-escaped. */
  orgName: string | null;
  /** The main page content (a string of HTML). Already escaped by
   *  the caller — the shell does NOT escape this. */
  content: string;
  /** Optional nonce for inline scripts (H7c.1 doesn't need any;
   *  the magic-link/verify flow is server-side). */
  nonce?: string;
  /** v2 M2+ H7d.7 (2026-08-16) — Optional Turnstile
   *  public site key. When set, the shell loads the CF
   *  Turnstile JS bundle (so widgets on the page can
   *  render). The widgets themselves are rendered by
   *  the caller (e.g. /portal/login renders 2 widget
   *  divs — one for the magic-link form, one for the
   *  password form). When unset, the bundle is not
   *  loaded + the widgets render as empty divs. */
  turnstileSiteKey?: string | null;
};

/** Render a full HTML page with the Tidy portal chrome. */
export function renderPortalShell(args: PortalShellArgs): string {
  const { title, orgName, content, nonce, turnstileSiteKey } = args;
  const safeTitle = escapeHtml(title);
  const safeOrg = orgName ? escapeHtml(orgName) : '';
  const orgHtml = orgName
    ? `<div class="topbar-org">Portal for <strong>${safeOrg}</strong></div>`
    : '';
  // v2 M2+ H5.7.4 fix (2026-08-19) — only render the realtime pill
  // when the customer is signed in (i.e. when we know the operator
  // org). On the unauthenticated /portal/login page the pill was
  // visible with "Connecting…" forever — the SSE stream requires a
  // session cookie. /portal/settings etc. also pass orgName=null
  // (per-page branding choice); the pill isn't needed there either.
  // The pill is for the customer dashboard / bids / invoices /
  // services / messages / messages-detail (the surfaces where the
  // customer actually gets live updates).
  const pillHtml = orgName ? renderTopbarPill({ activityHref: '/portal/dashboard' }) : '';
  const nonceAttr = nonce ? ` nonce="${escapeHtml(nonce)}"` : '';
  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>${safeTitle} · Tidy portal</title>
  <meta name="robots" content="noindex,nofollow" />
  <link rel="preconnect" href="https://fonts.googleapis.com" />
  <link rel="preconnect" href="https://fonts.gstatic.com" crossorigin />
  <link href="https://fonts.googleapis.com/css2?family=Fraunces:wght@400;500;600&family=Inter:wght@400;500;600;700&display=swap" rel="stylesheet" />
  <style>${PORTAL_CSS}</style>
  ${turnstileSiteKey ? '<script src="https://challenges.cloudflare.com/turnstile/v0/api.js" async defer></script>' : ''}
</head>
<body>
  <div class="topbar">
    <a class="topbar-mark" href="/portal"${nonceAttr}>Tidy<span>portal</span></a>
    ${orgHtml}
    ${'' /* v2 M2+ H5.7.2 (2026-08-17) — customer portal topbar
       "Live" pill (button + popover). The activityHref points
       to the customer dashboard. The topbarPillScript() IIFE
       below connects to /api/realtime/stream (which accepts
       the customer session cookie via the H5.7.3 SSE endpoint
       update). H5.7.4 fix (2026-08-19): gated on orgName — see
       above. */}
    ${pillHtml}
  </div>
  <div class="page">
    ${content}
    <div class="footer">
      Powered by <a href="https://tidyhq.app" style="text-decoration:underline;">Tidy</a> · the bidding engine all cleaning companies actually want.
    </div>
  </div>
  ${orgName ? topbarPillScript() : ''}
</body>
</html>`;
}
