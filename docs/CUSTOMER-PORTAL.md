# CUSTOMER-PORTAL.md — Tidy-branded customer experience

> **Status (2026-08-13):** **Phase 1 (Tidy-branded DocuSeal wrapper) SHIPPED** (commit pending; types clean, 646 tests pass). Phases 2-5 (native e-sign, authenticated portal, custom branding, public REST API) still planned — Phases 2-3 deferred per "wait on AI" direction 2026-08-13.
> **Author:** Morgan Getkin (with user sign-off)
> **Pairs with:** `DOCUSEAL.md` (the v1 stopgap this plan wraps + replaces) · `DESIGN.md` §20 (e-sign plan, gets a cross-ref) · `V2-PLAN.md` M1 (the customer portal milestone, scope refined here) · `PRICING-DECISION-LOG.md` §1a (the deferred sign UI on the share page, now gets a v1.0.x path) · `BID-GENERATOR.md` §11.36 (customer-portal bid acceptance)
> **Brand:** TidySuite. TidySuite product. Own brand. No the authoring agent monogram anywhere.
> **Audience:** Solo dev, future AI coding agents, future maintainers, design partners reviewing the v1.5 build.
> **Distribution:** **INTERNAL** — not for client distribution. Design partners see the result, not this doc.

---

## 0. Why this doc exists

Today, a customer who wants to sign a Tidy-issued bid leaves Tidy. They click the operator's "Send for signature" button, get an email, open it, land on **DocuSeal's hosted signing page**, sign there, and DocuSeal fires a webhook back to us. The signing moment is on a third-party domain with third-party chrome. The webhook tells us it happened, but the experience isn't ours.

That's a real product gap. For Solo and Pro operators it's tolerable (small customers, low stakes). For Business and Corporate — the tiers where we're selling "branded share links + the morning brief + concierge support + custom everything" — the customer signing on a third-party page breaks the illusion. And for Corporate specifically, it's an active sales objection: an enterprise cleaning company doesn't want their customers signing on a Tidy-branded-by-someone-else page.

**The plan:** ship a Tidy-branded wrapper on top of DocuSeal in v1.0.x (so the customer never leaves `tidyhq.app` for the marketing claim to be true), then rip DocuSeal out entirely in v1.5 and ship native e-sign in the browser. After v1.5, build out the authenticated customer portal (v2 M1) with corporate custom branding + a public API for custom site integration.

**The "stay quiet" directive:** we do NOT update marketing copy to claim "sign on the Tidy portal" until the v1.0.x wrapper actually ships. Today's marketing says "E-sign (1 per signed bid)" and that's still accurate. The wrapper changes the *customer experience*; the *commercial model* is unchanged.

---

## 1. Decisions locked

| # | Decision | Locked by | Date |
|---|---|---|---|
| 1 | **Stay quiet on the "sign on the Tidy portal" marketing claim until v1.0.x wrapper actually ships.** No changes to pricing.html / index.html / trial.html. The current "E-sign (1 per signed bid)" copy stays. | User 2026-08-13 | 2026-08-13 |
| 2 | **v1.0.x ships a Tidy-branded wrapper on top of DocuSeal.** Customer stays on `tidyhq.app` for the marketing claim. Underlying provider is still DocuSeal. | User 2026-08-13 | 2026-08-13 |
| 3 | **v1.5 rips DocuSeal out and ships native in-browser e-sign** (pdf-lib render + SVG signature capture + R2-stored signed PDF + audit trail). | User 2026-08-13 | 2026-08-13 |
| 4 | **v2 M1 (lite) ships the authenticated customer portal** — magic-link auth, dashboard (bids + invoices + services), message thread. | User 2026-08-13 | 2026-08-13 |
| 5 | **v2+ ships Corporate-tier custom branding on the customer portal** — logo, color, wording overrides, plus an `.html` template drop for fully custom layouts. | User 2026-08-13 | 2026-08-13 |
| 6 | **v2+ ships a public REST API for custom site integration** — per-org API key, scoped endpoints, webhooks for downstream systems. | User 2026-08-13 | 2026-08-13 |
| 7 | **One customer portal plan doc, not scattered** — this doc supersedes the customer-portal scope in `V2-PLAN.md` M1 and the v2 follow-ups in `DESIGN.md` §20.0. Those docs get cross-refs added. | User 2026-08-13 | 2026-08-13 |
| 8 | **Phase 1 wrapper choice: handoff interstitial (Option B from §6.1).** Tidy-branded `/share/:token/sign` page with a "Sign this proposal" button; the button opens DocuSeal in the same tab; DocuSeal redirects to `/share/:token/signed` on success. No iframe, no hybrid polling. | User 2026-08-13 | 2026-08-13 |
| 9 | **Phase 1 is worth shipping despite being replaced by Phase 2.** The wrapper's routes (`/share/:token/sign`, `/share/:token/signed`) are reused by Phase 2 as the entry + confirmation pages for native e-sign. Nothing is throwaway. | User 2026-08-13 | 2026-08-13 |
| 10 | **Phase 3 multi-org email edge case: "first match" + iterate later.** When a customer's email is the contact for multiple operator orgs, the customer gets one magic link per org they're a contact for. The "pick which org" picker UX is a v2-full polish. | User 2026-08-13 | 2026-08-13 |
| 11 | **Phase 4 sandbox model: sandboxed iframe + `postMessage` from parent.** Org-supplied HTML runs in an iframe with `sandbox="allow-same-origin"` (no `allow-scripts`, no `allow-top-navigation`). All dynamic data (bids, invoices, messages) is injected via `postMessage` from the parent Tidy page. Tidy branding is the default; custom HTML is opt-in Corporate only. | User 2026-08-13 (security-first directive) | 2026-08-13 |
| 12 | **Phase 5 API v1 scope: office-side only.** Endpoints cover bids, invoices, customers, and signatures — no crew-side features (scheduling, timekeeping, checklists). Crew-side is a separate API v2 if/when a real B2B customer asks. | User 2026-08-13 | 2026-08-13 |

---

## 2. Phase breakdown

### Phase 1 — v1.0.x: Tidy-branded wrapper over DocuSeal

**SHIPPED 2026-08-13** (commit pending; types clean, 646 tests pass).

**Goal:** the customer never sees `docuseal.com`. They see a Tidy-branded handoff page on `/share/:token/sign` and a Tidy-branded "You're signed" confirmation page on `/share/:token/signed`. The signing moment itself is rendered inside a Tidy-controlled surface (handoff interstitial — Decision 8).

**Scope:**

- **New page:** `app/src/routes/share-sign.ts` — `GET /share/:token/sign`. Renders the bid PDF inline (same renderer as `/share/:token`) plus a Tidy-branded CTA panel. The panel has a single "Sign this proposal" button.
- **New route:** `POST /api/share/:token/create-submission` — server-side, takes the share token, resolves the bid + recipient, calls `lib/docuseal.createBidSignatureRequest()`, returns the DocuSeal signing URL. **This replaces the operator-side `/api/bids/:id/send-for-signature` for the share-link flow** (operator path stays for the bid-detail button — both paths share `lib/docuseal.ts`).
- **New page:** `app/src/routes/share-signed.ts` — `GET /share/:token/signed`. DocuSeal redirects here after signing. Shows "You're signed. The operator has been notified." Branded, friendly, with a "View your bid" link to `/share/:token` (read-only).
- **DocuSeal redirect URL config:** the `createBidSignatureRequest()` helper gets a `success_url` + `declined_url` param so DocuSeal knows where to send the customer back.
- **Wrapper choice (decision needed, see §6.1):** iframe the DocuSeal signing page inside `/share/:token/sign`, OR handoff interstitial with a button that opens DocuSeal in a new tab. My lean: **handoff interstitial** — simpler, no iframe cross-origin issues, transparent "you're about to enter a secure signing step" UX.

**Files:**

- `app/src/routes/share-customer.ts` (new) — wrapper routes (sign entry + signed confirmation + create-submission API)
- `app/src/lib/docuseal.ts` (edit) — `createBidSignatureRequest()` accepts `successUrl` + `declinedUrl` (passed at the submitter level per DocuSeal's REST API)
- `app/src/index.ts` (edit) — mount the wrapper BEFORE the existing /:token catch-all
- `docs/CUSTOMER-PORTAL.md` (edit) — this doc, log Phase 1 shipped
- `docs/DOCUSEAL.md` (already updated 2026-08-13 with §"v0.5 v1.0.x wrapper plan" — the actual file paths here are slightly different but the wrapper shape matches)

**Effort:** 3-5 days. One engineer. The DocuSeal API is already wired (`lib/docuseal.ts`); the work is the share-page route, the new entry point, and the redirect config.

**What ships to design partners:** "Your customers sign on a Tidy-branded page." Marketing copy stays unchanged (per Decision 1) until this actually lands in production.

**Risk:** DocuSeal may not allow iframe embedding (X-Frame-Options or CSP). If iframe fails, the handoff interstitial is the fallback and we ship that instead. **Mitigation: build the handoff interstitial first; iframe is a stretch goal if DocuSeal's CSP allows it.**

---

### Phase 2 — v1.5: Native in-browser e-sign

**Goal:** the customer signs in Tidy's browser, on Tidy's domain, with a signature captured as an SVG path. The signed PDF is generated server-side with `pdf-lib`, stored in R2, audit-trailed, and the bid status flips `viewed → signed`.

**Scope:**

- **New table:** `bid_signatures` — `id`, `bidId`, `shareTokenId`, `signerName`, `signerEmail`, `signatureSvgPath` (text), `signedAt`, `ipAddress`, `userAgent`, `pdfR2Key` (signed artifact).
- **New route:** `POST /api/share/:token/sign` — accepts `{ signerName, "I agree" checkbox, signatureSvgPath }`, validates, inserts the row, generates the signed PDF, stores it, fires the status change + the operator's "your bid got signed" email.
- **New page:** `app/src/routes/share-sign-native.ts` — replaces Phase 1's `share-sign.ts` (or runs as an A/B). Renders the PDF via `pdf-lib` (or `pdf.js` for the view layer, `pdf-lib` for the burn step), shows the signature canvas (HTML5 canvas + `pointerdown`/`pointermove`/`pointerup` → SVG path), the "I agree" checkbox, the name input, and a "Sign this proposal" button.
- **PDF burn step:** server-side, using `pdf-lib` (already in the dependency tree per `DESIGN.md §5` — "PDF generation via pdf-lib" is the v1 path). Read the existing bid PDF from R2, add a new page (or overlay) with the signature SVG, add an audit trail page (signer name, signed-at timestamp, IP, hash of the source PDF), upload the signed PDF to R2, update `bid_signatures.pdfR2Key`.
- **Audit trail:** every signature event gets a row in `bid_audit_log` (new table) with type, actor (customer IP + UA hash), timestamp, prev hash, current hash — chain-of-custody for ESIGN/UETA compliance. Hash chain is SHA-256 of `prev_hash + canonical_event_json`.
- **Bid status lifecycle:** `viewed → signed` on the `POST /sign` success. Operator sees the signed PDF + the audit log on the bid detail page.
- **Webhook retirement:** `routes/docuseal-webhook.ts` and `lib/docuseal.ts` get removed in this phase. Email-log types `signature_request` + `signature_completed` get folded into a new `bid_signed` type. Outbound view (per `app-outbound.ts`) gets the new pill.
- **Free-tier path:** today Free users print + sign + scan (per `DESIGN.md §20.0`). After Phase 2, Free users get the same native sign UI — no per-envelope cost to us, no DocuSeal dependency.

**Files:**

- `app/src/routes/share-sign-native.ts` (new)
- `app/src/routes/api-share-sign.ts` (new) — POST endpoint
- `app/src/lib/signature-capture.ts` (new) — pointer events → SVG path
- `app/src/lib/pdf-burn.ts` (new) — pdf-lib burn: read source PDF, overlay signature, add audit page, write to R2
- `app/src/lib/audit-chain.ts` (new) — append-only log with hash chain
- `migrations/0042_bid_signatures.sql` (new) — schema
- `migrations/0043_bid_audit_log.sql` (new) — schema
- `app/src/routes/app-bid-detail.ts` (edit) — render signed PDF + audit trail panel
- `app/src/routes/app-outbound.ts` (edit) — fold `signature_*` into `bid_signed`
- `app/src/routes/docuseal-webhook.ts` (delete)
- `app/src/routes/bid-signature.ts` (delete — operator-side path replaced by share-page native flow)
- `app/src/lib/docuseal.ts` (delete)
- `docs/DOCUSEAL.md` (rewrite — becomes historical, doc is no longer the canonical e-sign spec; this doc replaces it)
- `docs/PRICING-DECISION-LOG.md §1a` (edit — flip "deferred" to "shipped in v1.5")

**Effort:** 2-3 weeks. One engineer, but this is the highest-complexity phase (PDF burn + audit chain + UX of signature capture + ESIGN/UETA compliance review).

**What ships:** "Your customers sign on a Tidy-branded page, on Tidy's domain, with a cryptographic audit trail." Marketing can finally claim native e-sign with confidence. Pricing-tier copy gets the brand back: "Native e-sign (1 per signed bid)" on every tier.

**Risk:** ESIGN/UETA compliance review. Self-baked e-sign is regulated in the US; the audit-trail design needs to satisfy "intent to sign" + "association of signature with record" + "record integrity" + "signer attribution." **Mitigation: hire outside counsel for a 1-hour review of the audit-chain design before v1.5 ships. ~$500-1,000.** The chain design (hash-linked events + signer IP/UA + signed PDF + audit-trail page embedded in the PDF) is the standard pattern; this is a known-good approach, but a legal sign-off protects the product.

---

### Phase 3 — v2 M1 (lite): Authenticated customer portal

**Goal:** the customer creates a passwordless account (magic link), logs in, sees their bid history + invoice list + service schedule, can message the operator, can pay an invoice. No DocuSeal in this phase — the customer uses Phase 2's native sign flow, which is unauthenticated (share token) and is the wedge into the authenticated portal.

**Scope:**

- **New table:** `customer_portal_sessions` — `id`, `customerId`, `magicTokenHash`, `expiresAt`, `lastSeenAt`, `ipAddress`. Magic links expire in 15 min; sessions expire in 30 days idle.
- **New table:** `customer_messages` — `id`, `customerId`, `operatorUserId`, `threadId`, `body`, `sentBy` ('customer' | 'operator'), `sentAt`, `readAt`. Threaded by `threadId` (one thread per customer-org pair, per the v2 M1 spec).
- **New route group:** `/portal/*` — `/portal/login` (email entry → magic link), `/portal/verify` (token verify → session cookie), `/portal/dashboard` (overview), `/portal/bids` (bid history with status), `/portal/invoices` (invoice list with pay links), `/portal/messages` (threaded messages), `/portal/services` (active service schedule, deferred — read-only in v2 M1 lite).
- **Magic link flow:** customer enters email on `/portal/login` → we look up the linked customer records by contact email → if exactly one match, send magic link → customer clicks → session cookie set. If multiple matches (e.g. customer's email is the contact for 3 different operator orgs), show a "pick which one" page. (This is a known edge case per `V2-PLAN.md M1` — handle in v2 M1 lite, not deferred.)
- **Pay link integration:** invoices have a "Pay" button that hits Stripe's payment link (we already use Stripe per the team subscription flow; per-customer payment links are a separate Stripe object — `payment_links` API). For v2 M1 lite, this is a server-generated Stripe Payment Link, not a Stripe Customer Portal session. Customer Portal sessions (with saved cards, autopay) come in v2 full.
- **Message thread:** simple in-app messaging. Email notification on new message (so the operator gets a "new customer message" email and the customer gets a "new operator message" email). Polling for new messages every 30s when the tab is open; SSE upgrade deferred to v2 full.
- **Service schedule (lite):** read-only view of the customer's recurring services — what days they get cleaned, who the crew is, when the next visit is. No "request service" in v2 M1 lite — that's v2 full.

**Files:**

- `app/src/routes/portal-login.ts` (new)
- `app/src/routes/portal-verify.ts` (new)
- `app/src/routes/portal-dashboard.ts` (new)
- `app/src/routes/portal-bids.ts` (new)
- `app/src/routes/portal-invoices.ts` (new)
- `app/src/routes/portal-messages.ts` (new)
- `app/src/routes/portal-services.ts` (new)
- `app/src/routes/api-portal-*.ts` (new — POST endpoints for messages, magic link requests, pay link generation)
- `app/src/lib/portal-auth.ts` (new) — magic link issue/verify, session cookie management
- `app/src/lib/messages.ts` (new) — thread read/write
- `migrations/0044_customer_portal_sessions.sql` (new)
- `migrations/0045_customer_messages.sql` (new)
- `app/src/lib/email.ts` (edit) — add `customer_message` + `magic_link` email types
- `app/src/routes/app-outbound.ts` (edit) — operator sees incoming customer messages in the same Outbound view
- `docs/V2-PLAN.md` M1 (edit — scope refined; this doc is the authoritative spec for the portal)
- `app/public/marketing/portal.html` (new) — the public-facing portal landing page (the "Sign in" CTA the customer clicks from the bid-signing "view your other bids" link)

**Effort:** 2-3 weeks. One engineer. The components are all small; the integration testing is the time sink (magic link flow, email notifications, Stripe Payment Links).

**What ships:** "Your customers can sign in to a Tidy-branded portal, see their bid and invoice history, and message you directly. No third-party domain, no password to forget."

**Risk:** the customer email lookup is messy when the same email is the contact for multiple operator orgs. The "pick which one" UX needs to be designed carefully. **Mitigation: scope to "first match" for v2 M1 lite; if the customer is the contact for 3 orgs, they get 3 magic links, one per org. Iterates to the picker UX in v2 full.**

---

### Phase 4 — v2: Corporate custom branding

**Goal:** an enterprise customer (Corporate tier) can white-label the customer portal — their logo, their color, their wording. The fully-custom `.html` template drop is for the rare customer who wants pixel-perfect control.

**Scope:**

- **New table:** `org_branding` — `orgId`, `logoR2Key` (PNG/SVG, optional), `primaryColor` (hex), `accentColor` (hex), `wordingOverrides` (JSON: `{ bid: 'Proposal', invoice: 'Statement', operator: 'Account Manager' }` etc.), `htmlTemplateR2Key` (optional, full custom layout), `updatedAt`, `updatedBy`.
- **New operator UI:** `app/src/routes/app-branding.ts` — the operator's "branding" settings page. Upload logo, pick colors, set wording overrides, optionally upload a custom HTML template. Preview pane shows the customer portal rendered with the org's branding.
- **Customer portal renderer:** `app/src/lib/portal-render.ts` — given an org + portal page, render with the org's branding. Default = Tidy branding. If `htmlTemplateR2Key` is set, render the custom template (Twig/Handlebars-style partial injection of `{{bids}}`, `{{invoices}}`, etc.). If just `logoR2Key` + colors, swap them in via CSS custom properties on the Tidy default template.
- **Tidy branding fallback:** the default Tidy branding is hardcoded. Org branding is layered on top via CSS custom properties and a small set of theme tokens. If org branding is missing or invalid (e.g. logo upload fails), fall back to Tidy branding — never show a broken portal.
- **Tier gating:** branding settings are visible on Business (limited: logo + 1 color) and Corporate (full: logo + colors + wording + custom HTML). Free/Solo/Pro see only Tidy branding with a "Upgrade to brand the customer portal" upsell.

**Files:**

- `app/src/routes/app-branding.ts` (new) — operator settings page
- `app/src/lib/portal-render.ts` (new) — branding-aware renderer
- `migrations/0046_org_branding.sql` (new)
- `app/src/lib/entitlements.ts` (edit) — add `branding` entitlement check
- `app/src/routes/app-billing.ts` (edit) — add "Branded customer portal" as a Business/Corporate upsell
- `app/src/routes/portal-*.ts` (edit) — apply branding via portal-render
- `app/src/lib/tidy-template.html` (new) — the default Tidy-branded portal template, version-controlled
- `docs/DESIGN.md §3` (edit — pricing tier matrix gets a "Branded portal" column)
- `app/public/pricing.html` (edit — Corporate tier feature list gets the "Custom branding + .html template drop" bullet)

**Effort:** 2 weeks. One engineer. The rendering layer is the work; the schema is small.

**What ships:** "Your customers see your logo, your colors, your wording on the portal. Corporate customers can drop in a fully custom HTML template."

**Risk:** custom HTML template execution is a security concern. Untrusted org-supplied HTML can XSS, exfiltrate session cookies, etc. **Mitigation: the custom template runs in a sandboxed iframe with `sandbox="allow-same-origin"` only (no `allow-scripts`). All dynamic data (bids, invoices, etc.) is injected via `postMessage` from the parent, with strict schema validation. Tidy branding is the default; custom HTML is the power-user path, opt-in only on Corporate.**

---

### Phase 5 — v2+: Public REST API

**Goal:** a Corporate customer's engineering team can integrate Tidy into their own site — embed the bid-acceptance flow, fetch their own bid data, listen for signing events via webhooks.

**Scope:**

- **New table:** `org_api_keys` — `id`, `orgId`, `keyHash` (SHA-256 of the key, never stored plain), `keyPrefix` (first 8 chars for the operator to identify it), `scopes` (JSON array: `['bids:read', 'bids:write', 'signatures:read', 'webhooks:write']`), `lastUsedAt`, `createdAt`, `revokedAt`. The plain key is shown ONCE at creation, then never again (operator must regenerate).
- **New route group:** `/api/v1/*` — REST endpoints under API key auth (Bearer token). Versioned URL prefix. Endpoints:
  - `POST /api/v1/bids` — create a bid
  - `GET /api/v1/bids` — list bids
  - `GET /api/v1/bids/:id` — fetch one bid
  - `GET /api/v1/bids/:id/pdf` — download the PDF
  - `POST /api/v1/bids/:id/send-for-signature` — programmatic equivalent of the operator's button
  - `GET /api/v1/bids/:id/signature` — get the signature status (signed/pending/unsigned)
  - `GET /api/v1/customers` — list customers
  - `GET /api/v1/invoices` — list invoices
  - `POST /api/v1/webhooks` — register a webhook URL
  - `GET /api/v1/webhooks` — list registered webhooks
  - `DELETE /api/v1/webhooks/:id` — revoke a webhook
- **Webhook events:** `bid.created`, `bid.sent`, `bid.viewed`, `bid.signed`, `invoice.created`, `invoice.paid`. Webhook payloads are signed (HMAC-SHA256, same pattern as DocuSeal's webhook). Retry policy: 3 attempts with exponential backoff (1s, 5s, 25s).
- **Rate limits:** 1000 requests/hour per API key. 429 response with `Retry-After` header. Limits are per-key, not per-org, so a Corporate customer with 3 keys gets 3000 req/hr.
- **Documentation:** `docs/API.md` (new) — the public API reference. Auto-generated from the route definitions where possible (typed routes → OpenAPI). The marketing site gets a `/api` landing page with auth flow + the first 3 endpoints documented.
- **Sandbox environment:** separate `api-sandbox.tidyhq.app` (or `tidyhq.app/api/sandbox`) with its own key namespace and a test-data reset weekly. Required for any B2B integration that needs to develop against the API without touching real customer data.

**Files:**

- `app/src/routes/api-v1-*.ts` (new — one file per endpoint)
- `app/src/lib/api-auth.ts` (new) — Bearer token verification
- `app/src/lib/api-rate-limit.ts` (new) — per-key rate limit, KV-backed
- `app/src/lib/webhooks.ts` (new) — webhook dispatch + retry
- `migrations/0047_org_api_keys.sql` (new)
- `migrations/0048_webhooks.sql` (new — registered webhooks + delivery log)
- `app/src/routes/app-api.ts` (new) — operator's API key management page
- `app/src/lib/openapi.ts` (new) — OpenAPI generation
- `app/public/api.html` (new) — public API landing page
- `docs/API.md` (new) — the API reference

**Effort:** 3-4 weeks. One engineer. The endpoints are small; the rate limit, webhook retry, and sandbox environment are the time sinks.

**What ships:** "Integrate Tidy into your own site. Embed the bid-acceptance flow, fetch your data, listen for signing events."

**Risk:** the API becomes a permanent maintenance surface. Every new internal feature has to decide "is this on the API too?" **Mitigation: API v1 is the office-side read/write surface (bids, invoices, customers) only. Crew-side features (scheduling, timekeeping, checklists) are NOT in API v1 — those are a separate API v2 if/when a real customer needs them. Scope is intentionally narrow.**

---

## 3. Timeline

| Phase | Scope | Effort | Target ship | Calendar |
|---|---|---|---|---|
| 1 — Wrapper | Tidy-branded sign + confirmation pages over DocuSeal | 3-5 days | v1.0.x | Week 1-2 of this plan |
| 2 — Native e-sign | pdf-lib render, SVG capture, R2 signed PDF, audit chain, ESIGN/UETA review | 2-3 weeks | v1.5 | Week 3-6 |
| 3 — Portal lite | Magic-link auth, dashboard, messages, invoices | 2-3 weeks | v2 M1 (lite) | Week 7-10 |
| 4 — Custom branding | Logo, color, wording, .html template (sandboxed) | 2 weeks | v2 (full) | Week 11-13 |
| 5 — Public API | REST endpoints, API keys, webhooks, sandbox | 3-4 weeks | v2+ | Week 14-18 |

**Total: ~18 weeks / 4.5 months.** v1.0.x is fast (Phase 1), the rest is sequential.

**v1 calendar impact:** zero. v1 launches as-is (DocuSeal stopgap). Phase 1 ships in v1.0.x without touching the v1 feature set. Marketing stays quiet per Decision 1.

---

## 4. Schema summary

| Table | Phase | New / Edit | Notes |
|---|---|---|---|
| `bid_signatures` | 2 | new | one row per signed bid, links bidId + shareTokenId, holds signer info + signature SVG + signed PDF R2 key |
| `bid_audit_log` | 2 | new | hash-chained append-only log, one row per signature-relevant event |
| `customer_portal_sessions` | 3 | new | magic-link issued sessions, 15-min token / 30-day idle expiry |
| `customer_messages` | 3 | new | threaded messages, indexed by threadId (one thread per customer-org pair) |
| `org_branding` | 4 | new | logo R2 key, primary/accent colors, wording overrides JSON, optional custom HTML template R2 key |
| `org_api_keys` | 5 | new | key hash, prefix, scopes, last-used, revoked-at |
| `webhooks` | 5 | new | URL, event types, HMAC secret, created/revoked timestamps |
| `webhook_deliveries` | 5 | new | per-attempt delivery log for debugging retries |

---

## 5. What this doc replaces

- `DESIGN.md §20.0` — the "v2 plan: native e-sign" section gets a cross-ref to this doc. The implementation status block stays accurate (it already says "⏳ Sign UI on the share page itself — v2 follow-up" which is now Phase 1+2 of this plan).
- `V2-PLAN.md M1` — the customer portal milestone gets a cross-ref. The 6 acceptance criteria (per `V2-PLAN.md M1.0-M1.5`) are now distributed across Phase 3 (lite) and Phase 4 (full).
- `PRICING-DECISION-LOG.md §1a` — the "deferred to v2 follow-up" gets a v1.0.x (Phase 1) path and a v1.5 (Phase 2) flip. Update the status.
- `DOCUSEAL.md` — the v1 stopgap doc. §9 follow-ups collapse: the v2 native e-sign is now Phase 2, the per-org DocuSeal credentials is no longer planned (org branding replaces it), the webhook dedupe is a v1-only item and gets done before Phase 1 ships.
- `BID-GENERATOR.md §11.36` — the "customer-portal bid acceptance" line gets a cross-ref to Phase 3.

---

## 6. Decisions log (resolved 2026-08-13)

All six open questions resolved in a single session on 2026-08-13. Locked decisions are mirrored in §1 and reflected in the phase scope.

### 6.1 ✅ Phase 1 wrapper choice: handoff interstitial (Option B)

Tidy-branded `/share/:token/sign` page with a "Sign this proposal" button; the button opens DocuSeal in the same tab; DocuSeal redirects to `/share/:token/signed` on success. No iframe, no hybrid polling. Reasons captured in Decision 8.

### 6.2 ⏳ Phase 2 ESIGN/UETA legal review: deferred

User 2026-08-13: "i'll decide later." **Revisit at Phase 2 mid-build (before the burn step is locked).** If the user decides no, the audit-chain still has to ship — the question is just whether outside counsel reviews it first. The cost is $500-1,000 for a 1-hour review; the upside is a legally-defensible signature artifact vs. an unbounded downside of a challenge to a signed contract.

### 6.3 ✅ Phase 3 multi-org email edge case: "first match" + iterate later

When a customer's email is the contact for multiple operator orgs, the customer gets one magic link per org they're a contact for. The "pick which org" picker UX is a v2-full polish. Captured in Decision 10.

### 6.4 ✅ Phase 4 sandbox model: sandboxed iframe + `postMessage` from parent

Org-supplied HTML runs in an iframe with `sandbox="allow-same-origin"` (no `allow-scripts`, no `allow-top-navigation`). All dynamic data flows via `postMessage` from the parent Tidy page. Tidy branding is the default; custom HTML is opt-in Corporate only. Captured in Decision 11.

The `postMessage` schema is design work for Phase 4 build, but the security model is locked: the iframe has no scripts, no cookies, no localStorage. The parent holds the session cookie and is the only thing that can read Tidy data; the iframe can only display what the parent posts in.

### 6.5 ✅ Phase 5 API scope: office-side only

Endpoints cover bids, invoices, customers, and signatures. No crew-side (scheduling, timekeeping, checklists). Crew-side is a separate API v2 if/when a real B2B customer asks. Captured in Decision 12.

### 6.6 ✅ Phase 1 is worth shipping

The wrapper's routes get reused by Phase 2 as the entry + confirmation pages for native e-sign. Captured in Decision 9.

---

## 7. Risk register

| Risk | Phase | Severity | Mitigation |
|---|---|---|---|
| DocuSeal CSP blocks iframe embedding | 1 | medium | ship the handoff interstitial instead (Option B from §6.1) |
| ESIGN/UETA non-compliance on self-baked e-sign | 2 | high | outside counsel review of the audit-chain design before v1.5 ships |
| Phase 2 calendar slips past v1.5 by more than 1 week | 2 | medium | scope cut: skip the audit-trail page embedded in the PDF (just keep the hash-chained log server-side); add the PDF audit page in v2 |
| Customer email lookup edge cases (multi-org, multi-site) | 3 | medium | "first match" + per-org magic link; iterate in v2 full |
| Custom HTML XSS | 4 | high | sandbox iframe with `sandbox="allow-same-origin"`, no `allow-scripts`, data via `postMessage` from parent |
| API becomes a permanent maintenance burden | 5 | medium | scope to office-side only (bids, invoices, customers); crew-side is a separate API v2 if/when needed |
| Sandbox environment cost | 5 | low | start with `tidyhq.app/api/sandbox` (same origin, separate KV namespace); spin up a separate host only if/when sandbox traffic justifies it |

---

## 8. Sign-off checklist

- [x] Direction locked: Tidy-branded wrapper in v1.0.x, native e-sign in v1.5, portal lite in v2 M1, corporate custom branding in v2, public API in v2+. *(user 2026-08-13)*
- [x] Marketing directive: stay quiet on "sign on Tidy portal" until Phase 1 ships. *(user 2026-08-13)*
- [x] One customer portal plan doc, not scattered. *(user 2026-08-13)*
- [x] Phase 1 wrapper choice: handoff interstitial (Option B). *(user 2026-08-13 — §6.1)*
- [x] Phase 3 multi-org email: "first match" + iterate later. *(user 2026-08-13 — §6.3)*
- [x] Phase 4 sandbox model: sandboxed iframe + `postMessage` from parent. *(user 2026-08-13, security-first — §6.4)*
- [x] Phase 5 API scope: office-side only. *(user 2026-08-13 — §6.5)*
- [x] Phase 1 is worth shipping. *(user 2026-08-13 — §6.6)*
- [ ] Phase 2 ESIGN/UETA legal review: yes / no. *(deferred — user 2026-08-13 — §6.2; revisit at Phase 2 mid-build)*
- [ ] Cross-references added to DESIGN.md §20.0, V2-PLAN.md M1, PRICING-DECISION-LOG.md §1a, DOCUSEAL.md, BID-GENERATOR.md §11.36. *(after this doc lands)*
- [ ] `DOCUSEAL.md` updated to §"v1.0.x wrapper" + cross-ref to this doc. *(Phase 1 prep)*
- [ ] `CUSTOMER-PORTAL.md` reviewed + approved. *(this turn — user review)*

---

## 9. Cross-references (this doc points at)

- `DOCUSEAL.md` — the v1 stopgap; Phase 1 wraps it, Phase 2 replaces it.
- `DESIGN.md` §20 — the e-sign plan section; cross-ref points back here for the authoritative phasing.
- `V2-PLAN.md` M1 — the customer portal milestone; cross-ref points back here for the refined scope.
- `PRICING-V2.md §"Native e-sign"` — the v2 native e-sign feature spec; cross-ref points back here for the implementation phasing.
- `PRICING-DECISION-LOG.md` §1a — the "deferred to v2 follow-up" decision; status flips to "shipped in v1.5" after Phase 2.
- `BID-GENERATOR.md` §11.36 — the customer-portal bid acceptance line; cross-ref points back here.
- `PRODUCT.md §11` — v1 launch gates; this plan is downstream of those gates, doesn't affect them.
- `BETA.md` — design-partner cohort tracker; design partners see Phase 1's wrapper in the v1.0.x build, Phase 2's native e-sign in the v1.5 build.

---

**End of customer-portal plan. Next step: review the plan + DOCUSEAL.md wrapper section, lock cross-references in DESIGN.md / V2-PLAN.md / PRICING-DECISION-LOG.md / BID-GENERATOR.md, then build Phase 1.**
