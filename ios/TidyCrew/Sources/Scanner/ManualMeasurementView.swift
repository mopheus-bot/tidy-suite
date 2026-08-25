//
//  ManualMeasurementView.swift
//  Tidy Crew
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
                            .frame(maxWidth: .infinity)
                        } else {
                            Text("Save measurement")
                                .frame(maxWidth: .infinity)
                                .fontWeight(.semibold)
                        }
                    }
                    .disabled(selectedBuildingId == nil || totalSqft.isEmpty || isSaving)
                }
            }
            .navigationTitle("Manual entry")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button("Cancel") { dismiss() }
                }
            }
            .task { await loadBuildings() }
        }
    }

    // MARK: - Sections

    private var buildingSection: some View {
        Section {
            Picker(selection: $selectedBuildingId) {
                Text("Pick a building").tag(String?.none)
                ForEach(buildings) { building in
                    Text(building.name).tag(String?.some(building.id))
                }
            } label: {
                HStack {
                    Image(systemName: "building.2")
                    Text("Building")
                }
            }
            .pickerStyle(.menu)
            if isLoadingBuildings {
                ProgressView()
                    .frame(maxWidth: .infinity, alignment: .center)
            }
        } header: {
            Text("Building")
        } footer: {
            Text("The measurement is attached to this building. The office can attach it to a bid draft on the web app after.")
                .font(.caption)
        }
    }

    private var sqftSection: some View {
        Section {
            HStack {
                TextField("Total sqft", text: $totalSqft)
                    .keyboardType(.numberPad)
                Text("sqft")
                    .foregroundStyle(.secondary)
            }
        } header: {
            Text("Total square footage")
        } footer: {
            Text("The total measured area. Used for the bid + the building's `sqft` column.")
                .font(.caption)
        }
    }

    private var surfacesSection: some View {
        Section {
            surfaceField("Carpet", text: $carpetSqft)
            surfaceField("Hardwood", text: $hardwoodSqft)
            surfaceField("Tile", text: $tileSqft)
            surfaceField("Other (vinyl, concrete, etc.)", text: $otherSqft)
        } header: {
            Text("Surface breakdown")
        } footer: {
            Text("Optional. If you don't know the surface breakdown, just enter the total above.")
                .font(.caption)
        }
    }

    private func surfaceField(_ label: String, text: Binding<String>) -> some View {
        HStack {
            Text(label)
                .frame(width: 160, alignment: .leading)
            TextField("sqft", text: text)
                .keyboardType(.numberPad)
                .multilineTextAlignment(.trailing)
            Text("sqft")
                .foregroundStyle(.secondary)
        }
    }

    private var notesSection: some View {
        Section {
            TextField("Add notes for the office (optional)", text: $notes, axis: .vertical)
                .lineLimit(3...8)
        } header: {
            Text("Notes")
        }
    }

    private func errorSection(error: String) -> some View {
        Section {
            Text(error)
                .font(.callout)
                .foregroundStyle(.red)
        }
    }

    private var successSection: some View {
        Section {
            HStack {
                Image(systemName: "checkmark.circle.fill")
                    .foregroundStyle(.green)
                Text("Measurement saved successfully")
                    .foregroundStyle(.green)
            }
        }
    }

    // MARK: - Save

    private func save() async {
        guard let buildingId = selectedBuildingId else { return }
        guard let total = Int(totalSqft), total > 0 else {
            saveError = "Enter a total square footage greater than 0."
            return
        }
        isSaving = true
        defer { isSaving = false }
        saveError = nil
        savedSuccessfully = false

        // Build the surfaces array from the form fields.
        var surfaces: [SurfacePayload] = []
        if let s = parsePositive(carpetSqft) {
            surfaces.append(SurfacePayload(category: "carpet", sqft: Double(s)))
        }
        if let s = parsePositive(hardwoodSqft) {
            surfaces.append(SurfacePayload(category: "hardwood", sqft: Double(s)))
        }
        if let s = parsePositive(tileSqft) {
            surfaces.append(SurfacePayload(category: "tile", sqft: Double(s)))
        }
        if let s = parsePositive(otherSqft) {
            surfaces.append(SurfacePayload(category: "other", sqft: Double(s)))
        }
        // If no surfaces were entered, synthesize a single "floor"
        // entry with the total — the backend requires a non-empty
        // surfaces array per Session 2a's validator.
        if surfaces.isEmpty {
            surfaces.append(SurfacePayload(category: "floor", sqft: Double(total)))
        }

        do {
            _ = try await TidyAPIClient.shared.send(
                .createBuildingMeasurement(
                    buildingId: buildingId,
                    totalSqft: Double(total),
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
            // Auto-dismiss after 1.5 seconds (let the user see the success state).
            try? await Task.sleep(nanoseconds: 1_500_000_000)
            dismiss()
        } catch {
            saveError = (error as? APIError)?.localizedDescription
                ?? "Couldn't save the measurement. Try again."
        }
    }

    private func parsePositive(_ s: String) -> Int? {
        guard let n = Int(s), n > 0 else { return nil }
        return n
    }

    private func loadBuildings() async {
        isLoadingBuildings = true
        defer { isLoadingBuildings = false }
        do {
            let resp = try await TidyAPIClient.shared.send(
                .buildings(customerId: nil, prospectId: nil),
                as: BuildingsResponse.self
            )
            buildings = resp.buildings.sorted { $0.name < $1.name }
        } catch {
            // Silent — the user can still try selecting from whatever loaded.
        }
    }
}
