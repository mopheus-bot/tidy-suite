//
//  PipelineTabView.swift
//  Tidy Go
//
//  Tab 1 of the office view (Tidy Go v8.1, 2026-08-27).
//
//  The prospect/customer pipeline. The cold-call wedge. Three
//  parts, top-to-bottom:
//
//    1. **Bid funnel** — a 5-segment horizontal bar showing the
//       count of bids in each status (Drafts / Sent / Viewed /
//       Won / Lost). Mirrors the funnel on the web's
//       /app/prospects (the Prospects Overview). The funnel is
//       THE at-a-glance read of "where are my bids stuck?" —
//       it's the operator's morning check. **v8.1 fix:** the
//       bar now uses GeometryReader to compute each segment's
//       width as a fraction of the parent. v8 used
//       `HStack(spacing: 1) { .frame(maxWidth: .infinity) }`,
//       which made HStack distribute the children EQUALLY
//       regardless of their counts — Drafts (16/39 = 41%) was
//       rendering at ~80% width.
//    2. **Segmented control** — Prospects | Customers. Switches
//       the list below.
//    3. **List** — search + rows. Each prospect row shows a
//       per-prospect bid-pill strip ("2 sent · 1 won") so the
//       operator can see bid activity per lead without
//       drilling in. Customers don't get bid pills (every
//       customer has bids; the per-row pill strip would be
//       noise — the customer's bid history lives on the
//       detail page).
//
//  A "+ New Prospect" button in the trailing toolbar opens
//  the new-prospect sheet. **v8.1:** this replaces the v8
//  floating action button (FAB) — the toolbar + follows the
//  Bid Generator's pattern (see `BidGeneratorTabView`) and
//  is louder than the FAB was anyway. The FAB is removed.
//
//  **v8.1:** sort UI is GONE. v8 had a sort `Menu` in the
//  toolbar (Most recent / A → Z); the user removed it in the
//  v8.1 polish because search is sufficient for the cold-call
//  wedge and the default (most recent) is what the operator
//  always wants. Both the prospects and customers lists are
//  now hard-coded to sort by `createdAt desc`. If alphabetical
//  sort is needed in the future, add it back as a toolbar
//  `Menu` (not a separate button — the toolbar is the home
//  for list-level affordances).
//
//  Layout note (the bug we fixed in v8): the v7 version used a
//  `safeAreaInset(edge: .top)` for the segmented control, which
//  occluded the per-list NavigationStack's navigation bar. The
//  + and gearshape toolbar items were invisible. v8 puts the
//  NavigationStack at the top level (PipelineTabView) and the
//  segmented control + funnel are content INSIDE that stack.
//  Per-list NavigationStacks are removed; the per-list
//  navigation destinations (Prospect / Customer) are registered
//  on the parent stack. Navigation history is now per-tab
//  instead of per-segment (a deliberate trade — see the
//  rationale in `body`).
//
//  Profile is NO LONGER accessible from this tab (it was a
//  "Settings" sheet on the Pipeline tab in v7). In v8, Profile
//  is a top-level tab (Tab 4). See ContentView.swift.
//
//  Per-app-version: 8.1 (Tidy Go Pipeline tab polish — funnel
//  GeometryReader, + in toolbar, no sort, no FAB, 2026-08-27).
//

import SwiftUI

struct PipelineTabView: View {
    @EnvironmentObject var auth: AuthManager

    /// Which list is selected. Persisted across the user's session
    /// via @State — switching tabs and coming back keeps the
    /// selection (matches user expectation from the web app's
    /// pipeline view).
    @State private var selectedList: PipelineList = .prospects
    /// All org prospects (the cold-call leads). The Pipeline tab
    /// is the canonical place to see them on iOS — the web's
    /// /app/prospects shows the funnel, but the iOS list view is
    /// the day-to-day tool.
    @State private var prospects: [Prospect] = []
    /// All org customers. The same backend as the web reads from.
    @State private var customers: [Customer] = []
    /// All org bids (limited — see load()). The funnel +
    /// per-prospect bid pills are derived from this single fetch.
    @State private var allBids: [BidFull] = []
    @State private var isLoading = false
    @State private var loadError: String?
    @State private var showAddProspect = false
    /// Live search query. Filter kicks in on the first character.
    @State private var searchText: String = ""
    /// **No sort UI in v8.1 (2026-08-27).** The list is always
    /// sorted by most recent (createdAt desc). Search is the
    /// only re-ordering affordance — adding a sort menu on
    /// top of search is a non-feature for the cold-call wedge
    /// (operators add a prospect, want to see it at the top,
    /// done). If alphabetical sort is needed in the future,
    /// add it back as a toolbar `Menu` (like the v8 design
    /// that the user removed in the v8.1 polish).

    enum PipelineList: String, CaseIterable, Identifiable {
        case prospects = "Prospects"
        case customers = "Customers"
        var id: String { rawValue }
    }

    /// Funnel counts. **Always prospect-focused (v8.1 polish,
    /// 2026-08-27).** The Pipeline tab IS the prospect pipeline;
    /// customers are the downstream converted state, not a
    /// parallel entity in the pipeline. So the funnel counts
    /// only bids with `prospectId != null` — these are the bids
    /// in the prospect pipeline, regardless of which segment
    /// (Prospects | Customers) the operator is currently viewing.
    /// The "39 bids vs 5 prospects" confusion from earlier came
    /// from mixing customer bids into the funnel; the funnel
    /// is now pure-prospect.
    ///
    /// The 5 buckets match the web's `/app/prospects` funnel
    /// (Drafts / Sent / Viewed / Won / Lost — same colors, same
    /// labels). Missing statuses default to 0 so the bar always
    /// renders (even when empty).
    private var funnelCounts: [BidStatus: Int] {
        var counts: [BidStatus: Int] = [
            .draft: 0, .sent: 0, .viewed: 0, .won: 0, .lost: 0,
        ]
        for bid in allBids where bid.prospectId != nil {
            if let status = BidStatus(rawValue: bid.status) {
                counts[status, default: 0] += 1
            }
        }
        return counts
    }

    /// Per-prospect bid counts. Key = prospect.id, value = status → count.
    /// Used to render the per-prospect bid-pill strip on each row in
    /// the Prospects list.
    private var bidCountsByProspect: [String: [BidStatus: Int]] {
        var map: [String: [BidStatus: Int]] = [:]
        for bid in allBids {
            guard let pid = bid.prospectId,
                  let status = BidStatus(rawValue: bid.status) else { continue }
            var counts = map[pid] ?? [:]
            counts[status, default: 0] += 1
            map[pid] = counts
        }
        return map
    }

    /// Per-customer bid counts. Key = customer.id, value = status → count.
    /// Used to render the per-customer bid-pill strip on each row in
    /// the Customers list. Mirrors `bidCountsByProspect` — same data
    /// shape, different key. v8.1 added this after the user observed
    /// that customers also need status pills (the "Customers need
    /// some status pills too" feedback). The pills show the customer's
    /// bid activity at a glance: e.g. "1 sent · 3 won".
    private var bidCountsByCustomer: [String: [BidStatus: Int]] {
        var map: [String: [BidStatus: Int]] = [:]
        for bid in allBids {
            guard let cid = bid.customerId,
                  let status = BidStatus(rawValue: bid.status) else { continue }
            var counts = map[cid] ?? [:]
            counts[status, default: 0] += 1
            map[cid] = counts
        }
        return map
    }

    var body: some View {
        NavigationStack {
            VStack(spacing: 0) {
                // 1. Funnel — bid-status counts (the "where are my
                // prospects stuck?" glance). **Always prospect-
                // focused** — the Pipeline tab is the prospect
                // pipeline; customers are the downstream converted
                // state. Tappable: tap a segment to jump to the
                // Communications tab filtered to that status.
                // (Future polish — v8.1 ships the funnel as a
                // read-only chart.)
                BidFunnelView(counts: funnelCounts)
                    .padding(.horizontal, 16)
                    .padding(.top, 8)
                    .padding(.bottom, 12)

                // 2. Segmented control — Prospects / Customers.
                // Replaces the v7 safeAreaInset (which occluded
                // the navigation bar). v8 puts it INSIDE the
                // navigation stack, so the bar is always visible.
                Picker("Pipeline list", selection: $selectedList) {
                    ForEach(PipelineList.allCases) { list in
                        Text(list.rawValue).tag(list)
                    }
                }
                .pickerStyle(.segmented)
                .padding(.horizontal, 16)
                .padding(.bottom, 8)
                .background(Color(uiColor: .systemBackground))

                Divider()

                // 3. List — search + rows (always sorted by
                // most recent; no sort UI — see the `searchText`
                // state doc). The list is a child of the parent
                // NavigationStack, so NavigationLink(value:)
                // inside it resolves to the .navigationDestination
                // (for:) below.
                Group {
                    switch selectedList {
                    case .prospects:
                        ProspectsListSection(
                            prospects: prospects,
                            bidCountsByProspect: bidCountsByProspect,
                            isLoading: isLoading,
                            loadError: loadError,
                            searchText: $searchText,
                            onRefresh: { Task { await load() } }
                        )
                    case .customers:
                        CustomersListSection(
                            customers: customers,
                            bidCountsByCustomer: bidCountsByCustomer,
                            isLoading: isLoading,
                            loadError: loadError,
                            searchText: $searchText,
                            onRefresh: { Task { await load() } }
                        )
                    }
                }
            }
            .navigationTitle("Pipeline")
            .toolbarBackground(Color(red: 0.40, green: 0.20, blue: 0.60), for: .navigationBar)
            .toolbarBackground(.visible, for: .navigationBar)
            .toolbarColorScheme(.dark, for: .navigationBar)
            // Navigation destinations for the per-list
            // NavigationLink(value:). Registered on the parent
            // stack so both Prospect and Customer resolve
            // correctly regardless of which segmented list is
            // showing.
            .navigationDestination(for: Prospect.self) { prospect in
                ProspectDetailView(prospect: prospect) {
                    Task { await load() }
                }
            }
            .navigationDestination(for: Customer.self) { customer in
                CustomerDetailView(customer: customer) {
                    Task { await load() }
                }
            }
            // "+ New Prospect" button in the trailing toolbar.
            // Only on the Prospects segment — Customers are
            // added on the web via the prospect→customer
            // conversion, not manually on iOS. Mirrors the
            // Bid Generator's "+ New Bid" toolbar pattern
            // (see `BidGeneratorTabView`).
            //
            // **v8.1 (2026-08-27): replaced the v8 sort menu
            // (a `Menu` with an up/down arrow) with this +
            // button.** The sort menu is gone — search is the
            // only re-ordering affordance. The FAB that v8
            // introduced is also gone (it was redundant once
            // the toolbar has a +; the + follows the Bid
            // Generator pattern).
            .toolbar {
                ToolbarItem(placement: .navigationBarTrailing) {
                    if selectedList == .prospects {
                        Button {
                            showAddProspect = true
                        } label: {
                            Label("New Prospect", systemImage: "plus")
                        }
                        .accessibilityLabel("New prospect")
                    }
                }
            }
            .task {
                if prospects.isEmpty && customers.isEmpty && allBids.isEmpty {
                    await load()
                }
            }
            .refreshable {
                await load()
            }
        }
        .sheet(isPresented: $showAddProspect) {
            ProspectEditView(editing: nil) { _ in
                Task { await load() }
            }
        }
    }

    private func load() async {
        isLoading = true
        defer { isLoading = false }
        loadError = nil
        do {
            // One round-trip per list. The funnel + per-prospect
            // pills are derived from the bids fetch.
            async let prospectsTask = TidyAPIClient.shared.prospects()
            async let customersTask = TidyAPIClient.shared.customers()
            // limit=200 — matches the web pipeline's
            // LIMIT 200 query (app/src/routes/app-bids-pipeline.ts:161).
            // Sufficient for a small org's pipeline; if it grows,
            // add a /api/bids/counts endpoint for the funnel and
            // keep the per-prospect pills as a small client-side
            // groupby.
            async let bidsTask = TidyAPIClient.shared.bids(status: nil, limit: 200)
            let (prospectsResult, customersResult, bidsResult) = try await (
                prospectsTask, customersTask, bidsTask
            )
            prospects = prospectsResult
            customers = customersResult
            allBids = bidsResult
        } catch {
            loadError = (error as? APIError)?.message ?? error.localizedDescription
        }
    }
}

// MARK: - Bid status enum + sort options + funnel/pill colors

/// The 5 bid statuses that surface on the Pipeline tab's funnel +
/// per-prospect pills. Matches the backend's `bids.status` CHECK
/// constraint and the web's `/app/prospects` funnel segments.
enum BidStatus: String, CaseIterable {
    case draft
    case sent
    case viewed
    case won
    case lost

    /// Human-readable label. Matches the web funnel legend.
    var label: String {
        switch self {
        case .draft: return "Drafts"
        case .sent: return "Sent"
        case .viewed: return "Viewed"
        case .won: return "Won"
        case .lost: return "Lost"
        }
    }

    /// Color for the funnel segment + the per-prospect pill.
    /// Locked to the web's `/app/prospects` palette (per
    /// funnelStatusColor in app-prospects-overview.ts + the
    /// per-status colors in app-bids-pipeline.ts).
    var color: Color {
        switch self {
        case .draft:  return Color(red: 0.37, green: 0.33, blue: 0.41) // #5E5469 muted ink
        case .sent:   return Color(red: 0.23, green: 0.42, blue: 0.65) // #3B6BA5 info blue
        case .viewed: return Color(red: 0.91, green: 0.72, blue: 0.28) // #E8B847 amber
        case .won:    return Color(red: 0.42, green: 0.62, blue: 0.43) // #6B9E6E success green
        case .lost:   return Color(red: 0.78, green: 0.35, blue: 0.24) // #C75A3C danger red
        }
    }

    /// The order segments appear in the funnel (left → right).
    static let funnelOrder: [BidStatus] = [.draft, .sent, .viewed, .won, .lost]
}

// MARK: - Funnel view

/// The 5-segment bid-status funnel at the top of the Pipeline tab.
/// Renders a horizontal stacked bar (proportional widths via
/// GeometryReader — see the "Why GeometryReader" comment in
/// the bar implementation) + a legend below with count per
/// status. Matches the web's `/app/prospects` funnel.
///
/// **v8.1 always-prospect-focused (2026-08-27):** the funnel
/// is the prospect pipeline. It always counts bids with
/// `prospectId != nil`, regardless of which segment the
/// operator is viewing. Customers are the downstream converted
/// state, not a parallel entity in the pipeline — so the
/// funnel header reads "16 prospect bids" (with the entity
/// label baked in). An earlier revision had the funnel
/// switch between prospect + customer counts based on the
/// segmented control; the user correctly pushed back: the
/// Pipeline IS the prospect pipeline. Customers get their own
/// per-row bid pills on the Customers list (see
/// `CustomerRow.bidCounts`), but the funnel is always about
/// prospects.
///
/// The legend below the bar is **evenly distributed across the
/// screen width** — 5 equal-width cells, each with a leading-
/// aligned color swatch + label + count. v8 used
/// `HStack(spacing: 12)` which left the legend left-bound; the
/// user wanted the 5 cells distributed across the full width
/// so the visual eye can scan left-to-right matching the
/// order of the bar's segments above.
struct BidFunnelView: View {
    let counts: [BidStatus: Int]

    private var total: Int {
        counts.values.reduce(0, +)
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 8) {
            HStack {
                Text("Pipeline funnel")
                    .font(.subheadline.weight(.semibold))
                Spacer()
                // Always "prospect" — the funnel is the prospect
                // pipeline. Per the user's correction 2026-08-27.
                Text("\(total) prospect bid\(total == 1 ? "" : "s")")
                    .font(.caption)
                    .foregroundStyle(.secondary)
            }
            if total == 0 {
                // Empty state — show the bar in muted gray so the
                // affordance is visible (operator can see the
                // funnel exists, just no data yet).
                HStack(spacing: 0) {
                    ForEach(BidStatus.funnelOrder, id: \.self) { status in
                        Rectangle()
                            .fill(Color(white: 0.92))
                            .frame(height: 12)
                    }
                }
                .clipShape(Capsule())
                Text("No prospect bids yet. Create one in the Bid Generator tab.")
                    .font(.caption)
                    .foregroundStyle(.secondary)
            } else {
                // Stacked bar — each segment is proportional to
                // its count. **Why GeometryReader:** the v8
                // implementation tried to do this with
                // `HStack(spacing: 1) { Rectangle().frame
                // (maxWidth: .infinity).layoutPriority(pct) }`,
                // but HStack distributes `maxWidth: .infinity`
                // children EQUALLY (regardless of layoutPriority,
                // which only arbitrates conflicts when space is
                // scarce — not when everyone wants everything).
                // The bar then showed Drafts at ~80% when the
                // data was 41% — proportional to the number of
                // children (5), not the count. GeometryReader
                // gives us the parent's actual width so we can
                // compute each segment's width as a fraction.
                GeometryReader { proxy in
                    HStack(spacing: 1) {
                        ForEach(BidStatus.funnelOrder, id: \.self) { status in
                            let count = counts[status] ?? 0
                            if count > 0 {
                                // Width = (count/total) × parent
                                // width, minus 1px for the
                                // trailing HStack spacing on
                                // every segment except the last.
                                // `max(4, …)` ensures the
                                // "Lost: 1" segment is still
                                // visible when total is large.
                                let raw = proxy.size.width * (Double(count) / Double(total)) - 1
                                Rectangle()
                                    .fill(status.color)
                                    .frame(width: max(4, raw))
                            }
                        }
                    }
                }
                .frame(height: 12)
                .clipShape(Capsule())
                // Legend — color swatch + label + count per status.
                // **v8.1 evenly distributed:** each item takes
                // 1/5 of the available width via
                // `frame(maxWidth: .infinity, alignment: .leading)`,
                // with HStack spacing 0. v8 used
                // `HStack(spacing: 12)` which left the legend
                // left-bound (the first item sat at the left
                // edge, the rest followed with 12pt gaps, and
                // the remaining width was empty). The user's
                // request: "evenly spaced horizontally across
                // the screen, not left-bound" — the new layout
                // puts each item in an equal-width cell so the
                // labels are distributed across the full width,
                // matching the visual order of the bar segments
                // above.
                HStack(spacing: 0) {
                    ForEach(BidStatus.funnelOrder, id: \.self) { status in
                        let count = counts[status] ?? 0
                        HStack(spacing: 4) {
                            Circle()
                                .fill(status.color)
                                .frame(width: 8, height: 8)
                            Text(status.label)
                                .font(.caption)
                                .foregroundStyle(.secondary)
                            Text("\(count)")
                                .font(.caption.weight(.semibold))
                        }
                        .frame(maxWidth: .infinity, alignment: .leading)
                    }
                }
            }
        }
    }
}

// MARK: - List sections (Prospects / Customers)

/// The Prospects list. Search + sort + per-prospect bid pills.
/// A child of the parent PipelineTabView's NavigationStack —
/// does NOT own its own NavigationStack (that was the v7
/// layout bug). NavigationLink(value:) inside the list
/// resolves to the .navigationDestination(for: Prospect.self)
/// registered on the parent stack.
struct ProspectsListSection: View {
    let prospects: [Prospect]
    let bidCountsByProspect: [String: [BidStatus: Int]]
    let isLoading: Bool
    let loadError: String?
    @Binding var searchText: String
    let onRefresh: () async -> Void

    var body: some View {
        Group {
            if isLoading && prospects.isEmpty {
                ProgressView("Loading prospects…")
                    .frame(maxWidth: .infinity, maxHeight: .infinity)
            } else if let error = loadError, prospects.isEmpty {
                ErrorStateView(message: error) {
                    Task { await onRefresh() }
                }
            } else if prospects.isEmpty {
                EmptyStateView(
                    title: "No prospects yet",
                    message: "Tap + New Prospect in the top-right to add your first prospect and start the cold-call pipeline. They become customers when a bid is accepted.",
                    systemImage: "person.crop.circle.badge.plus"
                )
            } else if displayedProspects.isEmpty {
                EmptyStateView(
                    title: "No matches",
                    message: "No prospects match \"\(searchText)\". Try a different name, address, or contact.",
                    systemImage: "magnifyingglass"
                )
            } else {
                List(displayedProspects) { prospect in
                    NavigationLink(value: prospect) {
                        ProspectRow(
                            prospect: prospect,
                            bidCounts: bidCountsByProspect[prospect.id] ?? [:]
                        )
                    }
                }
                .listStyle(.plain)
            }
        }
        .searchable(
            text: $searchText,
            placement: .navigationBarDrawer(displayMode: .always),
            prompt: "Search prospects"
        )
    }

    /// Filter applied to the source list. **Always sorted by
    /// most recent (createdAt desc) — no sort UI in v8.1
    /// (2026-08-27).** The filter is case-insensitive across
    /// name + address + contact fields. The sort is hard-
    /// coded to most-recent (newest first) per the cold-call
    /// wedge requirement: add a prospect, see it at the top.
    private var displayedProspects: [Prospect] {
        let q = searchText.trimmingCharacters(in: .whitespaces)
        let filtered: [Prospect]
        if q.isEmpty {
            filtered = prospects
        } else {
            filtered = prospects.filter { p in
                p.name.localizedCaseInsensitiveContains(q)
                    || (p.address?.localizedCaseInsensitiveContains(q) ?? false)
                    || (p.contactName?.localizedCaseInsensitiveContains(q) ?? false)
                    || (p.contactEmail?.localizedCaseInsensitiveContains(q) ?? false)
                    || (p.contactPhone?.localizedCaseInsensitiveContains(q) ?? false)
            }
        }
        return filtered.sorted { ($0.createdAt ?? .distantPast) > ($1.createdAt ?? .distantPast) }
    }
}

/// The Customers list. Same pattern as `ProspectsListSection`,
/// with per-customer bid pills (added v8.1 after the user
/// observed "Customers need some status pills too"). The pills
/// are the per-customer equivalent of the per-prospect pills —
/// they show the customer's bid activity at a glance ("1 sent
/// · 3 won"). Reuses the `BidCountPill` component.
struct CustomersListSection: View {
    let customers: [Customer]
    let bidCountsByCustomer: [String: [BidStatus: Int]]
    let isLoading: Bool
    let loadError: String?
    @Binding var searchText: String
    let onRefresh: () async -> Void

    var body: some View {
        Group {
            if isLoading && customers.isEmpty {
                ProgressView("Loading customers…")
                    .frame(maxWidth: .infinity, maxHeight: .infinity)
            } else if let error = loadError, customers.isEmpty {
                ErrorStateView(message: error) {
                    Task { await onRefresh() }
                }
            } else if customers.isEmpty {
                EmptyStateView(
                    title: "No customers yet",
                    message: "Customers are created on the web when a prospect's bid is accepted. Your iOS app is the lead-capture wedge; the web is the back-office.",
                    systemImage: "person.crop.circle"
                )
            } else if displayedCustomers.isEmpty {
                EmptyStateView(
                    title: "No matches",
                    message: "No customers match \"\(searchText)\". Try a different name, address, or contact.",
                    systemImage: "magnifyingglass"
                )
            } else {
                List(displayedCustomers) { customer in
                    NavigationLink(value: customer) {
                        CustomerRow(
                            customer: customer,
                            bidCounts: bidCountsByCustomer[customer.id] ?? [:]
                        )
                    }
                }
                .listStyle(.plain)
            }
        }
        .searchable(
            text: $searchText,
            placement: .navigationBarDrawer(displayMode: .always),
            prompt: "Search customers"
        )
    }

    /// Filter applied to the source list. **Always sorted by
    /// most recent (createdAt desc) — no sort UI in v8.1
    /// (2026-08-27).** Same rationale as `displayedProspects`:
    /// the sort menu was removed because search is the only
    /// re-ordering affordance the operator actually needs.
    private var displayedCustomers: [Customer] {
        let q = searchText.trimmingCharacters(in: .whitespaces)
        let filtered: [Customer]
        if q.isEmpty {
            filtered = customers
        } else {
            filtered = customers.filter { c in
                c.name.localizedCaseInsensitiveContains(q)
                    || (c.address?.localizedCaseInsensitiveContains(q) ?? false)
                    || (c.contactName?.localizedCaseInsensitiveContains(q) ?? false)
                    || (c.contactEmail?.localizedCaseInsensitiveContains(q) ?? false)
                    || (c.contactPhone?.localizedCaseInsensitiveContains(q) ?? false)
            }
        }
        return filtered.sorted { ($0.createdAt ?? .distantPast) > ($1.createdAt ?? .distantPast) }
    }
}

// MARK: - Per-prospect row + bid pills

/// A single prospect row in the Pipeline list. Shows:
/// - Prospect name
/// - Prospect status pill (Lead / Qualified / Proposal sent / Won / Lost)
/// - Address
/// - Contact
/// - Per-prospect bid-pill strip: "2 sent · 1 won" (only shown
///   when the prospect has at least one bid; empty prospects
///   show nothing).
struct ProspectRow: View {
    let prospect: Prospect
    let bidCounts: [BidStatus: Int]

    var body: some View {
        VStack(alignment: .leading, spacing: 6) {
            HStack(alignment: .firstTextBaseline) {
                Text(prospect.name)
                    .font(.headline)
                Spacer()
                // Prospect status pill — the same shape + colors
                // as before. Per the iOS docs/CONTRIBUTING.md rule + the
                // TidySuite palette.
                ProspectStatusPill(status: prospect.displayStatus)
            }
            if let address = prospect.address, !address.isEmpty {
                Text(address)
                    .font(.subheadline)
                    .foregroundColor(.secondary)
                    .lineLimit(2)
            }
            if let contact = prospect.contactEmail ?? prospect.contactPhone,
               !contact.isEmpty {
                Text(contact)
                    .font(.caption)
                    .foregroundColor(.secondary)
            }
            // Per-prospect bid pills — only render if the
            // prospect has any bids. The order matches the
            // funnel order so the operator's eye tracks left-to-
            // right consistently.
            if !bidCounts.isEmpty {
                HStack(spacing: 6) {
                    ForEach(BidStatus.funnelOrder, id: \.self) { status in
                        if let count = bidCounts[status], count > 0 {
                            BidCountPill(status: status, count: count)
                        }
                    }
                }
                .padding(.top, 2)
            }
        }
        .padding(.vertical, 4)
    }
}

/// Color-coded status pill for the Pipeline tab's prospect rows.
/// Matches the TidySuite palette (per docs/CONTRIBUTING.md rule + the web's
/// Pipeline view). Status → (label, color) mapping:
///
///   - `lead`           → "Lead",          gray
///   - `qualified`      → "Qualified",     blue
///   - `proposal_sent`  → "Proposal sent", TidySuite purple
///   - `won`            → "Won",           green
///   - `lost`           → "Lost",          red
///   - anything else    → the raw value,   gray (graceful fallback)
///
/// Named `ProspectStatusPill` (not `StatusPill`) to avoid colliding
/// with the existing `StatusPill` in `BidListView.swift` (which
/// renders a different status enum — bid status, not prospect
/// status). If a third caller needs a similar component, move
/// both into a shared `Sources/Components/StatusPill.swift`.
struct ProspectStatusPill: View {
    let status: String

    private var display: (label: String, color: Color) {
        switch status.lowercased() {
        case "lead":
            return ("Lead", .secondary)
        case "qualified":
            return ("Qualified", Color(red: 0.17, green: 0.33, blue: 0.49))  // blue
        case "proposal_sent":
            return ("Proposal sent", Color(red: 0.40, green: 0.20, blue: 0.60))  // TidySuite purple
        case "won":
            return ("Won", .green)
        case "lost":
            return ("Lost", .red)
        default:
            return (status.capitalized, .secondary)
        }
    }

    var body: some View {
        Text(display.label)
            .font(.caption2.weight(.semibold))
            .padding(.horizontal, 8)
            .padding(.vertical, 3)
            .background(display.color.opacity(0.15))
            .foregroundColor(display.color)
            .clipShape(Capsule())
    }
}

/// The per-prospect bid-count pill (e.g. "2 sent", "1 won").
/// Renders a small color-coded pill with the bid count + the
/// status label. Uses the same colors as the funnel's status
/// legend so the operator's eye maps easily.
struct BidCountPill: View {
    let status: BidStatus
    let count: Int

    var body: some View {
        HStack(spacing: 3) {
            Circle()
                .fill(status.color)
                .frame(width: 6, height: 6)
            Text("\(count) \(status.label.lowercased())")
                .font(.caption2.weight(.medium))
                .foregroundColor(status.color)
        }
        .padding(.horizontal, 6)
        .padding(.vertical, 2)
        .background(status.color.opacity(0.10))
        .clipShape(Capsule())
    }
}

/// A single customer row in the Pipeline list. Shows:
/// - Customer name
/// - Tax-exempt pill (if the customer is tax-exempt)
/// - Address
/// - Contact
/// - Per-customer bid-pill strip (added v8.1, 2026-08-27 after
///   the user observed "Customers need some status pills too")
///   — e.g. "1 sent · 3 won". Reuses the same `BidCountPill`
///   component as the per-prospect pills.
struct CustomerRow: View {
    let customer: Customer
    let bidCounts: [BidStatus: Int]

    var body: some View {
        VStack(alignment: .leading, spacing: 6) {
            HStack(alignment: .firstTextBaseline) {
                Text(customer.name)
                    .font(.headline)
                Spacer()
                // Customer type pill — mirrors the web's
                // /app/customers list badge. `taxExempt` is a
                // non-optional Bool (see Customer model), so a
                // plain `if` (not `if let`) is the right form.
                if customer.taxExempt {
                    Text("Tax exempt")
                        .font(.caption2.weight(.semibold))
                        .padding(.horizontal, 8)
                        .padding(.vertical, 3)
                        .background(Color.orange.opacity(0.15))
                        .foregroundColor(.orange)
                        .clipShape(Capsule())
                }
            }
            if let address = customer.address, !address.isEmpty {
                Text(address)
                    .font(.subheadline)
                    .foregroundColor(.secondary)
                    .lineLimit(2)
            }
            if let contact = customer.contactEmail ?? customer.contactPhone,
               !contact.isEmpty {
                Text(contact)
                    .font(.caption)
                    .foregroundColor(.secondary)
            }
            // Per-customer bid pills — only render if the
            // customer has any bids. The order matches the
            // funnel order so the operator's eye tracks
            // left-to-right consistently. Reuses `BidCountPill`
            // (the same component as the per-prospect pills).
            if !bidCounts.isEmpty {
                HStack(spacing: 6) {
                    ForEach(BidStatus.funnelOrder, id: \.self) { status in
                        if let count = bidCounts[status], count > 0 {
                            BidCountPill(status: status, count: count)
                        }
                    }
                }
                .padding(.top, 2)
            }
        }
        .padding(.vertical, 4)
    }
}

#Preview {
    PipelineTabView()
        .environmentObject(AuthManager())
}
