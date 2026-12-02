# Documentation index

Every document in this repository, what it is for, and where to start
depending on what you are trying to do.

The set is deliberately large. A reviewer should not have to read all of it,
so this page gives you the shortest path to the answer you need.

| | |
|---|---|
| **Start here** | [`../README.md`](../README.md) — what the product is and where to start reading the code |
| **Read next** | [`ARCHITECTURE.md`](./ARCHITECTURE.md) — how the system is put together |
| **Then** | [`DECISIONS.md`](./DECISIONS.md) — why it is put together that way |
| **If you are changing code** | [`CONTRIBUTING.md`](./CONTRIBUTING.md) — the rules a change has to follow |

---

## Where to start, by intent

**You are reviewing this as a portfolio piece.**
`../README.md` → [`ARCHITECTURE.md`](./ARCHITECTURE.md) →
[`DECISIONS.md`](./DECISIONS.md) → [`SPEC.md`](./SPEC.md). The README opens
with the parts of the codebase that are not obvious; the decision log is the
part that is genuinely hand-written and worth your time.

**You are a contributor and you are about to change something.**
[`CONTRIBUTING.md`](./CONTRIBUTING.md) first, then
[`ARCHITECTURE.md`](./ARCHITECTURE.md) for the module boundaries, then
[`MIGRATIONS.md`](./MIGRATIONS.md) if your change touches the database.

**You want to understand a subsystem.**

| Subsystem | Read |
|---|---|
| Data model, tenancy, request path | [`ARCHITECTURE.md`](./ARCHITECTURE.md) |
| Database changes | [`MIGRATIONS.md`](./MIGRATIONS.md) |
| Roles, capabilities, what a user may do | [`RBAC.md`](./RBAC.md) |
| Which features belong to which plan tier | [`TIER-AUDIT.md`](./TIER-AUDIT.md) |
| The iOS app and the AR scanner | [`IOS.md`](./IOS.md) and [`IOS-AR.md`](./IOS-AR.md) |
| The customer-facing portal | [`SPEC.md`](./SPEC.md) and [`CUSTOMER-PORTAL.md`](./CUSTOMER-PORTAL.md) |
| Security model and known risk | [`SECURITY-POSTURE.md`](./SECURITY-POSTURE.md) |

**You want to know what is planned and what is deferred.**
[`ROADMAP-2026-Q3.md`](./ROADMAP-2026-Q3.md) for the plan and its gates,
[`FUTURE-WORK.md`](./FUTURE-WORK.md) for what was deliberately postponed.

**You want the product, not the implementation.**
[`PRODUCT.md`](./PRODUCT.md) for the specification, [`DESIGN.md`](./DESIGN.md)
for the full design including pricing, [`PRICING.md`](./PRICING.md) for the
pricing model and the cost basis behind it.

---

## The documents

### Orientation

| Document | What it covers |
|---|---|
| [`ARCHITECTURE.md`](./ARCHITECTURE.md) | The system: layers, module boundaries, the data model, the request path, and which decisions are load-bearing |
| [`DECISIONS.md`](./DECISIONS.md) | A chronological log of the decisions that shaped the product, the alternatives that were rejected, and the reasoning behind each one |
| [`CONTRIBUTING.md`](./CONTRIBUTING.md) | The operating manual for changing the backend: exact file paths, exact patterns, and the rules that are not obvious from the code |
| [`MIGRATIONS.md`](./MIGRATIONS.md) | The migration workflow, the idempotent runner, the `CHECK`-constraint recipe, and the production incidents that shaped the tooling |
| [`SECURITY-POSTURE.md`](./SECURITY-POSTURE.md) | What the security model protects against, what it explicitly does not, and the residual risk that is accepted |

### Product

| Document | What it covers |
|---|---|
| [`PRODUCT.md`](./PRODUCT.md) | The product specification: the problem, the wedge, the plan tiers, the launch gates |
| [`DESIGN.md`](./DESIGN.md) | The full design: surfaces, brand tokens, tier tables, and the pricing model as it ships |
| [`PRICING.md`](./PRICING.md) | The pricing model, the cost basis behind it, and the margin that follows |
| [`RBAC.md`](./RBAC.md) | The role model: seven roles, the capability matrix, and the enforcement points |
| [`TIER-AUDIT.md`](./TIER-AUDIT.md) | Which feature belongs to which plan tier, and where the gaps were |
| [`ROADMAP-2026-Q3.md`](./ROADMAP-2026-Q3.md) | The delivery plan and the gates it has to pass |
| [`FUTURE-WORK.md`](./FUTURE-WORK.md) | Work that was deliberately deferred, and why |

### Surfaces

| Document | What it covers |
|---|---|
| [`BID-GENERATOR.md`](./BID-GENERATOR.md) | The bid creation flow, from the entry point to the priced proposal |
| [`CUSTOMER-PORTAL.md`](./CUSTOMER-PORTAL.md) | The customer-facing experience: proposal acceptance, invoices, messages |
| [`SPEC.md`](./SPEC.md) | The customer portal specification. The test suite checks the code against this document, section by section |
| [`FIELD-OPS.md`](./FIELD-OPS.md) | The field-operations layer: scheduling, crews, time capture, and the order the work was implemented in |
| [`DASHBOARD-WIDGET-DENSITY.md`](./DASHBOARD-WIDGET-DENSITY.md) | How each dashboard widget renders at each size, and the policy behind it |
| [`UI-UX-ROADMAP.md`](./UI-UX-ROADMAP.md) | The design surface plan: the dashboards, subtabs, role chips, and email previews |
| [`UX-DESKTOP-MOBILE-SPLIT.md`](./UX-DESKTOP-MOBILE-SPLIT.md) | The breakpoint policy, the popup-overflow guard, and the horizontal-fit guard |
| [`DOCUSEAL.md`](./DOCUSEAL.md) | The electronic-signature plan for proposals and contracts |
| [`PDF-PLAN.md`](./PDF-PLAN.md) | The PDF pipeline, the three renderers that were tried, and why the third one ships |

### iOS and AR

| Document | What it covers |
|---|---|
| [`IOS.md`](./IOS.md) | The Swift client: the AR scanning pipeline, the session lifecycle, and the coverage of the test suite |
| [`IOS-AR.md`](./IOS-AR.md) | The AR specification: what is measured, how it is measured, and the two hard problems it solves |
| [`CAPTURE-EVERYTHING.md`](./CAPTURE-EVERYTHING.md) | What the scanner captures, what it deliberately does not, and what is still open |
| [`SCAN-REVIEW.md`](./SCAN-REVIEW.md) | The pre-bid review screen: what the operator checks before the price goes out |

### Payments and growth

| Document | What it covers |
|---|---|
| [`STRIPE-CONNECT.md`](./STRIPE-CONNECT.md) | Stripe Connect: per-organisation merchant accounts, and why the current model carries a money-transmission risk |
| [`AEO-SEO-STRATEGY.md`](./AEO-SEO-STRATEGY.md) | The acquisition strategy: search, answer engines, and the content plan |
| [`MARKETING-REFRESH.md`](./MARKETING-REFRESH.md) | The marketing site rebuild: landing page, story, and pricing page |
| [`BETA.md`](./BETA.md) | The design-partner cohort: how it is run and what it measures |
| [`BRAND-VOICE.md`](./BRAND-VOICE.md) | The brand voice, locked |
| [`ILLUSTRATION_LANGUAGE.md`](./ILLUSTRATION_LANGUAGE.md) | How illustrations are written and drawn, so they stay consistent |

### Audits

| Document | What it covers |
|---|---|
| [`A11Y-SWEEP-12.md`](./A11Y-SWEEP-12.md) | The full accessibility audit: every page, every finding, and the fixes that cleared them |
| [`A11Y-SWEEP-15.md`](./A11Y-SWEEP-15.md) | The follow-up sweep, and the pages that still need a re-audit with a signed-in session |

---

## Conventions used across these documents

Most of the long documents follow the same shape, so a reader who knows one
of them knows the rest.

- **Status** — where the work stands as of the date in the line.
- **Pairs with** — the other documents that carry the other half of the same
  decision. Cross-links are one-directional in places; when a link points at a
  section that no longer exists, the surrounding text usually explains what
  replaced it.
- **Supersedes** — the earlier document or section this one replaced, and why.
- **Distribution** — removed from the public tree. These documents were
  originally internal working notes.

Sections are numbered and stable. Where a section is referenced from the code
or from a test, the number is the contract, and the text is expected to move
around it rather than the other way.

---

## Keeping the documentation honest

The specification is enforced by the test suite rather than by review. The
customer portal specification ([`SPEC.md`](./SPEC.md)) is checked section by
section: the tests read the document and assert that the code matches it, so
a specification that drifts from the implementation fails the build instead of
quietly becoming wrong.

The same pattern runs through the rest of the tree. Most of the test suite
consists of source-read tests that pin an invariant — a rule, a file path, a
guard — so that an agent working in the repository cannot break a constraint
without a test going red.

That is the mechanism to use when you change something: find the test that
pins the behaviour you are about to change, and change it in the same commit.
A new invariant wants a new test, not a new paragraph in a document.
