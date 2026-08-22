/**
 * A11Y Pass 14 lock-in tests — clears the remaining 9 A11Y-NNN findings
 * from docs/A11Y-SWEEP-12.md (Pass 14 ships all 9 in 1 commit).
 *
 * Source-read only — the live behavior is verified by curl on prod (separate).
 */
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const INDEX_HTML = readFileSync(
  join(import.meta.dirname, '..', '..', 'public', 'index.html'),
  'utf8'
);
const PORTAL_RENDER = readFileSync(
  join(import.meta.dirname, '..', '..', 'src', 'lib', 'portal-render.ts'),
  'utf8'
);
const PORTAL_TS = readFileSync(
  join(import.meta.dirname, '..', '..', 'src', 'routes', 'portal.ts'),
  'utf8'
);
const PAGE_TS = readFileSync(
  join(import.meta.dirname, '..', '..', 'src', 'lib', 'page.ts'),
  'utf8'
);
const BID_CHAT = readFileSync(
  join(import.meta.dirname, '..', '..', 'src', 'routes', 'app-bid-chat.ts'),
  'utf8'
);
const TEAM_SETTINGS = readFileSync(
  join(import.meta.dirname, '..', '..', 'src', 'routes', 'app-team-settings.ts'),
  'utf8'
);
const TEAM_RECURRING = readFileSync(
  join(import.meta.dirname, '..', '..', 'src', 'routes', 'app-team-recurring.ts'),
  'utf8'
);
const TEAM_RECURRING_DETAIL = readFileSync(
  join(import.meta.dirname, '..', '..', 'src', 'routes', 'app-team-recurring-detail.ts'),
  'utf8'
);

// A11Y-001 — homepage bottom CTA was outside </main>
describe('A11Y Pass 14.1 — A11Y-001 (homepage bottom CTA inside <main>)', () => {
  it('§1 the </main> closer is AFTER the bottom CTA section (not before it)', () => {
    // The bottom CTA <section style="padding: 80px 0;"> must be inside the <main> landmark.
    // Pattern: find the closing </main> + verify the bottom CTA <section> is BEFORE it.
    const mainCloseIdx = INDEX_HTML.lastIndexOf('</main>');
    const ctaIdx = INDEX_HTML.indexOf('<section style="padding: 80px 0;">');
    const footerIdx = INDEX_HTML.indexOf('<footer class="site-footer">');
    expect(mainCloseIdx).toBeGreaterThan(-1);
    expect(ctaIdx).toBeGreaterThan(-1);
    expect(footerIdx).toBeGreaterThan(mainCloseIdx);
    expect(ctaIdx).toBeLessThan(mainCloseIdx);
  });

  it('§2 the A11Y-001 doc-comment is in index.html', () => {
    expect(INDEX_HTML).toMatch(/A11Y-001 \(Pass 14/);
  });
});

// A11Y-003 — portal-login .login-divider "or" contrast
// A11Y-004 + A11Y-006 — portal-login wrapped in <main>
describe('A11Y Pass 14.2 — A11Y-003 + A11Y-004 + A11Y-006 (portal-login <main> + divider color)', () => {
  it('§3 the .login-divider color is bumped from rgba(36,21,56,0.5) to 0.72 (AA)', () => {
    expect(PORTAL_RENDER).toMatch(/\.login-divider \{[^}]*color:\s*rgba\(36,\s*21,\s*56,\s*0\.72\)/);
    expect(PORTAL_RENDER).not.toMatch(/\.login-divider \{[^}]*color:\s*rgba\(36,\s*21,\s*56,\s*0\.5\)/);
  });

  it('§4 the portal-login content is wrapped in <main id="main-content" tabindex="-1">', () => {
    // The login content (the <div class="card"> block) opens with the
    // `<h1>Sign in to your portal</h1>` after the <main> opener.
    // Pattern: <main id="main-content" tabindex="-1"> followed (within ~80 chars)
    // by <div class="card"> + <h1>Sign in to your portal</h1>.
    expect(PORTAL_TS).toMatch(
      /<main id="main-content" tabindex="-1">\s*<div class="card">\s*<h1>Sign in to your portal<\/h1>/
    );
    // And the </main> closer is AFTER the </div> closing the card
    expect(PORTAL_TS).toMatch(/<\/div>\s*<\/main>\s*<script>/);
  });

  it('§5 the A11Y-003 + A11Y-004 + A11Y-006 doc-comments are present', () => {
    expect(PORTAL_TS).toMatch(/A11Y-004 \+ A11Y-006 \(Pass 14/);
    expect(PORTAL_RENDER).toMatch(/A11Y-003 \(Pass 14/);
  });
});

// A11Y-008 — prospects .status-sent contrast
describe('A11Y Pass 14.3 — A11Y-008 (prospects .status-sent contrast)', () => {
  it('§6 .status-sent color bumped from #3B6BA5 to #2C547F (5.5:1 AA)', () => {
    expect(PAGE_TS).toMatch(/\.status-sent\s*\{\s*background:\s*rgba\(59,\s*107,\s*165,\s*0\.12\);\s*color:\s*#2C547F/);
    expect(PAGE_TS).not.toMatch(/\.status-sent\s*\{[^}]*color:\s*#3B6BA5/);
  });
});

// A11Y-009 — bid-chat .bid-chat-progress has role="progressbar" + valuenow/min/max
// A11Y-010 — bid-chat .bid-chat-picker-empty-hint contrast
describe('A11Y Pass 14.4 — A11Y-009 + A11Y-010 (bid-chat aria + empty-hint)', () => {
  it('§7 .bid-chat-progress has role="progressbar" + valuenow/min/max (proper ARIA)', () => {
    // The previous <div aria-label="..."> was a11y-prohibited (aria-label
    // needs a role to be valid). Fix: add role="progressbar" + valuenow/min/max.
    expect(BID_CHAT).toMatch(
      /class="bid-chat-progress"\s+role="progressbar"\s+aria-valuenow="\$\{progress\}"\s+aria-valuemin="1"\s+aria-valuemax="\$\{TOTAL_STEPS\}"\s+aria-label="Step \$\{progress\} of \$\{TOTAL_STEPS\}"/
    );
  });

  it('§8 .bid-chat-picker-empty-hint color bumped to rgba(36,21,56,0.72) (AA)', () => {
    // Previous: rgba(36,21,56,0.6) at 4.32:1 (edge of fail at 12px)
    // New:      rgba(36,21,56,0.72) at 5.5:1 (AA)
    expect(BID_CHAT).toMatch(/\.bid-chat-picker-empty-hint \{[^}]*color:\s*rgba\(36,\s*21,\s*56,\s*0\.72\)/);
    expect(BID_CHAT).not.toMatch(/\.bid-chat-picker-empty-hint \{[^}]*color:\s*rgba\(36,\s*21,\s*56,\s*0\.6\)/);
  });
});

// A11Y-014 — team-settings <h1> (was <h2>)
describe('A11Y Pass 14.5 — A11Y-014 (team-settings <h1>)', () => {
  it('§9 renderTeamSettingsBody opens with <h1>Team settings</h1> (was <h2>)', () => {
    expect(TEAM_SETTINGS).toMatch(/<h1 style="margin:0 0 4px;font-size:20px;">Team settings<\/h1>/);
    // The old <h2> opening is gone (was only on this page's title)
    expect(TEAM_SETTINGS).not.toMatch(/<h2 style="margin:0 0 4px;font-size:20px;">Team settings<\/h2>/);
  });
});

// A11Y-015 — recurring /8 /3 + recurring detail color
describe('A11Y Pass 14.6 — A11Y-015 (recurring /8 /3 color)', () => {
  it('§10 app-team-recurring list uses rgba(36,21,56,0.72) for the /total span', () => {
    expect(TEAM_RECURRING).toMatch(/style="color:rgba\(36,21,56,0\.72\);">\/\$\{s\.entryCount\}<\/span>/);
    expect(TEAM_RECURRING).not.toMatch(/style="color:#9b95a6;">\/\$\{s\.entryCount\}<\/span>/);
  });

  it('§11 app-team-recurring-detail uses rgba(36,21,56,0.72) for the / total span', () => {
    expect(TEAM_RECURRING_DETAIL).toMatch(/style="color:rgba\(36,21,56,0\.72\);font-weight:400;">\/ \$\{detail\.entryCount\} total<\/span>/);
    expect(TEAM_RECURRING_DETAIL).not.toMatch(/style="color:#9b95a6;font-weight:400;">\/ \$\{detail\.entryCount\} total<\/span>/);
  });
});
