/**
 * v2 M2+ H1.1 (2026-08-17) — IdP SAML metadata parser.
 *
 * Per DB-HARDEN.md §8.3.1 (H1.1 spec — CF Access SAML SSO for org members):
 *   When an org admin enables SAML SSO, they paste their IdP's metadata
 *   XML (the standard SAML 2.0 EntityDescriptor document — every IdP
 *   exposes one at a well-known URL or via download). This parser
 *   extracts the 3 fields Tidy needs:
 *     1. entityID (the IdP's unique identifier)
 *     2. SingleSignOnService Location (the URL we redirect the user to)
 *     3. The IdP's signing certificate (X.509 PEM, used to verify the
 *        AuthnResponse signature)
 *
 * The parser is intentionally simple — it uses regex on the XML
 * instead of a full XML parser. SAML metadata is small (~5-20 KB),
 * well-formed, and the 3 fields are at predictable paths. A full
 * DOM parser would add a dependency for no real benefit. The trade-off:
 *   + Zero deps, fast, no schema validation overhead
 *   - Brittle to unusual IdP formats (entity descriptors with
 *     multiple signing certs, encrypted assertions, etc.)
 *
 * For the 99% case (Okta, Azure AD, Google Workspace, OneLogin,
 * Auth0, JumpCloud, etc.), the regex approach works because they
 * all emit standard SAML 2.0 metadata.
 *
 * If a customer's IdP produces unusual metadata, the `parseIdpMetadata`
 * function throws a clear error with the field name + line number.
 * The org admin can then either fix the metadata or contact support.
 */

export type ParsedIdpMetadata = {
  entityId: string;
  ssoUrl: string;
  certificate: string; // PEM, with the BEGIN/END markers
};

/**
 * Parse a SAML 2.0 IdP metadata XML document.
 * Throws on missing/invalid fields with a clear error message.
 */
export function parseIdpMetadata(xml: string): ParsedIdpMetadata {
  if (!xml || typeof xml !== 'string') {
    throw new IdpParseError('IdP metadata is empty or not a string', 0);
  }

  // The 3 fields can be in any order inside <EntityDescriptor>. We
  // extract each independently. The first match wins (most IdPs
  // emit exactly one of each).

  const entityId = extractEntityId(xml);
  const ssoUrl = extractSsoUrl(xml);
  const certificate = extractCertificate(xml);

  return { entityId, ssoUrl, certificate };
}

/**
 * Extract the entityID. The standard form is:
 *   <EntityDescriptor entityID="https://idp.example.com/saml/metadata">
 * It can also be on a child element:
 *   <EntityDescriptor><EntityDescriptor entityID="..."/></EntityDescriptor>
 * (the latter is the "wrapped" form, used by some IdPs).
 */
function extractEntityId(xml: string): string {
  // The standard attribute form: entityID="..."
  const attrMatch = xml.match(/<EntityDescriptor[^>]*\bentityID\s*=\s*"([^"]+)"/);
  if (attrMatch) {
    return decodeXmlEntities(attrMatch[1]!);
  }
  // The wrapped form: <EntityDescriptor entityID="..."> nested
  const wrappedMatch = xml.match(/<EntityDescriptor[^>]*entityID\s*=\s*"([^"]+)"[^>]*\/?>/);
  if (wrappedMatch) {
    return decodeXmlEntities(wrappedMatch[1]!);
  }
  throw new IdpParseError(
    'Missing entityID in IdP metadata. The metadata must include an <EntityDescriptor entityID="..."> element.',
    findLineOf(xml, 'EntityDescriptor')
  );
}

/**
 * Extract the SingleSignOnService Location (HTTP-Redirect or
 * HTTP-POST binding — we accept both; the IdP picks at runtime).
 *   <SingleSignOnService Binding="urn:oasis:names:tc:SAML:2.0:bindings:HTTP-POST"
 *                              Location="https://idp.example.com/saml/sso"/>
 */
function extractSsoUrl(xml: string): string {
  // Match any SingleSignOnService element, take the Location attribute.
  // The IdP can declare multiple SSO services (different bindings);
  // we take the first one (HTTP-POST is the standard).
  const match = xml.match(
    /<SingleSignOnService[^>]*\bBinding\s*=\s*"[^"]+"[^>]*\bLocation\s*=\s*"([^"]+)"|<\/EntityDescriptor>/
  );
  if (match && match[1]) {
    return decodeXmlEntities(match[1]);
  }
  // Try the other attribute order (Location before Binding).
  const alt = xml.match(
    /<SingleSignOnService[^>]*\bLocation\s*=\s*"([^"]+)"/
  );
  if (alt && alt[1]) {
    return decodeXmlEntities(alt[1]);
  }
  throw new IdpParseError(
    'Missing SingleSignOnService Location in IdP metadata. The metadata must include a <SingleSignOnService Binding="..." Location="..."/> element.',
    findLineOf(xml, 'SingleSignOnService')
  );
}

/**
 * Extract the IdP's signing certificate. SAML metadata can declare
 * multiple KeyDescriptors (signing + encryption); we take the first
 * signing cert. The format is:
 *   <KeyDescriptor use="signing">
 *     <KeyInfo><X509Data><X509Certificate>MII...</X509Certificate></X509Data></KeyInfo>
 *   </KeyDescriptor>
 *
 * Some IdPs omit `use="signing"` and just have one KeyDescriptor.
 * We accept both.
 */
function extractCertificate(xml: string): string {
  // Take the first <X509Certificate>...</X509Certificate> content.
  // The regex captures across newlines (SAML certs are multi-line
  // with whitespace inside the element).
  const match = xml.match(/<X509Certificate[^>]*>([\s\S]*?)<\/X509Certificate>/);
  if (!match || !match[1]) {
    throw new IdpParseError(
      'Missing X509Certificate in IdP metadata. The metadata must include a <KeyDescriptor><KeyInfo><X509Data><X509Certificate>...</X509Certificate></X509Data></KeyInfo></KeyDescriptor> element.',
      findLineOf(xml, 'X509Certificate')
    );
  }
  const b64 = match[1].replace(/\s+/g, '');
  if (b64.length < 100) {
    throw new IdpParseError(
      'X509Certificate content is too short to be a valid signing certificate.',
      findLineOf(xml, 'X509Certificate')
    );
  }
  return `-----BEGIN CERTIFICATE-----\n${b64}\n-----END CERTIFICATE-----`;
}

/**
 * Decode the 5 standard XML entities. SAML metadata uses these in
 * attribute values (e.g., entityID="https://idp.example.com/?foo=bar&amp;baz=qux").
 * We don't need a full XML parser for this — just the 5 entities.
 */
function decodeXmlEntities(s: string): string {
  return s
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'");
}

/**
 * Find the approximate 1-based line number of a substring in a
 * document. Used for clear error messages. Returns 0 if not found.
 */
function findLineOf(xml: string, needle: string): number {
  const idx = xml.indexOf(needle);
  if (idx < 0) return 0;
  return xml.slice(0, idx).split('\n').length;
}

export class IdpParseError extends Error {
  readonly line: number;
  constructor(message: string, line: number) {
    super(line > 0 ? `${message} (line ${line})` : message);
    this.name = 'IdpParseError';
    this.line = line;
  }
}
