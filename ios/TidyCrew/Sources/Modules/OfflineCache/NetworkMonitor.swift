//
//  NetworkMonitor.swift
//  Tidy Crew
//
//  v2 M4 iOS Scanner Session 2d (2026-08-23) — the NWPathMonitor
//  wrapper that publishes an `isOnline: Bool`. The OfflineCacheIntegration
//  observes the publisher + triggers QueueFlusher.drain() when
//  the device transitions from offline → online.
//
//  Edge case: NWPathMonitor can report "satisfied" but the server
//  might still be unreachable (DNS failure, server down, etc.).
//  For those cases, the actual HTTP request fails → the EventQueue's
//  retry logic kicks in. The monitor is just a "good time to try"
//  hint, not a guarantee.
//
//  See docs/M4-IOS-AR-MOBILE.md §2.4 for the spec.
//

import Foundation
import Network
import Combine

@MainActor
final class NetworkMonitor: ObservableObject {

    /// Whether the device currently has internet reachability. The
    /// ConnectivityBanner observes this + the OfflineCacheIntegration
    /// triggers queue drain on the false → true transition.
    @Published private(set) var isOnline: Bool = true

    /// The path monitor (system framework).
    private let monitor: NWPathMonitor

    /// The queue the monitor runs on. .main so the publisher fires
    /// on the main thread.
    private let queue = DispatchQueue.main

    init() {
        self.monitor = NWPathMonitor()
        monitor.pathUpdateHandler = { [weak self] path in
            // The closure runs on `queue` (main). Update isOnline.
            // We use Task { @MainActor in ... } because the @Published
            // property update needs to be on the main actor for SwiftUI.
            let online = path.status == .satisfied
            Task { @MainActor [weak self] in
                self?.isOnline = online
            }
        }
    }

    /// Start monitoring. Called by the OfflineCacheIntegration on
    /// init. Safe to call multiple times — the monitor is idempotent.
    func start() {
        monitor.start(queue: queue)
    }

    /// Stop monitoring. Called on app backgrounding (iOS pauses the
    /// monitor automatically when the app is backgrounded, but we
    /// call this explicitly for symmetry).
    func stop() {
        monitor.cancel()
    }
}
