//
//  NewBuildingFormView.swift
//  Tidy Crew
//
//  The 4-field form for capturing a new building's minimum
//  identifying info. Per Session 2a §1.5 + the Session 1 backend's
//  `CreateBuildingBody` validator, the iOS picker has 5 property
//  types (residential / commercial / office / retail / industrial)
//  but the backend's `segment` enum has only 2 values
//  ('commercial' | 'residential'). The mapping is lossy but fine
//  for v1 — office / retail / industrial all map to 'commercial'.
//
//  The submit flow creates 2 rows in sequence:
//    1. POST /api/buildings → returns the new building
//    2. The Scanner flow's `didSelectBuilding(.newBuilding(building))`
//       method stores it as the scan context
//
//  Per-app-version: 2b.
//

import SwiftUI

struct NewBuildingFormView: View {
    @ObservedObject var flow: ScannerFlowState
    @Environment(\.dismiss) private var dismiss

    /// Form fields.
    @State private var name: String = ""
    @State private var address: String = ""
    @State private var propertyType: PropertyType = .commercial
    @State private var notes: String = ""

    /// Submission state.
    @State private var isSubmitting: Bool = false
    @State private var submitError: String?

    enum PropertyType: String, CaseIterable, Identifiable {
        case residential
        case commercial
        case office
        case retail
        case industrial

        var id: String { rawValue }

        var displayName: String {
            switch self {
            case .residential: return "Residential"
            case .commercial: return "Commercial"
            case .office: return "Office"
            case .retail: return "Retail"
            case .industrial: return "Industrial"
            }
        }

        /// Maps to the backend's `segment` enum (only 2 values).
        /// Office / retail / industrial all map to 'commercial'
        /// because they're all commercial cleaning workflows.
        var backendSegment: String {
            switch self {
            case .residential: return "residential"
            case .commercial, .office, .retail, .industrial: return "commercial"
            }
        }
    }

    var body: some View {
        NavigationStack {
            Form {
                Section {
                    TextField("Building name", text: $name)
                        .textContentType(.organizationName)
                    TextField("Street address", text: $address, axis: .vertical)
                        .lineLimit(1...3)
                        .textContentType(.fullStreetAddress)
                } header: {
                    Text("Minimum identifying info")
                } footer: {
                    Text("The office will fill in the customer + full address from the web app after the scan. The name + street address are enough to identify this building.")
                        .font(.caption)
                }

                Section {
                    Picker("Property type", selection: $propertyType) {
                        ForEach(PropertyType.allCases) { type in
                            Text(type.displayName).tag(type)
                        }
                    }
                    .pickerStyle(.menu)
                } header: {
                    Text("Property type")
                }

                Section {
                    TextField("Notes (optional)", text: $notes, axis: .vertical)
                        .lineLimit(1...5)
                } header: {
                    Text("Notes")
                } footer: {
                    Text("Examples: \"back of building, loading dock 2\" or \"ask for Maria at the front desk\". The notes are visible to the office.")
                        .font(.caption)
                }

                if let error = submitError {
                    Section {
                        Text(error)
                            .font(.callout)
                            .foregroundStyle(.red)
                    }
                }

                Section {
                    Button {
                        Task {
                            await submit()
                        }
                    } label: {
                        if isSubmitting {
                            HStack {
                                ProgressView()
                                Text("Creating…")
                            }
                            .frame(maxWidth: .infinity)
                        } else {
                            Text("Create building")
                                .frame(maxWidth: .infinity)
                                .fontWeight(.semibold)
                        }
                    }
                    .disabled(name.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty || isSubmitting)
                }
            }
            .navigationTitle("New building")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button("Cancel") { dismiss() }
                }
            }
        }
    }

    /// Submit the form. Creates the building via POST /api/buildings
    /// + transitions the scanner flow to the [building selected]
    /// state with the new building as the context.
    private func submit() async {
        guard !name.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty else {
            submitError = "Building name is required."
            return
        }
        isSubmitting = true
        defer { isSubmitting = false }
        submitError = nil

        let trimmedAddress = address.trimmingCharacters(in: .whitespacesAndNewlines)
        let trimmedNotes = notes.trimmingCharacters(in: .whitespacesAndNewlines)

        do {
            let resp = try await TidyAPIClient.shared.send(
                .createBuilding(
                    name: name.trimmingCharacters(in: .whitespacesAndNewlines),
                    address: trimmedAddress.isEmpty ? nil : trimmedAddress,
                    segment: propertyType.backendSegment,
                    notes: trimmedNotes.isEmpty ? nil : trimmedNotes
                ),
                as: BuildingResponse.self
            )
            // Set the new building as the scanner context + return
            // to idle (the BuildingPickerSheet dismisses itself
            // when the scanner transitions out of [pickingBuilding]).
            await flow.didSelectBuilding(.newBuilding(resp.building))
            dismiss()
        } catch {
            submitError = (error as? APIError)?.localizedDescription
                ?? "Couldn't create the building. Check your connection and try again."
        }
    }
}

#Preview {
    NewBuildingFormView(flow: ScannerFlowState())
        .environmentObject(AuthManager())
}
