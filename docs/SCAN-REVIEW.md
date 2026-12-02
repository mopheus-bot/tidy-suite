# — Pre-bid review screen

**Status:** design locked in (2026-09-04, this session)
**Owner:** iOS (Tidy Go)
**Depends on:** shipped (captured objects, surfaces, sections are the input)
**Blocks:** (per-category pricing — the sidecar from this doc is 's audit trail)
**Implementation:** (~1 day) + (~1-2 days), see "Out of scope" below

---

## 1. Goal

The AR scanner captures more than the competition (wedge v1). The review screen is the wedge v2: it surfaces what we measured, lets the operator override in 10 seconds, and produces a clean prefill for BidEdit that **can still be overridden from inside BidEdit** without ever losing data.

**The invariant:** *nothing the scanner measured is ever lost. Items are toggled on or off to contribute to the bid — never deleted.* This is what makes "we measure more" defensible against "what if the scanner is wrong" — the operator can always see what was measured and choose to include or exclude.

## 2. User flow

```
                ┌─────────────────────┐
                │  AR scan (RoomPlan) │  ← live bottom sheet over AR
                │                     │     (mini-list per-room)
                └──────────┬──────────┘
                           │ tap Done
                           ▼
                ┌─────────────────────┐
                │  AR dismissal       │
                └──────────┬──────────┘
                           │ auto-present
                           ▼
       ┌───────────────────────────────────┐
       │  ScanReviewView (full-screen)     │
       │  ─────────────────────────────    │
       │  items grouped floor → section    │  ← NEW in M5.2
       │  → category, default all checked  │
       │  "X items excluded — tap" footer  │
       │                          [Continue]│  ← top-right
       └────────────┬──────────────────────┘
                    │ tap Continue
                    ▼
       ┌───────────────────────────────────┐
       │  BidEditView (with prefillFrom-   │
       │  Review: [ReviewedArea])          │
       │  ─────────────────────────────    │
       │  [Manage scanned items]           │  ← re-opens the review
       │  + Areas list (auto-prefilled)    │     screen as a sheet
       │  + Manual entries (operator-added)│
       └────────────┬──────────────────────┘
                    │ tap Save
                    ▼
       ┌───────────────────────────────────┐
       │  Bid saved with ScanReview-       │
       │  Sidecar (full scan + includedIds │
       │  + excludedIds + profileId)       │
       └───────────────────────────────────┘
```

## 3. Locked-in decisions

### 3.1 Review screen placement
**Full-screen** between AR dismissal and `BidEditView`. Reachable from `BidEditView` as a **sheet** (re-entry for override).

### 3.2 Live bottom sheet over AR
**Mini-list per-room** during scanning. One row per detected `CapturedSection` (e.g. "Living room", "Kitchen") with the captured items in that room: `"Living room: 2 chairs · 1 sofa"`. Updates in real time as RoomPlan reports new sections + objects. The total item count is the header (e.g. "14 items across 3 rooms"). At scan completion, the operator taps the same Done button they would have without the sheet; the sheet's last state is the starting state for the post-scan review.

*"For now"* — the design is provisional. If the live sheet turns out to be too heavy in the simulator, fall back to a count-only header. Tracked in the acceptance criteria.

### 3.3 Default check state
**All checked** when no price profile is selected. Matches the original spec ("operator unchecks what doesn't apply"). The price profile can override the default per category — see

### 3.4 Unchecked items visibility
**Collapsed footer**: `"3 items excluded — tap to expand"`. Tapping the footer expands a section listing the excluded items with a one-tap "Re-include" action per item. Keeps the main list clean while honoring the "nothing is ever lost" invariant.

### 3.5 BidEdit toggle entry
**"Manage scanned items" button** in `BidEditView` re-opens the review screen as a sheet. Edits made there update the same `ScanReviewState` (two-way bound). The post-scan review screen and the BidEdit's re-entry sheet are the SAME view — no duplicate UI.

### 3.6 Price profile integration
The office (web) creates price profiles. A price profile's `category_rules: JSON` (added) drives the review screen's initial check state:

| Price profile rule | Review screen default |
|---|---|
| `category: "floor"` is `required` | `isIncluded = true` (locked — operator can still uncheck) |
| `category: "table"` is `optional` | `isIncluded = false` (operator opts in) |
| Category not mentioned in profile | Falls back to **all checked**|
| No profile selected at all | All checked |

The price profile sets the **default**, not a hard constraint. The operator can always override (uncheck a "required" item, or check an "optional" item). The audit sidecar records what was actually included.

* ships without the price profile integration wired up — `isIncluded` defaults to `true` for everything, the same as (or a follow-up) wires the profile → default state mapping.*

### 3.7 "Reviewed but excluded" sidecar
Every checked/unchecked decision is persisted with the bid as a sidecar. The sidecar has the full scan result + the include/exclude decisions, so (per-category pricing) can:
- Bill correctly for the included items
Show the operator a "you excluded 4 chairs worth $X — re-include?" prompt if the bid is unusually low (audit UX)

Stored in the bid, not the scan. The scan is the raw measurement; the sidecar is the operator's interpretation at bid-time.

### 3.8 Grouping order
**Floor → Section → Category** (in that order). Each level is a collapsible section. Within a category, items are listed individually (e.g. "Chair 1", "Chair 2", "Chair 3" — not "3 chairs"). Every item has a clearly identifiable label so the operator knows what they're checking/unchecking. Categories without items don't get a section (no empty "Tables: 0" headers).

## 4. Data model

```swift
// In Sources/API/Models.swift (new)

// MARK: - M5.2 review screen

/// One item in the review screen. One entry per detected
/// CapturedObject / CapturedSurface / CapturedSection. The operator's
/// include/exclude decision lives on `isIncluded`. The original
/// measurement data is NOT copied here — it's referenced by `id`
/// against the source `ScanResult` (avoids a 1MB+ scan getting
/// duplicated 14 times just to track 14 checkboxes).
struct ReviewedItem: Codable, Equatable, Identifiable {
    /// Matches `CapturedObject.id` / `CapturedSurface.id` / the
    /// `CapturedSectionInfo.label` (sections don't have a UUID; we
    /// synthesize one in `ScanReviewState.init`).
    let id: UUID
    let source: Source
    let category: String        // "table", "wall", "livingRoom", ...
    let subType: String?        // first attribute for objects, e.g. "chair.dining"
    let displayLabel: String    // "Dining chair", "Living room wall", "Living room"
    var isIncluded: Bool        // the operator's decision (mutates in-place)

    enum Source: String, Codable, CaseIterable {
        case capturedObject      // furniture/fixture (table, chair, sofa, ...)
        case capturedSurface     // wall, door, window, floor, opening
        case capturedSection     // livingRoom, kitchen, ...
    }
}

/// The mutable state of the review screen. Built once from a
/// `ScanResult` (in `init(scanResult:profile:)`), then mutated by
/// the operator's tap-toggle actions. `includedIds` / `excludedIds`
/// are computed from `items` so they stay consistent.
struct ScanReviewState: Codable, Equatable {
    let scanResult: ScanResult              // immutable source of truth
    var items: [ReviewedItem]               // mutable, the operator's decisions
    let profileId: String?                  // the price profile driving defaults (M5.3)
    let reviewedAt: Date                    // when this state was created/last edited

    var includedIds: Set<UUID> {
        Set(items.filter(\.isIncluded).map(\.id))
    }
    var excludedIds: Set<UUID> {
        Set(items.filter { !$0.isIncluded }.map(\.id))
    }

    init(scanResult: ScanResult, profileId: String? = nil) {
        // Build the items array: one entry per captured object, surface,
        // and section. Default isIncluded = true (all checked, per §3.3).
        // Profile-aware defaults (per §3.6) are wired in M5.3 — for M5.2b
        // we always default to true regardless of profile.
        ...
    }
}

/// Persisted alongside the bid. The full scan + the operator's
/// decisions. M5.3 reads this to compute per-category pricing AND
/// to surface the "you excluded X — re-include?" audit prompt.
struct ScanReviewSidecar: Codable, Equatable {
    let scanResult: ScanResult
    let includedIds: [UUID]
    let excludedIds: [UUID]
    let profileId: String?
    let reviewedAt: Date
}
```

**Where the sidecar lives on the backend (ticket):**
- New nullable column on `bids`: `scan_review_sidecar TEXT` (JSON-encoded `ScanReviewSidecar`).
- iOS sends it as part of the `POST /api/bids` body (and `PATCH` for updates).
- The column is nullable — bids without a scan (manual entry, web-only) leave it null.
Can defer the backend column; the sidecar lives in iOS memory + the bid draft until saved. The first time the bid is saved, we add the column.

## 5. iOS view structure

```
Sources/Modules/Scanner/ScanReviewView.swift   (new — the review screen, full-screen + sheet)
Sources/Modules/Scanner/ScanReviewState.swift  (new — the data model above)
Sources/Modules/Scanner/LiveARSheet.swift      (new — the bottom sheet over AR)
Sources/Tabs/BidEditView.swift                  (modified — prefillFromReview + "Manage scanned items")
Sources/Tabs/NewBidWizardView.swift             (modified — routes AR → ScanReviewView → BidEditView)
```

The review screen is reusable: same view for the post-scan flow and the BidEdit sheet. The only difference is presentation (full-screen vs sheet) and the Continue button label (the sheet uses "Done" since the bid is already open).

## 6. Out of scope (or later)

**Per-item dimension editing** (e.g. "the chair was measured at 0.5m × 0.5m × 0.9m, but it should be 0.6m × 0.6m × 1.0m"). is check/uncheck only. Adding dimension editing is a 1-2 day follow-up.
**Low-confidence warnings** ("this chair was detected at 60% confidence — please verify"). reads `surfaceConfidence.low` + the per-object `confidence` field. Banner above the unchecked list.
**per-attribute pricing** (per-attribute rules, per-line-item cost). /c just passes the include/exclude decisions; turns them into bid line items.
**The "X items excluded" prompt in the bid form** ("you excluded 4 chairs worth $X — re-include?"). audit UX.
**The backend column for `scan_review_sidecar`**. keeps the sidecar in iOS memory + bid draft; first save with a sidecar needs the column added.

## 7. Acceptance criteria for (this doc)

- [x] Review screen placement locked (full-screen, BidEdit re-entry as sheet)
- [x] Live bottom sheet over AR locked (mini-list per-room)
[x] Default check state locked (all checked, profile override)
- [x] Unchecked items visibility locked (collapsed footer, expand on tap)
- [x] BidEdit toggle entry locked ("Manage scanned items" → review as sheet)
[x] Price profile integration scoped (profile drives defaults, overrideable; defers the wire-up)
[x] Sidecar scoped (ScanReviewSidecar struct, persisted on the bid)
- [x] Grouping order locked (floor → section → category)
- [x] Data model drafted (`ReviewedItem`, `ScanReviewState`, `ScanReviewSidecar`)
[x] Out-of-scope items called out

## 8. Acceptance criteria for (the implementation)

When is "done":
-  User can scan a room and see the live bottom sheet update with the per-room mini-list
-  User taps Done → AR dismisses → `ScanReviewView` appears full-screen
-  `ScanReviewView` shows all detected items grouped floor → section → category, default all checked
-  User can uncheck an item; it disappears from the main list and the "X items excluded" footer count goes up
-  User can tap the footer to expand and see the excluded list, with a "Re-include" action per item
-  User taps Continue (top-right) → `BidEditView` opens with the included items prefilled
-  `BidEditView` shows a "Manage scanned items" button
-  Tapping that button re-opens `ScanReviewView` as a sheet
-  Edits in the sheet update the same `ScanReviewState` (Continue in the sheet = "Done" → returns to BidEdit)
Saving the bid persists the sidecar (in iOS memory + bid draft; backend column added)
-  Manual entries in `BidEditView` are not affected by the review screen
-  Skip path (no scan) → `ScanReviewView` doesn't appear, `BidEditView` opens empty
-  Unit tests pin: `ReviewedItem` / `ScanReviewState` Codable round-trips, the included/excluded ID sets stay consistent through toggle mutations, the "Manage scanned items" sheet shares state with the post-scan review (no duplicates)

## 9. Open questions for

The exact per-attribute pricing rules in `category_rules: JSON`.
- Whether the "X items excluded" prompt in BidEdit is a banner, a modal, or both.
- Whether the live bottom sheet during AR should be dismissible (operator says "stop showing this" and the post-scan review takes over from scratch).
- Whether the review screen re-appears if the operator opens a saved bid (current plan: no — use the persisted sidecar).

---

**Cross-references:**
- [CAPTURE-EVERYTHING.md](./CAPTURE-EVERYTHING.md) — the data model this doc consumes
- [docs/IOS.md §M5](../docs/IOS.md) The iOS roadmap, entry will be updated to point here
