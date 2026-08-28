//
//  BidContextSheet.swift
//  Tidy Go
//
//  v2 M5 iOS Scanner (2026-08-27) — the sheet that lets office
//  users pick a draft bid to associate with the current scan.
//  Shown when the operator picks "Attach to draft bid" in the
//  SaveDecisionSheet's Bid section.
//
//  v2 M5 behavior change: the parent (SaveDecisionSheet) provides
//  the `onSelect` callback. The sheet just records the choice and
//  dismisses; the parent sets `flow.pendingBid`. The measurement
//  POST happens later when the operator taps Save.
//
//  Fetches the office's open draft bids via
//  GET /api/bids?status=draft (the Endpoint.officeDraftBids case).
//

import SwiftUI

struct BidContextSheet: View {
    @ObservedObject var flow: ScannerFlowState
    let onSelect: (Bid) -> Void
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
                    Button("Cancel") { dismiss() }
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
                        onSelect(theBid)
                        dismiss()
                    } label: {
                        ScannerBidRow(bid: theBid)
                            .padding(.vertical, 4)
                    }
                    .buttonStyle(.plain)
                    Divider()
                }
                Text("Attach this scan to one of your office's draft bids. The measurement is saved on the building you picked in the Building step; the bid is associated via a [bid:abc123] marker in the measurement's notes.")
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
}

/// A row in the bid picker.
struct ScannerBidRow: View {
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
