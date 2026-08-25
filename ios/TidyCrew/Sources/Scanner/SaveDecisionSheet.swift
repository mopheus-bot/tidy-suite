//
//  SaveDecisionSheet.swift
//  Tidy Crew
//
//  v2 M4 iOS Session 4 (2026-08-25) — the post-scan decision
//  sheet. Replaces the old SaveScanSheet's single "Save" button
//  with a 2-option choice:
//
//    1. "Attach to draft bid"   → shows the draft bids list,
//       user picks one, scan saves to that bid's building.
//
//    2. "Create new bid"        → shows a quick form (title,
//       price profile, visits/month), scan auto-saves to a
//       newly-created building + bid.
//
//  There is NO "Save scan only" third option. A scan without a
//  bid is a half-state that has no UI in the web app; the demo
//  forces the user to either pick a bid or create one so they
//  see the full scan → bid payoff ("look, I scanned a room and
//  now I have a bid with real sqft in it").
//
//  Shown when ScannerPhase == .savingDecision (or .creatingBid /
//  .saving for the inner sub-flows).
//

import SwiftUI

struct SaveDecisionSheet: View {
    @ObservedObject var flow: ScannerFlowState
    @Environment(\.dismiss) private var dismiss

    /// Tracks which sub-sheet is currently presented on top of
    /// the decision sheet. .none = the user is on the decision
    /// sheet itself. .pickBid = the BidPickerSheet is presented.
    /// .newBid = the NewBidFromScanSheet is presented.
    @State private var subSheet: SubSheet = .none

    enum SubSheet {
        case none
        case pickBid
        case newBid
    }

    var body: some View {
        NavigationStack {
            ScrollView {
                VStack(spacing: 24) {
                    if let pendingScan = flow.pendingScan {
                        scanResultCard(pendingScan: pendingScan)
                    }

                    decisionButtons
                        .padding(.top, 8)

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
            // Inner sheets — the "pick a bid" and "new bid" forms
            // are presented on top of the decision sheet.
            .sheet(isPresented: Binding(
                get: { subSheet == .pickBid },
                set: { newValue in if !newValue { subSheet = .none } }
            )) {
                // Reuse the existing BidContextSheet — its only
                // change for the new flow is that it now fires
                // `flow.attachToBid(...)` on selection instead
                // of `flow.didSelectBuilding(...)` (which no
                // longer exists). The component itself loads
                // the draft bids from /api/bids?status=draft.
                BidContextSheet(flow: flow)
            }
            .sheet(isPresented: Binding(
                get: { subSheet == .newBid },
                set: { newValue in if !newValue { subSheet = .none } }
            )) {
                NewBidFromScanSheet(flow: flow, onDismiss: { subSheet = .none })
            }
        }
    }

    // MARK: - Scan result card

    /// The big sqft number + surface breakdown. The "wow"
    /// headline of the scan — this is what the user is about
    /// to attach to a bid.
    private func scanResultCard(pendingScan: PendingScan) -> some View {
        VStack(alignment: .leading, spacing: 16) {
            VStack(alignment: .leading, spacing: 4) {
                Text("\(Int(pendingScan.scanResult.totalSqft))")
                    .font(.system(size: 64, weight: .bold, design: .rounded))
                    .foregroundStyle(Color(red: 0.40, green: 0.20, blue: 0.60))
                Text("square feet")
                    .font(.subheadline)
                    .foregroundStyle(.secondary)
            }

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

    // MARK: - Decision buttons

    /// The two-option choice. Both buttons are full-width
    /// primary-style so they're obvious; the secondary choice
    /// ("New bid") is bordered to defer attention to "Attach"
    /// (the more common path for users with existing draft bids).
    private var decisionButtons: some View {
        VStack(spacing: 12) {
            Button {
                subSheet = .pickBid
            } label: {
                decisionRow(
                    icon: "doc.text.magnifyingglass",
                    title: "Attach to draft bid",
                    subtitle: "Pick one of your office's draft bids",
                    isPrimary: true
                )
            }
            .buttonStyle(.plain)
            .disabled(flow.phase == .saving || flow.phase == .creatingBid)

            Button {
                subSheet = .newBid
            } label: {
                decisionRow(
                    icon: "plus.rectangle.on.rectangle",
                    title: "Create new bid",
                    subtitle: "Spin up a fresh draft bid with this scan",
                    isPrimary: false
                )
            }
            .buttonStyle(.plain)
            .disabled(flow.phase == .saving || flow.phase == .creatingBid)

            if flow.phase == .saving || flow.phase == .creatingBid {
                ProgressView("Saving…")
                    .padding(.top, 8)
            }
        }
    }

    /// Visual layout of a single decision row. `isPrimary` flips
    /// the colors (purple bg + white text vs. white bg + purple
    /// text + purple border).
    private func decisionRow(
        icon: String,
        title: String,
        subtitle: String,
        isPrimary: Bool
    ) -> some View {
        HStack(spacing: 16) {
            Image(systemName: icon)
                .font(.system(size: 28))
                .frame(width: 48, height: 48)
                .foregroundStyle(isPrimary ? .white : Color(red: 0.40, green: 0.20, blue: 0.60))
                .background(isPrimary ? Color(red: 0.40, green: 0.20, blue: 0.60) : Color(red: 0.40, green: 0.20, blue: 0.60).opacity(0.1))
                .clipShape(RoundedRectangle(cornerRadius: 12))
            VStack(alignment: .leading, spacing: 4) {
                Text(title)
                    .font(.headline)
                Text(subtitle)
                    .font(.subheadline)
                    .foregroundStyle(.secondary)
            }
            Spacer()
        }
        .padding(20)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(
            RoundedRectangle(cornerRadius: 16)
                .fill(isPrimary ? Color(red: 0.40, green: 0.20, blue: 0.60) : Color.white)
        )
        .overlay(
            RoundedRectangle(cornerRadius: 16)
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
