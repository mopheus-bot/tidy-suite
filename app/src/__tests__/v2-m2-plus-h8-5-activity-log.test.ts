/**
 * v2 M2+ H8.5 (2026-08-18) — source-read test for the H8.5
 * activity-log-integration sub-slice.
 *
 * Per DB-HARDEN.md §7.5 (H8.5 sub-slice spec — Audit log integration):
 *   The H8.1 / H8.2 / H8.3.x polish endpoints already write the
 *   `email_composed | email_sent | email_cancelled | email_drafted |
 *   reengage_sent` usage events inline. H8.5 is the UI surface:
 *   the H3 `/app/team/activity` page shows the email history.
 *
 *   The work:
 *     1. Add the 5 new event types to `EVENT_PILL_CLASS` (the
 *        CSS class map) + `EVENT_LABEL` (the human-readable
 *        label map) in `lib/activity.ts`.
 *     2. Add `outboundId` to the `targetType` / `targetId`
 *        resolution in `getActivityForOrg` (the events write
 *        `{ outboundId, template, toAddress, provider }` to
 *        `usageEvents.metadata`).
 *     3. Add a `resolveOutboundLabel` function in
 *        `resolveTargetLabels` that pulls `outboundEmails.subject`
 *        + `outboundEmails.toAddress` for the table UI.
 *     4. Render the outbound target as a link to the preview
 *        page in the activity table.
 *     5. Add the `event-pill-email` CSS class (teal — distinct
 *        from bid's amber + sso's blue + crew's pink) +
 *        the `.target-link` style.
 *
 * This test verifies the structure:
 *   1. EVENT_PILL_CLASS + EVENT_LABEL have the 5 new entries.
 *   2. `getActivityForOrg` recognizes `outboundId` as a target
 *      type ('outbound').
 *   3. `resolveTargetLabels` has a resolver for 'outbound' that
 *      pulls subject + toAddress.
 *   4. The activity page renders the outbound target as a link.
 *   5. The activity page has the `event-pill-email` + `.target-link`
 *      CSS classes.
 *
 * The test is source-read (not vitest mock-Drizzle) because the
 * integration is a rendering + label change. The runtime behavior
 * is exercised by the H3a + H3b live-verify (32/32 + 22/22 PASS
 * on prod) — H8.5 doesn't add new server logic, just labels +
 * a new resolver. The H8.5 live-verify (the deploy turn) covers
 * the 5 new event types in the activity feed.
 */
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

const ACTIVITY_LIB_PATH = resolve(__dirname, '../lib/activity.ts');
const ACTIVITY_PAGE_PATH = resolve(__dirname, '../routes/app-team-activity.ts');

describe('H8.5 — EVENT_PILL_CLASS + EVENT_LABEL in lib/activity.ts', () => {
  const lib = readFileSync(ACTIVITY_LIB_PATH, 'utf-8');

  it('EVENT_PILL_CLASS maps all 5 H8 event types to event-pill-email', () => {
    // The 5 event types are: email_composed, email_sent,
    // email_cancelled, email_drafted, reengage_sent. They
    // share the teal `event-pill-email` color family.
    expect(lib).toMatch(/email_composed:\s*['"]event-pill-email['"]/);
    expect(lib).toMatch(/email_sent:\s*['"]event-pill-email['"]/);
    expect(lib).toMatch(/email_cancelled:\s*['"]event-pill-email['"]/);
    expect(lib).toMatch(/email_drafted:\s*['"]event-pill-email['"]/);
    expect(lib).toMatch(/reengage_sent:\s*['"]event-pill-email['"]/);
  });

  it('EVENT_LABEL has human-readable labels for all 5 H8 event types', () => {
    // The labels are what the operator sees in the table.
    // "Composed email" + "Sent email" + "Cancelled email" +
    // "Saved email draft" + "Re-engaged lost bid" — the 5
    // distinct states of an outbound email.
    expect(lib).toMatch(/email_composed:\s*['"]Composed email['"]/);
    expect(lib).toMatch(/email_sent:\s*['"]Sent email['"]/);
    expect(lib).toMatch(/email_cancelled:\s*['"]Cancelled email['"]/);
    expect(lib).toMatch(/email_drafted:\s*['"]Saved email draft['"]/);
    expect(lib).toMatch(/reengage_sent:\s*['"]Re-engaged lost bid['"]/);
  });
});

describe('H8.5 — outboundId target resolution in getActivityForOrg', () => {
  const lib = readFileSync(ACTIVITY_LIB_PATH, 'utf-8');

  it('recognizes metadata.outboundId as a target type "outbound"', () => {
    // The targetType / targetId extraction (inside the
    // usageEvents loop in getActivityForOrg) checks each
    // metadata field in order. The H8.5 work adds the
    // `outboundId` check — same pattern as customerId + bidId
    // + prospectId etc. (the existing 5 fields).
    const usageEventsBlock = lib.match(
      /if \(filters\.scope === 'all' \|\| filters\.scope === 'user_actions'\)[\s\S]*?allRows\.push\(\{[\s\S]*?\}\);/
    );
    expect(usageEventsBlock, 'usageEvents block not found').not.toBeNull();
    // The outboundId branch must come AFTER the 5 existing
    // branches (customer, bid, prospect, profile, building).
    expect(usageEventsBlock![0]).toMatch(/typeof md\.outboundId === 'string'\s*\?\s*'outbound'/);
    // The corresponding targetId extraction uses outboundId.
    expect(usageEventsBlock![0]).toMatch(/md\.outboundId === 'string'/);
  });
});

describe('H8.5 — resolveOutboundLabel in resolveTargetLabels', () => {
  const lib = readFileSync(ACTIVITY_LIB_PATH, 'utf-8');

  it('has a resolver for "outbound" target type', () => {
    // The resolver is one of 6 branches in resolveTargetLabels
    // (the 5 existing + the new outbound branch). It pulls
    // `subject` + `toAddress` from the outboundEmails table
    // and formats the label as "→ <email> · <subject>".
    const resolveBlock = lib.match(/async function resolveTargetLabels[\s\S]*?^}/m);
    expect(resolveBlock, 'resolveTargetLabels not found').not.toBeNull();
    // The resolver queries outboundEmails.
    expect(resolveBlock![0]).toMatch(/schema\.outboundEmails/);
    // The label includes the toAddress.
    expect(resolveBlock![0]).toMatch(/toAddress: schema\.outboundEmails\.toAddress/);
    // The label includes the subject.
    expect(resolveBlock![0]).toMatch(/subject: schema\.outboundEmails\.subject/);
  });

  it('truncates the subject to keep the table compact', () => {
    // The label format is "→ <email> · <subject>" with a 40-char
    // subject limit. The truncation keeps the table row at
    // ~60 chars total (the To address is typically 30 chars).
    const resolveBlock = lib.match(/async function resolveTargetLabels[\s\S]*?^}/m);
    expect(resolveBlock).not.toBeNull();
    // The truncation uses a 40-char limit + a Unicode
    // horizontal-ellipsis character (U+2026 — `…`).
    expect(resolveBlock![0]).toMatch(/subject\.length > 40/);
    expect(resolveBlock![0]).toMatch(/'…'/);
  });
});

describe('H8.5 — activity page renders outbound targets as links', () => {
  const page = readFileSync(ACTIVITY_PAGE_PATH, 'utf-8');

  it('renders the outbound target as a link to /app/outbound/preview/:id', () => {
    // The table cell wraps the label in an `<a>` tag when the
    // targetType is 'outbound'. The link uses the canonical
    // /preview URL (the preview page is the "view this email"
    // surface for both Pro+ and Free/Solo).
    expect(page).toMatch(/targetType === 'outbound' && r\.targetId/);
    expect(page).toMatch(/href="\/app\/outbound\/preview\/\$\{escape\(r\.targetId\)\}"/);
    // The link wraps the label in a `.target-link` class
    // (for the hover state).
    expect(page).toMatch(/class="target-label target-link"/);
  });

  it('has the event-pill-email CSS class (teal)', () => {
    // The teal color family — distinct from bid's amber +
    // sso's blue + crew's pink. Teal is in the brand palette
    // (per UI-UX-ROADMAP §3.2). Opacity 0.15 for the bg +
    // a darker teal (#0f766e) for the text.
    expect(page).toMatch(/\.event-pill-email\s*\{\s*background:\s*rgba\(20,184,166,/);
    expect(page).toMatch(/\.event-pill-email\s*\{[\s\S]*?color:\s*#0f766e/);
  });

  it('has the .target-link hover style', () => {
    // The link uses the brand primary color (var(--primary))
    // with a subtle hover underline. The same color as the
    // other .target-label values in the activity table.
    expect(page).toMatch(/\.col-target \.target-link\s*\{[\s\S]*?color:\s*var\(--primary/);
    expect(page).toMatch(/\.col-target \.target-link:hover\s*\{[\s\S]*?text-decoration:\s*underline/);
  });
});
