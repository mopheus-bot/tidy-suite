//
//  BidDetailView.swift
//  Tidy Go
//
//  The bid detail screen. Shows the full bid (status, totals,
//  customer, building, line items, dates) and surfaces the
//  primary actions: edit (drafts only), delete (drafts only),
//  preview PDF (any status — uses /api/bids/pdf/preview with
//  the bid's data; renders in BidPDFPreviewView via WKWebView).
//
//  Per-app-version: 5 (Tidy Go MVP, 2026-08-27).
//

import SwiftUI

struct BidDetailView: View {
    @Environment(\.dismiss) private var dismiss
    let bid: BidFull
    let onChange: () -> Void

    @State private var current: BidFull
    @State private var customers: [Customer] = []
    @State private var showEdit = false
    @State private var showDeleteConfirm = false
    @State private var showPdfPreview = false
    @State private var isDeleting = false

    init(bid: BidFull, onChange: @escaping () -> Void) {
        self.bid = bid
        self.onChange = onChange
        _current = State(initialValue: bid)
    }

    var body: some View {
        Form {
            headerSection
            customerBuildingSection
            totalsSection
            lineItemsSection
            datesSection
            actionsSection
        }
        .navigationTitle(current.title)
        .navigationBarTitleDisplayMode(.inline)
        .task {
            // Load the customers list for the customer-name lookup
            // (the bid list endpoint doesn't include the customer
            // name; the detail endpoint includes customerId but
            // not the joined name).
            if customers.isEmpty {
                customers = (try? await TidyAPIClient.shared.customers()) ?? []
            }
        }
        .sheet(isPresented: $showEdit) {
            BidEditView(
                customers: customers,
                editing: current,
                prefillCustomerId: nil,
                prefillBuildingId: nil,
                prefillAreas: [],
                prefillFromScan: nil,
                prefillFromReview: nil
            ) { updated in
                current = updated
                onChange()
            }
        }
        .sheet(isPresented: $showPdfPreview) {
            BidPDFPreviewView(bid: current)
        }
        .alert("Delete this bid?", isPresented: $showDeleteConfirm) {
            Button("Delete", role: .destructive) {
                Task { await deleteBid() }
            }
            Button("Cancel", role: .cancel) { }
        } message: {
            Text("Drafts can be deleted. Bids in 'sent' or later cannot.")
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

    // MARK: - Sections

    private var headerSection: some View {
        Section {
            HStack {
                Text(current.title)
                    .font(.title3.weight(.semibold))
                Spacer()
                StatusPill(status: current.status)
            }
        }
    }

    private var customerBuildingSection: some View {
        Section("Customer / Building") {
            LabeledContent("Customer") {
                Text(customerName ?? "—")
                    .foregroundColor(.secondary)
            }
            if let buildingId = current.buildingId, !buildingId.isEmpty {
                LabeledContent("Building ID", value: buildingId)
                    .font(.caption.monospaced())
            }
        }
    }

    private var totalsSection: some View {
        Section("Totals") {
            HStack {
                Text("Subtotal")
                Spacer()
                Text(formatCurrency(cents: current.subtotalCents ?? current.totalCents))
                    .font(.subheadline.monospacedDigit())
            }
            if let taxCents = current.taxCents, taxCents > 0 {
                HStack {
                    Text("Tax")
                    Spacer()
                    Text(formatCurrency(cents: taxCents))
                        .font(.subheadline.monospacedDigit())
                        .foregroundColor(.secondary)
                }
            }
            HStack {
                Text("Total")
                    .font(.headline)
                Spacer()
                Text(formatCurrency(cents: current.totalCents))
                    .font(.headline.monospacedDigit())
            }
            if let v = current.visitsPerMonth, v > 1 {
                HStack {
                    Text("Monthly (\(v) ×)")
                        .font(.caption)
                        .foregroundColor(.secondary)
                    Spacer()
                    Text(formatCurrency(cents: current.totalCents * v))
                        .font(.caption.monospacedDigit())
                        .foregroundColor(.secondary)
                }
            }
        }
    }

    @ViewBuilder
    private var lineItemsSection: some View {
        if let lineItems = current.lineItems, !lineItems.isEmpty {
            Section("Line items (\(lineItems.count))") {
                ForEach(lineItems) { item in
                    VStack(alignment: .leading, spacing: 2) {
                        Text(item.description)
                            .font(.subheadline)
                        HStack(spacing: 12) {
                            if let task = item.task {
                                Text(task)
                                    .font(.caption)
                                    .foregroundColor(.secondary)
                            }
                            if let sqft = item.sqft, sqft > 0 {
                                Text("\(sqft) sqft")
                                    .font(.caption)
                                    .foregroundColor(.secondary)
                            }
                            let hours = Double(item.hoursX100) / 100.0
                            Text("\(String(format: "%.1f", hours)) hrs")
                                .font(.caption)
                                .foregroundColor(.secondary)
                            Spacer()
                            Text(formatCurrency(cents: item.totalCents))
                                .font(.caption.monospacedDigit())
                                .foregroundColor(.secondary)
                        }
                    }
                    .padding(.vertical, 2)
                }
            }
        }
    }

    private var datesSection: some View {
        Section("Activity") {
            LabeledContent("Created") {
                Text(current.createdAt, style: .relative)
                    .foregroundColor(.secondary)
            }
            if let sentAt = current.sentAt {
                LabeledContent("Sent") {
                    Text(sentAt, style: .relative)
                        .foregroundColor(.secondary)
                }
            }
            if let viewedAt = current.viewedAt {
                LabeledContent("Viewed") {
                    Text(viewedAt, style: .relative)
                        .foregroundColor(.secondary)
                }
            }
            if let followUpCount = current.followUpCount, followUpCount > 0 {
                LabeledContent("Follow-ups") {
                    Text("\(followUpCount)")
                        .foregroundColor(.secondary)
                }
            }
        }
    }

    private var actionsSection: some View {
        Section {
            Button {
                showPdfPreview = true
            } label: {
                Label("Preview PDF", systemImage: "doc.text.magnifyingglass")
            }
            if current.status == "draft" {
                Button {
                    showEdit = true
                } label: {
                    Label("Edit", systemImage: "pencil")
                }
                Button(role: .destructive) {
                    showDeleteConfirm = true
                } label: {
                    Label("Delete", systemImage: "trash")
                }
            }
        }
    }

    // MARK: - Computed

    private var customerName: String? {
        guard let cid = current.customerId else { return nil }
        return customers.first(where: { $0.id == cid })?.name
    }

    // MARK: - Actions

    private func deleteBid() async {
        isDeleting = true
        defer { isDeleting = false }
        do {
            try await TidyAPIClient.shared.deleteBid(id: current.id)
            onChange()
            dismiss()
        } catch {
            print("Failed to delete bid: \(error)")
        }
    }
}

#Preview {
    NavigationStack {
        BidDetailView(
            bid: BidFull(
                id: "preview",
                orgId: "preview",
                customerId: nil,
                prospectId: nil,
                buildingId: nil,
                priceProfileId: nil,
                title: "Sample Bid",
                coverSubtitle: nil,
                status: "draft",
                subtotalCents: 50000,
                taxCents: nil,
                taxRateBps: nil,
                totalCents: 50000,
                visitsPerMonth: 1,
                sentAt: nil,
                viewedAt: nil,
                decidedAt: nil,
                followUpCount: nil,
                pdfR2Key: nil,
                createdAt: Date(),
                updatedAt: Date(),
                lineItems: nil
            ),
            onChange: { }
        )
    }
}
