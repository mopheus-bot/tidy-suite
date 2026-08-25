//
//  TodayView.swift
//  Tidy Crew
//
//  Bottom-nav tab 1. Per M4 spec §3.3:
//
//   - Crew: today's jobs for the current user + recent history at
//     the bottom + the sticky clock-in button (Session 2c) + the
//     scan CTA (Session 2b) + the photos section (Session 2c).
//   - Office: "Use the web for full office features" message + the
//     org name + a link to open the web app. Path A holds — the
//     office user is on a laptop.
//   - Owner: office view + an org-level revenue summary tile (a
//     v2 polish; not in 2a).
//
//  Status (2026-08-23): W4 spike was a "Hello world" placeholder.
//  Session 2a rewrites this to render real role-aware content
//  driven by /api/schedule/entries. The clock-in button, scan CTA,
//  + photos section are SESSION 2B/2C scope — they render
//  placeholders in 2a so the layout is correct but the actions
//  are no-ops.
//
//  Per-app-version: 2a.
//

import SwiftUI

struct TodayView: View {
    let role: Role
    @EnvironmentObject var auth: AuthManager
    /// Session 2d — the offline-cache integration singleton. Used to
    /// surface the ConnectivityBanner when the device is offline +
    /// for views to enqueue writes (clock-in, measurement save).
    @EnvironmentObject var offlineCache: OfflineCacheIntegration
    /// v2 M4 Session 3 (2026-08-23) — Manual Entry sheet presenter
    /// state. Tapping the "Manual entry" link in the crew view sets
    /// this to true; the sheet is dismissed on Cancel/Save.
    @State private var showManualEntry: Bool = false

    /// Today's jobs fetched from /api/schedule/entries.
    /// Nil = not loaded yet. Empty array = loaded but no jobs today.
    @State private var todayEntries: [ScheduleEntry]?
    @State private var isLoadingEntries: Bool = false
    @State private var entriesError: String?

    var body: some View {
        NavigationStack {
            ZStack(alignment: .top) {
                RoleBasedView(role: role,
                    crew: { crewView },
                    office: { officeView },
                    owner: { officeView }
                )
                // Session 2d: offline banner overlay.
                ConnectivityBanner(integration: offlineCache)
            }
            .navigationTitle("Today")
            .toolbarBackground(Color(red: 0.40, green: 0.20, blue: 0.60), for: .navigationBar)
            .toolbarBackground(.visible, for: .navigationBar)
            .toolbarColorScheme(.dark, for: .navigationBar)
            .task {
                if role == .crew {
                    await loadTodayEntries()
                }
            }
        }
    }

    // MARK: - Crew view

    private var crewView: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 24) {
                // Sticky clock-in button (Session 2c wired).
                ClockInFlowView()

                // v2 M4 Session 3 (2026-08-23) — Manual Entry link.
                // For non-LiDAR devices or non-crew users. Opens
                // the ManualMeasurementView sheet which posts to
                // POST /api/buildings/:id/measurements with
                // source='manual'.
                Button {
                    showManualEntry = true
                } label: {
                    HStack {
                        Image(systemName: "square.and.pencil")
                        Text("Manual entry (no LiDAR needed)")
                            .font(.subheadline)
                        Spacer()
                        Image(systemName: "chevron.right")
                            .font(.caption2)
                            .foregroundStyle(.tertiary)
                    }
                    .padding(.vertical, 8)
                }
                .buttonStyle(.plain)

                Divider()

                // Today's jobs.
                Text("Today's jobs")
                    .font(.headline)
                    .padding(.horizontal, 24)

                todayJobsList

                Spacer(minLength: 24)
            }
            .padding(.vertical, 16)
        }
        .refreshable {
            await loadTodayEntries()
        }
        .sheet(isPresented: $showManualEntry) {
            ManualMeasurementView()
        }
    }

    @ViewBuilder
    private var todayJobsList: some View {
        if isLoadingEntries && todayEntries == nil {
            HStack {
                Spacer()
                ProgressView()
                Spacer()
            }
            .padding(.vertical, 40)
        } else if let entries = todayEntries {
            if entries.isEmpty {
                EmptyTodayView()
            } else {
                ForEach(entries) { entry in
                    JobCard(entry: entry)
                        .padding(.horizontal, 24)
                }
            }
        } else if let error = entriesError {
            ErrorRetryView(message: error) {
                Task { await loadTodayEntries() }
            }
            .padding(.horizontal, 24)
        }
    }

    // MARK: - Office view

    private var officeView: some View {
        VStack(spacing: 24) {
            Spacer()

            Image(systemName: "laptopcomputer.and.iphone")
                .font(.system(size: 64))
                .foregroundStyle(Color(red: 0.40, green: 0.20, blue: 0.60))

            Text("Use the web for full office features")
                .font(.title2.weight(.semibold))
                .multilineTextAlignment(.center)

            Text("The office tools (bidding, customer management, contracts, invoices) live in the Tidy web app. Sign in on your laptop for the full experience.")
                .font(.body)
                .foregroundStyle(.secondary)
                .multilineTextAlignment(.center)
                .padding(.horizontal, 32)

            if let org = auth.org {
                orgTile(org: org)
                    .padding(.horizontal, 24)
            }

            Spacer()
        }
    }

    private func orgTile(org: Org) -> some View {
        VStack(spacing: 8) {
            Text("Signed in to")
                .font(.caption)
                .foregroundStyle(.secondary)
                .textCase(.uppercase)
            Text(org.name)
                .font(.headline)
            if let tier = org.tier {
                Text("\(tier.capitalized) plan")
                    .font(.caption)
                    .foregroundStyle(.secondary)
            }
        }
        .frame(maxWidth: .infinity)
        .padding(20)
        .background(Color(red: 0.40, green: 0.20, blue: 0.60).opacity(0.08))
        .clipShape(RoundedRectangle(cornerRadius: 16))
    }

    // MARK: - Data loading

    private func loadTodayEntries() async {
        isLoadingEntries = true
        defer { isLoadingEntries = false }
        do {
            let now = Date()
            let startOfDay = Calendar.current.startOfDay(for: now)
            let endOfDay = Calendar.current.date(byAdding: .day, value: 1, to: startOfDay)!
            // The crew filter is `crewUserId=me` — the backend
            // resolves "me" to the signed-in user. Session 2a
            // passes the explicit user ID from AuthManager.
            let meId = auth.user?.id
            let resp = try await TidyAPIClient.shared.send(
                .scheduleEntries(from: startOfDay, to: endOfDay, crewUserId: meId),
                as: ScheduleEntriesResponse.self
            )
            todayEntries = resp.entries
            entriesError = nil
        } catch {
            entriesError = (error as? APIError)?.localizedDescription ?? "Couldn't load today's jobs."
            todayEntries = todayEntries ?? []
        }
    }
}

// MARK: - Subviews

/// The sticky clock-in button at the top of the Today tab.
/// Session 2a renders it disabled (GPS module not wired yet).
/// Session 2c wires the action + the geofence check + the
/// soft-override flow (per M3.5 §1.5).
struct ClockInButton: View {
    let isLoading: Bool
    let action: () -> Void

    var body: some View {
        Button(action: action) {
            HStack(spacing: 12) {
                Image(systemName: isLoading ? "hourglass" : "play.circle.fill")
                    .font(.system(size: 28))
                Text(isLoading ? "Clocking in…" : "Clock in")
                    .font(.title3.weight(.semibold))
                Spacer()
                Image(systemName: "chevron.right")
                    .font(.system(size: 16, weight: .semibold))
                    .foregroundStyle(.white.opacity(0.8))
            }
            .foregroundStyle(.white)
            .padding(20)
            .frame(maxWidth: .infinity)
            .background(Color(red: 0.40, green: 0.20, blue: 0.60))
            .clipShape(RoundedRectangle(cornerRadius: 16))
        }
        .padding(.horizontal, 24)
    }
}

/// A single job card on the Today tab. Shows the building name +
/// the customer name (if joined) + the time range + a status
/// badge. Session 2a renders the basic shape; Session 2b adds
/// the inline photos section + the scan-from-this-job CTA.
struct JobCard: View {
    let entry: ScheduleEntry

    var body: some View {
        VStack(alignment: .leading, spacing: 12) {
            HStack {
                VStack(alignment: .leading, spacing: 4) {
                    Text(entry.buildingName ?? "Building")
                        .font(.headline)
                    if let customer = entry.customerName {
                        Text(customer)
                            .font(.subheadline)
                            .foregroundStyle(.secondary)
                    }
                }
                Spacer()
                statusBadge
            }

            HStack(spacing: 8) {
                Image(systemName: "clock")
                    .font(.system(size: 14))
                    .foregroundStyle(.secondary)
                Text(timeRange)
                    .font(.subheadline)
                    .foregroundStyle(.secondary)
            }

            if let address = entry.buildingAddress {
                HStack(spacing: 8) {
                    Image(systemName: "mappin.and.ellipse")
                        .font(.system(size: 14))
                        .foregroundStyle(.secondary)
                    Text(address)
                        .font(.subheadline)
                        .foregroundStyle(.secondary)
                        .lineLimit(2)
                }
            }
        }
        .padding(16)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(Color(white: 0.98))
        .clipShape(RoundedRectangle(cornerRadius: 12))
        .overlay(
            RoundedRectangle(cornerRadius: 12)
                .stroke(Color(white: 0.92), lineWidth: 1)
        )
    }

    private var timeRange: String {
        let formatter = DateFormatter()
        formatter.dateFormat = "h:mm a"
        return "\(formatter.string(from: entry.startAt)) – \(formatter.string(from: entry.endAt))"
    }

    private var statusBadge: some View {
        let status = entry.status ?? "scheduled"
        let (label, color) = badgeStyle(for: status)
        return Text(label)
            .font(.caption.weight(.semibold))
            .foregroundStyle(color)
            .padding(.horizontal, 8)
            .padding(.vertical, 4)
            .background(color.opacity(0.15))
            .clipShape(Capsule())
    }

    private func badgeStyle(for status: String) -> (String, Color) {
        switch status {
        case "in_progress": return ("In progress", Color.blue)
        case "completed": return ("Done", Color.green)
        case "cancelled": return ("Cancelled", Color.gray)
        default: return ("Scheduled", Color.orange)
        }
    }
}

/// Empty state for the Today tab — shown when there are no jobs
/// scheduled for today.
struct EmptyTodayView: View {
    var body: some View {
        VStack(spacing: 12) {
            Image(systemName: "sun.max")
                .font(.system(size: 48))
                .foregroundStyle(Color(red: 0.40, green: 0.20, blue: 0.60).opacity(0.5))
            Text("No jobs today")
                .font(.headline)
            Text("Enjoy your day off.")
                .font(.subheadline)
                .foregroundStyle(.secondary)
        }
        .frame(maxWidth: .infinity)
        .padding(.vertical, 40)
    }
}

/// Error retry state for the Today tab — shown when /api/schedule/entries
/// failed and the cached list is empty.
struct ErrorRetryView: View {
    let message: String
    let retry: () -> Void

    var body: some View {
        VStack(spacing: 12) {
            Image(systemName: "exclamationmark.triangle")
                .font(.system(size: 40))
                .foregroundStyle(.orange)
            Text(message)
                .font(.subheadline)
                .multilineTextAlignment(.center)
                .foregroundStyle(.secondary)
            Button("Try again", action: retry)
                .font(.callout.weight(.semibold))
        }
        .frame(maxWidth: .infinity)
        .padding(.vertical, 32)
    }
}

#Preview {
    TodayView(role: .crew)
        .environmentObject({
            let auth = AuthManager()
            return auth
        }())
}
