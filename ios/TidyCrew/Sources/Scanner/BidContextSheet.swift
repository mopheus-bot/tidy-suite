//
//  BidContextSheet.swift
//  Tidy Crew
//
//  v2 M4 iOS Scanner Session 3 (2026-08-23) — the sheet that lets
//  office users pick which draft bid the scan attaches to. Shown
//  when an office/owner user taps "Start Scan" on the Scanner tab.
//  The crew flow uses BuildingPickerSheet (Session 2b) instead.
//
//  The bid's buildingId is used as the measurement's buildingId
//  (no separate building picker needed — the bid already has a
//  building assigned from the bid builder).
//
//  Fetches the office's open draft bids via
//  GET /api/bids?status=draft (the Endpoint.officeDraftBids case).
//

import SwiftUI

struct BidContextSheet: View {
    @ObservedObject var flow: ScannerFlowState
    @Environment(\.dismiss) private var dismiss

    /// The fetched draft bids. Nil = not loaded yet.
    @State private var draftBids: [Bid]?
    @State private var isLoading: Bool = false
    @State private var loadError: String?

    var body: some View {
        NavigationStack {
            VStack(spacing: 0) {
                if isLoading && draftBids == nil {
                    ProgressView()
                        .frame(maxWidth: .infinity, maxHeight: .infinity)
                } else if let bids = draftBids {
                    if bids.isEmpty {
                        emptyState
                    } else {
                        bidList(bids: bids)
                    }
                } else if let error = loadError {
                    errorState(error: error)
                }
            }
            .navigationTitle("Pick a draft bid")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button("Cancel") {
                        flow.discard()
                        dismiss()
                    }
                }
            }
            .task {
                await loadDraftBids()
            }
        }
    }

    private func bidList(bids: [Bid]) -> some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 12) {
                ForEach(bids, id: \Bid.id) { theBid in
                    Button {
                        self.onSelectBid(theBid)
                    } label: {
                        BidRow(bid: theBid)
                            .padding(.vertical, 4)
                    }
                    .buttonStyle(.plain)
                    Divider()
                }
                Text("Office + owner users can attach a scan to a pending bid. The scan's measurements get added to the bid's building — the office fills in the customer details after.")
                    .font(.caption)
                    .foregroundStyle(.secondary)
                    .padding(.top, 4)
            }
            .padding(.horizontal, 16)
            .padding(.vertical, 12)
        }
    }

    private var emptyState: some View {
        VStack(spacing: 12) {
            Image(systemName: "doc.text.magnifyingglass")
                .font(.system(size: 48))
                .foregroundStyle(.secondary)
            Text("No draft bids")
                .font(.headline)
            Text("Create a draft bid on the web app first, then come back here to attach scans to it.")
                .font(.subheadline)
                .foregroundStyle(.secondary)
                .multilineTextAlignment(.center)
                .padding(.horizontal, 32)
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity)
    }

    private func errorState(error: String) -> some View {
        VStack(spacing: 12) {
            Image(systemName: "exclamationmark.triangle")
                .font(.system(size: 48))
                .foregroundStyle(.orange)
            Text(error)
                .font(.subheadline)
                .multilineTextAlignment(.center)
                .padding(.horizontal, 32)
            Button("Try again") {
                Task { await loadDraftBids() }
            }
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity)
    }

    private func loadDraftBids() async {
        isLoading = true
        defer { isLoading = false }
        loadError = nil
        do {
            let resp = try await TidyAPIClient.shared.send(
                .officeDraftBids,
                as: OfficeDraftBidsResponse.self
            )
            draftBids = resp.bids
        } catch {
            loadError = (error as? APIError)?.localizedDescription
                ?? error.localizedDescription
        }
    }

    /// Handle bid selection (extracted from the ForEach closure to
    /// avoid SwiftUI compiler inference issues with the @ObservedObject
    /// inside the closure body).
    private func onSelectBid(_ theBid: Bid) {
        // @ObservedObject properties are bound — writing to them
        // through @MainActor context works because the assignment
        // goes through the property wrapper's projected value.
        Task { @MainActor in
            let building = await fetchBuilding(id: theBid.buildingId)
            if let building = building {
                await flow.didSelectBuilding(.existing(building))
                flow.activeBidId = theBid.id
                dismiss()
            } else {
                loadError = "That bid's building isn't in your org. Try another."
            }
        }
    }

    /// Fetch the building for the bid's buildingId. Falls back to
    /// the orgBuildings cache from the ScannerFlowState.loadRecentScans
    /// flow (which already loaded it via the Session 2b picker).
    private func fetchBuilding(id buildingId: String?) async -> Building? {
        guard let buildingId = buildingId else { return nil }
        // For Session 3, the simplest path is to re-fetch the
        // org's buildings + find the matching one. The ScannerFlowState
        // could cache this — Session 3e polish.
        do {
            let resp = try await TidyAPIClient.shared.send(
                .buildings(customerId: nil, prospectId: nil),
                as: BuildingsResponse.self
            )
            return resp.buildings.first { $0.id == buildingId }
        } catch {
            return nil
        }
    }
}

/// A row in the bid picker.
struct BidRow: View {
    let bid: Bid

    var body: some View {
        VStack(alignment: .leading, spacing: 6) {
            HStack {
                Text(bid.title)
                    .font(.subheadline.weight(.semibold))
                Spacer()
                Text(bid.status.uppercased())
                    .font(.caption2.weight(.bold))
                    .foregroundStyle(.orange)
            }
            HStack(spacing: 12) {
                Label(formatCurrency(cents: bid.totalCents), systemImage: "dollarsign.circle")
                    .font(.caption)
                    .foregroundStyle(.secondary)
                Text(timeAgo)
                    .font(.caption)
                    .foregroundStyle(.secondary)
            }
        }
        .padding(.vertical, 6)
    }

    private func formatCurrency(cents: Int) -> String {
        let formatter = NumberFormatter()
        formatter.numberStyle = .currency
        formatter.currencyCode = "USD"
        formatter.maximumFractionDigits = 0
        return formatter.string(from: NSNumber(value: Double(cents) / 100.0)) ?? "$\(cents / 100)"
    }

    private var timeAgo: String {
        let interval = Date().timeIntervalSince(bid.updatedAt)
        if interval < 60 { return "just now" }
        if interval < 3600 { return "\(Int(interval / 60))m ago" }
        if interval < 86400 { return "\(Int(interval / 3600))h ago" }
        return "\(Int(interval / 86400))d ago"
    }
}
