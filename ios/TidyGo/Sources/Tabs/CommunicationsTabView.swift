//
//  CommunicationsTabView.swift
//  Tidy Go
//
//  Tab 3 of the office view (Tidy Go end-to-end bid generation, 2026-08-27).
//
//  The bid tracking surface. For the MVP, this is the list of
//  all bids (drafts, ready to send, sent, accepted, lost) — the
//  "did the bid go out?" view. Eventually: actual email / SMS
//  communications with prospects (sent emails, replies, scheduled
//  follow-ups).
//
//  Layout: a list of bids filtered by the operator's selected
//  status. The default is "All" (shows everything except drafts
//  — drafts live in the Bid Generator tab, not here, since the
//  Bid Generator is where you *make* bids). The operator can
//  tap a status chip to narrow the list. Tapping a row opens
//  the existing `BidDetailView` for the bid; from there the
//  operator can mark the bid as "Sent" / "Accepted" / "Lost"
//  (the web's bid status transitions; the iOS detail view
//  reuses the existing PATCH /api/bids/:id path).
//
//  Per-app-version: 7 (Tidy Go end-to-end bid generation, 2026-08-27).
//

import SwiftUI

struct CommunicationsTabView: View {
    @EnvironmentObject var auth: AuthManager
    @State private var bids: [BidFull] = []
    @State private var customers: [Customer] = []
    @State private var prospects: [Prospect] = []
    @State private var customerLookup: [String: String] = [:]
    @State private var prospectLookup: [String: String] = [:]
    @State private var selectedStatus: CommStatus = .readyToSend
    @State private var isLoading = false
    @State private var loadError: String?
    @State private var searchText: String = ""

    /// The status filter for the Communications tab. Distinct from
    /// the Bids tab's chip set: Communications owns the "did the
    /// bid go out?" surface, so it filters by send state rather
    /// than by raw bid status. Drafts are intentionally NOT
    /// included here — drafts live in the Bid Generator tab.
    enum CommStatus: String, CaseIterable, Identifiable {
        case readyToSend = "ready"      // status == "draft" but BidGen handles those
        case sent = "sent"
        case accepted = "won"
        case lost = "lost"
        case all = "all"

        var id: String { rawValue }

        var displayName: String {
            switch self {
            case .readyToSend: return "Ready to send"
            case .sent: return "Sent"
            case .accepted: return "Accepted"
            case .lost: return "Lost"
            case .all: return "All"
            }
        }

        var bidAPIFilter: String? {
            switch self {
            case .readyToSend: return "draft"
            case .sent: return "sent"
            case .accepted: return "won"
            case .lost: return "lost"
            case .all: return nil
            }
        }
    }

    var body: some View {
        NavigationStack {
            VStack(spacing: 0) {
                statusChips
                content
            }
            .navigationTitle("Communications")
            .toolbarBackground(Color(red: 0.40, green: 0.20, blue: 0.60), for: .navigationBar)
            .toolbarBackground(.visible, for: .navigationBar)
            .toolbarColorScheme(.dark, for: .navigationBar)
            .searchable(
                text: $searchText,
                placement: .navigationBarDrawer(displayMode: .always),
                prompt: "Search bids"
            )
            .navigationDestination(for: BidFull.self) { bid in
                BidDetailView(bid: bid) { Task { await load() } }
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

    /// The horizontal scroll of status filter chips at the top of
    /// the Communications list. Tapping a chip narrows the list to
    /// that status. "Ready to send" is the default (the operator's
    /// next action — these are the bids that need to be sent out).
    private var statusChips: some View {
        ScrollView(.horizontal, showsIndicators: false) {
            HStack(spacing: 8) {
                ForEach(CommStatus.allCases) { status in
                    Button {
                        selectedStatus = status
                        Task { await load() }
                    } label: {
                        Text(status.displayName)
                            .font(.subheadline.weight(.semibold))
                            .padding(.horizontal, 14)
                            .padding(.vertical, 8)
                            .background(
                                selectedStatus == status
                                    ? Color(red: 0.40, green: 0.20, blue: 0.60)
                                    : Color(uiColor: .secondarySystemBackground)
                            )
                            .foregroundStyle(
                                selectedStatus == status
                                    ? Color.white
                                    : Color.primary
                            )
                            .clipShape(Capsule())
                    }
                    .buttonStyle(.plain)
                }
            }
            .padding(.horizontal, 16)
            .padding(.vertical, 8)
        }
        .background(Color(uiColor: .systemBackground))
        .overlay(alignment: .bottom) {
            Divider()
        }
    }

    /// Filter the loaded bids by the operator's selected status.
    /// The "All" chip shows everything; the other chips narrow to a
    /// specific send state. The search query narrows further on
    /// title + customer/prospect name.
    private var displayedBids: [BidFull] {
        var filtered = bids
        if let apiStatus = selectedStatus.bidAPIFilter, selectedStatus != .all {
            // We're already filtering at the API level for non-"all"
            // chips (see `load()`), so this branch is mostly for
            // robustness.
            filtered = filtered.filter { $0.status == apiStatus }
        }
        let q = searchText.trimmingCharacters(in: .whitespaces)
        if !q.isEmpty {
            filtered = filtered.filter { b in
                b.title.localizedCaseInsensitiveContains(q)
                    || (customerLookup[b.customerId ?? ""]?.localizedCaseInsensitiveContains(q) ?? false)
                    || (prospectLookup[b.prospectId ?? ""]?.localizedCaseInsensitiveContains(q) ?? false)
            }
        }
        return filtered.sorted { $0.updatedAt > $1.updatedAt }
    }

    @ViewBuilder
    private var content: some View {
        if isLoading && bids.isEmpty {
            ProgressView("Loading bids…")
                .frame(maxWidth: .infinity, maxHeight: .infinity)
        } else if let error = loadError, bids.isEmpty {
            ErrorStateView(message: error) {
                Task { await load() }
            }
        } else if displayedBids.isEmpty {
            EmptyStateView(
                title: emptyTitle,
                message: emptyMessage,
                systemImage: emptyIcon
            )
        } else {
            List(displayedBids) { bid in
                NavigationLink(value: bid) {
                    CommunicationsRow(
                        bid: bid,
                        customerName: customerLookup[bid.customerId ?? ""],
                        prospectName: prospectLookup[bid.prospectId ?? ""]
                    )
                }
            }
            .listStyle(.plain)
        }
    }

    // Empty-state copy varies by status so the operator knows
    // what to do next ("create a draft in Bid Generator" vs
    // "no sent bids yet — once you mark one as sent, it'll
    // show up here").
    private var emptyTitle: String {
        switch selectedStatus {
        case .readyToSend: return "Nothing ready to send"
        case .sent: return "No sent bids"
        case .accepted: return "No accepted bids yet"
        case .lost: return "No lost bids"
        case .all: return "No bids yet"
        }
    }
    private var emptyMessage: String {
        switch selectedStatus {
        case .readyToSend:
            return "Drafts created in the Bid Generator tab will appear here. Mark one as sent when you've delivered it to the prospect."
        case .sent:
            return "Bids you've marked as sent will show up here for follow-up tracking."
        case .accepted:
            return "When a prospect accepts a bid, it'll show up here. The web app handles the prospect→customer conversion."
        case .lost:
            return "Bids the prospect turned down will show up here for follow-up."
        case .all:
            return "Create a bid in the Bid Generator tab — it'll show up here once it's saved."
        }
    }
    private var emptyIcon: String {
        switch selectedStatus {
        case .readyToSend: return "paperplane"
        case .sent: return "envelope.open"
        case .accepted: return "checkmark.seal"
        case .lost: return "xmark.circle"
        case .all: return "tray"
        }
    }

    private func load() async {
        isLoading = true
        defer { isLoading = false }
        loadError = nil
        do {
            // The Communications tab excludes drafts (those live
            // in the Bid Generator). For the "all" chip, fetch
            // everything; for the status-specific chips, fetch
            // just that status. The backend's GET /api/bids
            // supports ?status=… filtering.
            let bidsResult: [BidFull]
            if selectedStatus == .all {
                bidsResult = try await TidyAPIClient.shared.bids(status: nil, limit: 100)
            } else if let apiStatus = selectedStatus.bidAPIFilter {
                bidsResult = try await TidyAPIClient.shared.bids(status: apiStatus, limit: 100)
            } else {
                bidsResult = []
            }
            async let customersTask = (try? await TidyAPIClient.shared.customers()) ?? []
            async let prospectsTask = (try? await TidyAPIClient.shared.prospects()) ?? []
            let (customersResult, prospectsResult) = await (customersTask, prospectsTask)
            bids = bidsResult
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

struct CommunicationsRow: View {
    let bid: BidFull
    let customerName: String?
    let prospectName: String?

    var body: some View {
        VStack(alignment: .leading, spacing: 6) {
            HStack(alignment: .firstTextBaseline) {
                Text(bid.title)
                    .font(.headline)
                Spacer()
                Text(formatCurrency(cents: bid.totalCents))
                    .font(.subheadline.monospacedDigit().weight(.medium))
                    .foregroundStyle(.secondary)
            }
            HStack(spacing: 6) {
                if let name = prospectName, !name.isEmpty {
                    Text(name).font(.subheadline).foregroundColor(.secondary)
                    Text("·").foregroundColor(.secondary)
                    Text("Prospect")
                        .font(.caption2.weight(.semibold))
                        .padding(.horizontal, 6).padding(.vertical, 1)
                        .background(Color(red: 0.40, green: 0.20, blue: 0.60).opacity(0.15))
                        .foregroundColor(Color(red: 0.40, green: 0.20, blue: 0.60))
                        .clipShape(Capsule())
                } else if let name = customerName, !name.isEmpty {
                    Text(name).font(.subheadline).foregroundColor(.secondary)
                    Text("·").foregroundColor(.secondary)
                    Text("Customer")
                        .font(.caption2.weight(.semibold))
                        .padding(.horizontal, 6).padding(.vertical, 1)
                        .background(Color.green.opacity(0.15))
                        .foregroundColor(.green)
                        .clipShape(Capsule())
                }
                Spacer()
                BidStatusBadge(status: bid.status)
            }
            Text("Updated \(relativeDate(bid.updatedAt))")
                .font(.caption2)
                .foregroundStyle(.tertiary)
        }
        .padding(.vertical, 4)
    }
}

/// Color-coded bid status badge for the Communications rows. Maps
/// the backend's bid status string to a colored pill: draft=gray,
/// sent=blue, won=green, lost=red.
struct BidStatusBadge: View {
    let status: String

    private var display: (label: String, color: Color) {
        switch status.lowercased() {
        case "draft": return ("Draft", .secondary)
        case "sent": return ("Sent", Color(red: 0.17, green: 0.33, blue: 0.49))
        case "viewed": return ("Viewed", Color(red: 0.40, green: 0.20, blue: 0.60))
        case "won": return ("Won", .green)
        case "lost": return ("Lost", .red)
        default: return (status.capitalized, .secondary)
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

#Preview {
    CommunicationsTabView()
        .environmentObject(AuthManager())
}

// MARK: - Shared helpers

/// Human-friendly relative date (e.g. "2 hours ago", "yesterday",
/// "3 days ago", or a localized date if older than a week). Used
/// by the Bid Generator + Communications rows. Lives here because
/// both tabs need it; if a third tab needs it, move to a shared
/// `Sources/Components/Formatters.swift`.
func relativeDate(_ date: Date) -> String {
    let formatter = RelativeDateTimeFormatter()
    formatter.unitsStyle = .abbreviated
    return formatter.localizedString(for: date, relativeTo: Date())
}
