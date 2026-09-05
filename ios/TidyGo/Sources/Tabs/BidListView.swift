//
//  BidListView.swift
//  Tidy Go
//
//  The Bids tab (Tab 4 of 4 in the Tidy Go office view). The
//  main MVP surface — the office user creates bids from
//  scratch here, sees the live calculation, saves, and
//  reviews / edits / previews the resulting bid PDFs.
//
//  List behavior:
//   - Status filter chips across the top (All / Draft / Sent /
//     Viewed / Won / Lost) — tapping a chip re-fetches the list.
//   - Each row shows the bid title, customer name (or "—"), the
//     status pill, the total, and the relative date.
//   - Pull-to-refresh re-fetches.
//   - Tap a row → BidDetailView.
//   - "+" toolbar button → BidEditView (the new-bid flow).
//
//  The new-bid flow (BidEditView) is the heart of the MVP. It:
//   1. Picks a customer (from /api/customers).
//   2. Picks a building (filtered by the chosen customer, from
//      /api/buildings).
//   3. Lets the operator set a title, choose a price profile
//      (default pre-selected from /api/profiles), set visits per
//      month, and edit the area list (add/remove rows; pre-fill
//      from the building's areas if a building was picked).
//   4. Shows a live total via /api/bids/calculate as the operator
//      edits.
//   5. Saves via POST /api/bids → on success, dismisses the sheet
//      and refreshes the list.
//
//  Per-app-version: 5 (Tidy Go MVP, 2026-08-27).
//

import SwiftUI

struct BidListView: View {
    @EnvironmentObject var auth: AuthManager
    @State private var bids: [BidFull] = []
    @State private var customers: [Customer] = []
    @State private var customerLookup: [String: String] = [:]
    @State private var selectedStatus: String? = nil  // nil = all
    @State private var isLoading = false
    @State private var loadError: String?
    @State private var showNewBidSheet = false
    /// Live search query. Filter kicks in on the first character.
    /// Search runs on top of the status filter (so the search
    /// narrows the already-filtered list).
    @State private var searchText: String = ""

    private static let statuses: [(String?, String)] = [
        (nil, "All"),
        ("draft", "Draft"),
        ("sent", "Sent"),
        ("viewed", "Viewed"),
        ("won", "Won"),
        ("lost", "Lost"),
    ]

    var body: some View {
        NavigationStack {
            content
                .navigationTitle("Bids")
                .toolbar {
                    ToolbarItem(placement: .navigationBarTrailing) {
                        Button {
                            showNewBidSheet = true
                        } label: {
                            Image(systemName: "plus")
                        }
                        .accessibilityLabel("New bid")
                    }
                }
                .searchable(
                    text: $searchText,
                    placement: .navigationBarDrawer(displayMode: .always),
                    prompt: "Search bids"
                )
                .sheet(isPresented: $showNewBidSheet) {
                    BidEditView(
                        customers: customers,
                        editing: nil,
                        prefillCustomerId: nil,
                        prefillBuildingId: nil,
                        prefillAreas: [],
                        prefillFromScan: nil,
                        prefillFromReview: nil
                    ) { _ in
                        Task { await load() }
                    }
                }
                .navigationDestination(for: BidFull.self) { bid in
                    BidDetailView(bid: bid) {
                        Task { await load() }
                    }
                }
                .task {
                    if bids.isEmpty {
                        await load()
                    }
                }
                .refreshable {
                    await load()
                }
        }
    }

    /// Live-filtered bids. 1+ characters triggers a filter. Search
    /// runs across the bid title, the joined customer name, and
    /// the coverSubtitle (so searching a customer's name surfaces
    /// every bid tied to that customer even when the bid title
    /// doesn't mention them).
    private var filteredBids: [BidFull] {
        let q = searchText.trimmingCharacters(in: .whitespaces)
        guard !q.isEmpty else { return bids }
        return bids.filter { bid in
            if bid.title.localizedCaseInsensitiveContains(q) { return true }
            if let cid = bid.customerId, let name = customerLookup[cid],
               name.localizedCaseInsensitiveContains(q) { return true }
            if let sub = bid.coverSubtitle,
               sub.localizedCaseInsensitiveContains(q) { return true }
            return false
        }
    }

    @ViewBuilder
    private var content: some View {
        VStack(spacing: 0) {
            statusFilterBar
            if isLoading && bids.isEmpty {
                ProgressView("Loading bids…")
                    .frame(maxWidth: .infinity, maxHeight: .infinity)
            } else if let error = loadError, bids.isEmpty {
                ErrorStateView(message: error) {
                    Task { await load() }
                }
            } else if bids.isEmpty {
                EmptyStateView(
                    title: selectedStatus == nil ? "No bids yet" : "No \(selectedStatus ?? "") bids",
                    message: "Create a bid to send a proposal to a customer. Bids are saved as drafts and you can preview the PDF before sending.",
                    systemImage: "doc.text"
                )
            } else if filteredBids.isEmpty {
                // Searching returned zero rows. Distinct from the
                // "no bids yet" / "no <status> bids" empty states.
                EmptyStateView(
                    title: "No matches",
                    message: "No bids match \"\(searchText)\". Try a different title or customer name.",
                    systemImage: "magnifyingglass"
                )
            } else {
                List(filteredBids) { bid in
                    NavigationLink(value: bid) {
                        BidRow(bid: bid, customerName: customerLookup[bid.customerId ?? ""])
                    }
                }
                .listStyle(.plain)
            }
        }
    }

    private var statusFilterBar: some View {
        ScrollView(.horizontal, showsIndicators: false) {
            HStack(spacing: 8) {
                ForEach(Self.statuses, id: \.0) { (status, label) in
                    FilterChip(
                        label: label,
                        isSelected: selectedStatus == status
                    ) {
                        selectedStatus = status
                        Task { await load() }
                    }
                }
            }
            .padding(.horizontal, 16)
            .padding(.vertical, 8)
        }
        .background(Color(uiColor: .systemBackground))
    }

    private func load() async {
        isLoading = true
        defer { isLoading = false }
        loadError = nil
        do {
            // Load customers in parallel so we can show the customer
            // name on each bid row. (The bid list endpoint doesn't
            // include the customer name in the summary serializer.)
            async let customersTask: [Customer] = TidyAPIClient.shared.customers()
            let list = try await TidyAPIClient.shared.bids(
                status: selectedStatus,
                limit: 100
            )
            self.bids = list
            self.customers = (try? await customersTask) ?? []
            self.customerLookup = Dictionary(
                uniqueKeysWithValues: self.customers.map { ($0.id, $0.name) }
            )
        } catch {
            loadError = (error as? APIError)?.message ?? error.localizedDescription
        }
    }
}

// MARK: - Row

struct BidRow: View {
    let bid: BidFull
    let customerName: String?

    var body: some View {
        VStack(alignment: .leading, spacing: 6) {
            HStack(alignment: .firstTextBaseline) {
                Text(bid.title)
                    .font(.headline)
                    .lineLimit(1)
                Spacer()
                StatusPill(status: bid.status)
            }
            HStack {
                Text(customerName ?? "—")
                    .font(.subheadline)
                    .foregroundColor(.secondary)
                Spacer()
                Text(formatCurrency(cents: bid.totalCents))
                    .font(.subheadline.monospacedDigit())
                    .fontWeight(.semibold)
            }
            Text(bid.createdAt, style: .relative)
                .font(.caption)
                .foregroundColor(.secondary)
        }
        .padding(.vertical, 4)
    }
}

// MARK: - Status pill

struct StatusPill: View {
    let status: String

    var body: some View {
        Text(status.capitalized)
            .font(.caption2.weight(.semibold))
            .padding(.horizontal, 8)
            .padding(.vertical, 3)
            .background(color.opacity(0.15))
            .foregroundColor(color)
            .cornerRadius(10)
    }

    private var color: Color {
        switch status {
        case "draft":   return .gray
        case "sent":    return .blue
        case "viewed":  return .orange
        case "won":     return .green
        case "lost":    return .red
        default:        return .secondary
        }
    }
}

// MARK: - Currency formatter

/// Format integer cents as USD currency. Used by the bid list + detail.
func formatCurrency(cents: Int) -> String {
    let formatter = NumberFormatter()
    formatter.numberStyle = .currency
    formatter.currencyCode = "USD"
    formatter.maximumFractionDigits = 2
    let dollars = Double(cents) / 100.0
    return formatter.string(from: NSNumber(value: dollars)) ?? "$\(dollars)"
}

#Preview {
    BidListView()
        .environmentObject(AuthManager())
}
