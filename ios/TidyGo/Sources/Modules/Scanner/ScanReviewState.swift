//
//  ScanReviewState.swift
//  Tidy Go
//
//  v2 M4 iOS M5.2b (2026-09-04) — the pre-bid review screen's
//  data model. Pairs with the design doc in
//  docs/M5.2-SCAN-REVIEW.md.
//
//  The "scan review" flow:
//    1. AR scan → ScanResult (M5.1a's per-object + per-surface
//       data, M5.1b's polygon-accurate + per-door data).
//    2. ScanReviewState is built from the ScanResult — one
//       ReviewedItem per detected CapturedObject / CapturedSurface.
//    3. The operator toggles each item on/off in the
//       ScanReviewView (full-screen or sheet — same view, two
//       presentations).
//    4. On Continue, the state passes forward to BidEditView
//       (which prefills from `includedIds`) and gets persisted
//       as a ScanReviewSidecar when the bid saves.
//
//  Why a class + ObservableObject (not a struct):
//    The state needs to be shareable between the post-scan
//    review (from NewBidWizardView) and the BidEdit "Manage
//    scanned items" sheet. Both views need to see live mutations —
//    check an item in the sheet, see it checked in the bid form.
//    Value types would force a round-trip copy on every toggle.
//
//  Why a separate `ReviewedItem` per detected thing (not just a
//  bool on the source):
//    The list needs to be groupable, sortable, and identifiable
//    in the UI. The source ScanResult is the canonical data; the
//    ReviewedItem is a per-row UI pointer back to that data.
//    The "id" on ReviewedItem matches the source UUID so we
//    can always look up the original measurement.

import Foundation
import Combine

// MARK: - ReviewedItem

/// One toggleable item in the review screen. One entry per detected
/// CapturedObject / CapturedSurface. The operator's include/exclude
/// decision lives on `isIncluded`; the original measurement data is
/// NOT copied here — it's referenced by `id` against the source
/// `ScanResult` (avoids duplicating a 1MB+ scan's worth of
/// geometry data just to track a checkbox).
struct ReviewedItem: Codable, Equatable, Identifiable {
    /// Matches `CapturedObject.id` or `CapturedSurface.id` in the
    /// source ScanResult.
    let id: UUID
    let source: Source
    /// RoomPlan category — "table", "wall", "floor", "door",
    /// "window", "refrigerator", etc. The raw RoomPlan string; the
    /// UI humanizes it (e.g. "table" → "Table").
    let category: String
    /// First attribute, if any. For objects this is the sub-type
    /// (e.g. "chair.dining" → "dining"). For surfaces it's nil
    /// (surfaces don't have attributes).
    let subType: String?
    /// Human-readable label for the row. e.g.
    ///   "Dining chair"  (object with attribute)
    ///   "Table"         (object without attribute)
    ///   "Wall"          (surface, no sub-type)
    ///   "Floor"         (surface)
    /// v2 M4 iOS M5.2c — `var` so the operator can update the
    /// label by editing the sub-type (e.g. "Chair" → "Dining
    /// chair" when they tag a chair as a dining chair).
    var displayLabel: String
    /// The operator's decision. Default true (all checked, per the
    /// design doc §3.3). Mutated by the toggle action in the
    /// review screen.
    var isIncluded: Bool
    /// Which story (floor) the item is on. For multi-floor
    /// buildings, this drives the floor-grouping in the UI. Most
    /// cleaning is single story so usually 0.
    let story: Int
    /// Free-form note shown next to the row when the operator
    /// needs to know what this item is. For walls: "5m × 3m". For
    /// objects: "<dimensions>". Populated from the source's
    /// dimensions at build time. v2 M4 iOS M5.2c (2026-09-05) —
    /// this is now computed (was `let`); if the operator has
    /// edited the dimensions, the edited values appear here.
    let detailLine: String?
    /// The detection confidence from the source scan — "high" /
    /// "medium" / "low". v2 M4 iOS M5.2c — drives the
    /// low-confidence warning in the review UI.
    let confidence: String
    /// v2 M4 iOS M5.2c (2026-09-05) — the operator's edited
    /// dimensions. nil = use the source's dimensions (the
    /// detected values). When the operator taps an item to edit,
    /// this gets set to the new values; the source ScanResult
    /// stays untouched (the "nothing is ever lost" invariant —
    /// the original measurement is in the source, the operator's
    /// edit is in this override). The bid calculator (M5.3) reads
    /// this when present.
    var editedDimensions: SIMDLengths?
    /// v2 M4 iOS M5.2c (2026-09-05) — the operator's edited
    /// sub-type (e.g. "chair.dining" → "sofa.lShaped"). Same
    /// "override, don't replace" semantics as editedDimensions.
    var editedSubType: String?

    /// What kind of detection this item came from. Drives the
    /// icon + the display category header in the review UI.
    enum Source: String, Codable, CaseIterable {
        case capturedObject
        case capturedSurface

        var displayName: String {
            switch self {
            case .capturedObject: return "Objects"
            case .capturedSurface: return "Surfaces"
            }
        }

        var systemImage: String {
            switch self {
            case .capturedObject: return "cube.box"
            case .capturedSurface: return "square.split.bottomrightquarter"
            }
        }
    }

    /// The dimensions the bid calculator (M5.3) should use:
    /// the operator's edit if present, else zero. The caller
    /// (the M5.3 path) is responsible for falling back to the
    /// source's dimensions when the override is nil.
    ///
    /// v2 M4 iOS M5.2c (2026-09-05) — the M5.1b `accurateSqft`
    /// formula on `CapturedSurface` can't see this override
    /// (it reads the source directly). The M5.3 path will
    /// resolve the effective dimensions via this method and
    /// call the same shoelace formula on the polygon's
    /// underlying data — the override just changes the
    /// bounding-box fallback.
    func effectiveDimensions() -> SIMDLengths? {
        return editedDimensions
    }
}

// MARK: - ScanReviewState

/// The mutable state of the review screen. Built once from a
/// `ScanResult` (in `init(scanResult:profileId:)`), then mutated by
/// the operator's tap-toggle actions. `includedIds` / `excludedIds`
/// are computed from `items` so they stay consistent.
@MainActor
final class ScanReviewState: ObservableObject {
    /// The source of truth. Immutable for the lifetime of this
    /// state — the operator's decisions live on `items`, not on
    /// the scan itself.
    let scanResult: ScanResult
    /// Which price profile was used to set the initial defaults
    /// (per the design doc §3.6). nil = no profile selected (all
    /// items default to included, per §3.3). M5.2b ignores this —
    /// the profile-driven defaults are M5.3's wire-up. Kept on
    /// the struct so the sidecar can record which profile was
    /// used (the M5.3 audit trail).
    let profileId: String?
    /// When this state was created. Used as the `reviewedAt` on
    /// the sidecar. Not shown in the UI for M5.2b.
    let createdAt: Date
    /// The toggleable list. Mutates in-place on the toggle
    /// actions. The `@Published` triggers SwiftUI re-renders in
    /// both the post-scan review and the BidEdit sheet.
    @Published var items: [ReviewedItem]

    init(scanResult: ScanResult, profileId: String? = nil) {
        self.scanResult = scanResult
        self.profileId = profileId
        self.createdAt = Date()
        self.items = Self.buildItems(from: scanResult)
    }

    /// Build the ReviewedItem array from a ScanResult. One entry
    /// per detected CapturedObject + one per CapturedSurface.
    /// Surfaces come first in the array (the UI groups them
    /// above objects within each floor, matching the v2 M5 "surfaces
    /// then objects" display order).
    ///
    /// Default `isIncluded = true` for every item (per design
    /// doc §3.3). M5.3 will override the default based on the
    /// price profile's `category_rules`.
    static func buildItems(from scanResult: ScanResult) -> [ReviewedItem] {
        var out: [ReviewedItem] = []
        // Surfaces first.
        for s in scanResult.capturedSurfaces {
            out.append(ReviewedItem(
                id: s.id,
                source: .capturedSurface,
                category: s.category,
                subType: nil,
                displayLabel: humanizeSurfaceCategory(s.category),
                isIncluded: true,
                story: s.story,
                detailLine: surfaceDetailLine(s),
                confidence: s.confidence,
                editedDimensions: nil,
                editedSubType: nil
            ))
        }
        // Then objects.
        for o in scanResult.capturedObjects {
            // The sub-type is the first attribute that contains a
            // "." (RoomPlan's dotted naming: "chair.dining",
            // "sofa.lShaped"). If no attribute, sub-type is nil.
            let subType = o.attributes.first { $0.contains(".") }
            out.append(ReviewedItem(
                id: o.id,
                source: .capturedObject,
                category: o.category,
                subType: subType,
                displayLabel: humanizeObjectLabel(category: o.category, subType: subType),
                isIncluded: true,
                story: o.story,
                detailLine: objectDetailLine(o),
                confidence: o.confidence,
                editedDimensions: nil,
                editedSubType: nil
            ))
        }
        return out
    }

    // MARK: - ID set computed properties

    /// Set of UUIDs the operator has INCLUDED. Recomputed on
    /// every read so it stays consistent with the latest items
    /// state. The bid calculator (M5.3) reads this.
    var includedIds: Set<UUID> {
        Set(items.filter { $0.isIncluded }.map(\.id))
    }

    /// Set of UUIDs the operator has EXCLUDED. The "reviewed but
    /// excluded" sidecar (for the M5.3 audit) records this so
    /// the bid form can later show "you excluded 4 chairs worth
    /// $X — re-include?" prompts.
    var excludedIds: Set<UUID> {
        Set(items.filter { !$0.isIncluded }.map(\.id))
    }

    // MARK: - Toggle actions

    /// Flip the include state of one item. No-op if the id isn't
    /// found (defensive — the id is always sourced from `items`
    /// in the UI, but this protects against future binding bugs).
    func toggle(itemId: UUID) {
        guard let idx = items.firstIndex(where: { $0.id == itemId }) else { return }
        items[idx].isIncluded.toggle()
    }

    /// Force-include an item (e.g. from the "X items excluded"
    /// footer's "Re-include" action). No-op if not found.
    func include(itemId: UUID) {
        guard let idx = items.firstIndex(where: { $0.id == itemId }) else { return }
        items[idx].isIncluded = true
    }

    /// Force-exclude an item (also from the footer). No-op if
    /// not found.
    func exclude(itemId: UUID) {
        guard let idx = items.firstIndex(where: { $0.id == itemId }) else { return }
        items[idx].isIncluded = false
    }

    // MARK: - Edit actions (M5.2c)

    /// v2 M4 iOS M5.2c (2026-09-05) — set the operator's edited
    /// dimensions for one item. The source ScanResult stays
    /// untouched — the override lives in the sidecar (M5.2c adds
    /// the backend column). No-op if the id isn't found.
    func setEditedDimensions(itemId: UUID, dimensions: SIMDLengths) {
        guard let idx = items.firstIndex(where: { $0.id == itemId }) else { return }
        items[idx].editedDimensions = dimensions
    }

    /// v2 M4 iOS M5.2c (2026-09-05) — clear the operator's
    /// dimension edit (revert to the source's detected values).
    /// No-op if the id isn't found.
    func clearEditedDimensions(itemId: UUID) {
        guard let idx = items.firstIndex(where: { $0.id == itemId }) else { return }
        items[idx].editedDimensions = nil
    }

    /// v2 M4 iOS M5.2c (2026-09-05) — set the operator's edited
    /// sub-type. Used when the operator says "this isn't a
    /// dining chair, it's a sofa" (e.g. RoomPlan mis-classified).
    /// No-op if the id isn't found.
    func setEditedSubType(itemId: UUID, subType: String?) {
        guard let idx = items.firstIndex(where: { $0.id == itemId }) else { return }
        items[idx].editedSubType = subType
        // Also update the display label so the row reads correctly.
        let newLabel = humanizeObjectLabel(category: items[idx].category, subType: subType)
        items[idx].displayLabel = newLabel
    }

    // MARK: - Low-confidence (M5.2c)

    /// v2 M4 iOS M5.2c (2026-09-05) — count of items detected
    /// with low confidence. Drives the warning banner at the
    /// top of the review screen (per design doc §6).
    var lowConfidenceCount: Int {
        items.filter { $0.confidence == "low" }.count
    }

    /// True when at least one item has low confidence. Used to
    /// gate the warning banner.
    var hasLowConfidenceItems: Bool {
        lowConfidenceCount > 0
    }

    /// Items detected with low confidence. The detail screen
    /// uses this to highlight the rows the operator should
    /// double-check.
    var lowConfidenceItems: [ReviewedItem] {
        items.filter { $0.confidence == "low" }
    }

    // MARK: - Sidecar export

    /// Snapshot the state for persistence (M5.2c — the backend
    /// `scan_review_sidecar` column). M5.2b keeps the sidecar
    /// in iOS memory only; this method exists so the persistence
    /// path is one line when the column lands.
    func makeSidecar() -> ScanReviewSidecar {
        let edits: [UUID: SIMDLengths] = items.reduce(into: [:]) { acc, item in
            if let edited = item.editedDimensions { acc[item.id] = edited }
        }
        let subTypeEdits: [UUID: String] = items.reduce(into: [:]) { acc, item in
            if let edited = item.editedSubType { acc[item.id] = edited }
        }
        return ScanReviewSidecar(
            scanResult: scanResult,
            includedIds: Array(includedIds),
            excludedIds: Array(excludedIds),
            profileId: profileId,
            reviewedAt: createdAt,
            editedDimensions: edits,
            editedSubTypes: subTypeEdits,
            lowConfidenceCount: lowConfidenceCount
        )
    }
}

// MARK: - ScanReviewSidecar

/// Persisted alongside the bid (M5.2c — the `scan_review_sidecar`
/// column on `bids`). The full scan + the operator's decisions,
/// so M5.3 (per-category pricing) can:
///   - Bill correctly for the included items
///   - Surface the "you excluded 4 chairs worth $X — re-include?"
///     audit prompt when a bid is unusually low
///
/// Stored in the bid, not the scan. The scan is the raw
/// measurement; the sidecar is the operator's interpretation at
/// bid-time.
struct ScanReviewSidecar: Codable, Equatable {
    let scanResult: ScanResult
    let includedIds: [UUID]
    let excludedIds: [UUID]
    let profileId: String?
    let reviewedAt: Date
    /// v2 M4 iOS M5.2c (2026-09-05) — the operator's edited
    /// dimensions, keyed by item id. The source ScanResult
    /// stays untouched; M5.3 reads this override map when
    /// computing per-attribute pricing. Only items that the
    /// operator actually edited appear in this dict.
    let editedDimensions: [UUID: SIMDLengths]
    /// v2 M4 iOS M5.2c (2026-09-05) — the operator's edited
    /// sub-types (e.g. "sofa.lShaped" replacing "chair.dining"
    /// when RoomPlan mis-classified). Keyed by item id.
    let editedSubTypes: [UUID: String]
    /// v2 M4 iOS M5.2c (2026-09-05) — count of items detected
    /// with low confidence. Recorded so the BidEdit can surface
    /// the warning even if the operator skips the review screen
    /// (e.g. they go through the "skip" path or open a saved
    /// bid with an old sidecar).
    let lowConfidenceCount: Int
}

// MARK: - Grouping (consumed by the review UI)

extension ScanReviewState {
    /// Group items by story (floor), with surfaces and objects
    /// sub-grouped within each floor. The review UI consumes
    /// this for the floor → category layout.
    ///
    /// Returns an array of (story, surfaceGroups, objectGroups)
    /// tuples sorted by story ascending. Story 0 (ground floor)
    /// is always first. Within each story, surface groups come
    /// before object groups, and within each group, categories
    /// are sorted by first-appearance in the items array (preserves
    /// the scan's narrative).
    struct FloorGroup: Equatable {
        let story: Int
        let surfaces: [SourceGroup]
        let objects: [SourceGroup]
        var isEmpty: Bool { surfaces.isEmpty && objects.isEmpty }
    }

    struct SourceGroup: Equatable {
        let category: String
        let displayName: String
        let items: [ReviewedItem]
    }

    func groupedByFloor() -> [FloorGroup] {
        // Bucket items by story.
        var byStory: [Int: [ReviewedItem]] = [:]
        for item in items {
            byStory[item.story, default: []].append(item)
        }
        // Build the groups, sorted by story.
        return byStory.keys.sorted().map { story in
            let storyItems = byStory[story] ?? []
            return FloorGroup(
                story: story,
                surfaces: Self.groupByCategory(items: storyItems.filter { $0.source == .capturedSurface }),
                objects: Self.groupByCategory(items: storyItems.filter { $0.source == .capturedObject })
            )
        }
    }

    /// Group items by category within a single source (surfaces or
    /// objects). Preserves first-appearance order so the scan's
    /// narrative survives (a "table, chair, table" scan groups as
    /// "Tables: 2, Chairs: 1" not alphabetical).
    static func groupByCategory(items: [ReviewedItem]) -> [SourceGroup] {
        var order: [String] = []
        var buckets: [String: [ReviewedItem]] = [:]
        for item in items {
            if buckets[item.category] == nil {
                order.append(item.category)
            }
            buckets[item.category, default: []].append(item)
        }
        return order.map { cat in
            let bucketItems = buckets[cat] ?? []
            let displayName = bucketItems.first?.displayLabel ?? humanizeSurfaceCategory(cat)
            // For a group with one item, the group label is the
            // item's label (already humanized). For multiple items
            // in the same category, the group label is the
            // category name.
            return SourceGroup(
                category: cat,
                displayName: bucketItems.count == 1 ? bucketItems[0].displayLabel : humanizeSurfaceCategory(cat),
                items: bucketItems
            )
        }
    }
}

// MARK: - Human-readable labels

/// "table" → "Table", "refrigerator" → "Refrigerator", etc.
/// Used for both surface categories and object categories.
func humanizeSurfaceCategory(_ category: String) -> String {
    // Map a few common RoomPlan category names to nicer
    // human-readable forms. The fallback is title-case.
    let known: [String: String] = [
        "wall": "Wall",
        "floor": "Floor",
        "door": "Door",
        "window": "Window",
        "opening": "Opening",
        "door_open": "Door (open)",
        "door_closed": "Door (closed)",
        "table": "Table",
        "chair": "Chair",
        "sofa": "Sofa",
        "bed": "Bed",
        "storage": "Storage",
        "sink": "Sink",
        "toilet": "Toilet",
        "bathtub": "Bathtub",
        "stove": "Stove",
        "oven": "Oven",
        "refrigerator": "Refrigerator",
        "dishwasher": "Dishwasher",
        "washerDryer": "Washer / Dryer",
        "television": "TV",
        "fireplace": "Fireplace",
        "stairs": "Stairs",
    ]
    return known[category] ?? category.capitalized
}

/// Object display label includes the sub-type when present:
/// "chair" + "dining" → "Dining chair". Falls back to the
/// humanized category if no sub-type.
func humanizeObjectLabel(category: String, subType: String?) -> String {
    let base = humanizeSurfaceCategory(category)
    guard let sub = subType, !sub.isEmpty else { return base }
    // Sub-type is "chair.dining" — take the part after the dot
    // and prefix to the base.
    let parts = sub.split(separator: ".", maxSplits: 1, omittingEmptySubsequences: false)
    if parts.count == 2 {
        let modifier = String(parts[1])
        // Avoid duplication: "Dining chair" not "Dining Chair"
        if base.lowercased().hasPrefix(modifier.lowercased()) {
            return base
        }
        return "\(modifier.capitalized) \(base.lowercased())"
    }
    return base
}

/// One-line detail for a surface item: "5.0m × 3.0m" (the
/// bounding-box approximation; polygon-accurate is shown in
/// the BidEdit scan banner).
func surfaceDetailLine(_ s: CapturedSurface) -> String? {
    let l = formatMeters(s.dimensions.lengthM)
    let w = formatMeters(s.dimensions.widthM)
    // Skip the detail line for surfaces where width is 0 (the
    // common case for walls, where only lengthM + heightM are
    // meaningful). Check the raw Double, not the formatted
    // string.
    if s.dimensions.widthM < 0.01 { return "\(l)" }
    return "\(l) × \(w)"
}

/// One-line detail for an object item: "0.5m × 0.5m × 0.9m"
/// (the full 3D bounding box).
func objectDetailLine(_ o: CapturedObject) -> String? {
    let l = formatMeters(o.dimensions.lengthM)
    let w = formatMeters(o.dimensions.widthM)
    let h = formatMeters(o.dimensions.heightM)
    return "\(l) × \(w) × \(h)"
}

// MARK: - LiveARSheetModel (M5.2c)

/// v2 M4 iOS M5.2c (2026-09-05) — the live bottom sheet over
/// AR (per design doc §3.2). The AR scanner pushes incremental
/// updates to this model as RoomPlan detects new sections +
/// objects; the `LiveARSheet` SwiftUI view subscribes and
/// renders the per-room mini-list in real time.
///
/// Why a separate class (not part of ScanReviewState): the live
/// sheet is a CHILD of the AR scanner view, not of the review
/// state. The review state is only built AFTER the scan
/// completes. The live sheet lives in the AR flow only.
@MainActor
final class LiveARSheetModel: ObservableObject {
    /// Detected sections (rooms) so far, in the order they
    /// appeared. Each section has a label (e.g. "livingRoom")
    /// and the list of items detected IN that section. We use
    /// the section's label as the dictionary key (RoomPlan
    /// doesn't give sections UUIDs).
    @Published var sections: [LiveSection] = []
    /// Total item count across all sections. The header line
    /// shows "14 items across 3 rooms".
    @Published var totalItemCount: Int = 0
    /// The most recent update time. Used by the sheet to
    /// flash a "new" indicator when an item is added.
    @Published var lastUpdate: Date = Date()

    /// Push a new section (called from ARScannerView's
    /// RoomCaptureView delegate as sections are detected).
    /// No-op if the section is already in the list (the
    /// delegate can fire multiple times for the same section).
    func addSection(label: String) {
        if !sections.contains(where: { $0.label == label }) {
            sections.append(LiveSection(label: label, items: []))
        }
    }

    /// Push a new item to its section (objects only — surfaces
    /// don't have section labels in RoomPlan). The section is
    /// created if it doesn't exist yet.
    func addItem(category: String, sectionLabel: String?) {
        let label = sectionLabel ?? "Unidentified"
        if !sections.contains(where: { $0.label == label }) {
            sections.append(LiveSection(label: label, items: []))
        }
        if let idx = sections.firstIndex(where: { $0.label == label }) {
            sections[idx].items.append(LiveItem(category: category))
            totalItemCount += 1
            lastUpdate = Date()
        }
    }

    /// A mini per-room summary for the live sheet's row.
    /// E.g. "Living room: 2 chairs · 1 sofa"
    func roomSummary(for section: LiveSection) -> String {
        if section.items.isEmpty { return "Scanning…" }
        // Group by category, count, format as "2 chairs · 1 sofa".
        var counts: [String: Int] = [:]
        var order: [String] = []
        for item in section.items {
            if counts[item.category] == nil { order.append(item.category) }
            counts[item.category, default: 0] += 1
        }
        return order.map { cat in
            let n = counts[cat] ?? 0
            return pluralize(category: cat, count: n)
        }.joined(separator: " · ")
    }

    struct LiveSection: Equatable, Identifiable {
        let label: String
        var items: [LiveItem]
        var id: String { label }
    }

    struct LiveItem: Equatable {
        let category: String
    }
}

private func formatMeters(_ value: Double) -> String {
    // 0.5 → "0.50m", 5.0 → "5.00m", 12.3 → "12.3m". UI label;
    // the trailing zero is fine and avoids a regex hack.
    if value == 0 { return "0m" }
    if value >= 10 { return String(format: "%.1fm", value) }
    return String(format: "%.2fm", value)
}

/// Pluralize a RoomPlan category label with the right English
/// suffix. Used by the live AR sheet's per-room mini-list.
///
///   pluralize(category: "chair", count: 1) → "1 chair"
///   pluralize(category: "chair", count: 2) → "2 chairs"
///
/// Most categories just append "s" (chair → chairs). A few
/// have irregular plurals handled explicitly.
func pluralize(category: String, count: Int) -> String {
    let base = humanizeSurfaceCategory(category).lowercased()
    if count == 1 { return "1 \(base)" }
    // Irregular plurals.
    let irregulars: [String: String] = [
        "dishwasher": "dishwashers",  // regular
        "foot": "feet",
    ]
    if let plural = irregulars[base] { return "\(count) \(plural)" }
    return "\(count) \(base)s"
}
