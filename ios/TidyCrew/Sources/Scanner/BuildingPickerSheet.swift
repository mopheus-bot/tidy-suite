//
//  BuildingPickerSheet.swift
//  Tidy Crew
//
//  The sheet shown when the Scanner tab is in [pickingBuilding].
//  Lets the user pick a building 3 ways:
//
//   1. "Today at <building>" — the fast path for crew (today's
//      schedule entries). Fetches from /api/schedule/entries on
//      appear + filters out entries without a buildingId.
//   2. "Existing building" — the org's full building list. Fetches
//      from /api/buildings. Used when scanning a building that
//      isn't on today's schedule.
//   3. "New building" — the 4-field form (delegates to
//      NewBuildingFormView). Used when the building isn't in the
//      org yet.
//
//  Per-app-version: 2b.
//

import SwiftUI

struct BuildingPickerSheet: View {
    @ObservedObject var flow: ScannerFlowState
    @EnvironmentObject var auth: AuthManager
    @Environment(\.dismiss) private var dismiss

    /// The active sub-tab: 0=today's jobs, 1=org list, 2=new building.
    @State private var selectedTab: Int = 0

    /// Today's schedule entries (loaded on appear, filtered to
    /// those with a buildingId + buildingName joined).
    @State private var todayEntries: [ScheduleEntry] = []
    @State private var isLoadingToday: Bool = false

    /// The org's full building list.
    @State private var orgBuildings: [Building] = []
    @State private var isLoadingOrg: Bool = false

    /// The new-building form's presentation flag.
    @State private var showingNewBuildingForm: Bool = false

    var body: some View {
        NavigationStack {
            VStack(spacing: 0) {
                tabPicker
                tabContent
            }
            .navigationTitle("Pick a building")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button("Cancel") {
                        flow.discard()
                        dismiss()
                    }
                }
            }
            .sheet(isPresented: $showingNewBuildingForm) {
                NewBuildingFormView(flow: flow)
            }
            .task {
                await loadTodayEntries()
                await loadOrgBuildings()
            }
        }
    }

    // MARK: - Tab picker

    private var tabPicker: some View {
        Picker("Building source", selection: $selectedTab) {
            Text("Today").tag(0)
            Text("Org list").tag(1)
            Text("New").tag(2)
        }
        .pickerStyle(.segmented)
        .padding(.horizontal, 16)
        .padding(.vertical, 12)
    }

    // MARK: - Tab content

    @ViewBuilder
    private var tabContent: some View {
        switch selectedTab {
        case 0:
            todayTab
        case 1:
            orgListTab
        case 2:
            newBuildingTab
        default:
            todayTab
        }
    }

    // MARK: - Today's jobs

    private var todayTab: some View {
        Group {
            if isLoadingToday && todayEntries.isEmpty {
                ProgressView()
                    .frame(maxWidth: .infinity, maxHeight: .infinity)
            } else if todayEntries.isEmpty {
                emptyTodayView
            } else {
                List {
                    Section {
                        ForEach(todayEntries) { entry in
                            Button {
                                Task {
                                    if let building = await fetchBuilding(id: entry.buildingId) {
                                        await flow.didSelectBuilding(.existing(building))
                                        dismiss()
                                    }
                                }
                            } label: {
                                TodayEntryRow(entry: entry)
                            }
                            .buttonStyle(.plain)
                        }
                    } footer: {
                        Text("Tip: if you don't see today's building, use the Org list or create a New building.")
                            .font(.caption)
                    }
                }
                .listStyle(.insetGrouped)
            }
        }
    }

    private var emptyTodayView: some View {
        VStack(spacing: 16) {
            Image(systemName: "calendar.badge.exclamationmark")
                .font(.system(size: 48))
                .foregroundStyle(.secondary)
            Text("No buildings scheduled today")
                .font(.headline)
            Text("Use the Org list tab or create a New building.")
                .font(.subheadline)
                .foregroundStyle(.secondary)
                .multilineTextAlignment(.center)
                .padding(.horizontal, 32)
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity)
    }

    // MARK: - Org list

    private var orgListTab: some View {
        Group {
            if isLoadingOrg && orgBuildings.isEmpty {
                ProgressView()
                    .frame(maxWidth: .infinity, maxHeight: .infinity)
            } else if orgBuildings.isEmpty {
                emptyOrgListView
            } else {
                List {
                    Section {
                        ForEach(orgBuildings) { building in
                            Button {
                                Task {
                                    await flow.didSelectBuilding(.existing(building))
                                    dismiss()
                                }
                            } label: {
                                BuildingRow(building: building)
                            }
                            .buttonStyle(.plain)
                        }
                    } footer: {
                        Text("\(orgBuildings.count) building\(orgBuildings.count == 1 ? "" : "s") in your org.")
                            .font(.caption)
                    }
                }
                .listStyle(.insetGrouped)
            }
        }
    }

    private var emptyOrgListView: some View {
        VStack(spacing: 16) {
            Image(systemName: "building.2")
                .font(.system(size: 48))
                .foregroundStyle(.secondary)
            Text("No buildings in your org")
                .font(.headline)
            Text("Create a New building to get started.")
                .font(.subheadline)
                .foregroundStyle(.secondary)
                .multilineTextAlignment(.center)
                .padding(.horizontal, 32)
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity)
    }

    // MARK: - New building

    private var newBuildingTab: some View {
        VStack(spacing: 16) {
            Image(systemName: "building.2.crop.circle.badge.plus")
                .font(.system(size: 56))
                .foregroundStyle(Color(red: 0.40, green: 0.20, blue: 0.60))
            Text("New building")
                .font(.title2.weight(.semibold))
            Text("Capture the 4-field minimum identifying info. The office will fill in the customer + full address from the web app.")
                .font(.subheadline)
                .foregroundStyle(.secondary)
                .multilineTextAlignment(.center)
                .padding(.horizontal, 24)

            Button {
                showingNewBuildingForm = true
            } label: {
                Label("Start the form", systemImage: "arrow.right.circle.fill")
                    .font(.headline)
                    .frame(maxWidth: .infinity, minHeight: 50)
            }
            .buttonStyle(.borderedProminent)
            .tint(Color(red: 0.40, green: 0.20, blue: 0.60))
            .padding(.horizontal, 24)
            .padding(.top, 8)

            Spacer()
        }
        .padding(.top, 48)
    }

    // MARK: - Data loading

    private func loadTodayEntries() async {
        guard let userId = auth.user?.id else { return }
        isLoadingToday = true
        defer { isLoadingToday = false }
        do {
            let now = Date()
            let startOfDay = Calendar.current.startOfDay(for: now)
            let endOfDay = Calendar.current.date(byAdding: .day, value: 1, to: startOfDay)!
            let resp = try await TidyAPIClient.shared.send(
                .scheduleEntries(from: startOfDay, to: endOfDay, crewUserId: userId),
                as: ScheduleEntriesResponse.self
            )
            // Filter to entries with a buildingId + a buildingName
            // (the backend join includes building_name on the
            // schedule route). Dedupe by buildingId so the user
            // doesn't see the same building 5x for 5 entries.
            var seenBuildingIds = Set<String>()
            todayEntries = resp.entries.filter { entry in
                guard let buildingId = entry.buildingId else { return false }
                guard entry.buildingName != nil else { return false }
                return seenBuildingIds.insert(buildingId).inserted
            }
        } catch {
            // Non-fatal — the empty state shows.
            todayEntries = []
        }
    }

    private func loadOrgBuildings() async {
        isLoadingOrg = true
        defer { isLoadingOrg = false }
        do {
            let resp = try await TidyAPIClient.shared.send(
                .buildings(customerId: nil, prospectId: nil),
                as: BuildingsResponse.self
            )
            orgBuildings = resp.buildings.sorted { $0.name < $1.name }
        } catch {
            orgBuildings = []
        }
    }

    /// Fetch a single building by ID (used by the "today's jobs"
    /// tap path — we have the buildingId from the schedule entry
    /// but we need the full Building struct for the scan context).
    private func fetchBuilding(id: String?) async -> Building? {
        guard let id = id else { return nil }
        return orgBuildings.first { $0.id == id }
    }
}

// MARK: - Row components

/// A row in the "today's jobs" list. Shows the building name +
/// customer + time range.
struct TodayEntryRow: View {
    let entry: ScheduleEntry

    var body: some View {
        HStack(spacing: 12) {
            Image(systemName: "calendar.circle.fill")
                .font(.system(size: 28))
                .foregroundStyle(Color(red: 0.40, green: 0.20, blue: 0.60))
            VStack(alignment: .leading, spacing: 2) {
                Text(entry.buildingName ?? "Building")
                    .font(.subheadline.weight(.semibold))
                if let customer = entry.customerName {
                    Text(customer)
                        .font(.caption)
                        .foregroundStyle(.secondary)
                }
                Text(timeRange)
                    .font(.caption2)
                    .foregroundStyle(.tertiary)
            }
            Spacer()
            Image(systemName: "chevron.right")
                .font(.system(size: 12))
                .foregroundStyle(.tertiary)
        }
        .padding(.vertical, 4)
    }

    private var timeRange: String {
        let formatter = DateFormatter()
        formatter.dateFormat = "h:mm a"
        return "\(formatter.string(from: entry.startAt)) – \(formatter.string(from: entry.endAt))"
    }
}

/// A row in the "org list" tab. Shows building name + customer/
/// prospect name + address.
struct BuildingRow: View {
    let building: Building

    var body: some View {
        HStack(spacing: 12) {
            Image(systemName: "building.fill")
                .font(.system(size: 24))
                .foregroundStyle(Color(red: 0.40, green: 0.20, blue: 0.60))
            VStack(alignment: .leading, spacing: 2) {
                Text(building.name)
                    .font(.subheadline.weight(.semibold))
                if let customer = building.customerName {
                    Text(customer)
                        .font(.caption)
                        .foregroundStyle(.secondary)
                }
                if let address = building.address {
                    Text(address)
                        .font(.caption2)
                        .foregroundStyle(.tertiary)
                        .lineLimit(1)
                }
            }
            Spacer()
            Image(systemName: "chevron.right")
                .font(.system(size: 12))
                .foregroundStyle(.tertiary)
        }
        .padding(.vertical, 4)
    }
}
