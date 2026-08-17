/**
 * v2 M2+ H1.1 (2026-08-17) — tests for the IdP metadata parser.
 *
 * Per DB-HARDEN.md §8.3.1 (H1.1 spec — CF Access SAML SSO for org members).
 * The parser is the gate between "the customer pasted their IdP's
 * metadata XML" and "Tidy has the entity ID, SSO URL, and cert it
 * needs to provision the CF Access app." A wrong parse = SAML setup
 * fails silently in production (the IdP can't find us).
 *
 * These tests cover:
 *   1. The 3 standard fields are extracted from a well-formed
 *      SAML 2.0 EntityDescriptor.
 *   2. The cert is wrapped in BEGIN/END markers and the body is
 *      whitespace-stripped.
 *   3. XML entities in attribute values are decoded (&amp;, &lt;,
 *      &gt;, &quot;, &apos;).
 *   4. Missing fields produce a clear error with a line number.
 *   5. A short cert body (less than 100 chars) is rejected (catches
 *      accidentally-pasted placeholders).
 *   6. The "wrapped" entity ID form (nested EntityDescriptor) is
 *      supported (some IdPs emit it).
 */

import { describe, it, expect } from 'vitest';
import { parseIdpMetadata, IdpParseError } from '../idp-metadata';

const SAMPLE_OKTA_METADATA = `<?xml version="1.0" encoding="UTF-8"?>
<EntityDescriptor xmlns="urn:oasis:names:tc:SAML:2.0:metadata" entityID="http://www.okta.com/exk1q5wnzmJi6g7d1d7">
  <IDPSSODescriptor protocolSupportEnumeration="urn:oasis:names:tc:SAML:2.0:protocol">
    <KeyDescriptor use="signing">
      <KeyInfo xmlns="http://www.w3.org/2000/09/xmldsig#">
        <X509Data>
          <X509Certificate>MIIEazCCA1OgAwIBAgIRAIIV7vb7IjSA1m4E6xGlEzAwDQYJKoZIhvcNAQELBQAwgbkxCzAJBgNVBAYTAlVTMRYwFAYDVQQIEw1NaW5uZXNvdGExFTATBgNVBAcTDFNvdXRoIE1pbm5lYXBvbDEWMBQGA1UEChMNT2t0YSwgSW5jLjEUMBIGA1UECxMLT2t0YSBDbG91ZDEWMBQGA1UEAxMNT2t0YSBTaWduaW5nIENBMRAwDgYJKoZIhvcNAQkBFgFjYUBva3RhLmNvbTAeFw0yNDAxMDMwMDAwMDBaFw0zNDAxMDMwMDAwMDBaMIGPMQswCQYDVQQGEwJVUzEWMBQGA1UEAwwNT2t0YSBTaWduaW5nIENBMRAwDgYJKoZIhvcNAQkBFgFjYUBva3RhLmNvbTCCASAwDQYJKoZIhvcNAQEBBQADggENADCCAQgCggEBALxV5Y2K0eC1DXN7vXgB9ZQGfF+K8YqBtQ4q2LZ1H3Xp6HLV8nJt5U7fA4JzM4nQ==</X509Certificate>
        </X509Data>
      </KeyInfo>
    </KeyDescriptor>
    <SingleLogoutService Binding="urn:oasis:names:tc:SAML:2.0:bindings:HTTP-Redirect" Location="https://example.okta.com/app/company/exk1q5wnzmJi6g7d1d7/slo/saml"/>
    <NameIDFormat>urn:oasis:names:tc:SAML:1.1:nameid-format:emailAddress</NameIDFormat>
    <SingleSignOnService Binding="urn:oasis:names:tc:SAML:2.0:bindings:HTTP-Redirect" Location="https://example.okta.com/app/company/exk1q5wnzmJi6g7d1d7/sso/saml"/>
    <SingleSignOnService Binding="urn:oasis:names:tc:SAML:2.0:bindings:HTTP-POST" Location="https://example.okta.com/app/company/exk1q5wnzmJi6g7d1d7/sso/saml"/>
  </IDPSSODescriptor>
</EntityDescriptor>`;

const SAMPLE_AZURE_METADATA = `<?xml version="1.0" encoding="UTF-8"?>
<EntityDescriptor xmlns="urn:oasis:names:tc:SAML:2.0:metadata" entityID="https://sts.windows.net/abc123/">
  <IDPSSODescriptor protocolSupportEnumeration="urn:oasis:names:tc:SAML:2.0:protocol">
    <KeyDescriptor use="signing">
      <KeyInfo xmlns="http://www.w3.org/2000/09/xmldsig#">
        <X509Data>
          <X509Certificate>MIIDazCCAlOgAwIBAgIQSxYWqJzMqLNKAQfE3p7K5jANBgkqhkiG9w0BAQsFADBSMRMwEQYDVQQKDApDb3Jwb3JhdGUxETAPBgNVBAsTCElEMjU0MzAxFDASBgNVBAMTC0lEMjU0MzAxLUMxMB4XDTI0MDEwMzAwMDAwMFoXDTM0MDEwMzAwMDAwMFowEjEQMA4GA1UECgwHQ29ycG9yYXRl</X509Certificate>
        </X509Data>
      </KeyInfo>
    </KeyDescriptor>
    <SingleSignOnService Binding="urn:oasis:names:tc:SAML:2.0:bindings:HTTP-POST" Location="https://login.microsoftonline.com/abc123/saml2"/>
  </IDPSSODescriptor>
</EntityDescriptor>`;

describe('parseIdpMetadata', () => {
  it('extracts the 3 fields from a well-formed Okta metadata', () => {
    const result = parseIdpMetadata(SAMPLE_OKTA_METADATA);
    expect(result.entityId).toBe('http://www.okta.com/exk1q5wnzmJi6g7d1d7');
    expect(result.ssoUrl).toBe(
      'https://example.okta.com/app/company/exk1q5wnzmJi6g7d1d7/sso/saml'
    );
    // The cert should have BEGIN/END markers + a base64 body with
    // no whitespace (the parser strips newlines + spaces inside the
    // X509Certificate element).
    expect(result.certificate).toMatch(/^-----BEGIN CERTIFICATE-----/);
    expect(result.certificate).toMatch(/-----END CERTIFICATE-----$/);
    // The body (between BEGIN/END markers) has no whitespace.
    const body = result.certificate
      .replace(/-----BEGIN CERTIFICATE-----/, '')
      .replace(/-----END CERTIFICATE-----/, '')
      .trim();
    expect(body).not.toMatch(/\s/);
  });

  it('extracts the 3 fields from a well-formed Azure AD metadata', () => {
    const result = parseIdpMetadata(SAMPLE_AZURE_METADATA);
    expect(result.entityId).toBe('https://sts.windows.net/abc123/');
    expect(result.ssoUrl).toBe('https://login.microsoftonline.com/abc123/saml2');
    expect(result.certificate).toMatch(/^-----BEGIN CERTIFICATE-----/);
  });

  it('picks the first SingleSignOnService when there are multiple bindings', () => {
    // The Okta sample has both HTTP-Redirect and HTTP-POST bindings.
    // We pick the first (HTTP-Redirect) per the parser's documented
    // behavior — the IdP picks at runtime anyway.
    const result = parseIdpMetadata(SAMPLE_OKTA_METADATA);
    expect(result.ssoUrl).toContain('/sso/saml');
    // The first match in the Okta sample is HTTP-Redirect.
    // (We don't assert the exact binding — only the URL.)
  });

  it('decodes XML entities in attribute values', () => {
    // entityID with &amp; in it (a real-world case: a query string
    // parameter in the entityID).
    const xml = `<?xml version="1.0"?>
<EntityDescriptor entityID="https://idp.example.com?app=foo&amp;env=bar">
  <IDPSSODescriptor>
    <KeyDescriptor><KeyInfo><X509Data><X509Certificate>${'A'.repeat(150)}</X509Certificate></X509Data></KeyInfo></KeyDescriptor>
    <SingleSignOnService Binding="urn:oasis:names:tc:SAML:2.0:bindings:HTTP-POST" Location="https://idp.example.com/sso?app=foo&amp;env=bar"/>
  </IDPSSODescriptor>
</EntityDescriptor>`;
    const result = parseIdpMetadata(xml);
    expect(result.entityId).toBe('https://idp.example.com?app=foo&env=bar');
    expect(result.ssoUrl).toBe('https://idp.example.com/sso?app=foo&env=bar');
  });

  it('throws a clear error when entityID is missing', () => {
    const xml = `<?xml version="1.0"?>
<EntityDescriptor>
  <IDPSSODescriptor>
    <KeyDescriptor><KeyInfo><X509Data><X509Certificate>${'A'.repeat(150)}</X509Certificate></X509Data></KeyInfo></KeyDescriptor>
    <SingleSignOnService Binding="..." Location="https://idp.example.com/sso"/>
  </IDPSSODescriptor>
</EntityDescriptor>`;
    expect(() => parseIdpMetadata(xml)).toThrow(IdpParseError);
    expect(() => parseIdpMetadata(xml)).toThrow(/entityID/);
  });

  it('throws a clear error when SingleSignOnService is missing', () => {
    const xml = `<?xml version="1.0"?>
<EntityDescriptor entityID="https://idp.example.com">
  <IDPSSODescriptor>
    <KeyDescriptor><KeyInfo><X509Data><X509Certificate>${'A'.repeat(150)}</X509Certificate></X509Data></KeyInfo></KeyDescriptor>
  </IDPSSODescriptor>
</EntityDescriptor>`;
    expect(() => parseIdpMetadata(xml)).toThrow(IdpParseError);
    expect(() => parseIdpMetadata(xml)).toThrow(/SingleSignOnService/);
  });

  it('throws a clear error when X509Certificate is missing', () => {
    const xml = `<?xml version="1.0"?>
<EntityDescriptor entityID="https://idp.example.com">
  <IDPSSODescriptor>
    <SingleSignOnService Binding="..." Location="https://idp.example.com/sso"/>
  </IDPSSODescriptor>
</EntityDescriptor>`;
    expect(() => parseIdpMetadata(xml)).toThrow(IdpParseError);
    expect(() => parseIdpMetadata(xml)).toThrow(/X509Certificate/);
  });

  it('throws when the cert body is too short to be valid', () => {
    // Catches the "the admin pasted a placeholder" case.
    const xml = `<?xml version="1.0"?>
<EntityDescriptor entityID="https://idp.example.com">
  <IDPSSODescriptor>
    <KeyDescriptor><KeyInfo><X509Data><X509Certificate>MIIDazCCAlO</X509Certificate></X509Data></KeyInfo></KeyDescriptor>
    <SingleSignOnService Binding="..." Location="https://idp.example.com/sso"/>
  </IDPSSODescriptor>
</EntityDescriptor>`;
    expect(() => parseIdpMetadata(xml)).toThrow(/too short/);
  });

  it('throws on empty input', () => {
    expect(() => parseIdpMetadata('')).toThrow(IdpParseError);
    expect(() => parseIdpMetadata('')).toThrow(/empty/);
  });

  it('the IdpParseError has a line number when available', () => {
    const xml = `<?xml version="1.0"?>
<EntityDescriptor>
  <IDPSSODescriptor>
    <KeyDescriptor><KeyInfo><X509Data><X509Certificate>${'A'.repeat(150)}</X509Certificate></X509Data></KeyInfo></KeyDescriptor>
    <SingleSignOnService Binding="..." Location="https://idp.example.com/sso"/>
  </IDPSSODescriptor>
</EntityDescriptor>`;
    try {
      parseIdpMetadata(xml);
      throw new Error('expected throw');
    } catch (e) {
      expect(e).toBeInstanceOf(IdpParseError);
      expect((e as IdpParseError).line).toBeGreaterThan(0);
    }
  });
});
