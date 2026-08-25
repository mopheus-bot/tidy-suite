//
//  ConnectivityBanner.swift
//  Tidy Crew
//
//  v2 M4 iOS Scanner Session 2d (2026-08-23) — the SwiftUI banner
//  shown when the device is offline. Fixed at the top of Today +
//  Scanner tabs (rendered inside a `.overlay(alignment: .top)`).
//
//  Shows:
//    "You're offline — N changes pending" + "Retry now" button
//
//  Animation: opacity-only (per the v0.10.45 cross-project rule).
//
//  See docs/M4-IOS-AR-MOBILE.md §2.4 for the spec.
//

import SwiftUI

struct ConnectivityBanner: View {
    /// The integration singleton. Reads `isOnlineState` + `pendingCount`.
    @ObservedObject var integration: OfflineCacheIntegration

    /// Whether the user is currently tapping "Retry now". Disables
    /// the button + shows a spinner.
    @State private var isRetrying: Bool = false

    var body: some View {
        if !integration.isOnlineState {
            HStack(spacing: 12) {
                Image(systemName: "wifi.slash")
                    .font(.system(size: 18, weight: .semibold))
                    .foregroundStyle(.orange)
                VStack(alignment: .leading, spacing: 2) {
                    Text("You're offline")
                        .font(.subheadline.weight(.semibold))
                    Text(pendingLabel)
                        .font(.caption)
                        .foregroundStyle(.secondary)
                }
                Spacer()
                Button {
                    Task {
                        isRetrying = true
                        _ = await integration.drainQueue()
                        isRetrying = false
                    }
                } label: {
                    if isRetrying {
                        ProgressView()
                            .tint(.white)
                    } else {
                        Text("Retry now")
                            .font(.caption.weight(.semibold))
                    }
                }
                .padding(.horizontal, 12)
                .padding(.vertical, 8)
                .background(Color.orange)
                .foregroundStyle(.white)
                .clipShape(Capsule())
                .disabled(isRetrying)
            }
            .padding(.horizontal, 16)
            .padding(.vertical, 10)
            .background(.thinMaterial)
            .clipShape(RoundedRectangle(cornerRadius: 12))
            .shadow(color: Color.black.opacity(0.15), radius: 8, x: 0, y: 4)
            .padding(.horizontal, 16)
            .padding(.top, 8)
            .transition(.opacity)
            .animation(.easeInOut(duration: 0.25), value: integration.isOnlineState)
        }
    }

    /// "N changes pending" — pluralized correctly.
    private var pendingLabel: String {
        let n = integration.pendingCount
        switch n {
        case 0: return "Changes will sync when you reconnect"
        case 1: return "1 change will sync when you reconnect"
        default: return "\(n) changes will sync when you reconnect"
        }
    }
}

#Preview {
    let integration = OfflineCacheIntegration()
    return VStack {
        ConnectivityBanner(integration: integration)
        Spacer()
    }
}
