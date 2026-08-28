//
//  BuildingListView.swift
//  Tidy Go
//
//  The Buildings tab (Tab 2 of 4 in the Tidy Go office view).
//  Lists the org's buildings (filtered by customer if a customer
//  is selected, otherwise all), lets the office user add a new
//  one, and drills into a building detail view on tap.
//
//  Buildings are the bridge between Customers and Bids — a bid's
//  areas can be loaded from a building's saved areas. The Bids
//  tab's new-bid form picks a customer → building → the building's
//  areas pre-populate the bid.
//
//  Per-app-version: 5 (Tidy Go MVP, 2026-08-27).
//

import SwiftUI

struct BuildingListView: View {
    @EnvironmentObject var auth: AuthManager
    @State private var buildings: [BuildingFull] = []
    @State private var customers: [Customer] = []
    @State private var isLoading = false
    @State private var loadError: String?
    @State private var showAddSheet = false
    /// Live search query. Filter kicks in on the first character.
    @State private var searchText: String = ""

    var body: some View {
        NavigationStack {
            content
                .navigationTitle("Buildings")
                .toolbar {
                    ToolbarItem(placement: .navigationBarTrailing) {
                        Button {
                            showAddSheet = true
                        } label: {
                            Image(systemName: "plus")
                        }
                        .accessibilityLabel("Add building")
                    }
                }
                .searchable(
                    text: $searchText,
                    placement: .navigationBarDrawer(displayMode: .always),
                    prompt: "Search buildings"
                )
                .sheet(isPresented: $showAddSheet) {
                    BuildingEditView(
                        editing: nil,
                        customers: customers
                    ) { _ in
                        Task { await load() }
                    }
                }
                .navigationDestination(for: BuildingFull.self) { building in
                    BuildingDetailView(building: building) {
                        Task { await load() }
                    }
                }
                .task {
                    if buildings.isEmpty {
                        await load()
                    }
                }
                .refreshable {
                    await load()
                }
        }
    }

    /// Live-filtered buildings. 1+ characters triggers a filter.
    /// Search runs across building name, address, and the joined
    /// customer/prospect name (so searching "Smith" finds every
    /// building owned by Smith Co. even if the building itself
    /// is named "HQ" or "Annex").
    private var filteredBuildings: [BuildingFull] {
        let q = searchText.trimmingCharacters(in: .whitespaces)
        guard !q.isEmpty else { return buildings }
        return buildings.filter { b in
            b.name.localizedCaseInsensitiveContains(q)
                || (b.address?.localizedCaseInsensitiveContains(q) ?? false)
                || (b.customerName?.localizedCaseInsensitiveContains(q) ?? false)
                || (b.prospectName?.localizedCaseInsensitiveContains(q) ?? false)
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
                message: "Add a building to start tracking job sites, areas, and measurements.",
                systemImage: "building.2.crop.circle"
            )
        } else if filteredBuildings.isEmpty {
            // Searching returned zero rows. Distinct from the
            // "no buildings yet" empty state.
            EmptyStateView(
                title: "No matches",
                message: "No buildings match \"\(searchText)\". Try a different name, address, or customer.",
                systemImage: "magnifyingglass"
            )
        } else {
            List(filteredBuildings) { building in
                NavigationLink(value: building) {
                    BuildingRow(building: building)
                }
            }
            .listStyle(.plain)
        }
    }

    private func load() async {
        isLoading = true
        defer { isLoading = false }
        loadError = nil
        do {
            // Load customers in parallel with buildings (needed for
            // the new-building form's customer picker).
            async let customersTask = TidyAPIClient.shared.customers()
            let response = try await TidyAPIClient.shared.send(
                .buildings(customerId: nil, prospectId: nil),
                as: BuildingsResponse.self
            )
            // The .buildings endpoint returns the lite shape
            // (id, name, address, customerName, prospectName — no
            // sqft/segment/areas). The office view's Buildings tab
            // needs the full shape, so we fetch each building's
            // full version in parallel after the list returns. This
            // is a known N+1; revisit when the backend grows a
            // /api/buildings?full=true flag.
            self.customers = (try? await customersTask) ?? []
            var full: [BuildingFull] = []
            for lite in response.buildings {
                if let (building, _) = try? await TidyAPIClient.shared.building(id: lite.id) {
                    full.append(building)
                }
            }
            self.buildings = full
        } catch {
            loadError = (error as? APIError)?.message ?? error.localizedDescription
        }
    }
}

// MARK: - Row

struct BuildingRow: View {
    let building: BuildingFull

    var body: some View {
        VStack(alignment: .leading, spacing: 4) {
            HStack {
                Text(building.name)
                    .font(.headline)
                if let segment = building.segment, !segment.isEmpty {
                    Text(segment.capitalized)
                        .font(.caption2)
                        .padding(.horizontal, 6)
                        .padding(.vertical, 2)
                        .background(Color.blue.opacity(0.15))
                        .foregroundColor(.blue)
                        .cornerRadius(4)
                }
            }
            if let customerName = building.customerName, !customerName.isEmpty {
                Text(customerName)
                    .font(.subheadline)
                    .foregroundColor(.secondary)
            } else if let prospectName = building.prospectName, !prospectName.isEmpty {
                Text(prospectName)
                    .font(.subheadline)
                    .foregroundColor(.secondary)
            }
            HStack(spacing: 12) {
                if let sqft = building.sqft, sqft > 0 {
                    Label("\(sqft) sqft", systemImage: "square.dashed")
                        .font(.caption)
                        .foregroundColor(.secondary)
                }
                if let numRooms = building.numRooms, numRooms > 0 {
                    Label("\(numRooms) rooms", systemImage: "door.left.hand.open")
                        .font(.caption)
                        .foregroundColor(.secondary)
                }
            }
        }
        .padding(.vertical, 4)
    }
}

// MARK: - Filter chip

struct FilterChip: View {
    let label: String
    let isSelected: Bool
    let action: () -> Void

    var body: some View {
        Button(action: action) {
            Text(label)
                .font(.subheadline.weight(isSelected ? .semibold : .regular))
                .padding(.horizontal, 12)
                .padding(.vertical, 6)
                .background(isSelected ? Color.accentColor : Color(uiColor: .secondarySystemBackground))
                .foregroundColor(isSelected ? .white : .primary)
                .cornerRadius(16)
        }
    }
}

// MARK: - Add / Edit sheet

struct BuildingEditView: View {
    @Environment(\.dismiss) private var dismiss
    /// When non-nil, the form is in EDIT mode: all fields are
    /// pre-filled from this building, the title reads "Edit
    /// Building", and Save calls PATCH instead of POST. When nil,
    /// the form is in CREATE mode: empty fields + POST. The
    /// `customers` list is still needed in both modes (the
    /// customer picker + the create payload's customerId).
    let editing: BuildingFull?
    let customers: [Customer]
    let onSaved: (BuildingFull) -> Void

    @State private var name = ""
    @State private var address = ""
    @State private var customerId: String?
    @State private var segment: String? = nil  // "commercial" | "residential"
    @State private var sqftText = ""
    @State private var numRoomsText = ""
    @State private var notes = ""
    @State private var isSaving = false
    @State private var saveError: String?
    @State private var hasPreFilled = false

    private var isEditing: Bool { editing != nil }

    var body: some View {
        NavigationStack {
            Form {
                Section("Building") {
                    TextField("Name (required)", text: $name)
                        .textInputAutocapitalization(.words)
                    TextField("Address", text: $address, axis: .vertical)
                        .lineLimit(1...3)
                }
                Section("Customer") {
                    Picker("Customer", selection: $customerId) {
                        Text("None").tag(String?.none)
                        ForEach(customers) { c in
                            Text(c.name).tag(String?.some(c.id))
                        }
                    }
                }
                Section("Details") {
                    Picker("Segment", selection: $segment) {
                        Text("None").tag(String?.none)
                        Text("Commercial").tag(String?.some("commercial"))
                        Text("Residential").tag(String?.some("residential"))
                    }
                    TextField("Total sqft", text: $sqftText)
                        .keyboardType(.numberPad)
                    TextField("Number of rooms", text: $numRoomsText)
                        .keyboardType(.numberPad)
                }
                Section("Notes") {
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
            .navigationTitle(isEditing ? "Edit Building" : "New Building")
            .navigationBarTitleDisplayMode(.inline)
            .onAppear {
                // Pre-fill the form once when the sheet opens. The
                // `hasPreFilled` guard prevents the onAppear from
                // clobbering an in-progress edit on a re-render.
                guard !hasPreFilled else { return }
                if let b = editing {
                    name = b.name
                    address = b.address ?? ""
                    customerId = b.customerId
                    segment = b.segment
                    sqftText = b.sqft.map { String($0) } ?? ""
                    numRoomsText = b.numRooms.map { String($0) } ?? ""
                    notes = b.notes ?? ""
                }
                hasPreFilled = true
            }
            .toolbar {
                ToolbarItem(placement: .navigationBarLeading) {
                    Button("Cancel") { dismiss() }
                        .disabled(isSaving)
                }
                ToolbarItem(placement: .navigationBarTrailing) {
                    Button("Save") {
                        Task { await save() }
                    }
                    .disabled(name.trimmingCharacters(in: .whitespaces).isEmpty || isSaving)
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

    private func save() async {
        isSaving = true
        defer { isSaving = false }
        saveError = nil
        let trimmedName = name.trimmingCharacters(in: .whitespaces)
        do {
            if let existing = editing {
                // Edit mode: PATCH only the fields the operator
                // touched. The backend's UpdateBuildingBody accepts
                // the same fields regardless of presence (nil = leave
                // unchanged).
                let payload = UpdateBuildingPayload(
                    name: trimmedName,
                    address: address.isEmpty ? nil : address,
                    sqft: Int(sqftText),
                    numRooms: Int(numRoomsText),
                    segment: segment,
                    notes: notes.isEmpty ? nil : notes,
                    geofenceRadiusM: existing.geofenceRadiusM  // preserve
                )
                try await TidyAPIClient.shared.updateBuilding(
                    id: existing.id,
                    payload: payload
                )
                // Re-fetch the full building so the parent list sees
                // the updated timestamps + the new customer-name
                // join (PATCH doesn't return the full shape).
                let (refreshed, _) = try await TidyAPIClient.shared.building(id: existing.id)
                onSaved(refreshed)
            } else {
                // Create mode: POST then GET the full shape.
                let lite = try await TidyAPIClient.shared.createBuilding(
                    name: trimmedName,
                    address: address.isEmpty ? nil : address,
                    segment: segment,
                    notes: notes.isEmpty ? nil : notes
                )
                // The .createBuilding endpoint returns the lite shape
                // (id, name, address, customerName, prospectName — no
                // sqft/segment/areas). The office view needs the full
                // shape, so we fetch it. The .building(id:) GET
                // returns { building: full, areas: [...] }.
                let (full, _) = try await TidyAPIClient.shared.building(id: lite.id)
                onSaved(full)
            }
            dismiss()
        } catch {
            saveError = (error as? APIError)?.message ?? error.localizedDescription
        }
    }
}

// MARK: - Detail

struct BuildingDetailView: View {
    @Environment(\.dismiss) private var dismiss
    let building: BuildingFull
    let onChange: () -> Void

    @State private var current: BuildingFull
    @State private var areas: [BuildingArea] = []
    @State private var customers: [Customer] = []
    @State private var isDeleting = false
    @State private var showDeleteConfirm = false
    @State private var showEditSheet = false

    init(building: BuildingFull, onChange: @escaping () -> Void) {
        self.building = building
        self.onChange = onChange
        _current = State(initialValue: building)
    }

    var body: some View {
        Form {
            Section {
                LabeledContent("Name", value: current.name)
                if let address = current.address, !address.isEmpty {
                    LabeledContent("Address", value: address)
                }
                if let customerName = current.customerName {
                    LabeledContent("Customer", value: customerName)
                }
                if let segment = current.segment {
                    LabeledContent("Segment", value: segment.capitalized)
                }
            }
            Section("Size") {
                if let sqft = current.sqft {
                    LabeledContent("Total sqft", value: "\(sqft)")
                }
                if let numRooms = current.numRooms {
                    LabeledContent("Rooms", value: "\(numRooms)")
                }
            }
            if let notes = current.notes, !notes.isEmpty {
                Section("Notes") {
                    Text(notes)
                }
            }
            if !areas.isEmpty {
                Section("Areas") {
                    ForEach(areas) { area in
                        VStack(alignment: .leading, spacing: 2) {
                            Text(area.name)
                                .font(.subheadline)
                            HStack(spacing: 12) {
                                if let sqft = area.sqft, sqft > 0 {
                                    Text("\(sqft) sqft")
                                        .font(.caption)
                                        .foregroundColor(.secondary)
                                }
                                if let task = area.task {
                                    Text(task)
                                        .font(.caption)
                                        .foregroundColor(.secondary)
                                }
                            }
                        }
                    }
                }
            }
            Section {
                Button("Edit") { showEditSheet = true }
                Button("Delete", role: .destructive) { showDeleteConfirm = true }
            }
        }
        .navigationTitle(current.name)
        .navigationBarTitleDisplayMode(.inline)
        .toolbar {
            ToolbarItem(placement: .navigationBarTrailing) {
                Button("Edit") { showEditSheet = true }
            }
        }
        .sheet(isPresented: $showEditSheet) {
            BuildingEditView(
                editing: current,
                customers: customers
            ) { updated in
                current = updated
                onChange()
            }
        }
        .task {
            // Load the full building with areas + the customers
            // list (the customer picker needs it) on appear.
            if areas.isEmpty {
                do {
                    let (_, a) = try await TidyAPIClient.shared.building(id: current.id)
                    self.areas = a
                } catch {
                    print("Failed to load building areas: \(error)")
                }
            }
            if customers.isEmpty {
                customers = (try? await TidyAPIClient.shared.customers()) ?? []
            }
        }
        .alert("Delete \(current.name)?", isPresented: $showDeleteConfirm) {
            Button("Delete", role: .destructive) {
                Task { await deleteBuilding() }
            }
            Button("Cancel", role: .cancel) { }
        } message: {
            Text("This will also delete all areas and measurements. Can't be undone.")
        }
        .overlay {
            if isDeleting {
                ProgressView()
                    .padding()
                    .background(.regularMaterial)
                    .cornerRadius(8)
            }
        }
    }

    private func deleteBuilding() async {
        isDeleting = true
        defer { isDeleting = false }
        do {
            try await TidyAPIClient.shared.deleteBuilding(id: current.id)
            onChange()
            dismiss()
        } catch {
            print("Failed to delete building: \(error)")
        }
    }
}

#Preview {
    BuildingListView()
        .environmentObject(AuthManager())
}
