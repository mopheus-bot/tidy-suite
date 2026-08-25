//
//  OfflineCacheIntegration.swift
//  Tidy Crew
//
//  v2 M4 iOS Scanner Session 2d (2026-08-23) — the wiring singleton
//  that ties the cache + queue + network monitor together. Lives at
//  the app root as `OfflineCacheIntegration.shared`, injected into
//  the views that need it as an `@EnvironmentObject`.
//
//  Responsibilities:
//   - Read-through cache: views call `readWithFallback` to get a
//     cached value (or fall back to the network).
//   - Write-through queue: views enqueue writes on failure (so
//     the user gets a "Will sync when online" UX instead of an
//     error).
//   - Auto-flush on connectivity: when the NetworkMonitor flips
//     offline → online, kick off a queue drain.
//   - Manual retry: the user can tap "Retry now" on the banner to
//     drain the queue immediately.
//
//  See docs/M4-IOS-AR-MOBILE.md §2.4 for the spec.
//

import Foundation
import Combine

@MainActor
final class OfflineCacheIntegration: ObservableObject, OfflineCacheModule {

    static let shared = OfflineCacheIntegration()

    let cache: CacheStore
    let queue: EventQueue
    let monitor: NetworkMonitor
    let flusher: QueueFlusher

    /// @Published for SwiftUI views that want to observe the
    /// queue count (e.g., the ConnectivityBanner's "N changes
    /// pending" text).
    @Published private(set) var pendingCount: Int = 0

    /// @Published for the ConnectivityBanner. Mirrors
    /// `monitor.isOnline` (we observe it + forward it).
    @Published private(set) var isOnlineState: Bool = true

    private var cancellables: Set<AnyCancellable> = []

    init() {
        self.cache = CacheStore()
        self.queue = EventQueue()
        self.monitor = NetworkMonitor()
        self.flusher = QueueFlusher(queue: queue)
        // Observe the network monitor + update isOnline + drain
        // the queue when we transition offline → online.
        monitor.$isOnline
            .sink { [weak self] online in
                guard let self = self else { return }
                Task { @MainActor in
                    self.isOnlineState = online
                    if online {
                        _ = await self.flusher.drain()
                        self.pendingCount = await self.queue.count()
                    }
                }
            }
            .store(in: &cancellables)
    }

    /// Start the network monitor + the initial queue drain (on
    /// app startup). Called by TidyCrewApp on init.
    func start() {
        monitor.start()
        Task {
            // Reset any inflight events from a previous session
            // + drain whatever's ready.
            await queue.resetInflight()
            _ = await flusher.drain()
            pendingCount = await queue.count()
        }
    }

    // MARK: - OfflineCacheModule

    func read<T: Codable>(_ key: CacheKey, as type: T.Type) async -> (value: T, envelope: CacheEnvelope)? {
        return await cache.read(key, as: type)
    }

    func write<T: Codable>(_ value: T, forKey key: CacheKey) async {
        await cache.write(value, forKey: key)
    }

    func readWithFallback<T: Codable>(_ key: CacheKey, as type: T.Type) async throws -> (value: T, envelope: CacheEnvelope)? {
        return await cache.read(key, as: type)
    }

    func enqueueWrite(_ event: QueuedEventPayload) async throws -> QueuedEvent {
        let queued = try await queue.enqueue(event)
        pendingCount = await queue.count()
        return queued
    }

    func drainQueue() async -> (succeeded: Int, failed: Int) {
        let result = await flusher.drain()
        pendingCount = await queue.count()
        return result
    }

    func retryDeadLetter(_ eventId: UUID) async throws -> Bool {
        let did = try await flusher.retryDeadLetter(eventId)
        pendingCount = await queue.count()
        return did
    }

    func clearAll() async {
        await cache.clearAll()
        // Clear the queue too — sign out means we don't want any
        // pending writes.
        let allEvents = await queue.all()
        for event in allEvents {
            await queue.remove(event.id)
        }
        pendingCount = 0
    }

    func clearOrgScoped() async {
        await cache.clearOrgScoped()
        // The queue itself isn't org-scoped — the events reference
        // org IDs but we keep them (the user might switch back).
        pendingCount = await queue.count()
    }

    func pendingEventCount() async -> Int {
        return await queue.count()
    }

    var isOnline: Bool {
        get async { isOnlineState }
    }
}
