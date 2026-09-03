//
//  BidManualMeasurementView.swift
//  Tidy Go
//
//  v2 M5 (2026-08-27) — manual entry sheet for measurements,
//  scoped to the bid-generation flow.
//
//  Coexists with `ManualMeasurementView` (the pre-existing v2 M4
//  sheet that posts a measurement directly to a building — used
//  from the crew's TodayView). This new view has a different API:
//  it returns a `ScanResult` via a callback (the wizard / scanner
//  hands it to the bid form as a prefill), instead of posting to
//  the measurements endpoint itself.
//
//  Form: total sqft (required) + a small set of common surfaces
//  (carpet, hardwood, tile, floor, plus user-added "other")
//  with optional sqft per surface. The operator can also add
//  notes. On Save, the form packages the entered values into a
//  real `ScanResult` (the same shape as a scanned room) so the
//  downstream bid form / SaveDecisionSheet can treat the manual
//  entry and the scanned entry identically.
//
//  On Cancel, the callback receives nil and the caller dismisses
//  without changing state.
//
//  Per-app-version: 7 (Tidy Go end-to-end bid generation, 2026-08-27).
//

import SwiftUI

struct BidManualMeasurementView: View {
    @Environment(\.dismiss) private var dismiss
    /// Called with the resulting `ScanResult` on Save, or nil on
    /// Cancel. The caller dismisses the sheet (the ARScannerView
    /// version dismisses from inside its closure; the BidGenerator
    /// wizard version dismisses via SwiftUI's normal flow).
    let onComplete: (ScanResult?) -> Void

    @State private var totalSqftText: String = ""
    @State private var surfaces: [ManualSurface] = BidManualMeasurementView.defaultSurfaces
    @State private var notes: String = ""
    @State private var saveError: String?

    /// One editable surface row in the form. Pre-populated with
    /// the four common categories; the operator fills in the sqft
    /// for each (or leaves blank to skip it).
    struct ManualSurface: Identifiable, Hashable {
        let id: UUID
        var category: String
        var sqftText: String

        init(category: String, sqftText: String = "") {
            self.id = UUID()
            self.category = category
            self.sqftText = sqftText
        }
    }

    /// The default surface categories shown in the form. Matches
    /// the `Surface` enum values the backend accepts on the
    /// measurement's `surfaces[]` field (carpet | hardwood |
    /// tile | floor | other).
    static let defaultSurfaces: [ManualSurface] = [
        ManualSurface(category: "carpet"),
        ManualSurface(category: "hardwood"),
        ManualSurface(category: "tile"),
        ManualSurface(category: "floor")
    ]

    var body: some View {
        NavigationStack {
            Form {
                Section {
                    TextField("Total sqft", text: $totalSqftText)
                        .keyboardType(.numberPad)
                } header: {
                    Text("Measurement")
                } footer: {
                    Text("Required. The total square footage of the space the bid is for.")
                }

                Section("Surfaces (optional)") {
                    ForEach($surfaces) { $surface in
                        HStack {
                            Text(surface.category.capitalized)
                                .frame(width: 100, alignment: .leading)
                                .foregroundColor(.primary)
                            TextField("sqft", text: $surface.sqftText)
                                .keyboardType(.numberPad)
                                .multilineTextAlignment(.trailing)
                        }
                    }
                    .onDelete { indices in
                        surfaces.remove(atOffsets: indices)
                    }
                    Button {
                        surfaces.append(ManualSurface(category: "other"))
                    } label: {
                        Label("Add surface", systemImage: "plus.circle")
                    }
                }

                Section("Notes (optional)") {
                    TextField("Notes", text: $notes, axis: .vertical)
                        .lineLimit(2...5)
                }

                if let error = saveError {
                    Section {
                        Text(error)
                            .foregroundColor(.red)
                            .font(.callout)
                    }
                }
            }
            .navigationTitle("Manual entry")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .navigationBarLeading) {
                    Button("Cancel") {
                        onComplete(nil)
                    }
                }
                ToolbarItem(placement: .navigationBarTrailing) {
                    Button("Save") {
                        Task { await save() }
                    }
                    .disabled(Double(totalSqftText) == nil || (Double(totalSqftText) ?? 0) <= 0)
                }
            }
        }
    }

    /// Validates the form, packages the entered values into a
    /// `ScanResult`, and calls `onComplete`. The caller is
    /// responsible for dismissing the sheet.
    private func save() async {
        saveError = nil
        guard let totalSqft = Double(totalSqftText), totalSqft > 0 else {
            saveError = "Enter a total sqft greater than 0."
            return
        }
        // Build the surfaces array. Skip rows with empty sqft —
        // the operator only filled in the ones they care about.
        let parsedSurfaces: [Surface] = surfaces.compactMap { row in
            guard let sqft = Double(row.sqftText), sqft > 0 else { return nil }
            return Surface(category: row.category, sqft: sqft)
        }
        // No per-room data for manual entry (the operator can add
        // per-room areas in the bid form's area list, or via the
        // building's saved areas). The ScanResult's `rooms` is
        // empty for manual entry — the downstream code can detect
        // this and skip the per-room billing path.
        let result = ScanResult(
            totalSqft: totalSqft,
            rooms: [],
            surfaces: parsedSurfaces,
            wallCount: 0,
            doorCount: 0,
            windowCount: 0,
            openingCount: 0,
            capturedAt: Date(),
            r2Key: nil
        )
        onComplete(result)
    }
}

#Preview {
    BidManualMeasurementView { _ in }
}
