/**
 * Unit tests for the mail-slug helpers (Path 2 of the multi-tenant
 * email architecture, DESIGN.md §10a.6). The validation rules
 * are critical — a sloppily-validated slug becomes a subdomain
 * in Resend's DKIM, and we want every rejection to happen at
 * the API boundary so a bad slug never reaches Resend.
 */
import { describe, it, expect } from 'vitest';
import { validateMailSlug, buildMailFromSlug, resolveOrgFrom } from '../mail-slug';

describe('validateMailSlug', () => {
  it('accepts a clean lowercase slug', () => {
    const r = validateMailSlug('moescleaning');
    expect(r).toEqual({ ok: true, slug: 'moescleaning' });
  });
  it('accepts digits and hyphens', () => {
    expect(validateMailSlug('acme-2026')).toEqual({ ok: true, slug: 'acme-2026' });
    expect(validateMailSlug('abc123')).toEqual({ ok: true, slug: 'abc123' });
  });
  it('lowercases input', () => {
    const r = validateMailSlug('MoesCleaning');
    expect(r).toEqual({ ok: true, slug: 'moescleaning' });
  });
  it('rejects empty', () => {
    expect(validateMailSlug('').ok).toBe(false);
  });
  it('rejects too-short', () => {
    expect(validateMailSlug('ab').ok).toBe(false);
  });
  it('rejects too-long', () => {
    expect(validateMailSlug('a'.repeat(33)).ok).toBe(false);
  });
  it('rejects leading hyphen', () => {
    expect(validateMailSlug('-abc').ok).toBe(false);
  });
  it('rejects trailing hyphen', () => {
    expect(validateMailSlug('abc-').ok).toBe(false);
  });
  it('rejects consecutive hyphens', () => {
    expect(validateMailSlug('ab--cd').ok).toBe(false);
  });
  it('accepts uppercase and lowercases it (DNS slugs are case-insensitive)', () => {
    // Subdomains are case-insensitive in DNS, so we lowercase
    // rather than reject. The slug returned in `ok: true` is the
    // lowercased version.
    expect(validateMailSlug('ABC')).toEqual({ ok: true, slug: 'abc' });
  });
  it('rejects underscores', () => {
    expect(validateMailSlug('abc_def').ok).toBe(false);
  });
  it('rejects reserved slugs', () => {
    expect(validateMailSlug('www').ok).toBe(false);
    expect(validateMailSlug('api').ok).toBe(false);
    expect(validateMailSlug('admin').ok).toBe(false);
    expect(validateMailSlug('tidy').ok).toBe(false);
    expect(validateMailSlug('mail').ok).toBe(false);
  });
  it('accepts minimum 3-char slug', () => {
    expect(validateMailSlug('abc')).toEqual({ ok: true, slug: 'abc' });
  });
  it('accepts maximum 32-char slug', () => {
    const s = 'a' + 'b'.repeat(30) + 'c';
    expect(validateMailSlug(s).ok).toBe(true);
  });
});

describe('buildMailFromSlug', () => {
  it('builds the standard hello@ FROM with the org name as display', () => {
    expect(buildMailFromSlug('moescleaning', 'Moes Cleaning Co', 'tidy.app'))
      .toBe('Moes Cleaning Co <hello@moescleaning.tidy.app>');
  });
  it('falls back to title-case slug when org name is missing', () => {
    expect(buildMailFromSlug('moescleaning', null, 'tidy.app'))
      .toBe('Moescleaning <hello@moescleaning.tidy.app>');
  });
  it('honors a custom from prefix', () => {
    expect(buildMailFromSlug('acme', 'Acme Co', 'tidy.app', 'team'))
      .toBe('Acme Co <team@acme.tidy.app>');
  });
  it('strips display-name characters that break unquoted form', () => {
    // RFC 5322 special chars in display name would normally need
    // quoting; we sanitize to keep things simple.
    expect(buildMailFromSlug('acme', 'Acme: <Co>', 'tidy.app'))
      .toBe('Acme Co <hello@acme.tidy.app>');
  });
});

describe('resolveOrgFrom', () => {
  const env = { RESEND_FROM: 'Tidy <onboarding@resend.dev>', TIDY_MAIL_DOMAIN: 'tidy.app' };
  it('Path 2 wins when mailSlug is set + TIDY_MAIL_DOMAIN is set', () => {
    const r = resolveOrgFrom(
      { mailSlug: 'moescleaning', emailFrom: 'old@example.com', name: 'Moes Cleaning Co' },
      env,
    );
    expect(r).toEqual({
      from: 'Moes Cleaning Co <hello@moescleaning.tidy.app>',
      source: 'path2_subdomain',
    });
  });
  it('Path 1 (manual) is used when no mailSlug', () => {
    const r = resolveOrgFrom(
      { mailSlug: null, emailFrom: 'manual@example.com', name: 'Acme' },
      env,
    );
    expect(r).toEqual({ from: 'manual@example.com', source: 'path1_manual' });
  });
  it('env default when neither is set', () => {
    const r = resolveOrgFrom({ mailSlug: null, emailFrom: null, name: 'Acme' }, env);
    expect(r).toEqual({
      from: 'Tidy <onboarding@resend.dev>',
      source: 'env_default',
    });
  });
  it('Path 2 disabled when TIDY_MAIL_DOMAIN is unset (no env var = no Path 2)', () => {
    const r = resolveOrgFrom(
      { mailSlug: 'moescleaning', emailFrom: 'manual@example.com', name: 'Acme' },
      { RESEND_FROM: 'Tidy <onboarding@resend.dev>' },
    );
    // mailSlug is set but env doesn't have TIDY_MAIL_DOMAIN — fall
    // back to manual emailFrom. The operator shouldn't have a slug
    // in the DB without the env var, but defensive.
    expect(r).toEqual({ from: 'manual@example.com', source: 'path1_manual' });
  });
  it('returns null when nothing is configured', () => {
    const r = resolveOrgFrom({ mailSlug: null, emailFrom: null, name: 'Acme' }, {});
    expect(r).toBeNull();
  });
});
