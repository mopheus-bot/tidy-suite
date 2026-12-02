# DOCUSEAL.md — DocuSeal e-signature integration

> **Status (2026-08-19):** v1 e-sign provider for CONTRACTS + INVOICES.
> Shipped 2026-08-12 (commit `0668fbe`). The bid-signature surface
> (PR DocuSeal v1) was removed in M3.5 PR 1 (2026-08-19) — bids are bait
> (the pricing proposal), the contract is what gets signed. The
> underlying provider + the webhook handler + the emailLog type
> enum values stay; the `/api/bids/:id/send-for-signature` route is
> gone. Future: the contract e-sign surface will reuse this provider
> (the wrapper + the same `createBidSignatureRequest()` helper applies
> to a contract's PDF just as easily as a bid's). Native e-sign remains
> the v2 plan (v2 M0+ per `PRICING-DECISION-LOG.md` §1a).
> **Author:** Morgan Getkin (AI-assisted; AI-assisted)
> **Pairs with:** `DESIGN.md` §20 (e-sign) · `PRICING-DECISION-LOG.md` §1a (native e-sign is the v2 plan; DocuSeal is the v1 provider) · `BID-GENERATOR.md` (the bid is the wedge; e-sign is the next step after send)
> **Brand:** Tidy / TidySuite. Not TidySuite. No TidySuite monogram anywhere.
> **Audience:** Solo dev, future AI coding agents, future maintainers.
> **Distribution:** **INTERNAL** — not for client distribution.

---

## 0. Context

The bid wedge ends with "the customer signs the proposal." Everything before that — drafting, building, calculating, sending — is upstream. Once the customer signs, the bid becomes a contract and the work begins. Tidy v1 shipped with PDF generation and a shareable link (`/share/:token`); the missing piece is **collecting the signature**.

There are two ways to do e-sign in 2026:

1. **Hosted signing service** (DocuSeal, HelloSign, etc.) — the customer opens a 3rd-party-hosted signing page, types / draws their signature, and the service returns a signed PDF + a webhook event. Easy to ship, no PDF cryptography to maintain.
2. **Native e-sign** — Tidy hosts the signing page itself, renders the PDF in-browser with `pdf-lib`, captures the signature as an SVG path, burns it into the PDF, stores the signed artifact in R2. No third-party, no API cost, full ownership.

**The v1 provider is #1 with DocuSeal.** The v2 plan is #2 (native e-sign) per `PRICING-DECISION-LOG.md` §1a. **DocuSign is no longer in the plan** — fully removed from public-facing copy and design docs as of 2026-08-13. The comparison section on `pricing.html` still uses DocuSign as the pricing benchmark (it remains a fair pricing comparison: DocuSign Standard at $25/mo + $0.50/envelope vs. TidySuite e-sign at no per-envelope cost), but the underlying provider is DocuSeal.

**DocuSeal** is a self-hostable, MIT-licensed e-sign service. The TidySuite team runs a DocuSeal Cloud account (the API key + template ID + webhook secret live in `docs/tokens.txt`, which is git-ignored). When the native plan lands, we rip out the DocuSeal calls and the in-app UX is unchanged.

---

## 0.5 v1.0.x wrapper plan — Tidy-branded entry + confirmation

**Locked 2026-08-13** (see [`CUSTOMER-PORTAL.md`](./CUSTOMER-PORTAL.md) Phase 1 + Decisions 8-9). The v1.0.x release wraps this DocuSeal integration in a Tidy-branded customer-facing surface:

- **New entry:** `GET /share/:token/sign` — Tidy-branded page with a "Sign this proposal" button. The button POSTs to a new `POST /api/share/:token/create-submission` route, which calls `createBidSignatureRequest()` under the hood and returns DocuSeal's signing URL. The button then opens DocuSeal in the same tab.
- **New confirmation:** `GET /share/:token/signed` — DocuSeal redirects here on success. Tidy-branded "You're signed" page with a "View your bid" link back to the share page.
- **DocuSeal redirect URLs:** `createBidSignatureRequest()` gets `success_url` + `declined_url` params pointing at the new Tidy routes.
- **Bid-detail button unchanged:** the operator's "✍️ Send for signature" button on `/app/pipeline/bids/:id` keeps the existing flow (email goes directly to DocuSeal). The wrapper is the customer-facing path; the operator-facing path stays direct.

**This doc (§§1-9) remains the canonical spec for the underlying DocuSeal integration.** The wrapper reuses `lib/docuseal.ts` + the existing webhook handler + the Outbound view logging. Nothing in this doc is deprecated by the wrapper — only the customer-facing entry point changes. The wrapper's `/share/:token/sign` and `/share/:token/signed` routes get reused in CUSTOMER-PORTAL.md Phase 2 as the entry + confirmation for native e-sign (when DocuSeal is ripped out).

**Marketing stays quiet on the "sign on the Tidy portal" claim until the wrapper actually ships.** Current marketing copy ("E-sign (1 per signed bid)") is unchanged. See CUSTOMER-PORTAL.md Decision 1.

---

## 1. Architecture

```
┌─────────────────┐    POST /api/bids/:id/send-for-signature     ┌─────────────────┐
│ Operator clicks │  ─────────────────────────────────────────► │ bid-signature.ts│
│ "Send for       │                                              │                 │
│  signature"     │  1. Load bid + customer/prospect             │                 │
│  on bid detail  │  2. Validate: status, pdfR2Key, recipient    │                 │
└─────────────────┘  3. Fetch PDF from R2, base64-encode         │                 │
                      4. POST to DocuSeal: createBidSignatureRequest                  │
                      5. Log to emailLog (type: signature_request)                   │
                      6. Auto-promote draft → sent                                  │
                      7. Return { submissionId, signingUrl, recipient }              │
                      ◄─────────────────────────────                                │
                                                                                     │
                      8. Frontend opens signingUrl in new tab                        │
                                                                                     ▼
┌─────────────────┐    POST /api/docuseal-webhook                ┌─────────────────┐
│ DocuSeal events │  ─────────────────────────────────────────► │ docuseal-       │
│                 │  X-DocuSeal-Signature: HMAC-SHA256 of body   │ webhook.ts      │
│  submission.    │  → verify via DOCUSEAL_WEBHOOK_SECRET        │                 │
│   .created      │  → parse event_type, resolve bid from        │                 │
│   .completed    │    submission.external_id = "bid:{bidId}"    │                 │
│   .declined     │  → log to emailLog (type: signature_completed│                 │
│  submitter.     │    for completed events, signature_request   │                 │
│   .opened       │    otherwise)                                │                 │
│   .completed    │                                              │                 │
└─────────────────┘                                              └─────────────────┘
```

**Three moving parts:**

1. **`lib/docuseal.ts`** — DocuSeal REST API wrapper. `createBidSignatureRequest()` POSTs to `/submissions/pdf` with the bid PDF + recipient. `verifyWebhookSignature()` checks the HMAC.
2. **`routes/bid-signature.ts`** — `POST /api/bids/:id/send-for-signature`. The operator-facing entry point.
3. **`routes/docuseal-webhook.ts`** — `POST /api/docuseal-webhook`. DocuSeal's lifecycle event sink. Logs to `emailLog` so events show in `/app/outbound`.

M3.5 PR 1 (2026-08-19): the bid-signature route is **gone**.
The bid detail page no longer renders the "Send for signature" button.
The bid list popup + bid pipeline popup no longer surface the
"popup-send-for-signature" action. The right place for a signature
on a customer's engagement is on the **contract** (the binding
doc locked in via `convertProspectToCustomer` → `createContractFromWonBid()`),
not on the bid (the pricing proposal). Bids are bait. See §13.

---

## 2. Env vars

| Var | Type | Required | Where | Notes |
|---|---|---|---|---|
| `DOCUSEAL_API_KEY` | secret | yes | `wrangler secret put` | X-Auth-Token for the TidySuite team account (see `docs/tokens.txt`). When unset, the "Send for signature" button is disabled. |
| `DOCUSEAL_TEMPLATE_ID` | secret | yes | `wrangler secret put` | DocuSeal template ID — defines the PDF + the single-submitter signature field layout. Operator uploads the template once in the DocuSeal dashboard, pastes the ID. |
| `DOCUSEAL_WEBHOOK_SECRET` | secret | prod only | `wrangler secret put` | HMAC-SHA256 key DocuSeal uses to sign `/api/docuseal-webhook` payloads. **Unset = dev mode (signature bypassed).** Never deploy without it on prod. |
| `DOCUSEAL_BASE_URL` | public | no | wrangler.toml or secret | Override the DocuSeal API base. Defaults to `https://api.docuseal.com`. Set to the self-hosted URL when running on-prem. |

`.dev.vars.example` has the four vars documented with `#` comments — copy to `.dev.vars` (git-ignored) and fill in real values for local dev. The `wrangler.toml` "Secrets" section lists the four for the prod `wrangler secret put` flow.

---

## 3. Bid lifecycle impact

The "Send for signature" action is allowed on every status except `lost`. The route auto-promotes `draft → sent` on success so the operator doesn't have to do a separate "mark as sent" step.

| Bid status before | After `send-for-signature` | Why |
|---|---|---|
| `draft` | `sent` | Sending for signature implies the operator has shared the bid with the customer. |
| `sent` | `sent` (no change) | Already sent; e-sign is a reminder / formalization. |
| `viewed` | `viewed` (no change) | Customer has already opened the share link. E-sign is a re-prompt. |
| `won` | `won` (no change) | E-sign is the formality that turns a verbal yes into a signed contract. The bid is already won. |
| `lost` | **rejected 400** | Sending for signature on a dead bid would email the recipient about a bid the operator gave up on. Reopen as draft first. |

The bid list popup (`app-bids.ts`) and bid pipeline popup (`app-bids-pipeline.ts`) hide the "Send for signature" action for `lost` bids — consistent with the route. Lost bids must be reopened as draft first (the existing "Reopen as draft" button on the bid detail page).

---

## 4. The recipient

The route resolves the recipient from the bid's linked customer or prospect. The contact's `name` + `email` are pulled from whichever entity the bid points to:

```ts
if (bid.customerId) {
  recipientName = customer.contactName?.trim() || customer.name;
  recipientEmail = customer.contactEmail?.trim() ?? '';
} else if (bid.prospectId) {
  recipientName = prospect.contactName?.trim() || prospect.name;
  recipientEmail = prospect.contactEmail?.trim() ?? '';
}
```

The contact email is **required** — if the customer or prospect has no email, the route returns 400 `recipient_missing_email` with the hint "Add a contact email to the customer or prospect first."

The contact name falls back to the entity's own name if no contact name is set (so the DocuSeal signing page has *something* to address the recipient by, not just an empty string).

---

## 5. The DocuSeal template

The DocuSeal template is the "shape" of the signing experience. Operators configure it once in the DocuSeal dashboard. The requirements:

- **Single submitter** — Tidy sends to one recipient per bid (the customer or prospect). No counter-signers.
- **One signature field** — placed where the bid detail page renders the existing "Signature line" (a horizontal rule + "Signature: ____________ Date: __________" line at the bottom of the PDF).
- **PDF upload** — DocuSeal's `/submissions/pdf` endpoint accepts the bid's PDF as a base64-encoded blob in the request body. The `createBidSignatureRequest()` helper sends `documents: [{ name: 'bid.pdf', filebase64: ... }]` — the older `documents[base64]` shape for builds that expect it.

When the native e-sign ships (v2 M0+), this template gets replaced by an in-app signing page that renders the same PDF + captures a signature as an SVG path.

---

## 6. Webhook lifecycle

DocuSeal sends these events to `/api/docuseal-webhook`:

| Event | Tidy action |
|---|---|
| `submission.created` | log `signature_request` (defensive — we already log this on the POST that creates the submission) |
| `submitter.opened` | log `signature_request` (engagement signal; same type since the request is still pending) |
| `submitter.completed` | log `signature_completed` ✅ |
| `submission.completed` | log `signature_completed` (all submitters done) |
| `submission.declined` | log `signature_request` with a "declined" subject (we don't have a `declined` enum value, so it shows as the request still pending — operator can see the event in `/app/outbound` and follow up manually) |

The webhook route verifies the signature using `verifyWebhookSignature()` (HMAC-SHA256 keyed by `DOCUSEAL_WEBHOOK_SECRET`). On signature failure, the route returns 401 (DocuSeal will retry). On missing `data.submission` or missing `external_id` matching `bid:{bidId}`, the route returns 400 with a `no_submission` / `ignored: non_bid_submission` body — DocuSeal logs the 4xx as a delivery failure but doesn't retry.

**Idempotency:** the route doesn't dedupe events. If DocuSeal retries a `submitter.completed`, the operator will see two `signature_completed` rows in `/app/outbound`. For v1, this is acceptable — DocuSeal's retry policy is conservative and the dedupe would add a `emailLog.dedupeKey` column. Locked for v2.

---

## 7. The Outbound view integration

The signature events land in the same `emailLog` table as Resend-sent emails (bids, follow-ups, invoices, reminders). The `resendMessageId` column is **reused** for the DocuSeal submission ID — both are external service message IDs (Resend's are `re_xxx`, DocuSeal's are integers). One column, two sources.

The Outbound view (`app-outbound.ts`) shows the events in the same list with their own pill colors:

| Type | Label | Pill color |
|---|---|---|
| `bid_sent` | Bid sent | purple |
| `bid_followup` | Bid follow-up | gold |
| `reengage` | Re-engage | green |
| `invoice_sent` | Invoice sent | blue |
| `invoice_reminder` | Invoice reminder | rust |
| `welcome` | Welcome | purple |
| `beta_application` | Beta application | tan |
| `signature_request` | ✍️ Signature sent | indigo |
| `signature_completed` | ✅ Signed | green-deep |

The filter pills above the list let the operator scope to a single type (`/app/outbound?type=signature_completed` shows only the completed events). The bid link in each row jumps to `/app/pipeline/bids/:id` so the operator can see the bid context.

**Why the same list as emails:** the operator's mental model is "things I sent out" — bids, follow-ups, invoices, signature requests all belong to that bucket. Splitting signature events into a separate `/app/outbound/signatures` view would be premature; the dedupe with email keeps the count and the filter UX consistent.

---

## 8. Files

| File | Role |
|---|---|
| `app/src/lib/docuseal.ts` | DocuSeal REST API wrapper: `createBidSignatureRequest()`, `verifyWebhookSignature()`, `getSubmission()`. Type definitions (`DocuSealSubmitter`, `DocuSealSubmission`, `DocuSealError`). |
| `app/src/routes/bid-signature.ts` | `POST /api/bids/:id/send-for-signature`. The operator-facing entry point. |
| `app/src/routes/docuseal-webhook.ts` | `POST /api/docuseal-webhook`. DocuSeal's lifecycle event sink. |
| `app/src/routes/app-bid-detail.ts` | Renders the "Send for signature" button (disabled if DocuSeal isn't configured). |
| `app/src/routes/app-bids.ts` | Renders the bid list popup with the "Send for signature" action (hidden for `lost` bids). |
| `app/src/routes/app-bids-pipeline.ts` | Renders the pipeline popup with the same action. |
| `app/src/routes/app-outbound.ts` | The Outbound view — `EMAIL_TYPES` / `EMAIL_TYPE_LABEL` / `EMAIL_TYPE_PILL` include the two signature types. |
| `app/src/lib/env.ts` | `Env` interface includes the four `DOCUSEAL_*` fields. |
| `app/wrangler.toml` | Secrets section lists `DOCUSEAL_API_KEY`, `DOCUSEAL_TEMPLATE_ID`, `DOCUSEAL_WEBHOOK_SECRET`, `DOCUSEAL_BASE_URL`. |
| `app/.dev.vars.example` | Local dev template with the four vars. |

---

## 9. Open follow-ups (not blocking)

**DocuSeal-specific follow-ups (kept in this doc because they touch the DocuSeal integration):**

- **Dedupe webhook events** — add an `emailLog.dedupeKey` column (DocuSeal event ID + type) so a retry from DocuSeal doesn't create two rows. Migration + index. Should land before v1.0.x ships (so the wrapper's webhook traffic doesn't double-log).
- **Auto-bump bid status on `submission.completed`** — currently the webhook logs to emailLog but doesn't touch the bid. A reasonable next step is to bump the bid to `won` (or a new `signed` status) when the DocuSeal submission completes. Locks the "bid is signed" state in the bid record.

**Follow-ups that moved out of this doc to [`CUSTOMER-PORTAL.md`](./CUSTOMER-PORTAL.md):**

- **In-app signing page (native e-sign)** — was here as a v2 follow-up; now [`CUSTOMER-PORTAL.md`](./CUSTOMER-PORTAL.md) Phase 2 (v1.5). DocuSeal calls get ripped out; the route is replaced.
- **Per-org DocuSeal credentials (multi-tenant e-sign)** — was here as a v2+ follow-up; superseded by [`CUSTOMER-PORTAL.md`](./CUSTOMER-PORTAL.md) Phase 4 (org-level custom branding on the customer portal). The org's brand renders Tidy's portal in their own chrome; we don't need per-org DocuSeal accounts for that to work.
- **Wrapper entry / confirmation pages** — was implicit in the "operator sends, DocuSeal emails the customer" flow; now [`CUSTOMER-PORTAL.md`](./CUSTOMER-PORTAL.md) Phase 1 ships a Tidy-branded `/share/:token/sign` + `/share/:token/signed` pair on top of this DocuSeal integration.

---

## 10. Decisions locked

| # | Decision | Locked by | Date |
|---|---|---|---|
| 1 | **DocuSeal is the v1 e-sign provider** (wired up 2026-08-12, commit `0668fbe`). Native e-sign remains the v2 plan (v2 M0+ per `PRICING-DECISION-LOG.md` §1a). DocuSign is fully removed from public-facing copy and design docs as of 2026-08-13. | User 2026-08-12 (DocuSeal pick) + 2026-08-13 (DocuSign removal) | 2026-08-12 / 2026-08-13 |
| 2 | **Bid lifecycle: send-for-signature is allowed on every status except `lost`.** Auto-promotes `draft → sent` on success. | User 2026-08-12 (this PR) | 2026-08-12 |
| 3 | **Recipient resolution: customer/prospect contact name + email.** Contact email is required (400 if missing). Name falls back to the entity's own name. | User 2026-08-12 | 2026-08-12 |
| 4 | **Single shared DocuSeal account (TidySuite team).** Per-org DocuSeal credentials are a v2+ follow-up when multi-tenant e-sign is a real ask. | User 2026-08-12 | 2026-08-12 |
| 5 | **Outbound view shows signature events in the same list as emails.** `signature_request` + `signature_completed` are new `emailLog.type` enum values. No separate `/app/outbound/signatures` view in v1. | User 2026-08-12 (this PR) | 2026-08-12 |
| 6 | **Webhook signature verification bypassed when `DOCUSEAL_WEBHOOK_SECRET` is unset (dev mode only).** Never deploy without it on prod. | Locked prior | 2026-08-12 |
| 7 | **No dedupe on webhook events.** DocuSeal retries produce duplicate `emailLog` rows. Dedupe via `emailLog.dedupeKey` is a v2 follow-up. | Locked prior | 2026-08-12 |
| 8 | **v1.0.x ships a Tidy-branded wrapper on top of DocuSeal.** Customer-facing entry is `/share/:token/sign` (Tidy-branded) + post-sign confirmation is `/share/:token/signed` (Tidy-branded). Underlying provider is still DocuSeal. The wrapper is fully replaced by native e-sign in v1.5 (per `CUSTOMER-PORTAL.md` Phase 2). Marketing stays quiet on the "sign on the Tidy portal" claim until the wrapper actually ships. | User 2026-08-13 | 2026-08-13 |

---

## 11. Sign-off checklist

- [x] DocuSeal stopgap decided. Native e-sign is the v2 plan. *(locked 2026-08-12)*
- [x] `lib/docuseal.ts` API wrapper — `createBidSignatureRequest` + `verifyWebhookSignature`. *(shipped 2026-08-12)*
- [x] `routes/bid-signature.ts` — `POST /api/bids/:id/send-for-signature`. *(shipped 2026-08-12)*
- [x] `routes/docuseal-webhook.ts` — `POST /api/docuseal-webhook` with HMAC verification. *(shipped 2026-08-12)*
- [x] `app-bid-detail.ts` — "Send for signature" button + click handler. *(shipped 2026-08-12)*
- [x] `app-bids.ts` + `app-bids-pipeline.ts` — bid list / pipeline popup actions. *(shipped 2026-08-12)*
- [x] `app-outbound.ts` — `signature_request` + `signature_completed` in the type list with proper labels + pill colors. *(this PR — polish)*
- [x] `wrangler.toml` secrets section lists the four `DOCUSEAL_*` vars. *(this PR — polish)*
- [x] `.dev.vars.example` documents the four `DOCUSEAL_*` vars. *(this PR — polish)*
- [x] Bid status guard — `lost` bids are rejected (400 `bid_lost`). *(this PR — polish)*
- [x] Bid list popup consistency — "Send for signature" shows on drafts (the route auto-promotes). *(this PR — polish)*
- [ ] `getSubmission()` actually used somewhere (currently a future hook). *(v2+ when admin tooling needs "is this bid signed yet?")*
- [ ] Webhook event dedupe via `emailLog.dedupeKey`. *(before v1.0.x ships — see §9)*
- [ ] Auto-bump bid status on `submission.completed`. *(v2+ — see §9; superseded in v1.5 by native `bid_signatures` table per `CUSTOMER-PORTAL.md` Phase 2)*
- [ ] v1.0.x Tidy-branded wrapper — `/share/:token/sign` entry, `/share/:token/signed` confirmation, `success_url` + `declined_url` on `createBidSignatureRequest()`. *(see §0.5 + `CUSTOMER-PORTAL.md` Phase 1)*
- [ ] Native in-app signing page. *(v1.5 per `CUSTOMER-PORTAL.md` Phase 2; rip out DocuSeal calls in this phase)*
- [ ] Per-org DocuSeal credentials (multi-tenant e-sign). *(superseded by `CUSTOMER-PORTAL.md` Phase 4 — org-level custom branding on the customer portal)*

---

## 13. Bid signature removed (M3.5 PR 1, 2026-08-19)

**Locked 2026-08-19.** The bid-signature surface (`POST /api/bids/:id/send-for-signature`,
the `popup-send-for-signature` action in the bid popup + the bid detail page,
the H6.4 source-read test for the route, the `bid-signature.ts` route file)
is removed. Bids are bait: the bid is the pricing proposal, the
contract is the binding agreement.

**What stays:**
- `lib/docuseal.ts` (the API wrapper) — `createBidSignatureRequest()` is
  generic enough to work on a contract PDF too. The function name
  is misleading now (call it `createSignatureRequest()` in the next
  contract-signature PR); renaming is a follow-up.
- `routes/docuseal-webhook.ts` — the webhook handler is unchanged.
  The `signature_request` / `signature_completed` emailLog types
  apply to whichever entity triggers the signature (bid today,
  contract tomorrow).
- `routes/share-customer.ts` — the `/share/:token/sign` + `/share/:token/signed`
  Tidy-branded wrapper for the DocuSeal signing UI. Customer-portal
  Phase 1 work. The wrapper is the entry point for the contract e-sign
  surface too (the per-org `?token=` pattern carries over).
- `migrations/0028_email_log_signature_types.sql` + `migrations/0075_email_log_team_types.sql`
  — the `signature_request` / `signature_completed` enum values
  stay for the contract flow.
- `app-prospects-comms.ts` + `app-customers-comms.ts` — the
  Outbound view shows the signature event types. Same UI for
  contract vs bid signatures.

**What goes:**
- `routes/bid-signature.ts` — deleted.
- `src/__tests__/v2-m2-plus-h6-4-bid-signature-orgid.test.ts` — deleted
  (the route it tested is gone).
- `popup-send-for-signature` action in `lib/bid-popup.ts` +
  `app-bids-pipeline.ts` + `app-bids.ts` + `app-bid-detail.ts` —
  removed.
- `send-for-signature` button in `app-bid-detail.ts` — removed.
- `DesktopSecureContent-anchor` linked references to
  `bid-signature.ts` in `app/src/index.ts` — removed.
- `DOCUSEAL.md §3` (Bid lifecycle) header — replaced with this
  removal note.

**The contract e-sign follow-up (v1.0.x or v1.5):**
The contract auto-created by `convertProspectToCustomer` (per
`convertProspectToCustomer` PR4.4, the `contracts` table insert
with the won bid's line items) gets a "Send for signature" button
on the contract detail page. The route is `POST /api/contracts/:id/send-for-signature`
(mirroring the bid route's shape). The button is tier-gated to
Business+ (per the field-ops tier gate). The contract PDF is
generated from the contract's line items (the contract is the
frozen historical record, the bid is the live surface). The Ops
team approves the DocuSeal template for contracts (separate from
the bid template).

**The shared helper rename (PR DocuSeal cleanup, follow-up):**
`createBidSignatureRequest()` in `lib/docuseal.ts` should be renamed
to `createSignatureRequest()` (the helper is generic; the name's
"bid" prefix is now misleading). Trivial rename — `git mv`
the function + the import in `bid-signature.ts` (which is gone)
+ `share-customer.ts` (which still uses it). 1-line diff per caller.

## 12. Cross-references

- **[`CUSTOMER-PORTAL.md`](./CUSTOMER-PORTAL.md) — the authoritative customer-portal plan.** Phase 1 wraps this DocuSeal integration in a Tidy-branded surface (v1.0.x). Phase 2 rips DocuSeal out and ships native e-sign (v1.5). Phase 3+ builds the authenticated portal + corporate custom branding + public API. This doc remains the canonical spec for the underlying DocuSeal provider; the wrapper reuses `lib/docuseal.ts` + the webhook handler.
- `DESIGN.md` §20 — the e-sign plan (DocuSeal is the stopgap; native is the v2 plan, refined in `CUSTOMER-PORTAL.md`).
- `PRICING-DECISION-LOG.md` §1a — the native e-sign decision (the v2 plan is native, on every tier, 1 envelope per signed bid). DocuSign was the original v1 plan, replaced by DocuSeal on 2026-08-12 and fully removed from public-facing copy on 2026-08-13.
- `BID-GENERATOR.md` — the bid wedge; e-sign is the final step of the bid flow.
- `AGENTS.md` "Email architecture" — same per-org / per-user dispatch pattern could be applied to DocuSeal creds when multi-tenant lands (now superseded by `CUSTOMER-PORTAL.md` Phase 4 org branding).
- `app/src/lib/env.ts` — the `Env` interface; `DOCUSEAL_*` vars.
- `app/wrangler.toml` "Secrets" section — the prod `wrangler secret put` flow.
- `app/.dev.vars.example` — the local dev template.

---

**End of DocuSeal spec. Next step: v1.0.x wrapper per `CUSTOMER-PORTAL.md` Phase 1; then rip DocuSeal out in v1.5 per `CUSTOMER-PORTAL.md` Phase 2.**
