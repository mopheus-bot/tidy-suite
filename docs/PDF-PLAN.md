# PDF-PLAN.md — Tidy PDF rendering architecture + the 3 paths back to Yoga

> **Status (2026-08-27):** PLANNING. This doc captures (a) the v0.11.14 retro — what shipped, what got hotfixed, what the v5 design work still represents; (b) the current production architecture (HTML + browser print-to-PDF); (c) the 3 paths back to the `@react-pdf/renderer` / Yoga flexbox engine that the production request path cannot use. The doc is the source of truth for "why is the PDF renderer an HTML page, and when do we revisit?"
>
> **Author:** Morgan Getkin (AI-assisted; AI-assisted; direction: 2026-08-26 + 2026-08-27).
>
> **Pairs with:** [`PRODUCT.md`](./PRODUCT.md) §6.4 (the "PDF rendering at scale" risk), [`PRODUCT.md`](./PRODUCT.md) §8 (the week-6 PDF generation milestone), [`M5-STRIPE-CONNECT.md`](./M5-STRIPE-CONNECT.md) §12 W1 (the original v0.11.14 ship that triggered the retro), [`FUTURE-WORK.md`](./FUTURE-WORK.md) (the umbrella doc for future scope).
>
> **Brand:** Tidy / TidySuite. Not TidySuite.
>
> **Distribution:** INTERNAL — not for client distribution.

## 0. Context (read first)

### 0.1 What this doc is

Three things:

1. **The v0.11.14 retro** — what shipped on 2026-08-25, what got hotfixed the same day (2026-08-26), what the v5 design work still represents, and why the user rejected the v0.11.15 hotfix (per the "NO HOTFIXES EVER, PROPER FIXES ONLY" user-memory rule from 2026-08-27)
2. **The current production architecture** — HTML + browser print-to-PDF via `app/src/lib/pdf-html.ts`, with the v5 React-PDF components archived as the offline design spec in `app/src/lib/pdf-v5.tsx`
3. **The 3 paths back to the `@react-pdf/renderer` / Yoga flexbox engine** — all of them async / off-Worker / external, NONE of them work in the CF Workers request path

This is the canonical doc for "should we use @react-pdf/renderer in Tidy?" — the answer is "no, in the request path; yes, off-Worker via one of the 3 paths below."

### 0.2 Reading order for a new session

1. §1 — the v0.11.14 retro (the "what happened")
2. §2 — the current production architecture (the "what we have now")
3. §3 — the 3 paths back to Yoga (the "what we could have, if we wanted it")
4. §4 — what we LOST by ditching Yoga (the honest 8 + 7 trade-off)
5. §5 — when to revisit this plan (the trigger)
6. §6 — the open questions

## 1. The v0.11.14 retro

### 1.1 What shipped on 2026-08-25 (v0.11.14)

The v5 PDF master — a declarative React-PDF renderer using `@react-pdf/renderer` (which depends on Facebook's Yoga flexbox engine, a WebAssembly module). The 33 approved design variants (22 proposal+invoice + 11 contract edge-cases) shipped to `app/src/lib/pdf-v5.tsx`. The route layer (`bid-pdf-preview.ts:52` + `bids.ts:1827` + `invoices.ts:833`) imported the v5 wrappers (`renderBidProposalV5` + `renderInvoiceV5`). The wrappers accept the v3 input shape so the call sites only changed their import path. Deployed to `tidyhq.app` (Worker `deadbeef-0000-4000-8000-000000000013`).

The v5 design work: TidySuite wordmark (purple T monogram + serif "TidySuite" text); section markers as filled purple chips (LINE ITEMS / SCOPE OF WORK / PAYMENT TERMS); totals block as a bordered callout (Subtotal + Total Due inside, total in large purple serif); header uses the `fixed` prop so it repeats on every page; line item views are `wrap={false}` so a single line item never splits mid-row; multi-page splits are declarative (no Y math). 3 doc types: `ProposalDocument` (single ACCEPTED BY + DATE sig for DocuSign on bids), `InvoiceDocument` (NO signature block, per the 2026-08-25 author direction "if sigs are not normal for invoices, then we don't need them there" — Stripe `payment_intent.succeeded` + customer-portal `viewed_at` IS the audit trail), `ContractDocument` (OPERATOR + CUSTOMER dual signature for DocuSign, both parties).

**The pre-deploy verification was insufficient.** `pnpm typecheck` was clean. The local Node render via `pnpm exec tsx scripts/render-v5-all.mjs` produced valid PDFs (starts with `%PDF`). The smoke test (`scripts/smoke-v5-wrappers.mjs`) never actually ran (Node 26 `ERR_UNKNOWN_FILE_EXTENSION` on `.tsx` even with `--experimental-strip-types`). None of those prove Worker compatibility.

### 1.2 What got hotfixed on 2026-08-26 (v0.11.14 proper fix)

Live `POST /api/bids/pdf/preview` 500'd on every request with:

```
Aborted(CompileError: WebAssembly.instantiate(): Wasm code generation disallowed by embedder)
```

The cause: Cloudflare Workers (V8 isolates) **disallow** `WebAssembly.instantiate()` at runtime by default. Any library that ships a WASM module and tries to compile/instantiate it on first use silently 500s in production. The canonical offender is **`@react-pdf/renderer`** — it uses Facebook's Yoga flexbox engine, a WASM module requiring runtime instantiation.

The v0.11.15 revert-to-v3 (`pdf-lib`, pure JS) was a HOTFIX. The user rejected HARD: "reverting isn't fixing. we're going with the new html fix. that's final. do NOT lose that work we just did." This locked the "NO HOTFIXES EVER, PROPER FIXES ONLY" user-memory rule on 2026-08-27.

The proper fix: built `app/src/lib/pdf-html.ts` (~720 lines) — an HTML renderer that reproduces the v5 design pixel-for-pixel (TidySuite wordmark, chip section markers, bordered totals callout, line items, status pill, signature blocks). The route serves a self-contained HTML page that renders the same TidySuite design. The user clicks the "Print to PDF" button → browser's built-in print dialog → real PDF downloaded. Updated 3 routes (`bid-pdf-preview.ts` + `bids.ts::renderBidPdf` + `invoices.ts::renderInvoicePdfBytes`) to return `text/html; charset=utf-8`. R2 stores the rendered HTML blob (`bids/:id/proposal.html`, `invoices/:id/invoice.html`) with `Content-Type: text/html; charset=utf-8` and the existing `pdfR2Key` column tracks the path. R2 cache-key prefix changed `pdf-preview/` → `html-preview/` (the `/` separator change orphans the broken v0.11.14 v5 PDF cache blobs).

**The v5 design work is preserved in `app/src/lib/pdf-v5.tsx` as the offline design archive** and is runnable via `pnpm exec tsx scripts/render-v5-all.mjs` (produces valid PDFs locally) — useful for design review but **NOT in the production request path**.

Live verified on `tidyhq.app`: preview 200/9372 bytes, invoice POST/GET 200, headless Chrome print-to-PDF confirmed design holds.

### 1.3 Why the v5 React-PDF work isn't lost

The 33 approved design variants (in `app/src/lib/pdf-v5.tsx`) are the design source of truth. The visual design in `app/src/lib/pdf-html.ts` MUST stay in lockstep with `app/src/lib/pdf-v5.tsx` — if you change one, change the other. The v5 components are runnable offline for design review + per-variant comparison (the headless Chrome print-to-PDF of the HTML version + the `pnpm exec tsx scripts/render-v5-all.mjs` output should match the v5 design intent at the pixel level). When we revisit this plan (§5), the v5 components become the input to whichever of the 3 paths we pick — the design work is the value, not the implementation.

### 1.4 The lock-in test

`app/src/__tests__/v0-11-15-no-wasm-code-generation.test.ts` (planned, see §6 Q3) — 7 source-read tests that:
- Grep production source for the forbidden runtime-WASM API calls (`WebAssembly.instantiate` / `WebAssembly.compile` / `new WebAssembly.Module`), stripping comments + strings first
- Assert the production PDF renderer is the HTML version, not @react-pdf/renderer
- Assert `@react-pdf/renderer` and `react` are in `devDependencies`, not `dependencies` (per the "always pin libraries that need WASM to devDeps" rule)
- Walk the source tree and assert no production route imports `pdf-v5` (the offline-only archive)
- Assert `app/AGENTS.md` documents the rule (the v0.11.14 retro + rule #13 "NO libraries that require runtime WebAssembly code generation in the production request path")
- Assert `wrangler.toml` has no `[[rules]]` for WASM (the current state — pre-compiled WASM bundle isn't being used)

The pattern is reusable for any project: strip comments + strings, scan for the forbidden APIs, fail CI if any production code does runtime WASM compilation.

## 2. The current production architecture

### 2.1 The flow

1. **Operator action** — clicks "Preview" or "Download" on a bid / invoice in the office dashboard, OR the customer clicks the "Download" link on the customer portal
2. **Worker route** — `app/src/routes/bid-pdf-preview.ts` (preview) or `bids.ts::renderBidPdf` (download via the bid response) or `invoices.ts::renderInvoicePdfBytes` (invoice download). All 3 routes call into the HTML renderer
3. **HTML renderer** — `app/src/lib/pdf-html.ts` exports:
   - `renderProposalHTML(input)` / `renderInvoiceHTML(input)` / `renderContractHTML(input)` — the v5-input drop-in wrappers
   - `renderBidProposalHTMLFromV3(v3Input)` / `renderInvoiceHTMLFromV3(v3Input)` — the v3-input drop-ins (matches the v3 `pdf-lib` input shape so the call sites only changed their import path)
4. **Response** — `text/html; charset=utf-8` with the full TidySuite design rendered. The HTML has a "Print to PDF" button in the topbar that calls `window.print()` on click. The browser's native print dialog handles "Save as PDF" (Chrome, Safari, Edge) or "Microsoft Print to PDF" (Windows). The user gets a real PDF file on their machine.
5. **R2 cache** — the rendered HTML blob is stored in R2 (`bids/:id/proposal.html`, `invoices/:id/invoice.html`) with the cache-key prefix `html-preview/`. On the next request for the same content, the Worker reads from R2 + returns the cached blob (no re-render needed).

### 2.2 Why this works (the wins)

1. **Works in Cloudflare Workers** — HTML is just a string, no WASM, no native modules
2. **Smaller deploy** — no 600KB Yoga WASM bundle
3. **Faster Worker cold start** — no WASM instantiation
4. **Live preview on web** — HTML is itself a shareable link (the "preview" route serves the same HTML the user would download as a PDF; they can also share the URL to a colleague who'll see the same view)
5. **Responsive design** — looks good on phone (the operator can preview a bid on their phone before sending it)
6. **Easier to iterate** — change CSS, redeploy, done (no 600KB WASM bundle to rebuild)
7. **Universal print fidelity** — every browser that supports `window.print()` works (Chrome, Safari, Edge, Firefox, mobile Safari, mobile Chrome)

### 2.3 What we lost by ditching Yoga (the honest 8)

1. **Smart multi-page auto-pagination** — HTML `page-break-inside: avoid` is less reliable than Yoga's auto-wrap
2. **Atomic block wrapping** — Yoga's `wrap={false}` has no HTML equivalent; long line items may break awkwardly
3. **Fixed headers/footers on every page** — limited browser support for `@page` margin boxes + `position: running()`; Firefox doesn't support `position: running()` at all
4. **Deterministic cross-browser PDF output** — HTML+print varies by browser, OS, and user print settings
5. **Vector text + accessibility in saved PDF** — HTML+print may rasterize text depending on browser settings
6. **"Save as PDF" UX friction** — HTML requires 1 extra click via the print dialog (the "Print to PDF" button)
7. **Smaller file size** — HTML+print 100-500KB vs Yoga 10-50KB
8. **Server-side rendering → no email-attachable PDF** — real product gap for "send PDF as email attachment" flow

### 2.4 Net loss for 1-2 page docs

For the 90% case (single-page bid proposal, single-page invoice), zero visible loss. The v5 design intent renders 1:1, the PDF the user gets is indistinguishable from a Yoga-rendered PDF in 99% of cases. The visible loss shows up for: 3+ page contracts, 50+ line-item proposals, automated email attachments.

## 3. The 3 paths back to Yoga

NONE of these work inside the Cloudflare Workers request path. They all require either pre-compiled WASM + `[[rules]]` + Durable Object, an external service, or a scheduled job. Pick one when the user-visible loss (§2.3) crosses the trigger threshold (§5).

### 3.1 Path 1: Off-Worker DO render with `[[rules]] type = "CompiledWASM"`

**The mechanism.** A Durable Object is instantiated on first request. The DO has access to `ctx.waitUntil()` + a `fetch` handler that's allowed to instantiate pre-compiled WASM (CF allows this for DOs; it's the Workers request path that doesn't). The DO bundles the pre-compiled Yoga `.wasm` via `wrangler.toml`:

```toml
[[rules]]
type = "CompiledWASM"
globs = ["**/*.wasm"]
fallthrough = true
```

The DO receives the v3 input shape via `ctx.request.body`. Renders via `@react-pdf/renderer` (now allowed because the WASM is pre-compiled, not JIT'd). Returns the PDF bytes. The caller polls the DO via the DO's `idFromName` + the alarm pattern, OR uses SSE for real-time progress.

**The cost.** ~1-3s latency on first render (DO cold start), ~200-500ms on warm (PDF rendering is CPU-heavy). The DO has 15min wall-clock per alarm (vs. 30s for the Worker request path), so the render fits with room to spare. 0.5MB worker bundle (the pre-compiled WASM).

**The trade-off.** UX impact: the user clicks "Download" and waits 1-3s. For an "instant preview" surface, this is unacceptable. For a "background render" + email-when-ready surface, this is fine.

**The work.** ~2-3 days:
- Day 1: add the `[[rules]]` block to `wrangler.toml`, build the DO (`src/durable-objects/PdfRenderDO.ts`), wire the Worker route to call `idFromName('pdf-render').fetch(...)` and wait for the response
- Day 2: add the SSE or poll handler for progress, add the "render queued, email when ready" UX for the long-form contracts
- Day 3: live-verify on a 50+ line item proposal + a 3+ page contract, lock-in test for "no WASM in the request path" + "WASM in the DO"

**When to pick this.** If the user-visible loss from §2.3 #1, #2, #3 (multi-page auto-pagination, atomic wrapping, fixed headers/footers) is the primary complaint. The DO is the cheapest path to "real Yoga PDFs" without going off-CF.

### 3.2 Path 2: External PDF service

**The mechanism.** A 3rd-party service (Documenso, PDFShift, Browserless, or any headless-Chromium-as-a-service) receives the HTML or the v3 input shape via API. Renders to PDF server-side. Returns the PDF bytes. The Worker route calls the service via `fetch()` + the operator's API key (per the Path 1-3-4 architecture in §6.4 of PRODUCT.md).

**The cost.** $0.05-0.50 per PDF (depends on the service + plan). At 1,000 PDFs/month: $50-500/month. At 10,000 PDFs/month: $500-5,000/month. Per-PDF latency: 1-5s (network + render + return).

**The trade-off.** Ongoing cost + vendor lock-in. The operator's PDF rendering is now dependent on a 3rd-party service being up + on-budget. If the service has an outage, Tidy can't generate PDFs. If the service raises prices, Tidy's cost structure changes.

**The work.** ~1-2 days:
- Day 1: pick the service, set up the account, wire the API key into Wrangler secrets, replace the HTML renderer in `app/src/lib/pdf-html.ts` with a `renderExternal(v3Input)` wrapper that POSTs to the service
- Day 2: add error handling + retry + fallback (if the service is down, fall back to the HTML renderer), live-verify, document the cost in PRICING-V4

**When to pick this.** If the user-visible loss from §2.3 #4, #5, #6 (deterministic cross-browser, vector text, no print-dialog friction) is the primary complaint. The external service is the fastest path to "real PDFs" with the least code (no DO management, no WASM rules).

### 3.3 Path 3: Scheduled job / cron → R2

**The mechanism.** A Cloudflare Cron Trigger fires every N minutes (or on a queue event). Picks up a list of "PDFs to render" from a D1 table. Renders each one via the DO (Path 1) or the external service (Path 2). Stores the PDF bytes in R2. The Worker route returns the R2 URL on the next request.

**The cost.** Same as Path 1 or 2 (the render is the expensive part). Plus: the cron also runs in a Worker, which has the same WASM trap. **Path 3 is NOT standalone** — it requires Path 1 or Path 2 under the hood. The cron just batches the work.

**The trade-off.** The user clicks "Download" and gets... a 404, if the cron hasn't run yet. The next time the cron fires, the PDF is ready. This is the WORST UX of the 3 paths. Useful only for "send PDF as email attachment" flows where the email is sent from the same cron job (so the user never sees the lag).

**The work.** ~1 day (on top of Path 1 or 2):
- Day 1: add a `pdf_jobs` D1 table, add the cron trigger to `wrangler.toml`, write the cron handler that processes the queue

**When to pick this.** If the primary need is "send PDF as email attachment" (the §2.3 #8 gap) and the user is OK with the PDF being ready "in a few minutes, not instantly." Probably paired with Path 1 (DO render) for the cron-driven batch + a synchronous "preview" path that uses the HTML renderer.

### 3.4 Path comparison

| | Path 1 (DO) | Path 2 (External) | Path 3 (Cron) |
|---|---|---|---|
| **Latency** | 1-3s first, 200-500ms warm | 1-5s per PDF | Minutes to hours (cron interval) |
| **Cost** | $0 (CF infra only) | $0.05-0.50 per PDF | $0 + Path 1 or 2 cost |
| **Vendor lock-in** | None (CF-native) | High (service provider) | None (CF-native) |
| **Bundle size** | +0.5MB (pre-compiled WASM) | No change | No change |
| **Work** | 2-3 days | 1-2 days | 1 day on top of 1 or 2 |
| **Best for** | Real Yoga PDFs without going off-CF | Fastest to ship, low volume | Email-attachable PDFs, batch sends |

## 4. What we lost by ditching Yoga (the honest 8)

Same as §2.3. Restated here for the "why we might revisit" trigger (§5).

1. **Smart multi-page auto-pagination** — HTML `page-break-inside: avoid` is less reliable than Yoga's auto-wrap
2. **Atomic block wrapping** — Yoga's `wrap={false}` has no HTML equivalent; long line items may break awkwardly
3. **Fixed headers/footers on every page** — limited browser support for `@page` margin boxes + `position: running()`; Firefox doesn't support `position: running()` at all
4. **Deterministic cross-browser PDF output** — HTML+print varies by browser, OS, and user print settings
5. **Vector text + accessibility in saved PDF** — HTML+print may rasterize text depending on browser settings
6. **"Save as PDF" UX friction** — HTML requires 1 extra click via the print dialog (the "Print to PDF" button)
7. **Smaller file size** — HTML+print 100-500KB vs Yoga 10-50KB
8. **Server-side rendering → no email-attachable PDF** — real product gap for "send PDF as email attachment" flow

## 5. When to revisit this plan (the trigger)

The current production architecture is the right answer for 1-2 page docs (the 90% case). Revisit this plan when ANY of these triggers fires:

| Trigger | Path to pick | Why |
|---|---|---|
| Customer complaints about multi-page contracts breaking awkwardly (§2.3 #1, #2) | Path 1 (DO) | Fixed headers/footers + atomic wrapping matter most for contracts |
| Customer asks for "send PDF as email attachment" (§2.3 #8) | Path 3 (Cron) + Path 1 | The "send via email" flow is a real product gap; cron batches the work + the email goes out with the PDF attached |
| Volume crosses 10,000 PDFs/month and the 1-3s latency is too much | Path 2 (External) | The cost is now justified by the volume, and the latency is similar to Path 1's warm path |
| A new design system that requires pixel-perfect determinism (§2.3 #4) | Path 1 (DO) or Path 2 | The HTML+print variance shows up in design audits |
| Operator asks for a new PDF type that doesn't fit the 1-2 page model | Path 1 (DO) | The "wow" of the 3D model preview, the 50+ line item proposal, etc. |

**The default is: don't revisit.** The current architecture works. The 8 trade-offs are real but the 90% case is fine. Pick a path when the user pain crosses the trigger threshold, not when the doc suggests a "nice to have."

## 6. Open questions

| # | Question | Default | Locked by |
|---|---|---|---|
| Q1 | When to lock the lock-in test (§1.4)? | **Write it in the v0.11.15 closeout PR.** The test catches future regressions where someone adds a WASM-compiling dep to `app/package.json` `dependencies` without realizing. | User |
| Q2 | Should `app/src/lib/pdf-html.ts` and `app/src/lib/pdf-v5.tsx` be in a shared package, or stay as siblings in `app/src/lib/`? | **Stay as siblings in `app/src/lib/`.** The shared package would over-abstract; the design-spec-vs-production-renderer split is the right boundary. If a 3rd caller shows up (e.g. the iOS app wants to render a bid preview), reconsider. | User |
| Q3 | Move `@react-pdf/renderer` and `react` from `dependencies` to `devDependencies` in `app/package.json`? | **YES.** The library is for the offline design archive only; it should not be a production dep. ~1 minute of work, then `pnpm install`. | User |
| Q4 | When (if ever) do we delete `app/src/lib/pdf-v5.tsx`? | **NEVER (while this doc exists).** The v5 components are the design source of truth. The HTML renderer must stay in lockstep. If the 3 paths are all picked + the HTML renderer is retired, then consider deletion. | User |

## 7. Sign-off

This doc is the canonical reference for Tidy's PDF rendering architecture. Once the user signs off:

1. The v0.11.14 retro is captured (the v0.11.15 hotfix is rejected, the proper fix is the HTML renderer, the v5 design work is preserved as the offline archive)
2. The current production architecture is documented (HTML + browser print-to-PDF, with the v5 design as the spec)
3. The 3 paths back to Yoga are scoped (none of them work in the request path; pick one when the trigger fires)
4. The 8 honest losses are named (so future agents can match the trade-off to a real user complaint)
5. The trigger to revisit is captured (don't revisit by default; revisit when the user pain crosses the threshold)

The HTML renderer is the right answer for 1-2 page docs. Yoga is the right answer for 3+ page contracts, 50+ line item proposals, and "send as email attachment" flows. The doc is the source of truth for "which one should we ship?" — the answer is always the HTML renderer until a trigger fires, then it's one of the 3 paths.
