//
//  SaveDecisionSheet.swift
//  Tidy Go
//
//  v2 M5 iOS Scanner (2026-08-27) — REWRITE for the building-first
//  save flow. Per author direction: the scanner's job is to (a)
//  create new building or (b) update existing building first,
//  THEN (optionally) attach to a draft bid or create a new
//  bid from the scan. The bid is a secondary artifact on top
//  of the building.
//
//  Sheet layout (single sheet, 2 sections, sequential):
//
//  ┌─ Scan summary (sqft, per-room, surfaces) ──────────────┐
//  │                                                        │
//  │  ── Building ─────────────────────────────────────  │
//  │  [If not chosen]                                       │
//  │    [Create new building]  [Pick existing building]    │
//  │  [If chosen]                                           │
//  │    Building: [name]  [Change]                         │
//  │                                                        │
//  │  ── Bid (visible after building is chosen) ────────  │
//  │  [If not chosen]                                       │
//  │    [Attach to draft bid]                              │
//  │    [Create new bid]                                   │
//  │  [If chosen]                                           │
//  │    Bid: [title]  [Change]                             │
//  │                                                        │
//  │  [Save] (disabled until both building + bid chosen)   │
//  └────────────────────────────────────────────────────┘
//
//  Bid is MANDATORY (per author direction 2026-08-27 — the scan is
//  useless without a bid to attach it to, and the office flow
//  always wants a draft bid to push into the pipeline). The 3
//  sub-sheets (NewBuildingFromScanSheet, BuildingPickerSheet,
//  BidContextSheet, NewBidFromScanSheet) are presented as inner
//  sheets from the buttons in section 1 and section 2.
//

import SwiftUI

struct SaveDecisionSheet: View {
    @ObservedObject var flow: ScannerFlowState
    @Environment(\.dismiss) private var dismiss

    /// Tracks which inner sub-sheet is currently presented on
    /// top of the decision sheet. nil = no sub-sheet.
    @State private var subSheet: SubSheet? = nil

    enum SubSheet: Identifiable {
        case newBuilding
        case existingBuilding
        case attachDraftBid
        case newBid

        var id: String {
            switch self {
            case .newBuilding: return "newBuilding"
            case .existingBuilding: return "existingBuilding"
            case .attachDraftBid: return "attachDraftBid"
            case .newBid: return "newBid"
            }
        }
    }

    /// Cached list of customers for the "new building" form's
    /// customer picker. Loaded once when the sheet opens.
    @State private var customers: [Customer] = []
    @State private var customersLoaded = false

    var body: some View {
        NavigationStack {
            ScrollView {
                VStack(spacing: 24) {
                    if let pendingScan = flow.pendingScan {
                        scanResultCard(pendingScan: pendingScan)
                    }
                    buildingSection
                    if flow.pendingBuilding != nil {
                        bidSection
                    }
                    if flow.pendingBuilding != nil {
                        saveSection
                    }
                    if let error = flow.saveError {
                        errorBanner(message: error)
                    }
                }
                .padding(.horizontal, 24)
                .padding(.vertical, 16)
            }
            .navigationTitle("Save scan")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button("Discard") {
                        flow.discard()
                        dismiss()
                    }
                }
            }
            // Inner sub-sheets — each is presented on top of the
            // decision sheet. The sub-sheet's `onDismiss` (when
            // present) clears our local subSheet state.
            .sheet(item: $subSheet) { sheet in
                switch sheet {
                case .newBuilding:
                    NewBuildingFromScanSheet(
                        flow: flow,
                        customers: customers
                    ) {
                        subSheet = nil
                    }
                case .existingBuilding:
                    BuildingPickerSheet(flow: flow) { building in
                        flow.useExistingBuilding(building)
                        subSheet = nil
                    }
                case .attachDraftBid:
                    BidContextSheet(flow: flow) { bid in
                        // attachToBid does the lite `Bid` → `BidFull`
                        // conversion (the lite shape doesn't have
                        // lineItems, but the chosenBidRow only needs
                        // title + totalCents + status, all of which
                        // the lite has).
                        flow.attachToBid(bid)
                        subSheet = nil
                    }
                case .newBid:
                    NewBidFromScanSheet(
                        flow: flow,
                        building: flow.pendingBuilding,
                        onDismiss: { subSheet = nil }
                    )
                }
            }
            .task {
                if !customersLoaded {
                    customers = (try? await TidyAPIClient.shared.customers()) ?? []
                    customersLoaded = true
                }
            }
        }
    }

    // MARK: - Scan summary

    private func scanResultCard(pendingScan: PendingScan) -> some View {
        VStack(alignment: .leading, spacing: 16) {
            VStack(alignment: .leading, spacing: 4) {
                Text("\(Int(pendingScan.scanResult.totalSqft))")
                    .font(.system(size: 56, weight: .bold, design: .rounded))
                    .foregroundStyle(Color(red: 0.40, green: 0.20, blue: 0.60))
                Text("square feet")
                    .font(.subheadline)
                    .foregroundStyle(.secondary)
            }

            // Per-room breakdown (the billable unit)
            if !pendingScan.scanResult.rooms.isEmpty {
                VStack(alignment: .leading, spacing: 8) {
                    Text("Rooms")
                        .font(.caption.weight(.semibold))
                        .foregroundStyle(.secondary)
                        .textCase(.uppercase)
                    ForEach(pendingScan.scanResult.rooms, id: \.label) { room in
                        HStack {
                            Text(room.label)
                                .font(.subheadline)
                            Spacer()
                            Text("\(String(format: "%.0f", room.sqft)) sqft")
                                .font(.subheadline.monospacedDigit())
                                .foregroundStyle(.secondary)
                        }
                    }
                }
            }

            // Per-surface material breakdown
            if !pendingScan.scanResult.surfaces.isEmpty {
                VStack(alignment: .leading, spacing: 8) {
                    Text("Surfaces")
                        .font(.caption.weight(.semibold))
                        .foregroundStyle(.secondary)
                        .textCase(.uppercase)
                    ForEach(pendingScan.scanResult.surfaces, id: \.category) { surface in
                        HStack {
                            Text(surface.category.capitalized)
                                .font(.subheadline)
                            Spacer()
                            Text("\(Int(surface.sqft)) sqft")
                                .font(.subheadline)
                                .foregroundStyle(.secondary)
                        }
                    }
                }
            }
        }
        .padding(20)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(Color(red: 0.40, green: 0.20, blue: 0.60).opacity(0.08))
        .clipShape(RoundedRectangle(cornerRadius: 16))
    }

    // MARK: - Section 1: Building

    private var buildingSection: some View {
        VStack(alignment: .leading, spacing: 12) {
            sectionHeader(title: "Building", systemImage: "building.2.fill")
            if let building = flow.pendingBuilding {
                chosenBuildingRow(building: building)
            } else {
                buildingChoiceButtons
            }
        }
    }

    private var buildingChoiceButtons: some View {
        VStack(spacing: 12) {
            Button {
                subSheet = .newBuilding
            } label: {
                decisionRow(
                    icon: "plus.rectangle.on.rectangle",
                    title: "Create new building",
                    subtitle: "Set the name, customer, and address",
                    isPrimary: true
                )
            }
            .buttonStyle(.plain)
            Button {
                subSheet = .existingBuilding
            } label: {
                decisionRow(
                    icon: "building.2",
                    title: "Pick existing building",
                    subtitle: "Add this scan as a new measurement on an existing building",
                    isPrimary: false
                )
            }
            .buttonStyle(.plain)
        }
    }

    private func chosenBuildingRow(building: BuildingFull) -> some View {
        HStack(spacing: 12) {
            Image(systemName: "building.2.fill")
                .font(.title2)
                .foregroundStyle(Color(red: 0.40, green: 0.20, blue: 0.6))
            VStack(alignment: .leading, spacing: 2) {
                Text(building.name)
                    .font(.headline)
                if let customerName = building.customerName, !customerName.isEmpty {
                    Text(customerName)
                        .font(.caption)
                        .foregroundColor(.secondary)
                }
                if let sqft = building.sqft, sqft > 0 {
                    Text("\(sqft) sqft")
                        .font(.caption2)
                        .foregroundColor(.secondary)
                }
            }
            Spacer()
            Button("Change") {
                flow.useExistingBuilding(building)  // no-op, but keep state clear
                flow.pendingBuilding = nil  // explicitly clear to re-show the choice
                subSheet = nil
            }
            .font(.subheadline)
        }
        .padding(16)
        .background(Color(uiColor: .secondarySystemBackground))
        .clipShape(RoundedRectangle(cornerRadius: 12))
    }

    // MARK: - Section 2: Bid

    private var bidSection: some View {
        VStack(alignment: .leading, spacing: 12) {
            sectionHeader(title: "Bid", systemImage: "doc.text")
            if let bid = flow.pendingBid {
                chosenBidRow(bid: bid)
            } else {
                bidChoiceButtons
            }
        }
    }

    private var bidChoiceButtons: some View {
        VStack(spacing: 12) {
            Button {
                subSheet = .attachDraftBid
            } label: {
                decisionRow(
                    icon: "doc.text.magnifyingglass",
                    title: "Attach to draft bid",
                    subtitle: "Pick one of your office's draft bids — the scan lives on the same building",
                    isPrimary: false
                )
            }
            .buttonStyle(.plain)
            Button {
                subSheet = .newBid
            } label: {
                decisionRow(
                    icon: "plus.rectangle.on.rectangle",
                    title: "Create new bid",
                    subtitle: "Spin up a fresh draft bid from this scan",
                    isPrimary: false
                )
            }
            .buttonStyle(.plain)
        }
    }

    private func chosenBidRow(bid: BidFull) -> some View {
        HStack(spacing: 12) {
            Image(systemName: "doc.text.fill")
                .font(.title2)
                .foregroundStyle(Color(red: 0.40, green: 0.20, blue: 0.6))
            VStack(alignment: .leading, spacing: 2) {
                Text(bid.title)
                    .font(.headline)
                HStack(spacing: 8) {
                    Text(formatCurrency(cents: bid.totalCents))
                        .font(.caption.monospacedDigit())
                        .foregroundColor(.secondary)
                    Text("·")
                        .foregroundColor(.secondary)
                    Text(bid.status.uppercased())
                        .font(.caption2.weight(.bold))
                        .foregroundStyle(.orange)
                }
            }
            Spacer()
            Button("Change") {
                flow.pendingBid = nil
            }
            .font(.subheadline)
        }
        .padding(16)
        .background(Color(uiColor: .secondarySystemBackground))
        .clipShape(RoundedRectangle(cornerRadius: 12))
    }

    // MARK: - Save

    private var saveSection: some View {
        VStack(spacing: 12) {
            Button {
                Task { await save() }
            } label: {
                Text("Save")
                    .font(.headline)
                    .frame(maxWidth: .infinity, minHeight: 52)
                    .foregroundStyle(.white)
                    .background(Color(red: 0.40, green: 0.20, blue: 0.60))
                    .clipShape(RoundedRectangle(cornerRadius: 12))
            }
            .buttonStyle(.plain)
            .disabled(!canSave || flow.phase == .saving)
            if flow.phase == .saving {
                ProgressView("Saving…")
            }
        }
    }

    private var canSave: Bool {
        // Bid is mandatory — the user must attach to a draft bid or
        // create a new bid from the scan. Save stays disabled until
        // both the building AND the bid are chosen.
        flow.pendingBuilding != nil
            && flow.pendingBid != nil
            && flow.phase != .saving
    }

    private func save() async {
        await flow.saveMeasurement()
        if flow.phase == .saved {
            dismiss()
        }
    }

    // MARK: - Section header

    private func sectionHeader(title: String, systemImage: String) -> some View {
        HStack(spacing: 8) {
            Image(systemName: systemImage)
                .foregroundStyle(Color(red: 0.40, green: 0.20, blue: 0.60))
            Text(title)
                .font(.headline)
            Spacer()
        }
    }

    // MARK: - Decision row

    private func decisionRow(
        icon: String,
        title: String,
        subtitle: String,
        isPrimary: Bool
    ) -> some View {
        HStack(spacing: 16) {
            Image(systemName: icon)
                .font(.system(size: 24))
                .frame(width: 44, height: 44)
                .foregroundStyle(isPrimary ? .white : Color(red: 0.40, green: 0.20, blue: 0.60))
                .background(isPrimary ? Color(red: 0.40, green: 0.20, blue: 0.60) : Color(red: 0.40, green: 0.20, blue: 0.60).opacity(0.1))
                .clipShape(RoundedRectangle(cornerRadius: 10))
            VStack(alignment: .leading, spacing: 4) {
                Text(title)
                    .font(.subheadline.weight(.semibold))
                Text(subtitle)
                    .font(.caption)
                    .foregroundStyle(.secondary)
            }
            Spacer()
        }
        .padding(16)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(
            RoundedRectangle(cornerRadius: 12)
                .fill(isPrimary ? Color(red: 0.40, green: 0.20, blue: 0.60) : Color.white)
        )
        .overlay(
            RoundedRectangle(cornerRadius: 12)
                .stroke(Color(red: 0.40, green: 0.20, blue: 0.60).opacity(isPrimary ? 0 : 0.3), lineWidth: 1.5)
        )
        .foregroundStyle(isPrimary ? .white : .primary)
    }

    // MARK: - Error banner

    private func errorBanner(message: String) -> some View {
        HStack(alignment: .top, spacing: 12) {
            Image(systemName: "exclamationmark.triangle.fill")
                .foregroundStyle(.orange)
            Text(message)
                .font(.callout)
                .foregroundStyle(.primary)
            Spacer()
        }
        .padding(12)
        .background(Color.orange.opacity(0.12))
        .clipShape(RoundedRectangle(cornerRadius: 10))
    }
}
