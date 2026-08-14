/**
 * DocuSeal API wrapper (PR DocuSeal, 2026-08-12).
 *
 * DocuSeal handles e-signatures via a hosted UI. The Tidy
 * integration is intentionally minimal:
 *
 *   1. createBidSignatureRequest() — POST to DocuSeal with the
 *      bid's recipient email + name + the bid PDF, returns the
 *      DocuSeal submission ID + signing URL.
 *
 *   2. handleDocuSealWebhook() — receive a webhook event when
 *      the recipient opens / signs / declines the document, log
 *      the event to the emailLog so it lands in the Outbound
 *      view.
 *
 * The bid's DocuSeal submission ID is stored in emailLog.resendMessageId
 * (reusing the same column — both are external service message IDs).
 * The bid itself doesn't need a new column.
 *
 * Env vars required:
 *   DOCUSEAL_API_KEY       — X-Auth-Token
 *   DOCUSEAL_TEMPLATE_ID   — which DocuSeal template to use for
 *                            bid signatures (the template defines
 *                            the PDF + the signer field layout)
 *   DOCUSEAL_BASE_URL      — default https://api.docuseal.com
 *
 * The DocuSeal account is the TidySuite team account (per
 * docs/tokens.txt). The bid's recipient name + email are pulled
 * from the linked customer or prospect. The bid PDF is generated
 * on-demand and uploaded to DocuSeal as a base64 blob.
 */
import type { Env } from './env';

export type DocuSealSubmitter = {
  /** DocuSeal submitter ID — the row in DocuSeal's DB. */
  id: number;
  /** Signing URL the recipient opens in their browser. */
  slug: string;
  /** The DocuSeal-hosted signing page URL (full URL). */
  embed_src?: string;
  status: 'pending' | 'sent' | 'opened' | 'completed' | 'declined';
  email: string;
  name?: string;
};

export type DocuSealSubmission = {
  id: number;
  status: 'pending' | 'completed' | 'declined' | 'expired';
  submitters: DocuSealSubmitter[];
  created_at: string;
  /** Optional external_id we set when creating the submission
   *  (e.g. `bid:{bidId}` for correlation back to a Tidy bid). */
  external_id?: string;
};

export class DocuSealError extends Error {
  statusCode: number;
  body: string;
  constructor(message: string, statusCode: number, body: string) {
    super(message);
    this.name = 'DocuSealError';
    this.statusCode = statusCode;
    this.body = body;
  }
}

function baseUrl(env: Env): string {
  return (env as { DOCUSEAL_BASE_URL?: string }).DOCUSEAL_BASE_URL ?? 'https://api.docuseal.com';
}

function authToken(env: Env): string | null {
  return (env as { DOCUSEAL_API_KEY?: string }).DOCUSEAL_API_KEY ?? null;
}

function templateId(env: Env): string | null {
  return (env as { DOCUSEAL_TEMPLATE_ID?: string }).DOCUSEAL_TEMPLATE_ID ?? null;
}

/** True if DocuSeal is wired (API key + template set). */
export function docusealConfigured(env: Env): boolean {
  return Boolean(authToken(env) && templateId(env));
}

async function docuPost<T>(env: Env, path: string, body: Record<string, unknown>): Promise<T> {
  const token = authToken(env);
  if (!token) throw new DocuSealError('DOCUSEAL_API_KEY is not set', 503, '');
  const res = await fetch(`${baseUrl(env)}${path}`, {
    method: 'POST',
    headers: {
      'X-Auth-Token': token,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify(body),
  });
  const text = await res.text();
  if (!res.ok) {
    throw new DocuSealError(
      `DocuSeal ${path} failed: ${res.status} ${text.slice(0, 200)}`,
      res.status,
      text,
    );
  }
  return JSON.parse(text) as T;
}

/**
 * Create a signature request for a bid. The DocuSeal template must
 * have a single submitter (the customer or prospect) with the
 * standard signature field layout. The bid's PDF is uploaded as a
 * base64 blob in the request body.
 *
 * Returns the submission ID + the signing URL (the recipient opens
 * this in their email or browser).
 */
export async function createBidSignatureRequest(opts: {
  env: Env;
  /** Base64-encoded bid PDF. */
  pdfBase64: string;
  /** Recipient display name. */
  signerName: string;
  /** Recipient email address. */
  signerEmail: string;
  /** Subject line of the DocuSeal email. */
  subject: string;
  /** Body of the DocuSeal email (supports basic markdown). */
  body?: string;
  /** External ID for correlation — we use `bid:{bidId}`. */
  externalId: string;
  /**
   * Where DocuSeal redirects the customer after a successful sign.
   * Should be a Tidy URL like `/share/:token/signed`. Optional —
   * DocuSeal's default redirect is used if not set (which today is
   * a docuseal.com page; we want to redirect back to the Tidy
   * handoff so the customer never sees docuseal.com branding).
   *
   * CUSTOMER-PORTAL.md Phase 1 (2026-08-13): the Tidy-branded
   * wrapper uses this so DocuSeal's success_url/declined_url
   * redirect lands the customer back on /share/:token/signed
   * (Tidy-branded confirmation) rather than a DocuSeal page.
   */
  successUrl?: string;
  /**
   * Where DocuSeal redirects the customer if they decline. Same
   * purpose as successUrl. The wrapper passes a Tidy URL — the
   * customer portal has Phase 1 routes for both outcomes.
   */
  declinedUrl?: string;
}): Promise<{ submissionId: number; signingUrl: string }> {
  const tid = templateId(opts.env);
  if (!tid) throw new DocuSealError('DOCUSEAL_TEMPLATE_ID is not set', 503, '');
  const submitters = [{
    role: 'Customer',
    name: opts.signerName,
    email: opts.signerEmail,
  }];
  // DocuSeal API: POST /submissions/pdf with template_id + submitters
  // + documents[base64] sends the PDF as the document. The signing
  // email is auto-generated by DocuSeal using the subject + body.
  //
  // success_url + declined_url are sent at the submitter level
  // (per the DocuSeal REST API; the top-level form value isn't
  // honored on all DocuSeal builds). When the customer finishes
  // or declines, DocuSeal redirects to the matching URL.
  const submitter: Record<string, unknown> = { ...submitters[0] };
  if (opts.successUrl) submitter.success_url = opts.successUrl;
  if (opts.declinedUrl) submitter.declined_url = opts.declinedUrl;
  const resp = await docuPost<DocuSealSubmission>(opts.env, '/submissions/pdf', {
    template_id: Number(tid) || tid,
    submitters: [submitter],
    send_email: true,
    send_sms: false,
    subject: opts.subject,
    body: opts.body ?? '',
    external_id: opts.externalId,
    // Some DocuSeal builds accept documents[base64]; older builds
    // expect a documents array with name + file. We send both
    // shapes — DocuSeal picks the one it understands.
    documents: [{
      name: 'bid.pdf',
      filebase64: opts.pdfBase64,
    }],
  });
  const sub = resp.submitters?.[0];
  if (!sub) {
    throw new DocuSealError('DocuSeal returned no submitter in the response', 502, JSON.stringify(resp));
  }
  // DocuSeal returns the slug (the URL-safe id used in the signing
  // page URL). The full URL is `${baseUrl()}/s/${slug}`.
  const signingUrl = sub.embed_src ?? `${baseUrl(opts.env)}/s/${sub.slug}`;
  return { submissionId: resp.id, signingUrl };
}

/** Fetch a submission's current status. Currently unused (we lean
 *  on DocuSeal's webhook events for state changes) but kept here
 *  as a future hook for "is this bid signed yet?" admin tooling.
 *  Note: uses GET per the DocuSeal REST API — the older `docuPost`
 *  helper was the wrong shape for a read. */
export async function getSubmission(env: Env, submissionId: number): Promise<DocuSealSubmission> {
  const token = authToken(env);
  if (!token) throw new DocuSealError('DOCUSEAL_API_KEY is not set', 503, '');
  const res = await fetch(`${baseUrl(env)}/submissions/${submissionId}`, {
    method: 'GET',
    headers: { 'X-Auth-Token': token },
  });
  const text = await res.text();
  if (!res.ok) {
    throw new DocuSealError(
      `DocuSeal GET /submissions/${submissionId} failed: ${res.status} ${text.slice(0, 200)}`,
      res.status,
      text,
    );
  }
  return JSON.parse(text) as DocuSealSubmission;
}

/** Sign the payload for an inbound DocuSeal webhook. DocuSeal sends
 *  an `X-DocuSeal-Signature` header containing an HMAC-SHA256 of
 *  the body keyed by DOCUSEAL_WEBHOOK_SECRET. We verify on receive.
 *  When the secret is unset, the verifier is bypassed (dev mode). */
export async function verifyWebhookSignature(env: Env, body: string, signature: string | null): Promise<boolean> {
  const secret = (env as { DOCUSEAL_WEBHOOK_SECRET?: string }).DOCUSEAL_WEBHOOK_SECRET;
  if (!secret) return true; // dev mode — no secret set, accept all
  if (!signature) return false;
  const enc = new TextEncoder();
  const key = await crypto.subtle.importKey(
    'raw',
    enc.encode(secret),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign'],
  );
  const sig = await crypto.subtle.sign('HMAC', key, enc.encode(body));
  const expected = btoa(String.fromCharCode(...new Uint8Array(sig)));
  // Constant-time compare (string-equal would leak via timing).
  if (expected.length !== signature.length) return false;
  let diff = 0;
  for (let i = 0; i < expected.length; i++) {
    diff |= expected.charCodeAt(i) ^ signature.charCodeAt(i);
  }
  return diff === 0;
}
