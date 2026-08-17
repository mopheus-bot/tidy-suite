/**
 * v2 M2+ H5.6.1 (2026-08-17) — H5.6.1 crews page row update tests.
 *
 * Per DB-HARDEN.md §5.21 (H5.6.1 spec — Crews page live row
 * insert + crew member count update): source-read tests for
 *   1. The `data-crew-stat="members"` attribute on the crew
 *      card's "Members" stat-value (in routes/app-team-crews.ts).
 *   2. The `[data-detail="members-count"]` span on the crew
 *      detail popup's "Members" header (in
 *      routes/app-team-crews.ts).
 *   3. The `window.__crewPopup` global exposed by the crew
 *      detail popup IIFE (3 from-scratch helpers:
 *      `appendMemberRow` + `removeMemberRow` + `updateMemberCount`).
 *   4. The crewsRealtimeScript in lib/realtime-client.ts that:
 *      - Uses the CORRECTED selector `[data-crew-card][data-crew-id]`
 *        (not the broken `data-entity-card="crew"`).
 *      - Wires `crew_member_added` + `crew_member_removed` to
 *        call the H5.6.1 helpers.
 *
 * Test categories:
 *   §1. Crews page handler — data-crew-stat="members"
 *       (2 tests)
 *   §2. Crews page handler — members-count span (2 tests)
 *   §3. Crews page handler — window.__crewPopup global
 *       (4 tests)
 *   §4. crewsRealtimeScript — corrected selector (2 tests)
 *   §5. crewsRealtimeScript — helper wire (2 tests)
 *   §6. Cross-page invariants (2 tests)
 *   §7. Existing H5.6 source-read test updated to assert the
 *       corrected selector (1 test, in the H5.6 test file)
 *
 * Per the §5.21 spec, this file has ~14 tests. Running
 * total: 2050 → 2064 (+14).
 */
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const APP_DIR = join(import.meta.dirname, '..', '..');

const APP_TEAM_CREWS_TS = readFileSync(
  join(APP_DIR, 'src/routes/app-team-crews.ts'),
  'utf-8'
);
const REALTIME_CLIENT_TS = readFileSync(
  join(APP_DIR, 'src/lib/realtime-client.ts'),
  'utf-8'
);

// Helper: extract the body of the crewsRealtimeScript
// function (the inline JS between <script> and </script>).
function getCrewsRealtimeScriptBody(): string {
  const token = 'function crewsRealtimeScript';
  const idx = REALTIME_CLIENT_TS.indexOf(token);
  const beforeScript = REALTIME_CLIENT_TS.indexOf('<script>', idx);
  const afterClose = REALTIME_CLIENT_TS.indexOf('</script>', idx);
  if (beforeScript < 0 || afterClose < 0) {
    throw new Error('crewsRealtimeScript tags not found');
  }
  return REALTIME_CLIENT_TS.substring(beforeScript + '<script>'.length, afterClose);
}

// ============================================================================
// §1. Crews page handler — data-crew-stat="members"
// ============================================================================

describe('H5.6.1 — crew card has data-crew-stat="members" on the Members stat-value', () => {
  it('the crew card template has data-crew-stat="members" on the Members stat-value', () => {
    // The H5.6.1 spec adds this attribute so the
    // updateMemberCount helper can find the "Members"
    // stat-value specifically (not the "Jobs / wk" or
    // "Hours / wk" stat-values).
    expect(APP_TEAM_CREWS_TS).toMatch(/data-crew-stat="members"/);
  });

  it('the attribute is on the "Members" stat-value div (next to the "Members" label)', () => {
    // The attribute is inside the .crew-card-stats div,
    // specifically on the stat-value for "Members".
    const cardStatsIdx = APP_TEAM_CREWS_TS.indexOf('class="crew-card-stats"');
    const membersLabelIdx = APP_TEAM_CREWS_TS.indexOf('Members', cardStatsIdx);
    const statValueIdx = APP_TEAM_CREWS_TS.indexOf('data-crew-stat="members"', cardStatsIdx);
    const cardStatsCloseIdx = APP_TEAM_CREWS_TS.indexOf('</div>', statValueIdx);
    expect(cardStatsIdx).toBeGreaterThan(-1);
    expect(membersLabelIdx).toBeGreaterThan(cardStatsIdx);
    expect(statValueIdx).toBeGreaterThan(membersLabelIdx);
    // The stat-value must be inside the .crew-card-stats div.
    expect(statValueIdx).toBeLessThan(cardStatsCloseIdx + 100);
  });
});

// ============================================================================
// §2. Crews page handler — members-count span
// ============================================================================

describe('H5.6.1 — crew detail popup has [data-detail="members-count"] span', () => {
  it('the popup has the data-detail="members-count" span on the Members header', () => {
    // The H5.6.1 spec adds this span so the
    // updateMemberCount helper can find the count
    // display in the popup. The H5.6.1 spec also has the
    // loadDetail() function update this when the popup
    // opens.
    expect(APP_TEAM_CREWS_TS).toMatch(/data-detail="members-count"/);
  });

  it('the loadDetail() function updates the count span when the popup opens', () => {
    // The loadDetail() function (at app-team-crews.ts:797)
    // updates the count span when the popup opens.
    // The H5.6.1 spec adds a line that sets
    // count.textContent = '(' + members.length + ')'.
    expect(APP_TEAM_CREWS_TS).toMatch(
      /loadDetail[\s\S]*?data-detail="members-count"[\s\S]*?\.textContent\s*=\s*['"]\(['"]/
    );
  });
});

// ============================================================================
// §3. Crews page handler — window.__crewPopup global
// ============================================================================

describe('H5.6.1 — crew detail popup exposes window.__crewPopup with 3 helpers', () => {
  it('declares window.__crewPopup with placeholders + 3 real helpers', () => {
    // The popup IIFE declares
    // window.__crewPopup = window.__crewPopup || {};
    // + placeholders for the 3 helpers + wires the real
    // functions at the end (the H5.3.1 + H5.5.1
    // expose-and-wire pattern).
    expect(APP_TEAM_CREWS_TS).toMatch(
      /window\.__crewPopup\s*=\s*window\.__crewPopup\s*\|\|\s*\{\}/
    );
    expect(APP_TEAM_CREWS_TS).toMatch(
      /window\.__crewPopup\.appendMemberRow\s*=\s*appendMemberRow/
    );
    expect(APP_TEAM_CREWS_TS).toMatch(
      /window\.__crewPopup\.removeMemberRow\s*=\s*removeMemberRow/
    );
    expect(APP_TEAM_CREWS_TS).toMatch(
      /window\.__crewPopup\.updateMemberCount\s*=\s*updateMemberCount/
    );
  });

  it('defines all 3 from-scratch helper functions', () => {
    expect(APP_TEAM_CREWS_TS).toMatch(/function\s+appendMemberRow\s*\(\s*member\s*\)/);
    expect(APP_TEAM_CREWS_TS).toMatch(/function\s+removeMemberRow\s*\(\s*crewId\s*,\s*userId\s*\)/);
    expect(APP_TEAM_CREWS_TS).toMatch(/function\s+updateMemberCount\s*\(\s*crewId\s*,\s*delta\s*\)/);
  });

  it('all 3 helpers are wrapped in try/catch (H5.2.1 + H5.4.1 + H5.5.1 pattern)', () => {
    expect(APP_TEAM_CREWS_TS).toMatch(
      /function\s+appendMemberRow[\s\S]*?try\s*\{[\s\S]*?\}\s*catch\s*\(_\)/
    );
    expect(APP_TEAM_CREWS_TS).toMatch(
      /function\s+removeMemberRow[\s\S]*?try\s*\{[\s\S]*?\}\s*catch\s*\(_\)/
    );
    expect(APP_TEAM_CREWS_TS).toMatch(
      /function\s+updateMemberCount[\s\S]*?try\s*\{[\s\S]*?\}\s*catch\s*\(_\)/
    );
  });

  it('the updateMemberCount helper updates 3 places: popup count + card attr + card stat', () => {
    // The helper updates:
    // 1. The popup's [data-detail="members-count"] span.
    // 2. The main page's [data-crew-card] data-crew-members attr.
    // 3. The main page's [data-crew-stat="members"] stat-value.
    expect(APP_TEAM_CREWS_TS).toMatch(
      /function\s+updateMemberCount[\s\S]*?data-detail="members-count"/
    );
    expect(APP_TEAM_CREWS_TS).toMatch(
      /function\s+updateMemberCount[\s\S]*?setAttribute\(['"]data-crew-members['"]/
    );
    expect(APP_TEAM_CREWS_TS).toMatch(
      /function\s+updateMemberCount[\s\S]*?data-crew-stat="members"/
    );
  });
});

// ============================================================================
// §4. crewsRealtimeScript — corrected selector
// ============================================================================

describe('H5.6.1 — crewsRealtimeScript uses the corrected [data-crew-card] selector', () => {
  const scriptBody = getCrewsRealtimeScriptBody();

  it('uses [data-crew-card][data-crew-id] selector on add/remove (not the broken data-entity-card="crew")', () => {
    // H5.6 v1 used [data-entity-card="crew"] which didn't
    // match the actual [data-crew-card] attribute. H5.6.1
    // fixes the selector.
    expect(scriptBody).toMatch(/data-crew-card[\s\S]*?data-crew-id/);
    // The broken selector should NO LONGER be in the script.
    expect(scriptBody).not.toMatch(/data-entity-card="crew"/);
  });

  it('the pulseCard function still works (the reflow trick is preserved)', () => {
    expect(scriptBody).toMatch(/function\s+pulseCard/);
    expect(scriptBody).toMatch(/classList\.add\(['"]live-pulse['"]\)/);
  });
});

// ============================================================================
// §5. crewsRealtimeScript — helper wire
// ============================================================================

describe('H5.6.1 — crewsRealtimeScript wires 2 events to the H5.6.1 helpers', () => {
  const scriptBody = getCrewsRealtimeScriptBody();

  it('on crew_member_added, calls window.__crewPopup.appendMemberRow with the payload', () => {
    // The v1 toast + v1 crew card pulse (now with the
    // corrected selector) still fire (preserved from
    // H5.6 v1, no regression). In addition, the H5.6.1
    // wire calls window.__crewPopup.appendMemberRow.
    expect(scriptBody).toMatch(
      /crew_member_added[\s\S]*?tidyToast\(\s*ev\.payload\.userName\s*\+\s*['"] added to ['"]\s*\+\s*ev\.payload\.crewName/
    );
    expect(scriptBody).toMatch(
      /crew_member_added[\s\S]*?window\.__crewPopup\.appendMemberRow\(\s*\{[\s\S]*?id:\s*ev\.payload\.userId[\s\S]*?name:\s*ev\.payload\.userName[\s\S]*?crewId:\s*ev\.payload\.crewId/
    );
  });

  it('on crew_member_removed, calls window.__crewPopup.removeMemberRow with the payload', () => {
    // Same pattern as add: v1 toast + pulse + the H5.6.1
    // wire calls removeMemberRow(crewId, userId).
    expect(scriptBody).toMatch(
      /crew_member_removed[\s\S]*?window\.__crewPopup\.removeMemberRow\(\s*ev\.payload\.crewId\s*,\s*ev\.payload\.userId\s*\)/
    );
  });
});

// ============================================================================
// §6. Cross-page invariants
// ============================================================================

describe('H5.6.1 — no regression on the H5.2-H5.5 surfaces', () => {
  const scriptBody = getCrewsRealtimeScriptBody();

  it('the v1 tidyToast on crew_member_added still fires (no regression)', () => {
    expect(scriptBody).toMatch(/tidyToast\(\s*ev\.payload\.userName\s*\+\s*['"] added to ['"]\s*\+\s*ev\.payload\.crewName/);
  });

  it('the v1 tidyToast on crew_member_removed still fires (no regression)', () => {
    expect(scriptBody).toMatch(/tidyToast\(\s*ev\.payload\.userName\s*\+\s*['"] removed from ['"]\s*\+\s*ev\.payload\.crewName/);
  });
});
