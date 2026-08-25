//
//  NewBidFromScanSheet.swift
//  Tidy Crew
//
//  v2 M4 iOS Session 4 (2026-08-25) — the "Create new bid from
//  scan" form. The user fills in 3 fields (title, price profile,
//  visits/month) + taps Save. The ScannerFlowState orchestrates
//  the 3-call save flow: create building → create bid → save
//  measurement.
//
//  Fields are pre-populated where possible:
//    - title: default to a timestamped name ("Scan from Aug 25, 2026")
//    - price profile: pre-selected to the org's default profile
//    - visits/month: default to 1
//
//  Per-app-version: 4 (Session 4 — flow rework, 2026-08-25).
//

import SwiftUI

struct NewBidFromScanSheet: View {
    @ObservedObject var flow: ScannerFlowState
    let onDismiss: () -> Void
    @Environment(\.dismiss) private var dismiss

    /// The form state. Pre-populated with sensible defaults so
    /// the user can just tap Save for a "1-shot" demo path.
    @State private var title: String = ""
    @State private var visitsPerMonth: Int = 1
    @State private var selectedProfileId: String?
    @State private var profiles: [PriceProfile] = []
    @State private var isLoadingProfiles: Bool = false
    @State private var loadError: String?

    var body: some View {
        NavigationStack {
            ScrollView {
                VStack(alignment: .leading, spacing: 20) {
                    if let pendingScan = flow.pendingScan {
                        scanSummary(pendingScan: pendingScan)
                    }

                    titleField
                    visitsField
                    profilePicker

                    if let error = flow.saveError ?? loadError {
                        errorBanner(message: error)
                    }
                }
                .padding(.horizontal, 24)
                .padding(.vertical, 16)
            }
            .navigationTitle("New bid")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button("Cancel") {
                        onDismiss()
                        dismiss()
                    }
                }
                ToolbarItem(placement: .confirmationAction) {
                    Button("Save") {
                        Task { await save() }
                    }
                    .disabled(!canSave)
                }
            }
            .task {
                await loadProfiles()
                // Pre-populate the title with a timestamped default
                // (only if the user hasn't typed yet).
                if title.isEmpty {
                    title = defaultTitle
                }
            }
        }
    }

    // MARK: - Computed

    private var canSave: Bool {
        !title.trimmingCharacters(in: .whitespaces).isEmpty
            && selectedProfileId != nil
            && visitsPerMonth >= 1
            && flow.phase != .saving
            && flow.phase != .creatingBid
    }

    private var defaultTitle: String {
        let formatter = DateFormatter()
        formatter.dateStyle = .medium
        formatter.timeStyle = .none
        return "Scan from \(formatter.string(from: Date()))"
    }

    // MARK: - Sections

    private func scanSummary(pendingScan: PendingScan) -> some View {
        HStack(spacing: 12) {
            Image(systemName: "viewfinder")
                .font(.system(size: 20))
                .foregroundStyle(Color(red: 0.40, green: 0.20, blue: 0.60))
            VStack(alignment: .leading, spacing: 2) {
                Text("\(Int(pendingScan.scanResult.totalSqft)) sqft")
                    .font(.headline)
                if !pendingScan.scanResult.surfaces.isEmpty {
                    Text(surfaceSummary(pendingScan))
                        .font(.caption)
                        .foregroundStyle(.secondary)
                }
            }
            Spacer()
        }
        .padding(16)
        .background(Color(red: 0.40, green: 0.20, blue: 0.60).opacity(0.08))
        .clipShape(RoundedRectangle(cornerRadius: 12))
    }

    private func surfaceSummary(_ pendingScan: PendingScan) -> String {
        pendingScan.scanResult.surfaces
            .sorted { $0.sqft > $1.sqft }
            .map { "\($0.category) \(Int($0.sqft))" }
            .joined(separator: " + ")
    }

    private var titleField: some View {
        VStack(alignment: .leading, spacing: 8) {
            Text("Bid title")
                .font(.caption.weight(.semibold))
                .foregroundStyle(.secondary)
                .textCase(.uppercase)
            TextField("e.g. Tower Office Group", text: $title)
                .padding(12)
                .background(Color(white: 0.96))
                .clipShape(RoundedRectangle(cornerRadius: 10))
        }
    }

    private var visitsField: some View {
        VStack(alignment: .leading, spacing: 8) {
            Text("Visits per month")
                .font(.caption.weight(.semibold))
                .foregroundStyle(.secondary)
                .textCase(.uppercase)
            Stepper(value: $visitsPerMonth, in: 1...30) {
                Text("\(visitsPerMonth)")
                    .font(.title3.weight(.semibold))
            }
        }
    }

    @ViewBuilder
    private var profilePicker: some View {
        VStack(alignment: .leading, spacing: 8) {
            Text("Price profile")
                .font(.caption.weight(.semibold))
                .foregroundStyle(.secondary)
                .textCase(.uppercase)
            if isLoadingProfiles && profiles.isEmpty {
                ProgressView()
                    .frame(maxWidth: .infinity, minHeight: 80)
            } else if profiles.isEmpty {
                Text("No price profiles found. Create one on the web app first.")
                    .font(.subheadline)
                    .foregroundStyle(.secondary)
            } else {
                VStack(spacing: 8) {
                    ForEach(profiles) { profile in
                        profileRow(profile)
                    }
                }
            }
        }
    }

    private func profileRow(_ profile: PriceProfile) -> some View {
        Button {
            selectedProfileId = profile.id
        } label: {
            HStack {
                VStack(alignment: .leading, spacing: 4) {
                    HStack(spacing: 6) {
                        Text(profile.name)
                            .font(.subheadline.weight(.semibold))
                        if profile.isDefault {
                            Text("DEFAULT")
                                .font(.caption2.weight(.bold))
                                .padding(.horizontal, 6)
                                .padding(.vertical, 2)
                                .background(Color(red: 0.40, green: 0.20, blue: 0.60).opacity(0.15))
                                .foregroundStyle(Color(red: 0.40, green: 0.20, blue: 0.60))
                                .clipShape(Capsule())
                        }
                    }
                    Text(formatRate(profile))
                        .font(.caption)
                        .foregroundStyle(.secondary)
                }
                Spacer()
                Image(systemName: selectedProfileId == profile.id ? "largecircle.fill.circle" : "circle")
                    .foregroundStyle(selectedProfileId == profile.id ? Color(red: 0.40, green: 0.20, blue: 0.60) : .secondary)
            }
            .padding(12)
            .background(Color(white: 0.98))
            .clipShape(RoundedRectangle(cornerRadius: 10))
        }
        .buttonStyle(.plain)
    }

    /// Human-readable rate card for a price profile. Uses the
    /// wage + overhead + profit so the user can pick a profile
    /// without having to remember which one is "the right one
    /// for downtown offices."
    private func formatRate(_ profile: PriceProfile) -> String {
        let dollars = Double(profile.wagePerHourCents) / 100.0
        return String(
            format: "$%.0f/hr · %d%% overhead · %d%% profit",
            dollars, profile.overheadPct, profile.profitPct
        )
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

    // MARK: - Network

    private func loadProfiles() async {
        isLoadingProfiles = true
        defer { isLoadingProfiles = false }
        loadError = nil
        do {
            let resp = try await TidyAPIClient.shared.send(
                .priceProfiles,
                as: ProfilesResponse.self
            )
            profiles = resp.profiles
            // Pre-select the default profile (or the first one if
            // no default is marked).
            selectedProfileId = resp.profiles.first(where: { $0.isDefault })?.id
                ?? resp.profiles.first?.id
        } catch {
            loadError = (error as? APIError)?.localizedDescription
                ?? "Couldn't load price profiles."
        }
    }

    private func save() async {
        guard let profileId = selectedProfileId else { return }
        let trimmedTitle = title.trimmingCharacters(in: .whitespaces)
        await flow.createNewBidAndSaveScan(
            title: trimmedTitle,
            profileId: profileId,
            visitsPerMonth: visitsPerMonth
        )
        // The ScannerFlowState transitions to .saved on success;
        // the SaveDecisionSheet is observing flow.phase and the
        // outer ScannerTabView dismisses the decision sheet when
        // phase == .saved. We just close our inner sheet.
        if flow.phase == .saved {
            onDismiss()
            dismiss()
        }
    }
}
