//
//  BidGeneratorTabView.swift
//  Tidy Go
//
//  Tab 2 of the office view (Tidy Go end-to-end bid generation, 2026-08-27).
//
//  The bid-generation tool. For the MVP this is a list of in-progress
//  drafts with a "New Bid" button that opens a new-bid flow:
//
//    New Bid → pick a prospect (from the Pipeline) →
//    (optionally) scan their space (the "wow" — see the AR system 3D
//    overview in `ARScannerView`) → set the bid details (title,
//    price profile, visits/month, areas) → save as draft.
//
//  The scanner integration lives inside the new-bid flow (NOT as a
//  top-level tab in this MVP — the user's path is
//  "I want to create a bid" not "I want to scan a room"). The
//  Scanner tab is GONE from the main nav; the scanner is a step
//  in the bid-generation pipeline.
//
//  "Send to web" is automatic — the bid is saved to the same
//  backend the web reads from. The Communications tab (Tab 3) is
//  where the operator actually sends the bid out + tracks its
//  status (Draft → Ready to send → Sent → Accepted → Lost).
//
//  Per-app-version: 7 (Tidy Go end-to-end bid generation, 2026-08-27).
//

import SwiftUI

struct BidGeneratorTabView: View {
    @EnvironmentObject var auth: AuthManager
    @State private var drafts: [BidFull] = []
    @State private var customers: [Customer] = []
    @State private var prospects: [Prospect] = []
    @State private var customerLookup: [String: String] = [:]
    @State private var prospectLookup: [String: String] = [:]
    @State private var isLoading = false
    @State private var loadError: String?
    /// Toggles the New Bid wizard sheet. The wizard handles the
    /// measurement source (Scan / Manual / Skip) and hands the
    /// resulting `ScanResult` back via `wizardResult`.
    @State private var showNewBidWizard = false
    /// The result from the New Bid wizard. When set, we open
    /// `BidEditView` with the wizard's areas prefilled. The wizard
    /// sheet stays open underneath until the bid is saved (or the
    /// user dismisses the bid form).
    @State private var wizardResult: ScanResult?
    /// v2 M4 iOS M5.2b (2026-09-04) — the post-scan review
    /// state from the wizard. nil for manual / skip paths.
    /// Passed to BidEditView so the "Manage scanned items" sheet
    /// can re-open the review UI with the SAME state the
    /// operator just configured (no duplicate toggle state).
    @State private var wizardReviewState: ScanReviewState?
    @State private var searchText: String = ""

    var body: some View {
        NavigationStack {
            content
                .navigationTitle("Bid Generator")
                .toolbarBackground(Color(red: 0.40, green: 0.20, blue: 0.60), for: .navigationBar)
                .toolbarBackground(.visible, for: .navigationBar)
                .toolbarColorScheme(.dark, for: .navigationBar)
                .toolbar {
                    ToolbarItem(placement: .navigationBarTrailing) {
                        Button {
                            showNewBidWizard = true
                        } label: {
                            Label("New Bid", systemImage: "plus")
                        }
                        .accessibilityLabel("New bid")
                    }
                }
                .searchable(
                    text: $searchText,
                    placement: .navigationBarDrawer(displayMode: .always),
                    prompt: "Search drafts"
                )
                // The wizard sheet — collects the measurement
                // source (Scan / Manual / Skip). On completion, sets
                // `wizardResult` which triggers the BidEditView
                // sheet below. The second tuple element is the
                // post-scan review state (nil for manual/skip).
                .sheet(isPresented: $showNewBidWizard) {
                    NewBidWizardView { result, reviewState in
                        // Dismiss the wizard first, then surface the
                        // bid form (which uses `wizardResult` as its
                        // prefill).
                        showNewBidWizard = false
                        if let result = result {
                            wizardResult = result
                            wizardReviewState = reviewState
                        }
                    }
                }
                // The bid form — opens when the wizard hands back a
                // measurement. Areas from the measurement are
                // pre-populated; the operator picks the customer
                // (or types the prospect as the customer for MVP —
                // explicit prospectId prefill is a follow-up),
                // picks the building, sets the title + profile +
                // visits, and saves.
                .sheet(item: $wizardResult) { result in
                    // v2 M4 iOS M5.2b (2026-09-04) — when the
                    // post-scan review is present, build the prefill
                    // from the M5.1b CapturedSurfaces filtered by
                    // `includedIds` (the operator's decisions). The
                    // M5.2b invariant: unchecked items drop out of
                    // the prefill. Manual + skip paths still use the
                    // legacy `result.surfaces`.
                    let prefillAreas: [BidAreaPayload] = {
                        if let review = wizardReviewState,
                           !review.scanResult.capturedSurfaces.isEmpty {
                            return review.scanResult.capturedSurfaces
                                .filter { $0.category == "floor" }
                                .filter { review.includedIds.contains($0.id) }
                                .map { surface in
                                    BidAreaPayload(
                                        name: humanizeSurfaceCategory(surface.category),
                                        sqft: surface.accurateSqft,
                                        task: nil
                                    )
                                }
                        }
                        // Fallback: legacy surfaces (manual / skip / pre-M5.1b).
                        return result.surfaces.map {
                            BidAreaPayload(name: $0.category.capitalized, sqft: $0.sqft, task: nil)
                        }
                    }()
                    BidEditView(
                        customers: customers,
                        editing: nil,
                        prefillCustomerId: nil,
                        prefillBuildingId: nil,
                        prefillAreas: prefillAreas,
                        // v2 M5 (2026-08-28) — pass the full scan so
                        // the form can render the scan-summary banner
                        // and seed a "Total" area row from `totalSqft`
                        // when no per-surface breakdown came through
                        // (e.g. operator scanned walls + doors only).
                        prefillFromScan: result,
                        // v2 M4 iOS M5.2b (2026-09-04) — the post-scan
                        // review state. When non-nil, BidEdit shows the
                        // "Manage scanned items" button. The prefill
                        // is already filtered above.
                        prefillFromReview: wizardReviewState
                    ) { _ in
                        // Bid saved — dismiss the bid form + reload drafts.
                        wizardResult = nil
                        wizardReviewState = nil
                        Task { await load() }
                    }
                }
                .navigationDestination(for: BidFull.self) { bid in
                    BidDetailView(bid: bid) { Task { await load() } }
                }
                .task {
                    if drafts.isEmpty {
                        await load()
                    }
                }
                .refreshable {
                    await load()
                }
        }
    }

    /// In-progress drafts only. The Communications tab owns the
    /// "Sent / Won / Lost" view; the Bid Generator is where you
    /// go to *make* a bid, not where you go to see sent bids.
    private var displayedDrafts: [BidFull] {
        let q = searchText.trimmingCharacters(in: .whitespaces)
        let filtered: [BidFull]
        if q.isEmpty {
            filtered = drafts
        } else {
            filtered = drafts.filter { b in
                b.title.localizedCaseInsensitiveContains(q)
                    || (customerLookup[b.customerId ?? ""]?.localizedCaseInsensitiveContains(q) ?? false)
                    || (prospectLookup[b.prospectId ?? ""]?.localizedCaseInsensitiveContains(q) ?? false)
            }
        }
        // Most recent first.
        return filtered.sorted { $0.updatedAt > $1.updatedAt }
    }

    @ViewBuilder
    private var content: some View {
        if isLoading && drafts.isEmpty {
            ProgressView("Loading drafts…")
                .frame(maxWidth: .infinity, maxHeight: .infinity)
        } else if let error = loadError, drafts.isEmpty {
            ErrorStateView(message: error) {
                Task { await load() }
            }
        } else if drafts.isEmpty {
            // Empty state with the "New Bid" CTA. This is the
            // primary path for cold-call operators: no draft yet →
            // tap "New Bid" → create a draft from a prospect.
            EmptyStateView(
                title: "No drafts yet",
                message: "Tap + to start a new bid. You'll pick a prospect, optionally scan their space, set the bid details, and save as a draft — the Communications tab picks it up from there.",
                systemImage: "doc.badge.plus"
            )
        } else if displayedDrafts.isEmpty {
            EmptyStateView(
                title: "No matches",
                message: "No drafts match \"\(searchText)\".",
                systemImage: "magnifyingglass"
            )
        } else {
            List(displayedDrafts) { bid in
                NavigationLink(value: bid) {
                    BidGeneratorRow(
                        bid: bid,
                        customerName: customerLookup[bid.customerId ?? ""],
                        prospectName: prospectLookup[bid.prospectId ?? ""]
                    )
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
            // Only drafts. The Communications tab owns the
            // sent/won/lost view.
            async let draftsTask = TidyAPIClient.shared.bids(status: "draft", limit: 100)
            async let customersTask = (try? await TidyAPIClient.shared.customers()) ?? []
            async let prospectsTask = (try? await TidyAPIClient.shared.prospects()) ?? []
            let (draftsResult, customersResult, prospectsResult) = await (draftsTask, customersTask, prospectsTask)
            drafts = draftsResult
            customers = customersResult
            prospects = prospectsResult
            customerLookup = Dictionary(uniqueKeysWithValues: customers.map { ($0.id, $0.name) })
            prospectLookup = Dictionary(uniqueKeysWithValues: prospects.map { ($0.id, $0.name) })
        } catch {
            loadError = (error as? APIError)?.message ?? error.localizedDescription
        }
    }
}

// MARK: - Row

struct BidGeneratorRow: View {
    let bid: BidFull
    let customerName: String?
    let prospectName: String?

    var body: some View {
        VStack(alignment: .leading, spacing: 4) {
            HStack {
                Text(bid.title)
                    .font(.headline)
                Spacer()
                Text(formatCurrency(cents: bid.totalCents))
                    .font(.subheadline.monospacedDigit().weight(.medium))
                    .foregroundStyle(.secondary)
            }
            // Show the linked customer OR prospect (whichever is
            // set). This is the "who is this bid for" surface.
            HStack(spacing: 6) {
                if let name = prospectName, !name.isEmpty {
                    Text(name)
                        .font(.subheadline)
                        .foregroundColor(.secondary)
                    Text("·").foregroundColor(.secondary)
                    Text("Prospect")
                        .font(.caption2.weight(.semibold))
                        .padding(.horizontal, 6).padding(.vertical, 1)
                        .background(Color(red: 0.40, green: 0.20, blue: 0.60).opacity(0.15))
                        .foregroundColor(Color(red: 0.40, green: 0.20, blue: 0.60))
                        .clipShape(Capsule())
                } else if let name = customerName, !name.isEmpty {
                    Text(name)
                        .font(.subheadline)
                        .foregroundColor(.secondary)
                    Text("·").foregroundColor(.secondary)
                    Text("Customer")
                        .font(.caption2.weight(.semibold))
                        .padding(.horizontal, 6).padding(.vertical, 1)
                        .background(Color.green.opacity(0.15))
                        .foregroundColor(.green)
                        .clipShape(Capsule())
                }
            }
            Text("Updated \(relativeDate(bid.updatedAt))")
                .font(.caption2)
                .foregroundStyle(.tertiary)
        }
        .padding(.vertical, 4)
    }
}

#Preview {
    BidGeneratorTabView()
        .environmentObject(AuthManager())
}
