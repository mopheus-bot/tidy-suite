//
//  ScanReviewView.swift
//  Tidy Go
//
//  v2 M4 iOS M5.2b (2026-09-04) — the pre-bid review screen.
//  Pairs with the design doc in docs/M5.2-SCAN-REVIEW.md.
//
//  The review screen surfaces everything the AR scanner
//  measured, grouped floor → source (surfaces / objects) →
//  category. Every item is toggleable. Default all-checked;
//  the operator unchecks what doesn't apply to *this* bid.
//  Unchecked items drop out of the prefill but are saved to
//  the ScanReviewSidecar (for the M5.3 audit trail).
//
//  Same view serves two presentations:
//   1. Full-screen between AR dismissal and BidEditView
//      (post-scan flow, from NewBidWizardView).
//   2. Sheet from BidEditView's "Manage scanned items" button
//      (re-entry, the operator tweaks what's included from
//      inside the bid form).
//
//  The two presentations share the SAME `ScanReviewState`
//  instance (a class + ObservableObject), so toggling in the
//  sheet updates the same data the bid form reads. No
//  duplicate state.

import SwiftUI

struct ScanReviewView: View {
    @Environment(\.dismiss) private var dismiss
    @ObservedObject var state: ScanReviewState
    /// Called when the operator taps the primary action
    /// (Continue full-screen, Done in the sheet). The parent
    /// dismisses the view.
    let onContinue: () -> Void
    /// True when presented as a sheet from BidEditView. False
    /// when presented as a full-screen cover from the wizard.
    /// Drives the primary action label + the close affordance
    /// (the sheet has a Cancel button + a Done button; the
    /// full-screen view has Continue + a Cancel).
    var presentedAsSheet: Bool = false

    /// Footer expansion state. Closed by default — the operator
    /// sees the count, taps to expand, sees the excluded list.
    @State private var isExcludedFooterExpanded = false
    /// v2 M4 iOS M5.2c (2026-09-05) — the item currently being
    /// edited (dimensions or sub-type). nil = no edit sheet is
    /// presented. The edit sheet is a child view (ItemEditSheet)
    /// that calls back with the new values.
    @State private var itemBeingEdited: ReviewedItem?

    var body: some View {
        NavigationStack {
            content
                .navigationTitle("Review scan")
                .navigationBarTitleDisplayMode(.inline)
                .toolbar {
                    if presentedAsSheet {
                        ToolbarItem(placement: .navigationBarLeading) {
                            Button("Cancel") { dismiss() }
                        }
                    }
                    ToolbarItem(placement: .navigationBarTrailing) {
                        Button(presentedAsSheet ? "Done" : "Continue") {
                            onContinue()
                        }
                        .fontWeight(.semibold)
                    }
                }
                // v2 M4 iOS M5.2c (2026-09-05) — the per-item
                // dimension / sub-type editor. Opens when the
                // operator taps an item row (see itemRow).
                .sheet(item: $itemBeingEdited) { item in
                    ItemEditSheet(
                        item: item,
                        scanResult: state.scanResult
                    ) { newDimensions, newSubType in
                        if let dims = newDimensions {
                            state.setEditedDimensions(itemId: item.id, dimensions: dims)
                        }
                        if let subType = newSubType {
                            state.setEditedSubType(itemId: item.id, subType: subType)
                        }
                        itemBeingEdited = nil
                    } onClear: {
                        // "Revert to detected" — clear both overrides.
                        state.clearEditedDimensions(itemId: item.id)
                        state.setEditedSubType(itemId: item.id, subType: item.subType)
                        itemBeingEdited = nil
                    } onCancel: {
                        itemBeingEdited = nil
                    }
                }
        }
    }

    // MARK: - Content

    @ViewBuilder
    private var content: some View {
        let groups = state.groupedByFloor()
        if groups.allSatisfy(\.isEmpty) {
            // Empty scan — no detected items to review. The
            // operator can still tap Continue to go forward
            // (BidEdit opens with no scan-based prefill).
            emptyState
        } else {
            ScrollView {
                LazyVStack(alignment: .leading, spacing: 24) {
                    if !groups.isEmpty {
                        // Header summary: total item count, surfaces
                        // vs objects, story breakdown.
                        reviewHeader(groups: groups)
                    }
                    // v2 M4 iOS M5.2c (2026-09-05) — low-confidence
                    // warning. Appears above the per-floor list when
                    // the scan detected items at low confidence.
                    // The operator should double-check these (per
                    // design doc §6).
                    if state.hasLowConfidenceItems {
                        lowConfidenceBanner
                    }
                    ForEach(groups, id: \.story) { group in
                        if !group.isEmpty {
                            floorSection(group: group)
                        }
                    }
                    // The "X items excluded" footer.
                    if !state.excludedIds.isEmpty {
                        excludedFooter
                    }
                }
                .padding(.horizontal, 16)
                .padding(.vertical, 12)
            }
        }
    }

    // MARK: - Low-confidence banner (M5.2c)

    @ViewBuilder
    private var lowConfidenceBanner: some View {
        let count = state.lowConfidenceCount
        HStack(alignment: .top, spacing: 10) {
            Image(systemName: "exclamationmark.triangle.fill")
                .foregroundStyle(.orange)
                .font(.title3)
            VStack(alignment: .leading, spacing: 4) {
                Text("\(count) item\(count == 1 ? "" : "s") detected with low confidence")
                    .font(.subheadline.weight(.semibold))
                Text("Tap each row to verify the dimensions and category. Low-confidence items are highlighted in the list below.")
                    .font(.caption)
                    .foregroundStyle(.secondary)
            }
            Spacer()
        }
        .padding(12)
        .background(
            RoundedRectangle(cornerRadius: 12)
                .fill(Color.orange.opacity(0.08))
        )
    }

    private var emptyState: some View {
        VStack(spacing: 12) {
            Spacer()
            Image(systemName: "viewfinder")
                .font(.system(size: 56))
                .foregroundStyle(.secondary)
            Text("Nothing to review")
                .font(.title3.weight(.semibold))
            Text("The scan didn't detect any items. Tap Continue to continue without a scan-based prefill.")
                .font(.subheadline)
                .foregroundStyle(.secondary)
                .multilineTextAlignment(.center)
                .padding(.horizontal, 24)
            Spacer()
        }
    }

    // MARK: - Header

    private func reviewHeader(groups: [ScanReviewState.FloorGroup]) -> some View {
        let totalSurfaces = groups.reduce(0) { $0 + $1.surfaces.reduce(0) { $0 + $1.items.count } }
        let totalObjects = groups.reduce(0) { $0 + $1.objects.reduce(0) { $0 + $1.items.count } }
        let totalIncluded = state.items.filter(\.isIncluded).count
        let totalExcluded = state.items.count - totalIncluded
        return VStack(alignment: .leading, spacing: 6) {
            HStack {
                Image(systemName: "viewfinder")
                    .foregroundStyle(Color(red: 0.40, green: 0.20, blue: 0.60))
                Text("Scanned items")
                    .font(.headline)
                Spacer()
                Text("\(totalIncluded) of \(state.items.count) included")
                    .font(.subheadline)
                    .foregroundStyle(.secondary)
            }
            // Per-source breakdown.
            HStack(spacing: 12) {
                sourceBadge(
                    icon: ReviewedItem.Source.capturedSurface.systemImage,
                    label: "Surfaces",
                    count: totalSurfaces
                )
                sourceBadge(
                    icon: ReviewedItem.Source.capturedObject.systemImage,
                    label: "Objects",
                    count: totalObjects
                )
                if totalExcluded > 0 {
                    sourceBadge(
                        icon: "minus.circle",
                        label: "Excluded",
                        count: totalExcluded,
                        tint: .orange
                    )
                }
            }
        }
        .padding(12)
        .background(
            RoundedRectangle(cornerRadius: 12)
                .fill(Color(red: 0.40, green: 0.20, blue: 0.60).opacity(0.08))
        )
    }

    private func sourceBadge(icon: String, label: String, count: Int, tint: Color? = nil) -> some View {
        HStack(spacing: 4) {
            Image(systemName: icon)
                .font(.caption)
            Text("\(count) \(label)")
                .font(.caption.weight(.medium))
        }
        .padding(.horizontal, 8)
        .padding(.vertical, 4)
        .background(
            Capsule().fill((tint ?? Color(red: 0.40, green: 0.20, blue: 0.60)).opacity(0.12))
        )
        .foregroundStyle(tint ?? Color(red: 0.40, green: 0.20, blue: 0.60))
    }

    // MARK: - Floor section

    @ViewBuilder
    private func floorSection(group: ScanReviewState.FloorGroup) -> some View {
        VStack(alignment: .leading, spacing: 12) {
            // Floor header.
            HStack {
                Text(group.story == 0 ? "Ground floor" : "Floor \(group.story + 1)")
                    .font(.title3.weight(.bold))
                Spacer()
                let totalInFloor = group.surfaces.reduce(0) { $0 + $1.items.count }
                    + group.objects.reduce(0) { $0 + $1.items.count }
                Text("\(totalInFloor) items")
                    .font(.caption)
                    .foregroundStyle(.secondary)
            }
            // Surfaces.
            if !group.surfaces.isEmpty {
                sourceSection(
                    title: ReviewedItem.Source.capturedSurface.displayName,
                    icon: ReviewedItem.Source.capturedSurface.systemImage,
                    categoryGroups: group.surfaces
                )
            }
            // Objects.
            if !group.objects.isEmpty {
                sourceSection(
                    title: ReviewedItem.Source.capturedObject.displayName,
                    icon: ReviewedItem.Source.capturedObject.systemImage,
                    categoryGroups: group.objects
                )
            }
        }
    }

    @ViewBuilder
    private func sourceSection(
        title: String,
        icon: String,
        categoryGroups: [ScanReviewState.SourceGroup]
    ) -> some View {
        VStack(alignment: .leading, spacing: 8) {
            HStack(spacing: 6) {
                Image(systemName: icon)
                    .foregroundStyle(.secondary)
                Text(title)
                    .font(.subheadline.weight(.semibold))
                    .foregroundStyle(.secondary)
            }
            .padding(.top, 4)
            ForEach(categoryGroups, id: \.category) { group in
                categoryGroupRow(group: group)
            }
        }
    }

    @ViewBuilder
    private func categoryGroupRow(group: ScanReviewState.SourceGroup) -> some View {
        VStack(alignment: .leading, spacing: 4) {
            // Category header (e.g. "Chairs (4)" or "Wall" if just one).
            HStack {
                Text(group.displayName)
                    .font(.subheadline.weight(.semibold))
                if group.items.count > 1 {
                    Text("(\(group.items.count))")
                        .font(.subheadline)
                        .foregroundStyle(.secondary)
                }
                Spacer()
            }
            .padding(.leading, 4)
            // The individual items as toggle rows.
            ForEach(group.items) { item in
                itemRow(item: item)
            }
        }
        .padding(.vertical, 4)
    }

    // MARK: - Item row

    @ViewBuilder
    private func itemRow(item: ReviewedItem) -> some View {
        HStack(alignment: .top, spacing: 12) {
            // Checkbox / circle icon. Tap toggles include state.
            Button {
                state.toggle(itemId: item.id)
            } label: {
                Image(systemName: item.isIncluded ? "checkmark.circle.fill" : "circle")
                    .font(.title3)
                    .foregroundStyle(item.isIncluded
                        ? Color(red: 0.40, green: 0.20, blue: 0.60)
                        : Color.secondary)
            }
            .buttonStyle(.plain)
            // Item label + detail. Tap opens the editor.
            Button {
                itemBeingEdited = item
            } label: {
                VStack(alignment: .leading, spacing: 2) {
                    HStack(spacing: 6) {
                        Text(item.displayLabel)
                            .font(.subheadline)
                            .foregroundStyle(.primary)
                            .strikethrough(!item.isIncluded, color: .secondary)
                        // v2 M4 iOS M5.2c — low-confidence badge.
                        if item.confidence == "low" {
                            Image(systemName: "exclamationmark.triangle.fill")
                                .font(.caption2)
                                .foregroundStyle(.orange)
                        }
                        // v2 M4 iOS M5.2c — edited badge (shows when
                        // the operator has overridden dimensions or
                        // sub-type).
                        if item.editedDimensions != nil || item.editedSubType != nil {
                            Image(systemName: "pencil")
                                .font(.caption2)
                                .foregroundStyle(Color(red: 0.40, green: 0.20, blue: 0.60))
                        }
                    }
                    if let detail = item.detailLine {
                        Text(detail)
                            .font(.caption)
                            .foregroundStyle(.secondary)
                    }
                }
                Spacer()
                Image(systemName: "chevron.right")
                    .font(.caption2)
                    .foregroundStyle(.tertiary)
            }
            .buttonStyle(.plain)
        }
        .padding(.vertical, 4)
        .contentShape(Rectangle())
    }

    // MARK: - Excluded footer

    @ViewBuilder
    private var excludedFooter: some View {
        VStack(alignment: .leading, spacing: 8) {
            Button {
                withAnimation(.easeInOut(duration: 0.2)) {
                    isExcludedFooterExpanded.toggle()
                }
            } label: {
                HStack {
                    Image(systemName: isExcludedFooterExpanded ? "chevron.up" : "chevron.down")
                        .font(.caption.weight(.semibold))
                    Text("\(state.excludedIds.count) item\(state.excludedIds.count == 1 ? "" : "s") excluded — tap to \(isExcludedFooterExpanded ? "collapse" : "expand")")
                        .font(.subheadline.weight(.medium))
                    Spacer()
                }
                .foregroundStyle(.orange)
                .padding(12)
                .background(
                    RoundedRectangle(cornerRadius: 10)
                        .fill(Color.orange.opacity(0.08))
                )
            }
            .buttonStyle(.plain)
            if isExcludedFooterExpanded {
                excludedList
            }
        }
    }

    @ViewBuilder
    private var excludedList: some View {
        let excludedItems = state.items.filter { !$0.isIncluded }
        VStack(spacing: 6) {
            ForEach(excludedItems) { item in
                HStack(spacing: 8) {
                    Image(systemName: item.source.systemImage)
                        .font(.caption)
                        .foregroundStyle(.secondary)
                    Text(item.displayLabel)
                        .font(.subheadline)
                        .strikethrough()
                    Spacer()
                    Button("Re-include") {
                        state.include(itemId: item.id)
                    }
                    .font(.caption.weight(.semibold))
                    .buttonStyle(.bordered)
                    .controlSize(.small)
                    .tint(Color(red: 0.40, green: 0.20, blue: 0.60))
                }
                .padding(.horizontal, 8)
                .padding(.vertical, 4)
            }
        }
    }
}

#Preview {
    // Synthetic scan for previews. The demo ScanResult is built
    // by ARScannerView.synthesizeAndCompleteWithDemo in real use;
    // here we use a hand-rolled one with a small set of items so
    // the preview shows the layout.
    let scan = ScanResult(
        totalSqft: 1505,
        rooms: [],
        surfaces: [Surface(category: "floor", sqft: 1462)],
        wallCount: 8, doorCount: 2, windowCount: 3, openingCount: 0,
        capturedAt: Date(),
        r2Key: nil,
        capturedObjects: [],
        sections: [],
        roomIdentifier: nil,
        story: 0,
        version: 17,
        surfaceConfidence: nil,
        doorIsOpenCount: 1,
        capturedSurfaces: [
            CapturedSurface(
                id: UUID(), category: "wall", confidence: "high",
                dimensions: SIMDLengths(lengthM: 5, widthM: 0, heightM: 0.15),
                transform: SIMDTransform(m: Array(repeating: 0, count: 16)),
                polygonCorners: [], curve: nil,
                completedEdges: [], story: 0, parentIdentifier: nil
            ),
        ],
        doorStates: [],
        polygonAccurateSqft: 1462
    )
    return ScanReviewView(state: ScanReviewState(scanResult: scan)) {
        // preview action
    }
}

// MARK: - ItemEditSheet (M5.2c)

/// v2 M4 iOS M5.2c (2026-09-05) — the per-item editor. Opens
/// when the operator taps a row in ScanReviewView. Lets them
/// edit the dimensions (lengthM / widthM / heightM) and the
/// sub-type (for objects, the RoomPlan attribute like
/// "chair.dining"). The edits are stored as overrides in the
/// `ScanReviewState`; the source ScanResult stays untouched.
///
/// The "Revert to detected" button clears the overrides and
/// restores the source values.
struct ItemEditSheet: View {
    /// The item being edited. Snapshot at presentation time so
    /// the sheet doesn't re-render when the operator toggles
    /// `isIncluded` while the sheet is open.
    let item: ReviewedItem
    /// The source scan. Used to look up the original dimensions
    /// for the "detected" reference line.
    let scanResult: ScanResult
    /// Called with the new values on Save. Either may be nil
    /// (= no change to that field).
    let onSave: (_ dimensions: SIMDLengths?, _ subType: String?) -> Void
    /// Called when the operator taps "Revert to detected" —
    /// clears BOTH overrides in one shot.
    let onClear: () -> Void
    let onCancel: () -> Void

    // Local form state. Initialized from the item + source.
    @State private var lengthMText: String = ""
    @State private var widthMText: String = ""
    @State private var heightMText: String = ""
    @State private var subTypeText: String = ""

    private var isObject: Bool { item.source == .capturedObject }

    var body: some View {
        NavigationStack {
            Form {
                Section("Detected") {
                    HStack {
                        Text("Item")
                        Spacer()
                        Text(item.displayLabel)
                            .foregroundStyle(.secondary)
                    }
                    if isObject, let orig = originalSubType {
                        HStack {
                            Text("Sub-type")
                            Spacer()
                            Text(orig)
                                .foregroundStyle(.secondary)
                        }
                    }
                    if let detected = detectedDetail {
                        HStack {
                            Text("Dimensions")
                            Spacer()
                            Text(detected)
                                .foregroundStyle(.secondary)
                        }
                    }
                }
                Section(isObject ? "Edit dimensions (meters)" : "Edit dimensions (meters)") {
                    dimensionField(label: "Length", text: $lengthMText)
                    dimensionField(label: "Width", text: $widthMText)
                    dimensionField(label: "Height", text: $heightMText)
                }
                if isObject {
                    Section("Edit sub-type") {
                        TextField("e.g. chair.dining", text: $subTypeText)
                            .font(.subheadline.monospaced())
                            .autocorrectionDisabled()
                            .textInputAutocapitalization(.never)
                        Text("The sub-type drives M5.3's per-attribute pricing. Common values: chair.dining, chair.arms, sofa.lShaped, table.coffee, table.dining, storage.cabinet.")
                            .font(.caption)
                            .foregroundStyle(.secondary)
                    }
                }
                Section {
                    Button(role: .destructive) {
                        onClear()
                    } label: {
                        Label("Revert to detected", systemImage: "arrow.uturn.backward")
                    }
                    .disabled(item.editedDimensions == nil && item.editedSubType == nil)
                }
            }
            .navigationTitle("Edit item")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .navigationBarLeading) {
                    Button("Cancel", action: onCancel)
                }
                ToolbarItem(placement: .navigationBarTrailing) {
                    Button("Save") {
                        let parsed = parsedDimensions()
                        let subType = isObject ? nonEmpty(subTypeText) : nil
                        onSave(parsed, subType)
                    }
                    .fontWeight(.semibold)
                    .disabled(!isSaveEnabled)
                }
            }
            .onAppear {
                // Initialize the form fields from the effective
                // dimensions (operator's edit if any, else the
                // source's detected values).
                let eff: SIMDLengths
                if let edited = item.effectiveDimensions() {
                    eff = edited
                } else if let s = sourceSurface {
                    eff = s.dimensions
                } else if let o = sourceObject {
                    eff = o.dimensions
                } else {
                    eff = SIMDLengths(lengthM: 0, widthM: 0, heightM: 0)
                }
                lengthMText = formatNumberForEdit(eff.lengthM)
                widthMText = formatNumberForEdit(eff.widthM)
                heightMText = formatNumberForEdit(eff.heightM)
                subTypeText = item.editedSubType ?? item.subType ?? ""
            }
        }
    }

    // MARK: - Helpers

    /// True when at least one field has a parseable number
    /// (for surfaces) OR a non-empty sub-type (for objects).
    private var isSaveEnabled: Bool {
        if let _ = parsedDimensions() { return true }
        if isObject && !subTypeText.trimmingCharacters(in: .whitespaces).isEmpty { return true }
        // If neither changed but the operator tapped Save anyway,
        // still allow it (no-op edits).
        return true
    }

    /// Parse the dimension text fields. Returns nil if all
    /// three are blank or non-numeric. Negative values are
    /// rejected (the user gets a disabled state — we don't
    /// surface a separate error in M5.2c; the M5.3 path
    /// validates when computing pricing).
    private func parsedDimensions() -> SIMDLengths? {
        let l = Double(lengthMText.trimmingCharacters(in: .whitespaces)) ?? 0
        let w = Double(widthMText.trimmingCharacters(in: .whitespaces)) ?? 0
        let h = Double(heightMText.trimmingCharacters(in: .whitespaces)) ?? 0
        // All zero = no edit; return nil so the caller can
        // distinguish "no change" from "all zeros" (the latter
        // is technically valid for a flat surface with no
        // thickness, but M5.2c defaults to "no edit" on an
        // empty form).
        if l == 0, w == 0, h == 0 { return nil }
        if l < 0 || w < 0 || h < 0 { return nil }
        return SIMDLengths(lengthM: l, widthM: w, heightM: h)
    }

    @ViewBuilder
    private func dimensionField(label: String, text: Binding<String>) -> some View {
        HStack {
            Text(label)
                .frame(width: 80, alignment: .leading)
            TextField("0.00", text: text)
                .keyboardType(.decimalPad)
                .multilineTextAlignment(.trailing)
                .monospacedDigit()
            Text("m")
                .foregroundStyle(.secondary)
                .frame(width: 20, alignment: .leading)
        }
    }

    // MARK: - Source lookups

    private var sourceSurface: CapturedSurface? {
        scanResult.capturedSurfaces.first { $0.id == item.id }
    }

    private var sourceObject: CapturedObject? {
        scanResult.capturedObjects.first { $0.id == item.id }
    }

    private var originalSubType: String? {
        sourceObject?.attributes.first { $0.contains(".") }
    }

    private var detectedDetail: String? {
        if let s = sourceSurface { return surfaceDetailLine(s) }
        if let o = sourceObject { return objectDetailLine(o) }
        return item.detailLine
    }
}

private func formatNumberForEdit(_ value: Double) -> String {
    if value == 0 { return "" }
    return String(format: "%.2f", value)
}

private func nonEmpty(_ s: String) -> String? {
    let trimmed = s.trimmingCharacters(in: .whitespaces)
    return trimmed.isEmpty ? nil : trimmed
}
