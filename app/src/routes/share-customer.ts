/**
 * /share/:token/sign + /share/:token/signed + /api/share/:token/create-submission
 *
 * Tidy-branded DocuSeal wrapper (CUSTOMER-PORTAL.md Phase 1, 2026-08-13).
 *
 * Today, a customer who wants to sign a Tidy-issued bid leaves Tidy.
 * They click the operator's "Send for signature" button, get an email,
 * open it, land on DocuSeal's hosted signing page, sign there, and
 * DocuSeal fires a webhook back to us. The signing moment is on a
 * third-party domain with third-party chrome.
 *
 * The wrapper replaces that with:
 *   1. GET /share/:token/sign  — Tidy-branded entry page. Renders the
 *      bid PDF inline + a single "Sign this proposal" button. The
 *      button POSTs to /api/share/:token/create-submission, which
 *      calls DocuSeal with `success_url` + `declined_url` pointing
 *      back to Tidy. DocuSeal redirects the customer to the matching
 *      Tidy URL when they're done.
 *   2. POST /api/share/:token/create-submission — server-side, calls
 *      lib/docuseal.createBidSignatureRequest() with the redirect
 *      URLs. Returns the DocuSeal signing URL.
 *   3. GET /share/:token/signed — Tidy-branded confirmation page.
 *      Shows "You're signed. The operator has been notified." with a
 *      "View your bid" link to /share/:token (read-only).
 *
 * Tier gate: none. The wrapper is on every bid the operator sends for
 * signature, regardless of tier. The customer's signing experience is
 * a free feature, baked into the operator's existing DocuSeal $20/mo
 * flat cost.
 *
 * What this doc REPLACES:
 *   - The operator-side /api/bids/:id/send-for-signature (PR DocuSeal,
 *     2026-08-12) still exists for the bid-detail "✍️ Send for
 *     signature" button. Both paths share lib/docuseal.ts.
 *   - The /share/:token PDF download (read-only) still exists.
 *
 * The wrapper reuses the /share/:token/sign and /share/:token/signed
 * routes in Phase 2 (native e-sign) — when DocuSeal is ripped out,
 * the same entry + confirmation pages host the native sign flow
 * instead.
 *
 * Mount: registered in src/index.ts at
 *   app.route('/share', shareCustomer)
 * which MUST be registered BEFORE `app.route('/share', share)` (the
 * latter contains /:token which would otherwise match `sign` and
 * `signed` as a token value).
 */
import { Hono } from 'hono';
import { and, eq, gt, isNull } from 'drizzle-orm';
import { getDb } from '../db/client';
import * as schema from '../db/schema';
import { generateId } from '../lib/auth-middleware';
import { createBidSignatureRequest, docusealConfigured, DocuSealError } from '../lib/docuseal';
import type { Env } from '../lib/env';

const shareCustomer = new Hono<{ Bindings: Env }>();

/** Resolves a share token to the bid it points to. Returns null on
 *  invalid / expired / revoked. */
async function resolveShareToken(env: Env, token: string) {
  if (!token || !/^[a-f0-9]{64}$/.test(token)) return null;
  const db = getDb(env.DB);
  const now = Date.now();
  const rows = await db
    .select()
    .from(schema.bidShareTokens)
    .where(
      and(
        eq(schema.bidShareTokens.token, token),
        isNull(schema.bidShareTokens.revokedAt),
        gt(schema.bidShareTokens.expiresAt, now)
      )
    )
    .limit(1);
  if (rows.length === 0) return null;
  const shareToken = rows[0]!;
  const bidRows = await db
    .select({
      id: schema.bids.id,
      orgId: schema.bids.orgId,
      title: schema.bids.title,
      pdfR2Key: schema.bids.pdfR2Key,
      status: schema.bids.status,
      customerId: schema.bids.customerId,
      prospectId: schema.bids.prospectId,
    })
    .from(schema.bids)
    .where(eq(schema.bids.id, shareToken.bidId))
    .limit(1);
  if (bidRows.length === 0) return null;
  return { shareToken, bid: bidRows[0]! };
}

/** Render the Tidy-branded handoff page. The page itself is
 *  self-contained (no shared renderShell — public, no auth) and
 *  follows the brand-voice: operator-centric, no implementation
 *  leakage, no DocuSeal mention on the visible surface. */
function renderHandoffPage(args: {
  bidTitle: string;
  token: string;
  pdfUrl: string;
  operatorName: string;
}): string {
  const { bidTitle, token, pdfUrl, operatorName } = args;
  // Tidy brand tokens. Mirrors the marketing site's CSS variables
  // (a subset — only the ones this page uses).
  const css = `
    :root {
      --ink: #241538;
      --ink-2: #2e1a45;
      --ink-3: #38234f;
      --paper: #F5EFE6;
      --paper-2: #D4CABA;
      --primary: #663399;
      --primary-deep: #4F2670;
      --primary-glow: rgba(102, 51, 153, 0.12);
      --on-primary: #FFFFFF;
      --success: #2d5a30;
      --danger: #8B0000;
      --serif: 'Fraunces', 'Iowan Old Style', Georgia, serif;
      --sans: 'Inter', system-ui, -apple-system, sans-serif;
    }
    * { box-sizing: border-box; }
    body {
      margin: 0;
      font-family: var(--sans);
      color: var(--ink);
      background: var(--ink);
      min-height: 100vh;
      line-height: 1.5;
    }
    .page {
      max-width: 1200px;
      margin: 0 auto;
      padding: 32px 24px 64px;
    }
    .topbar {
      display: flex;
      align-items: center;
      gap: 12px;
      margin-bottom: 32px;
    }
    .topbar-mark {
      font-family: var(--serif);
      font-size: 24px;
      font-weight: 600;
      color: var(--paper);
      letter-spacing: -0.02em;
    }
    .topbar-mark span { color: #E8B847; }
    .grid {
      display: grid;
      grid-template-columns: 1fr 360px;
      gap: 24px;
    }
    @media (max-width: 900px) {
      .grid { grid-template-columns: 1fr; }
    }
    .card {
      background: var(--paper);
      border-radius: 14px;
      padding: 24px;
      box-shadow: 0 8px 24px rgba(0, 0, 0, 0.25);
    }
    .pdf-frame {
      background: #fff;
      border-radius: 8px;
      border: 1px solid rgba(36, 21, 56, 0.18);
      overflow: hidden;
      min-height: 720px;
    }
    .pdf-frame iframe {
      display: block;
      width: 100%;
      height: 720px;
      border: 0;
    }
    h1 {
      font-family: var(--serif);
      font-size: 28px;
      font-weight: 600;
      margin: 0 0 8px;
      color: var(--ink);
    }
    .lede {
      color: rgba(36, 21, 56, 0.78);
      margin: 0 0 24px;
      font-size: 15px;
    }
    .panel-title {
      font-family: var(--serif);
      font-size: 18px;
      font-weight: 600;
      margin: 0 0 8px;
    }
    .panel-meta {
      color: rgba(36, 21, 56, 0.72);
      font-size: 14px;
      margin: 0 0 24px;
    }
    .cta {
      display: inline-block;
      width: 100%;
      padding: 16px 24px;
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
    .cta:hover {
      background: var(--primary-deep);
      transform: translateY(-1px);
      box-shadow: 0 4px 12px rgba(0, 0, 0, 0.2);
    }
    .cta:focus-visible {
      outline: 2px solid var(--primary);
      outline-offset: 3px;
    }
    .cta[disabled] {
      opacity: 0.5;
      cursor: not-allowed;
    }
    .secondary {
      display: inline-block;
      margin-top: 12px;
      color: rgba(36, 21, 56, 0.72);
      font-size: 13px;
      text-align: center;
      width: 100%;
    }
    .footer {
      margin-top: 48px;
      padding-top: 24px;
      border-top: 1px solid rgba(245, 239, 230, 0.12);
      color: rgba(245, 239, 230, 0.6);
      font-size: 13px;
      text-align: center;
    }
    .footer a { color: rgba(245, 239, 230, 0.85); }
    .badge {
      display: inline-block;
      padding: 2px 10px;
      border-radius: 9999px;
      background: rgba(167, 139, 250, 0.18);
      color: var(--primary);
      font-size: 12px;
      font-weight: 600;
      margin-bottom: 12px;
    }
    .back-link {
      color: rgba(245, 239, 230, 0.85);
      text-decoration: none;
      font-size: 14px;
      margin-left: auto;
    }
    .back-link:hover { text-decoration: underline; }
    .status { padding: 12px 16px; border-radius: 8px; margin-top: 16px; font-size: 14px; }
    .status-error { background: rgba(220, 38, 38, 0.15); color: #fecaca; }
    .status-info { background: rgba(102, 51, 153, 0.18); color: var(--paper); }
  `;
  // The visible "Sign this proposal" button is a real submit that
  // POSTs to /api/share/:token/create-submission. The endpoint
  // returns a JSON { signingUrl } (or 4xx error). On success the
  // page navigates the browser to the DocuSeal signing URL — which
  // lands the customer on DocuSeal's hosted signing page. DocuSeal's
  // success_url + declined_url point back to Tidy so the customer
  // returns to a Tidy-branded confirmation when done.
  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>${escapeHtml(bidTitle)} · Tidy</title>
  <link rel="preconnect" href="https://fonts.googleapis.com" />
  <link rel="preconnect" href="https://fonts.gstatic.com" crossorigin />
  <link href="https://fonts.googleapis.com/css2?family=Fraunces:wght@400;500;600&family=Inter:wght@400;500;600;700&display=swap" rel="stylesheet" />
  <style>${css}</style>
</head>
<body>
  <div class="page">
    <div class="topbar">
      <a class="topbar-mark" href="/">Tidy<span>OS</span></a>
      <a class="back-link" href="/share/${encodeURIComponent(token)}">View the proposal →</a>
    </div>

    <div class="grid">
      <div class="card">
        <h1>${escapeHtml(bidTitle)}</h1>
        <p class="lede">A proposal from ${escapeHtml(operatorName)}. Review the full document, then sign.</p>
        <div class="pdf-frame">
          <iframe src="${escapeHtml(pdfUrl)}" title="${escapeHtml(bidTitle)}"></iframe>
        </div>
      </div>

      <div class="card">
        <span class="badge">E-SIGN</span>
        <h2 class="panel-title">Ready to sign?</h2>
        <p class="panel-meta">
          Click below to open the secure signing step. You'll type your name
          and confirm — that's the whole flow. A copy of the signed PDF is
          emailed to both parties.
        </p>
        <form id="sign-form" method="post" action="/api/share/${encodeURIComponent(token)}/create-submission">
          <button id="sign-btn" type="submit" class="cta">Sign this proposal →</button>
        </form>
        <div id="sign-status"></div>
        <p class="secondary">
          Have a question? <a href="/share/${encodeURIComponent(token)}" style="color: var(--primary);">View the proposal</a>
          and reply to the operator's email.
        </p>
      </div>
    </div>

    <div class="footer">
      Powered by <a href="https://tidyhq.app">Tidy</a> · the bidding engine all cleaning companies actually want.
    </div>
  </div>

  <script>
    (function() {
      var form = document.getElementById('sign-form');
      var btn = document.getElementById('sign-btn');
      var status = document.getElementById('sign-status');
      if (!form) return;
      form.addEventListener('submit', function(e) {
        e.preventDefault();
        btn.disabled = true;
        btn.textContent = 'Opening secure signing…';
        status.innerHTML = "<div class=\"status status-info\">Hang tight — we're opening the signing step.</div>";
        fetch(form.action, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({})
        }).then(function(r) {
          return r.json().then(function(body) { return { ok: r.ok, body: body }; });
        }).then(function(res) {
          if (res.ok && res.body && res.body.signingUrl) {
            // The DocuSeal signing URL — opens in the same tab so
            // success_url/declined_url can redirect the customer back
            // to /share/:token/signed on the Tidy domain.
            window.location.href = res.body.signingUrl;
          } else {
            btn.disabled = false;
            btn.textContent = 'Sign this proposal →';
            var msg = (res.body && (res.body.message || res.body.error)) || 'Could not open the signing step. Please try again.';
            status.innerHTML = '<div class="status status-error">' + msg + '</div>';
          }
        }).catch(function(err) {
          btn.disabled = false;
          btn.textContent = 'Sign this proposal →';
          status.innerHTML = '<div class="status status-error">Network error. Please try again.</div>';
        });
      });
    })();
  </script>
</body>
</html>`;
}

/** Tidy-branded "You're signed" page (or "Signing cancelled" for
 *  the declined URL). DocuSeal's success_url points here on a
 *  successful sign; declined_url points to the cancelled variant. */
function renderSignedPage(args: { bidTitle: string; token: string; outcome: 'signed' | 'cancelled' }): string {
  const { bidTitle, token, outcome } = args;
  const css = `
    :root {
      --ink: #241538;
      --paper: #F5EFE6;
      --primary: #663399;
      --primary-deep: #4F2670;
      --on-primary: #FFFFFF;
      --success: #2d5a30;
      --serif: 'Fraunces', 'Iowan Old Style', Georgia, serif;
      --sans: 'Inter', system-ui, -apple-system, sans-serif;
    }
    * { box-sizing: border-box; }
    body {
      margin: 0;
      font-family: var(--sans);
      color: var(--ink);
      background: var(--ink);
      min-height: 100vh;
      line-height: 1.5;
      display: flex;
      align-items: center;
      justify-content: center;
      padding: 24px;
    }
    .card {
      background: var(--paper);
      border-radius: 18px;
      padding: 48px 40px;
      max-width: 520px;
      width: 100%;
      box-shadow: 0 12px 32px rgba(0, 0, 0, 0.3);
      text-align: center;
    }
    .mark {
      font-family: var(--serif);
      font-size: 28px;
      font-weight: 600;
      color: var(--ink);
      margin-bottom: 24px;
    }
    .mark span { color: #E8B847; }
    h1 {
      font-family: var(--serif);
      font-size: 32px;
      font-weight: 600;
      margin: 0 0 12px;
    }
    .lede {
      color: rgba(36, 21, 56, 0.78);
      font-size: 16px;
      margin: 0 0 32px;
    }
    .icon {
      width: 64px;
      height: 64px;
      border-radius: 50%;
      margin: 0 auto 24px;
      display: flex;
      align-items: center;
      justify-content: center;
    }
    .icon-success { background: rgba(45, 90, 48, 0.15); color: var(--success); }
    .icon-cancelled { background: rgba(36, 21, 56, 0.12); color: var(--ink); }
    .icon svg { width: 32px; height: 32px; }
    .btn {
      display: inline-block;
      padding: 14px 28px;
      background: var(--primary);
      color: var(--on-primary);
      border: 0;
      border-radius: 9999px;
      font-family: var(--sans);
      font-size: 15px;
      font-weight: 600;
      text-decoration: none;
      transition: background 120ms ease, transform 120ms ease;
    }
    .btn:hover { background: var(--primary-deep); transform: translateY(-1px); }
    .footer {
      margin-top: 32px;
      color: rgba(36, 21, 56, 0.6);
      font-size: 13px;
    }
  `;
  const isSigned = outcome === 'signed';
  const title = isSigned ? "You're signed." : 'Signing cancelled.';
  const lede = isSigned
    ? `Thanks. The operator has been notified and a copy of the signed proposal will be on its way to your inbox.`
    : `No worries — you can come back to the proposal any time and try again, or reply to the operator's email with questions.`;
  const iconHtml = isSigned
    ? `<div class="icon icon-success"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"><polyline points="20 6 9 17 4 12"/></svg></div>`
    : `<div class="icon icon-cancelled"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"><line x1="18" y1="6" x2="6" y2="18"/><line x1="6" y1="6" x2="18" y2="18"/></svg></div>`;
  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>${escapeHtml(title)} · Tidy</title>
  <link rel="preconnect" href="https://fonts.googleapis.com" />
  <link rel="preconnect" href="https://fonts.gstatic.com" crossorigin />
  <link href="https://fonts.googleapis.com/css2?family=Fraunces:wght@400;500;600&family=Inter:wght@400;500;600;700&display=swap" rel="stylesheet" />
  <style>${css}</style>
</head>
<body>
  <div class="card">
    <div class="mark">Tidy<span>OS</span></div>
    ${iconHtml}
    <h1>${escapeHtml(title)}</h1>
    <p class="lede">${escapeHtml(lede)}</p>
    <a class="btn" href="/share/${encodeURIComponent(token)}">View your bid →</a>
    <p class="footer">${escapeHtml(bidTitle)}</p>
  </div>
</body>
</html>`;
}

function escapeHtml(s: string): string {
  return s
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

/** GET /share/:token/sign — the Tidy-branded handoff page. */
shareCustomer.get('/:token/sign', async (c) => {
  const token = c.req.param('token');
  const resolved = await resolveShareToken(c.env, token);
  if (!resolved) {
    return c.html(
      renderSignedPage({ bidTitle: 'This proposal', token: token || '', outcome: 'cancelled' }),
      404,
      { 'Cache-Control': 'no-store' }
    );
  }
  // We don't have the operator's name on hand (would need to JOIN
  // organizations). For now, use a generic "the operator" + the
  // customer/prospect name. Phase 2 (native e-sign) can JOIN this
  // out and use the real org name.
  const operatorName = 'your operator';
  const pdfUrl = `/share/${encodeURIComponent(token)}`;
  return c.html(
    renderHandoffPage({
      bidTitle: resolved.bid.title,
      token,
      pdfUrl,
      operatorName,
    }),
    200,
    { 'Cache-Control': 'no-store' }
  );
});

/** GET /share/:token/signed — Tidy-branded confirmation page.
 *  DocuSeal redirects here on success (success_url).
 *  We also accept ?cancelled=1 for the declined case (declined_url). */
shareCustomer.get('/:token/signed', async (c) => {
  const token = c.req.param('token');
  const outcome: 'signed' | 'cancelled' = c.req.query('cancelled') === '1' ? 'cancelled' : 'signed';
  // We don't need to resolve the token to render this page (the
  // status is already determined by which URL DocuSeal hit). But if
  // the token is bogus, we still want a friendly page.
  const resolved = await resolveShareToken(c.env, token);
  const title = resolved?.bid.title ?? 'Your proposal';
  return c.html(
    renderSignedPage({ bidTitle: title, token, outcome }),
    200,
    { 'Cache-Control': 'no-store' }
  );
});

/** POST /api/share/:token/create-submission — server-side, calls
 *  DocuSeal with success_url + declined_url pointing back to Tidy.
 *  Returns the DocuSeal signing URL. */
shareCustomer.post('/:token/create-submission', async (c) => {
  const token = c.req.param('token');
  const resolved = await resolveShareToken(c.env, token);
  if (!resolved) {
    return c.json({ error: 'token_invalid', message: 'This link has expired or been revoked.' }, 404);
  }
  if (!docusealConfigured(c.env)) {
    return c.json({
      error: 'docuseal_not_configured',
      message: 'E-sign is not configured for this proposal. Email the operator.',
    }, 503);
  }
  const bid = resolved.bid;
  if (!bid.pdfR2Key) {
    return c.json({ error: 'pdf_required', message: 'No PDF is available for this bid.' }, 400);
  }
  if (bid.status === 'lost') {
    return c.json({ error: 'bid_lost', message: 'This bid is no longer active.' }, 400);
  }

  // Resolve the recipient.
  let recipientName = '';
  let recipientEmail = '';
  const db = getDb(c.env.DB);
  if (bid.customerId) {
    const cRow = await db
      .select({ name: schema.customers.name, contactName: schema.customers.contactName, contactEmail: schema.customers.contactEmail })
      .from(schema.customers)
      .where(eq(schema.customers.id, bid.customerId))
      .limit(1);
    const cust = cRow[0];
    if (cust) {
      recipientName = cust.contactName?.trim() || cust.name;
      recipientEmail = cust.contactEmail?.trim() ?? '';
    }
  } else if (bid.prospectId) {
    const pRow = await db
      .select({ name: schema.prospects.name, contactName: schema.prospects.contactName, contactEmail: schema.prospects.contactEmail })
      .from(schema.prospects)
      .where(eq(schema.prospects.id, bid.prospectId))
      .limit(1);
    const p = pRow[0];
    if (p) {
      recipientName = p.contactName?.trim() || p.name;
      recipientEmail = p.contactEmail?.trim() ?? '';
    }
  }
  if (!recipientEmail) {
    return c.json({ error: 'recipient_missing_email', message: 'No recipient email on this proposal. Email the operator.' }, 400);
  }

  // Fetch the PDF.
  const r2 = c.env.TIDY_ASSETS;
  if (!r2) {
    return c.json({ error: 'storage_unavailable' }, 503);
  }
  const r2obj = await r2.get(bid.pdfR2Key);
  if (!r2obj) {
    return c.json({ error: 'pdf_missing', message: 'The PDF is no longer available.' }, 500);
  }
  const pdfBytes = await r2obj.arrayBuffer();
  const pdfBase64 = btoa(String.fromCharCode(...new Uint8Array(pdfBytes)));

  // Build the email subject + body. The body is sent by DocuSeal
  // when it emails the customer. We DON'T want DocuSeal to send
  // the email in this path — the customer already opened the
  // Tidy-branded handoff page and clicked the button. They don't
  // need DocuSeal to email them again. But DocuSeal's `send_email`
  // flag is required for the API to accept the submission; we set
  // it to true and accept that DocuSeal will email. The first
  // email is a duplicate of "you have a proposal to sign" but
  // it's the cost of using DocuSeal's hosted flow. (Phase 2
  // native e-sign removes the email entirely.)
  const subject = `Please sign: ${bid.title}`;
  const body = [
    `Hi ${recipientName},`,
    '',
    `Please review and sign the proposal for ${bid.title}.`,
    '',
    'Thanks,',
    'Tidy',
  ].join('\n');

  // success_url + declined_url point back to Tidy. DocuSeal hits
  // these when the customer finishes or declines. We pass them at
  // the submitter level (per the DocuSeal REST API). The URLs are
  // relative so they work in any environment (dev, staging, prod).
  // DocuSeal's hosted UI accepts relative paths and redirects to
  // them via the browser.
  const successUrl = `/share/${encodeURIComponent(token)}/signed`;
  const declinedUrl = `/share/${encodeURIComponent(token)}/signed?cancelled=1`;

  let result;
  try {
    result = await createBidSignatureRequest({
      env: c.env,
      pdfBase64,
      signerName: recipientName,
      signerEmail: recipientEmail,
      subject,
      body,
      externalId: `bid:${bid.id}`,
      successUrl,
      declinedUrl,
    });
  } catch (err) {
    const status = err instanceof DocuSealError ? err.statusCode : 502;
    const message = err instanceof Error ? err.message : 'DocuSeal request failed';
    return c.json({ error: 'docuseal_error', message, status }, 500);
  }

  // Log the signature request to emailLog so it lands in Outbound
  // next to bid-sent.
  await db.insert(schema.emailLog).values({
    id: generateId(),
    orgId: bid.orgId,
    customerId: bid.customerId ?? null,
    prospectId: bid.prospectId ?? null,
    bidId: bid.id,
    type: 'signature_request',
    subject,
    resendMessageId: String(result.submissionId),
    sentAt: new Date(),
  });

  return c.json({
    ok: true,
    submissionId: result.submissionId,
    signingUrl: result.signingUrl,
  });
});

export default shareCustomer;
