//
//  LiveARSheet.swift
//  Tidy Go
//
//  v2 M4 iOS M5.2c (2026-09-05) — the live bottom sheet that
//  floats over the AR scanner while the operator is scanning.
//  Per design doc §3.2: a mini-list per-room that updates in
//  real time as RoomPlan detects new sections + objects. Pairs
//  with the `LiveARSheetModel` (in ScanReviewState.swift).
//
//  The "wow" touch: the operator sees the per-room list grow
//  as they walk around the space. By the time they tap Done,
//  they already have a sense of what the scan will show in
//  the post-scan review screen — fewer surprises, faster
//  sign-off.

import SwiftUI

struct LiveARSheet: View {
    @ObservedObject var model: LiveARSheetModel
    /// Whether the sheet is fully expanded or collapsed to a
    /// single-line header. The operator can drag the sheet
    /// handle to expand; the collapsed form shows just the
    /// total count + the current room.
    @Binding var isExpanded: Bool

    var body: some View {
        VStack(spacing: 0) {
            // Drag handle + header.
            HStack(spacing: 8) {
                Capsule()
                    .fill(Color.secondary.opacity(0.3))
                    .frame(width: 36, height: 4)
                Spacer()
            }
            .padding(.top, 6)
            .contentShape(Rectangle())
            .onTapGesture {
                withAnimation(.easeInOut(duration: 0.2)) {
                    isExpanded.toggle()
                }
            }
            header
            if isExpanded {
                Divider().padding(.top, 4)
                perRoomList
            }
        }
        .padding(.horizontal, 16)
        .padding(.bottom, 8)
        .background(
            // Frosted glass effect on iOS 15+.
            RoundedRectangle(cornerRadius: 16)
                .fill(.ultraThinMaterial)
                .shadow(color: .black.opacity(0.15), radius: 8, y: 2)
        )
        .padding(.horizontal, 12)
    }

    // MARK: - Header

    @ViewBuilder
    private var header: some View {
        HStack(alignment: .center, spacing: 12) {
            Image(systemName: "viewfinder")
                .foregroundStyle(Color(red: 0.40, green: 0.20, blue: 0.60))
                .font(.headline)
            VStack(alignment: .leading, spacing: 2) {
                Text(headerLine)
                    .font(.subheadline.weight(.semibold))
                Text(subheaderLine)
                    .font(.caption)
                    .foregroundStyle(.secondary)
            }
            Spacer()
            Image(systemName: isExpanded ? "chevron.down" : "chevron.up")
                .font(.caption.weight(.semibold))
                .foregroundStyle(.secondary)
        }
        .padding(.vertical, 6)
        .contentShape(Rectangle())
        .onTapGesture {
            withAnimation(.easeInOut(duration: 0.2)) {
                isExpanded.toggle()
            }
        }
    }

    private var headerLine: String {
        if model.totalItemCount == 0 {
            return "Scanning…"
        }
        return "\(model.totalItemCount) item\(model.totalItemCount == 1 ? "" : "s") detected"
    }

    private var subheaderLine: String {
        let n = model.sections.count
        if n == 0 {
            return "Walk around the space"
        }
        if n == 1 {
            return "1 room so far"
        }
        return "\(n) rooms so far"
    }

    // MARK: - Per-room list

    @ViewBuilder
    private var perRoomList: some View {
        if model.sections.isEmpty {
            // No rooms yet — show a "scanning" hint.
            HStack {
                Spacer()
                Text("Detected rooms will appear here")
                    .font(.caption)
                    .foregroundStyle(.tertiary)
                    .padding(.vertical, 12)
                Spacer()
            }
        } else {
            ScrollView {
                LazyVStack(alignment: .leading, spacing: 8) {
                    ForEach(model.sections) { section in
                        roomRow(section: section)
                    }
                }
                .padding(.top, 8)
            }
            .frame(maxHeight: 220)
        }
    }

    @ViewBuilder
    private func roomRow(section: LiveARSheetModel.LiveSection) -> some View {
        HStack(alignment: .top, spacing: 8) {
            Image(systemName: "house")
                .font(.caption)
                .foregroundStyle(.secondary)
                .frame(width: 16)
            VStack(alignment: .leading, spacing: 2) {
                Text(humanizeSurfaceCategory(section.label))
                    .font(.caption.weight(.semibold))
                Text(model.roomSummary(for: section))
                    .font(.caption2)
                    .foregroundStyle(.secondary)
                    .lineLimit(2)
            }
            Spacer()
        }
        .padding(.vertical, 2)
    }
}

#Preview {
    let model = LiveARSheetModel()
    model.addSection(label: "livingRoom")
    model.addSection(label: "kitchen")
    model.addItem(category: "chair", sectionLabel: "livingRoom")
    model.addItem(category: "chair", sectionLabel: "livingRoom")
    model.addItem(category: "sofa", sectionLabel: "livingRoom")
    model.addItem(category: "stove", sectionLabel: "kitchen")
    model.addItem(category: "refrigerator", sectionLabel: "kitchen")
    return LiveARSheet(model: model, isExpanded: .constant(true))
        .background(Color.gray.opacity(0.3))
}
