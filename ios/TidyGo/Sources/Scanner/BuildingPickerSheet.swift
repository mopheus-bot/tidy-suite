//
//  BuildingPickerSheet.swift
//  Tidy Go
//
//  v2 M5 iOS Scanner (2026-08-27) — the "existing building"
//  picker for the building-first save flow. Shown when the
//  operator picks "Update existing building" in the
//  SaveDecisionSheet's Building section.
//
//  The picker loads the org's buildings (with the same N+1
//  pattern as the Buildings tab — lite shape from the list
//  endpoint, then per-building full fetch) and shows a list
//  with the building name + customer name + address. The
//  operator picks one; the parent SaveDecisionSheet shows it
//  in the "Building" section + reveals the "Bid" section.
//
//  Note: the N+1 is acceptable here (the org's building list
//  is small in the office view) and avoids a backend schema
//  change for the full-shape list endpoint.
//

import SwiftUI

struct BuildingPickerSheet: View {
    @ObservedObject var flow: ScannerFlowState
    let onSelect: (BuildingFull) -> Void
    @Environment(\.dismiss) private var dismiss

    @State private var buildings: [BuildingLite] = []
    @State private var customers: [Customer] = []
    @State private var searchText: String = ""
    @State private var isLoading = false
    @State private var loadError: String?

    /// The lite `Building` from the list endpoint is enough for
    /// the picker row (name + customer name). The full shape is
    /// fetched on tap so the parent's "Building" section can
    /// show sqft + segment + address without a second roundtrip.
    struct BuildingLite: Identifiable {
        let id: String
        let name: String
        let customerName: String?
        let address: String?
    }

    private var filteredBuildings: [BuildingLite] {
        let q = searchText.trimmingCharacters(in: .whitespaces)
        guard !q.isEmpty else { return buildings }
        return buildings.filter { b in
            b.name.localizedCaseInsensitiveContains(q)
                || (b.customerName?.localizedCaseInsensitiveContains(q) ?? false)
                || (b.address?.localizedCaseInsensitiveContains(q) ?? false)
        }
    }

    var body: some View {
        NavigationStack {
            content
                .navigationTitle("Pick a building")
                .navigationBarTitleDisplayMode(.inline)
                .searchable(
                    text: $searchText,
                    placement: .navigationBarDrawer(displayMode: .always),
                    prompt: "Search buildings"
                )
                .toolbar {
                    ToolbarItem(placement: .cancellationAction) {
                        Button("Cancel") { dismiss() }
                    }
                }
                .task {
                    if buildings.isEmpty { await load() }
                }
        }
    }

    @ViewBuilder
    private var content: some View {
        if isLoading && buildings.isEmpty {
            ProgressView("Loading buildings…")
                .frame(maxWidth: .infinity, maxHeight: .infinity)
        } else if let error = loadError, buildings.isEmpty {
            ErrorStateView(message: error) {
                Task { await load() }
            }
        } else if buildings.isEmpty {
            EmptyStateView(
                title: "No buildings yet",
                message: "Create a building first, then come back to attach the scan to it.",
                systemImage: "building.2.crop.circle"
            )
        } else if filteredBuildings.isEmpty {
            EmptyStateView(
                title: "No matches",
                message: "No buildings match \"\(searchText)\". Try a different name or customer.",
                systemImage: "magnifyingglass"
            )
        } else {
            List(filteredBuildings) { building in
                Button {
                    Task { await pick(building) }
                } label: {
                    VStack(alignment: .leading, spacing: 4) {
                        Text(building.name)
                            .font(.subheadline.weight(.semibold))
                            .foregroundColor(.primary)
                        if let customerName = building.customerName, !customerName.isEmpty {
                            Text(customerName)
                                .font(.caption)
                                .foregroundColor(.secondary)
                        }
                        if let address = building.address, !address.isEmpty {
                            Text(address)
                                .font(.caption2)
                                .foregroundColor(.secondary)
                                .lineLimit(1)
                        }
                    }
                    .padding(.vertical, 4)
                }
                .buttonStyle(.plain)
            }
            .listStyle(.plain)
        }
    }

    private func load() async {
        isLoading = true
        defer { isLoading = false }
        loadError = nil
        do {
            async let customersTask = TidyAPIClient.shared.customers()
            let resp = try await TidyAPIClient.shared.send(
                .buildings(customerId: nil, prospectId: nil),
                as: BuildingsResponse.self
            )
            // The lite shape has id + name + customerName + address.
            // The customer name is already joined by the backend
            // (no N+1 needed for the picker row).
            self.buildings = resp.buildings.map { lite in
                BuildingLite(
                    id: lite.id,
                    name: lite.name,
                    customerName: lite.customerName,
                    address: lite.address
                )
            }
            self.customers = (try? await customersTask) ?? []
        } catch {
            loadError = (error as? APIError)?.localizedDescription ?? error.localizedDescription
        }
    }

    private func pick(_ lite: BuildingLite) async {
        // Fetch the full shape so the parent's "Building" section
        // shows the rich row (sqft, segment, address).
        do {
            let (full, _) = try await TidyAPIClient.shared.building(id: lite.id)
            onSelect(full)
            dismiss()
        } catch {
            loadError = (error as? APIError)?.localizedDescription ?? error.localizedDescription
        }
    }
}
