/**
 * v2 M2+ H6.1 (2026-08-17) — Email template test for auditLogAnomaly.
 *
 * Per DB-HARDEN.md §6.6 (H6.1 spec): the anomaly detector fires an
 * email to the security inbox (tidy-test-account@proton.me) when findings
 * are detected. The email template (`auditLogAnomaly` in
 * `src/lib/email-templates.ts`) renders the findings table.
 *
 * The 4 tests:
 *   1. The subject includes the findings count + the window hours.
 *   2. The HTML body has the run id, the pattern table, and the
 *      "Next steps" section.
 *   3. The text body mirrors the HTML (no HTML-only content).
 *   4. The template HTML-escapes every interpolated string (XSS
 *      safety — the pattern/table/key fields could contain
 *      user-controlled data in the future).
 */
import { describe, it, expect } from 'vitest';
import { auditLogAnomaly } from '../email-templates';

const SAMPLE_FINDING = {
  pattern: 'same_actor_many_orgs',
  table: 'audit_log',
  key: 'actor_xyz',
  orgCount: 60,
  sampleOrgIds: ['org_1', 'org_2', 'org_3'],
};

const SAMPLE_INPUT = {
  runId: 'run_abc123',
  windowHours: 24,
  findings: [SAMPLE_FINDING],
  startedAt: Date.UTC(2026, 7, 17, 14, 0, 0),
  finishedAt: Date.UTC(2026, 7, 17, 14, 0, 1),
};

describe('H6.1 — auditLogAnomaly email template', () => {
  it('subject includes findings count + window hours', () => {
    const { subject } = auditLogAnomaly(SAMPLE_INPUT);
    expect(subject).toContain('1 anomaly');
    expect(subject).toContain('24h');
  });

  it('HTML body has the run id + the pattern table + next steps', () => {
    const { html } = auditLogAnomaly(SAMPLE_INPUT);
    expect(html).toContain('run_abc123');
    expect(html).toContain('same_actor_many_orgs');
    expect(html).toContain('audit_log');
    expect(html).toContain('actor_xyz');
    expect(html).toContain('60');
    expect(html).toContain('Next steps');
  });

  it('text body mirrors the HTML (no HTML-only content)', () => {
    const { text } = auditLogAnomaly(SAMPLE_INPUT);
    expect(text).toContain('run_abc123');
    expect(text).toContain('same_actor_many_orgs');
    expect(text).toContain('audit_log');
    expect(text).toContain('actor_xyz');
    expect(text).toContain('60');
    expect(text).toContain('Next steps');
  });

  it('HTML-escapes every interpolated string (XSS safety)', () => {
    const xssInput = {
      ...SAMPLE_INPUT,
      runId: '<script>alert("xss")</script>',
      findings: [
        {
          ...SAMPLE_FINDING,
          key: '<img src=x onerror=alert(1)>',
          sampleOrgIds: ['<b>org_1</b>'],
        },
      ],
    };
    const { html } = auditLogAnomaly(xssInput);
    // The raw script tag should NOT appear in the HTML.
    expect(html).not.toContain('<script>alert("xss")</script>');
    expect(html).not.toContain('<img src=x onerror=alert(1)>');
    // The escaped form should appear instead.
    expect(html).toContain('&lt;script&gt;');
    expect(html).toContain('&lt;img src=x onerror=alert(1)&gt;');
  });
});
