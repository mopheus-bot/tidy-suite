//
//  RecentScansList.swift
//  Tidy Crew
//
//  The recent scans list at the bottom of the Scanner tab.
//  Shows the last 5 measurements for the org (cross-building,
//  since the new scan-first flow has no upfront building
//  selection). Updates live when a new scan is saved (the
//  ScannerFlowState.prepends the new measurement to its
//  recentMeasurements array).
//
//  v2 M4 iOS Session 4 (2026-08-25) — renamed from
//  per-building `recentScans` to org-wide `recentMeasurements`.
//  The empty state copy changed from "Pick a building to see
//  recent scans" to "No scans yet" (no more building pick).
//
//  Per-app-version: 4 (Session 4 — flow rework, 2026-08-25).
//

import SwiftUI

struct RecentScansList: View {
    @ObservedObject var flow: ScannerFlowState

    var body: some View {
        VStack(alignment: .leading, spacing: 12) {
            header

            if flow.recentMeasurements.isEmpty {
                emptyState
            } else {
                ForEach(flow.recentMeasurements.prefix(5)) { measurement in
                    RecentScanRow(measurement: measurement)
                }
            }
        }
    }

    private var header: some View {
        HStack {
            Text("Recent scans")
                .font(.headline)
            Spacer()
            if !flow.recentMeasurements.isEmpty {
                Text("\(flow.recentMeasurements.count)")
                    .font(.caption.weight(.semibold))
                    .foregroundStyle(.secondary)
            }
        }
        .padding(.horizontal, 24)
    }

    private var emptyState: some View {
        VStack(spacing: 8) {
            Image(systemName: "clock.arrow.circlepath")
                .font(.system(size: 32))
                .foregroundStyle(.tertiary)
            Text("No scans yet")
                .font(.subheadline)
                .foregroundStyle(.secondary)
                .multilineTextAlignment(.center)
        }
        .frame(maxWidth: .infinity)
        .padding(.vertical, 24)
    }
}

/// A row in the recent scans list. Shows the captured-at time +
/// the total sqft + the surface breakdown inline.
struct RecentScanRow: View {
    let measurement: BuildingMeasurement

    var body: some View {
        VStack(alignment: .leading, spacing: 8) {
            HStack {
                VStack(alignment: .leading, spacing: 2) {
                    Text(timeAgoString)
                        .font(.caption.weight(.medium))
                        .foregroundStyle(.secondary)
                    Text("\(Int(measurement.totalSqft)) sqft")
                        .font(.headline)
                        .foregroundStyle(Color(red: 0.40, green: 0.20, blue: 0.60))
                }
                Spacer()
                // Source badge — 'mobile_scanner' for crew scans.
                Text(sourceLabel)
                    .font(.caption2.weight(.semibold))
                    .foregroundStyle(.secondary)
                    .padding(.horizontal, 6)
                    .padding(.vertical, 2)
                    .background(Color.secondary.opacity(0.12))
                    .clipShape(Capsule())
            }

            // Surface summary (e.g., "hardwood 1,200 + tile 650").
            if !measurement.surfaces.isEmpty {
                Text(surfaceSummary)
                    .font(.caption)
                    .foregroundStyle(.tertiary)
            }

            if let notes = measurement.notes, !notes.isEmpty {
                Text(notes)
                    .font(.caption)
                    .foregroundStyle(.secondary)
                    .lineLimit(2)
            }
        }
        .padding(14)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(Color(white: 0.98))
        .clipShape(RoundedRectangle(cornerRadius: 10))
        .overlay(
            RoundedRectangle(cornerRadius: 10)
                .stroke(Color(white: 0.94), lineWidth: 1)
        )
        .padding(.horizontal, 24)
    }

    /// Relative time string ("just now", "5m ago", "2h ago", "yesterday").
    private var timeAgoString: String {
        let now = Date()
        let interval = now.timeIntervalSince(measurement.capturedAt)
        if interval < 60 {
            return "just now"
        } else if interval < 3600 {
            return "\(Int(interval / 60))m ago"
        } else if interval < 86400 {
            return "\(Int(interval / 3600))h ago"
        } else if interval < 172800 {
            return "yesterday"
        } else {
            let formatter = DateFormatter()
            formatter.dateStyle = .medium
            formatter.timeStyle = .none
            return formatter.string(from: measurement.capturedAt)
        }
    }

    /// The scan's source label ("Crew scan", "Office scan", "Manual").
    private var sourceLabel: String {
        switch measurement.source {
        case "mobile_scanner": return "Crew"
        case "office_scanner": return "Office"
        case "manual": return "Manual"
        default: return measurement.source
        }
    }

    /// Surface summary like "hardwood 1,200 + tile 650". Sorted
    /// by sqft descending so the largest surface is first.
    private var surfaceSummary: String {
        let sorted = measurement.surfaces.sorted { $0.sqft > $1.sqft }
        return sorted.map { "\($0.category) \(Int($0.sqft))" }.joined(separator: " + ")
    }
}
