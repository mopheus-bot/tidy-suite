/**
 * Tests for the dashboard edit-mode action bar
 * (`renderEditBar` in `app/routes/app.ts`).
 *
 * PR 4 polish — the edit bar shows different controls based on
 * the user's role + the page's edit-mode state. These tests lock
 * the bar's HTML shape so a future refactor doesn't accidentally
 * drop a button, a role gate, or the inline error slot.
 */
import { describe, it, expect } from 'vitest';
import { renderEditBar } from '../app';

describe('renderEditBar (PR 4b + PR 4 polish)', () => {
  it('returns empty string for non-editors (member role)', () => {
    // canEdit=false means the bar shouldn't render at all —
    // the spec is "owner + admin can edit, member is read-only".
    expect(renderEditBar(false, false)).toBe('');
    expect(renderEditBar(false, true)).toBe('');
  });

  it('renders empty string in view mode (the pencil icon-circle on the Account card is the trigger)', () => {
    // Dashboard refresh 2026-08-12: the "Edit dashboard" link
    // moved to the pencil icon-circle on the Account card
    // (the Account card sits at the top of /app, right side
    // of the org name). The edit bar in view mode now renders
    // nothing so the widget grid starts immediately below the
    // widgets' eyebrow text.
    const html = renderEditBar(true, false);
    expect(html).toBe('');
    expect(html).not.toContain('class="dash-edit-bar"');
    expect(html).not.toContain('Edit dashboard');
    expect(html).not.toContain('href="/app?edit=1"');
  });

  it('view mode does NOT include Save / Cancel / error slot', () => {
    const html = renderEditBar(true, false);
    expect(html).not.toContain('dash-save-btn');
    expect(html).not.toContain('dash-cancel-btn');
    expect(html).not.toContain('dash-edit-error-slot');
  });

  it('renders Save / Cancel / hint / error slot in edit mode', () => {
    const html = renderEditBar(true, true);
    expect(html).toContain('dash-save-btn');
    expect(html).toContain('dash-cancel-btn');
    expect(html).toContain('dash-edit-hint');
    expect(html).toContain('dash-edit-error-slot');
  });

  it('Save button is primary, Cancel is a ghost pill (PR 4 polish — visual hierarchy)', () => {
    // The polish pass locked: Save is dash-btn-primary (filled
    // purple pill), Cancel is dash-btn-ghost (outlined neutral
    // pill). The previous design also had a "Done" link that
    // did the same thing as Cancel — dropped in the polish pass
    // because it was confusing. Both buttons are now rounded
    // pills (border-radius: 9999px) to match the rest of the
    // brand button system.
    const html = renderEditBar(true, true);
    expect(html).toMatch(/<button[^>]*class="dash-btn dash-btn-sm dash-btn-primary"[^>]*id="dash-save-btn"/);
    expect(html).toMatch(/<button[^>]*class="dash-btn dash-btn-sm dash-btn-ghost"[^>]*id="dash-cancel-btn"/);
  });

  it('edit mode does NOT include the old "Done" link (PR 4 polish — removed)', () => {
    // The original PR 4b had a "Done" link alongside Save +
    // Cancel. Both "Done" and "Cancel" navigated to /app and
    // discarded changes — same behavior, two buttons. Polish
    // pass dropped Done to remove the confusion. Save commits,
    // Cancel discards. Two clear verbs.
    const html = renderEditBar(true, true);
    expect(html).not.toMatch(/>Done</);
  });

  it('error slot is a live region (role=status, aria-live=polite) for SR users', () => {
    // When the PUT /layout fails, the JS sets the error slot's
    // innerHTML to the .dash-edit-error span. Screen readers
    // need to hear the failure when it happens, so the slot
    // is a polite live region.
    const html = renderEditBar(true, true);
    expect(html).toMatch(/id="dash-edit-error-slot"[^>]*role="status"[^>]*aria-live="polite"/);
  });

  it('hint copy covers both removal and restore affordances (PR 4 polish)', () => {
    // The polish pass updated the hint to mention both the × on
    // visible widgets AND the click-to-restore on hidden
    // placeholders. Without this, the operator can remove a
    // widget but doesn't know they can click the placeholder
    // to bring it back.
    const html = renderEditBar(true, true);
    expect(html).toContain('Click a widget');
    expect(html).toContain('to remove it');
    expect(html).toContain('Click a removed widget to bring it back');
  });
});
