//
//  NewBuildingFromScanSheet.swift
//  Tidy Go
//
//  v2 M5 iOS Scanner (2026-08-27) — the "new building" form for
//  the building-first save flow. Shown when the operator picks
//  "Create new building" in the SaveDecisionSheet's Building
//  section.
//
//  The form is minimal (name + customer + address + segment) —
//  the scan's sqft + per-room data is implied by the upcoming
//  measurement POST (not duplicated on the building row).
//
//  On Save: calls `flow.createNewBuildingFromScan(...)` which
//  POSTs /api/buildings, fetches the full row, and sets
//  `flow.pendingBuilding`. The parent SaveDecisionSheet then
//  transitions to show the "Bid" section.
//

import SwiftUI

struct NewBuildingFromScanSheet: View {
    @ObservedObject var flow: ScannerFlowState
    let customers: [Customer]
    let onDismiss: () -> Void
    @Environment(\.dismiss) private var dismiss

    @State private var name: String = ""
    @State private var address: String = ""
    @State private var customerId: String? = nil
    @State private var segment: String? = nil
    @State private var isSaving = false
    @State private var saveError: String?

    var body: some View {
        NavigationStack {
            Form {
                Section("Building") {
                    TextField("Building name (required)", text: $name)
                        .textInputAutocapitalization(.words)
                    TextField("Address", text: $address, axis: .vertical)
                        .lineLimit(1...3)
                }
                if !customers.isEmpty {
                    Section("Customer") {
                        Picker("Customer", selection: $customerId) {
                            Text("None").tag(String?.none)
                            ForEach(customers) { c in
                                Text(c.name).tag(String?.some(c.id))
                            }
                        }
                    }
                }
                Section("Details") {
                    Picker("Segment", selection: $segment) {
                        Text("None").tag(String?.none)
                        Text("Commercial").tag(String?.some("commercial"))
                        Text("Residential").tag(String?.some("residential"))
                    }
                }
                if let pendingScan = flow.pendingScan {
                    Section("Scan attached") {
                        HStack {
                            Image(systemName: "viewfinder")
                                .foregroundStyle(Color(red: 0.40, green: 0.20, blue: 0.60))
                            VStack(alignment: .leading, spacing: 2) {
                                Text("\(Int(pendingScan.scanResult.totalSqft)) sqft")
                                    .font(.subheadline)
                                if !pendingScan.scanResult.rooms.isEmpty {
                                    Text("\(pendingScan.scanResult.rooms.count) rooms detected")
                                        .font(.caption)
                                        .foregroundColor(.secondary)
                                }
                            }
                            Spacer()
                        }
                    }
                }
                if let error = saveError {
                    Section {
                        Text(error)
                            .foregroundColor(.red)
                            .font(.callout)
                    }
                }
            }
            .navigationTitle("New building")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button("Cancel") {
                        onDismiss()
                        dismiss()
                    }
                    .disabled(isSaving)
                }
                ToolbarItem(placement: .confirmationAction) {
                    Button("Create") {
                        Task { await save() }
                    }
                    .disabled(!canSave || isSaving)
                }
            }
            .overlay {
                if isSaving {
                    ProgressView()
                        .padding()
                        .background(.regularMaterial)
                        .cornerRadius(8)
                }
            }
        }
    }

    private var canSave: Bool {
        !name.trimmingCharacters(in: .whitespaces).isEmpty
    }

    private func save() async {
        isSaving = true
        defer { isSaving = false }
        saveError = nil
        do {
            _ = try await flow.createNewBuildingFromScan(
                name: name.trimmingCharacters(in: .whitespaces),
                customerId: customerId,
                address: address.isEmpty ? nil : address,
                segment: segment,
                notes: nil
            )
            onDismiss()
            dismiss()
        } catch {
            saveError = (error as? APIError)?.message ?? error.localizedDescription
        }
    }
}
