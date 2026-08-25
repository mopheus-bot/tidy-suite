//
//  ScheduleView.swift
//  Tidy Crew
//
//  Bottom-nav tab 2. Per M4 spec §3.3:
//
//   - Crew: this crew member's week (Mon-Sun, current week).
//     Sessions 2b/2c will add a "jump to date" input + a
//     "extend to 2 weeks" picker (per M3.5 §12.1).
//   - Office: org-wide read-only schedule (the office can see all
//     crews' jobs but can't edit them on the phone — Path A).
//   - Owner: office view.
//
//  Status (2026-08-23): W4 spike was "Hello world". Session 2a
//  rewrites this to render the current week's schedule. The
//  week-row rendering uses the web app's `/app/schedule` shape
//  (columns = days, cells = stacked entry cards) as a compact
//  vertical list (not a grid — phone screens aren't wide enough
//  for 7 columns). Session 2b adds the per-day header link to
//  jump to the day view (per M3.5 §12.2).
//
//  Per-app-version: 2a.
//

import SwiftUI

struct ScheduleView: View {
    let role: Role
    @EnvironmentObject var auth: AuthManager

    /// The week's entries, grouped by day.
    /// [dayIndex: 0=Monday, ..., 6=Sunday] -> [ScheduleEntry]
    @State private var weekEntries: [[ScheduleEntry]] = Array(repeating: [], count: 7)
    @State private var isLoading: Bool = false
    @State private var loadError: String?

    /// The Monday of the current week (week starts Monday per the
    /// web app's schedule convention).
    private var weekStart: Date {
        let calendar = Calendar.current
        let today = Date()
        let weekday = calendar.component(.weekday, from: today)  // Sunday=1, Monday=2
        let daysFromMonday = (weekday + 5) % 7  // Mon=0, ..., Sun=6
        return calendar.date(byAdding: .day, value: -daysFromMonday, to: calendar.startOfDay(for: today))!
    }

    private let dayNames = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"]

    var body: some View {
        NavigationStack {
            RoleBasedView(role: role,
                crew: { scheduleList },
                office: { scheduleList },
                owner: { scheduleList }
            )
            .navigationTitle("Schedule")
            .toolbarBackground(Color(red: 0.40, green: 0.20, blue: 0.60), for: .navigationBar)
            .toolbarBackground(.visible, for: .navigationBar)
            .toolbarColorScheme(.dark, for: .navigationBar)
            .task {
                await loadWeek()
            }
        }
    }

    private var scheduleList: some View {
        ScrollView {
            VStack(spacing: 16) {
                weekRangeLabel
                    .padding(.horizontal, 24)
                    .padding(.top, 8)

                if isLoading && weekEntries.allSatisfy({ $0.isEmpty }) {
                    ProgressView()
                        .padding(.vertical, 40)
                } else if let error = loadError, weekEntries.allSatisfy({ $0.isEmpty }) {
                    ErrorRetryView(message: error) {
                        Task { await loadWeek() }
                    }
                    .padding(.horizontal, 24)
                } else {
                    ForEach(0..<7) { dayIndex in
                        daySection(dayIndex: dayIndex)
                    }
                }
            }
            .padding(.bottom, 32)
        }
        .refreshable {
            await loadWeek()
        }
    }

    private var weekRangeLabel: some View {
        let formatter = DateFormatter()
        formatter.dateFormat = "MMM d"
        let end = Calendar.current.date(byAdding: .day, value: 6, to: weekStart)!
        return HStack {
            Text("\(formatter.string(from: weekStart)) – \(formatter.string(from: end))")
                .font(.headline)
            Spacer()
        }
    }

    private func daySection(dayIndex: Int) -> some View {
        let date = Calendar.current.date(byAdding: .day, value: dayIndex, to: weekStart)!
        let entries = weekEntries[dayIndex]
        let isToday = Calendar.current.isDateInToday(date)

        return VStack(alignment: .leading, spacing: 8) {
            HStack {
                Text(dayNames[dayIndex])
                    .font(.headline)
                    .foregroundStyle(isToday ? Color(red: 0.40, green: 0.20, blue: 0.60) : .primary)
                Text(dayNumberFormatter.string(from: date))
                    .font(.headline)
                    .foregroundStyle(.secondary)
                if isToday {
                    Text("TODAY")
                        .font(.caption.weight(.bold))
                        .foregroundStyle(Color.white)
                        .padding(.horizontal, 8)
                        .padding(.vertical, 2)
                        .background(Color(red: 0.40, green: 0.20, blue: 0.60))
                        .clipShape(Capsule())
                }
                Spacer()
            }
            .padding(.horizontal, 24)

            if entries.isEmpty {
                Text("No jobs")
                    .font(.subheadline)
                    .foregroundStyle(.tertiary)
                    .padding(.horizontal, 24)
                    .padding(.vertical, 8)
            } else {
                ForEach(entries) { entry in
                    ScheduleEntryCard(entry: entry)
                        .padding(.horizontal, 24)
                }
            }
        }
    }

    private let dayNumberFormatter: DateFormatter = {
        let f = DateFormatter()
        f.dateFormat = "d"
        return f
    }()

    // MARK: - Data loading

    private func loadWeek() async {
        isLoading = true
        defer { isLoading = false }
        do {
            let weekEnd = Calendar.current.date(byAdding: .day, value: 7, to: weekStart)!
            let meId = auth.user?.id
            // Crew view filters by crewUserId=me. Office/owner
            // views see the whole org (no filter).
            let crewFilter: String? = (role == .crew) ? meId : nil
            let resp = try await TidyAPIClient.shared.send(
                .scheduleEntries(from: weekStart, to: weekEnd, crewUserId: crewFilter),
                as: ScheduleEntriesResponse.self
            )
            // Group by day of week (Mon=0, ..., Sun=6)
            var grouped: [[ScheduleEntry]] = Array(repeating: [], count: 7)
            let calendar = Calendar.current
            for entry in resp.entries {
                let weekday = calendar.component(.weekday, from: entry.startAt)
                let daysFromMonday = (weekday + 5) % 7
                grouped[daysFromMonday].append(entry)
            }
            weekEntries = grouped
            loadError = nil
        } catch {
            loadError = (error as? APIError)?.localizedDescription ?? "Couldn't load the schedule."
        }
    }
}

/// A compact entry card for the Schedule tab. Smaller than the
/// TodayView's JobCard (less padding, no status badge — the day
/// section already shows the status implicitly).
struct ScheduleEntryCard: View {
    let entry: ScheduleEntry

    var body: some View {
        VStack(alignment: .leading, spacing: 6) {
            Text(entry.buildingName ?? "Building")
                .font(.subheadline.weight(.semibold))
            if let customer = entry.customerName {
                Text(customer)
                    .font(.caption)
                    .foregroundStyle(.secondary)
            }
            Text(timeRange)
                .font(.caption)
                .foregroundStyle(.secondary)
        }
        .padding(12)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(Color(white: 0.98))
        .clipShape(RoundedRectangle(cornerRadius: 10))
        .overlay(
            RoundedRectangle(cornerRadius: 10)
                .stroke(Color(white: 0.94), lineWidth: 1)
        )
    }

    private var timeRange: String {
        let formatter = DateFormatter()
        formatter.dateFormat = "h:mm a"
        return "\(formatter.string(from: entry.startAt)) – \(formatter.string(from: entry.endAt))"
    }
}

#Preview {
    ScheduleView(role: .crew)
        .environmentObject(AuthManager())
}
