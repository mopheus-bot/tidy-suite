//
//  ManualMeasurementView.swift
//  Tidy Go
//
//  v2 M4 iOS Scanner Session 3 (2026-08-23) — the manual sqft-entry
//  form for non-LiDAR devices + non-crew users. Renders an inline
//  building picker (not the ScannerFlowState-based picker) + a
//  surfaces breakdown + notes field. Posts with `source='manual'`.
//
//  Posts to POST /api/buildings/:id/measurements via the existing
//  Endpoint.createBuildingMeasurement case (the Session 3 update
//  added the optional `source` param).
//
//  v2 M5 (2026-08-27) — note: this is the CREW flow view. The
//  office (bid-generation) flow uses the new
//  `BidManualMeasurementView` (a different file, different API:
//  it returns a `ScanResult` via callback instead of posting
//  itself). The two coexist because the crew's "post a manual
//  measurement" path is distinct from the office's "capture
//  measurements for a bid" path.
//

import SwiftUI

struct ManualMeasurementView: View {
    @EnvironmentObject var auth: AuthManager
    @Environment(\.dismiss) private var dismiss

    /// Form state.
    @State private var totalSqft: String = ""
    @State private var carpetSqft: String = ""
    @State private var hardwoodSqft: String = ""
    @State private var tileSqft: String = ""
    @State private var otherSqft: String = ""
    @State private var notes: String = ""

    /// The buildings list (loaded on appear).
    @State private var buildings: [Building] = []
    @State private var isLoadingBuildings: Bool = false
    @State private var selectedBuildingId: String?

    /// Submission state.
    @State private var isSaving: Bool = false
    @State private var saveError: String?
    @State private var savedSuccessfully: Bool = false

    var body: some View {
        NavigationStack {
            Form {
                buildingSection
                sqftSection
                surfacesSection
                notesSection
                if let error = saveError {
                    errorSection(error: error)
                }
                if savedSuccessfully {
                    successSection
                }
                Section {
                    Button {
                        Task { await save() }
                    } label: {
                        if isSaving {
                            HStack {
                                ProgressView()
                                Text("Saving…")
                            }
                        } else {
                            Text("Save measurement")
                                .frame(maxWidth: .infinity)
                        }
                    }
                    .disabled(!canSave || isSaving)
                }
            }
            .navigationTitle("Manual measurement")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .navigationBarLeading) {
                    Button("Cancel") { dismiss() }
                        .disabled(isSaving)
                }
            }
            .task {
                await loadBuildings()
            }
        }
    }

    private var canSave: Bool {
        guard Double(totalSqft) != nil else { return false }
        guard let id = selectedBuildingId, !id.isEmpty else { return false }
        return true
    }

    @ViewBuilder
    private var buildingSection: some View {
        Section("Building") {
            if isLoadingBuildings {
                HStack {
                    ProgressView()
                    Text("Loading buildings…")
                        .foregroundColor(.secondary)
                }
            } else {
                Picker("Building", selection: $selectedBuildingId) {
                    Text("Select a building").tag(String?.none)
                    ForEach(buildings) { b in
                        Text(b.name).tag(String?.some(b.id))
                    }
                }
            }
        }
    }

    @ViewBuilder
    private var sqftSection: some View {
        Section("Total") {
            TextField("Total sqft", text: $totalSqft)
                .keyboardType(.numberPad)
        }
    }

    @ViewBuilder
    private var surfacesSection: some View {
        Section("Surfaces (optional)") {
            HStack {
                Text("Carpet").frame(maxWidth: .infinity, alignment: .leading)
                TextField("sqft", text: $carpetSqft)
                    .keyboardType(.numberPad)
                    .multilineTextAlignment(.trailing)
                    .frame(width: 100)
            }
            HStack {
                Text("Hardwood").frame(maxWidth: .infinity, alignment: .leading)
                TextField("sqft", text: $hardwoodSqft)
                    .keyboardType(.numberPad)
                    .multilineTextAlignment(.trailing)
                    .frame(width: 100)
            }
            HStack {
                Text("Tile").frame(maxWidth: .infinity, alignment: .leading)
                TextField("sqft", text: $tileSqft)
                    .keyboardType(.numberPad)
                    .multilineTextAlignment(.trailing)
                    .frame(width: 100)
            }
            HStack {
                Text("Other").frame(maxWidth: .infinity, alignment: .leading)
                TextField("sqft", text: $otherSqft)
                    .keyboardType(.numberPad)
                    .multilineTextAlignment(.trailing)
                    .frame(width: 100)
            }
        }
    }

    @ViewBuilder
    private var notesSection: some View {
        Section("Notes (optional)") {
            TextField("Notes", text: $notes, axis: .vertical)
                .lineLimit(2...5)
        }
    }

    @ViewBuilder
    private func errorSection(error: String) -> some View {
        Section {
            Text(error)
                .foregroundColor(.red)
                .font(.callout)
        }
    }

    @ViewBuilder
    private var successSection: some View {
        Section {
            HStack {
                Image(systemName: "checkmark.circle.fill")
                    .foregroundStyle(.green)
                Text("Measurement saved")
                    .font(.callout.weight(.semibold))
            }
        }
    }

    private func loadBuildings() async {
        isLoadingBuildings = true
        defer { isLoadingBuildings = false }
        do {
            // Load the org's buildings. For the crew, this is the
            // list of buildings for the org they're clocked into.
            buildings = try await TidyAPIClient.shared.buildings(
                customerId: nil,
                prospectId: nil
            )
        } catch {
            // Fail silently — the picker just shows "Select a building"
            // and the user can retry. The save will validate the
            // selection.
        }
    }

    private func save() async {
        guard canSave else { return }
        isSaving = true
        defer { isSaving = false }
        saveError = nil
        savedSuccessfully = false
        guard let totalSqftValue = Double(totalSqft), totalSqftValue > 0 else {
            saveError = "Enter a total sqft greater than 0."
            return
        }
        guard let buildingId = selectedBuildingId else {
            saveError = "Select a building."
            return
        }

        var surfaces: [SurfacePayload] = []
        if let v = Double(carpetSqft), v > 0 {
            surfaces.append(SurfacePayload(category: "carpet", sqft: v))
        }
        if let v = Double(hardwoodSqft), v > 0 {
            surfaces.append(SurfacePayload(category: "hardwood", sqft: v))
        }
        if let v = Double(tileSqft), v > 0 {
            surfaces.append(SurfacePayload(category: "tile", sqft: v))
        }
        if let v = Double(otherSqft), v > 0 {
            surfaces.append(SurfacePayload(category: "other", sqft: v))
        }

        do {
            _ = try await TidyAPIClient.shared.send(
                .createBuildingMeasurement(
                    buildingId: buildingId,
                    totalSqft: totalSqftValue,
                    surfaces: surfaces,
                    rooms: [],
                    capturedAt: Date(),
                    r2UsdzKey: nil,
                    notes: notes.isEmpty ? nil : notes,
                    source: "manual"
                ),
                as: MeasurementsResponse.self
            )
            savedSuccessfully = true
            // Brief delay so the user sees the success state, then
            // dismiss.
            try? await Task.sleep(nanoseconds: 800_000_000)
            dismiss()
        } catch {
            saveError = (error as? APIError)?.message ?? error.localizedDescription
        }
    }
}

#Preview {
    ManualMeasurementView()
        .environmentObject(AuthManager())
}
