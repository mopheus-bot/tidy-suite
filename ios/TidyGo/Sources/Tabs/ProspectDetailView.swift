//
//  ProspectDetailView.swift
//  Tidy Go
//
//  Prospect detail page. Reached from the Pipeline tab's
//  Prospects list. Shows the prospect's contact info + a
//  **Buildings section** listing all buildings associated with
//  this prospect. Buildings are NO LONGER a top-level tab —
//  they're surfaced here, inside the prospect's info page,
//  per the 2026-08-27 tab pivot (Pipeline / Scanner / Bid
//  Generator / Profile).
//
//  Tapping a building navigates to the building's detail page
//  (measurements, areas, scans). The "+" button in the
//  Buildings section lets the user add a new building tied to
//  this prospect — opens the same BuildingEditView used by
//  the legacy Buildings tab, pre-populated with the prospect
//  as the customer.
//
//  Per-app-version: 6 (Tidy Go MVP pivot, 2026-08-27).
//

import SwiftUI

struct ProspectDetailView: View {
    @Environment(\.dismiss) private var dismiss
    let prospect: Prospect
    let onChange: () -> Void

    @State private var showEdit = false
    @State private var showDeleteConfirm = false
    @State private var isDeleting = false

    // Buildings state — loaded on appear. The MVP only reads the
    // prospect's buildings (no add/edit from this page yet — that
    // requires extending the building-create endpoint to accept
    // prospectId at POST time, which is a follow-up).
    @State private var buildings: [Building] = []
    @State private var buildingsLoading = false
    @State private var buildingsError: String?

    var body: some View {
        List {
            contactSection
            if let notes = prospect.notes, !notes.isEmpty {
                Section("Notes") {
                    Text(notes)
                }
            }
            if prospect.convertedToCustomerId != nil {
                Section {
                    Label("This prospect has been converted to a customer.", systemImage: "checkmark.seal.fill")
                        .foregroundColor(.green)
                        .font(.subheadline)
                }
            }
            buildingsSection
            actionsSection
        }
        .navigationTitle(prospect.name)
        .navigationBarTitleDisplayMode(.inline)
        .toolbar {
            ToolbarItem(placement: .navigationBarTrailing) {
                Button("Edit") { showEdit = true }
            }
        }
        .sheet(isPresented: $showEdit) {
            ProspectEditView(editing: prospect) { _ in onChange() }
        }
        .alert("Delete \(prospect.name)?", isPresented: $showDeleteConfirm) {
            Button("Delete", role: .destructive) {
                Task { await deleteProspect() }
            }
            Button("Cancel", role: .cancel) {}
        } message: {
            Text("This can't be undone. The prospect can only be deleted if it has no buildings or bids.")
        }
        .overlay {
            if isDeleting {
                ProgressView()
                    .padding()
                    .background(.regularMaterial)
                    .cornerRadius(8)
            }
        }
        .task {
            await loadBuildings()
        }
        .refreshable {
            await loadBuildings()
        }
    }

    // MARK: - Sections

    @ViewBuilder
    private var contactSection: some View {
        Section {
            LabeledContent("Name", value: prospect.name)
            if let address = prospect.address, !address.isEmpty {
                LabeledContent("Address", value: address)
            }
        }
        Section("Contact") {
            if let contactName = prospect.contactName, !contactName.isEmpty {
                LabeledContent("Name", value: contactName)
            }
            if let contactEmail = prospect.contactEmail, !contactEmail.isEmpty {
                LabeledContent("Email", value: contactEmail)
            }
            if let contactPhone = prospect.contactPhone, !contactPhone.isEmpty {
                LabeledContent("Phone", value: contactPhone)
            }
            if prospect.contactName == nil && prospect.contactEmail == nil && prospect.contactPhone == nil {
                Text("No contact info on file")
                    .foregroundColor(.secondary)
                    .italic()
            }
        }
    }

    /// The key new section — buildings live inside the prospect's
    /// info page now, not at the top level. Each row links to the
    /// building's detail; the "+" in the section header creates a
    /// new building tied to this prospect.
    @ViewBuilder
    private var buildingsSection: some View {
        Section {
            if buildingsLoading && buildings.isEmpty {
                HStack {
                    ProgressView()
                    Text("Loading buildings…")
                        .foregroundColor(.secondary)
                }
            } else if let error = buildingsError, buildings.isEmpty {
                VStack(alignment: .leading, spacing: 4) {
                    Text("Couldn't load buildings")
                        .font(.subheadline.weight(.semibold))
                    Text(error)
                        .font(.caption)
                        .foregroundColor(.secondary)
                    Button("Try again") { Task { await loadBuildings() } }
                        .font(.caption)
                }
            } else if buildings.isEmpty {
                Text("No buildings yet")
                    .foregroundColor(.secondary)
                    .italic()
            } else {
                ForEach(buildings) { building in
                    // Building rows are read-only for the MVP — the
                    // user can see the building is associated with
                    // this prospect, but the full building detail
                    // (areas, measurements) is still managed on the
                    // web. A follow-up will fetch the full building
                    // here and navigate to BuildingDetailView.
                    VStack(alignment: .leading, spacing: 2) {
                        Text(building.name)
                            .font(.subheadline.weight(.medium))
                        if let address = building.address, !address.isEmpty {
                            Text(address)
                                .font(.caption)
                                .foregroundColor(.secondary)
                                .lineLimit(1)
                        }
                    }
                }
            }
        } header: {
            Text("Buildings")
        } footer: {
            if !buildings.isEmpty {
                Text("\(buildings.count) building\(buildings.count == 1 ? "" : "s") tied to this prospect. New buildings can be created via the Scanner tab's save flow.")
            } else {
                Text("No buildings yet. Create one via the Scanner tab's save flow (it auto-links to this prospect).")
            }
        }
    }

    private var actionsSection: some View {
        Section {
            Button("Edit") { showEdit = true }
            Button("Delete", role: .destructive) { showDeleteConfirm = true }
        }
    }

    // MARK: - Networking

    private func loadBuildings() async {
        buildingsLoading = true
        defer { buildingsLoading = false }
        buildingsError = nil
        do {
            // /api/buildings?prospectId=… — already supported by
            // the existing `Endpoint.buildings(customerId:prospectId:)`
            // case. The lite `Building` shape is enough for this
            // list (we just need name + address); the building
            // detail view re-fetches the full shape via
            // `TidyAPIClient.building(id:)`.
            buildings = try await TidyAPIClient.shared.buildings(
                customerId: nil,
                prospectId: prospect.id
            )
        } catch {
            buildingsError = (error as? APIError)?.message ?? error.localizedDescription
        }
    }

    private func deleteProspect() async {
        isDeleting = true
        defer { isDeleting = false }
        do {
            try await TidyAPIClient.shared.deleteProspect(id: prospect.id)
            onChange()
            dismiss()
        } catch {
            // For MVP, just print — show a real error UI in v2.
            print("Failed to delete prospect: \(error)")
        }
    }
}
