//
//  OfflineCacheModule.swift
//  Tidy Crew
//
//  v2 M4 iOS Scanner Session 2d (2026-08-23) — the protocol-first
//  offline-cache contract (per M4 spec §1.2 for the v2 React Native
//  port). Three methods cover the full read-cache + write-queue
//  surface; the OfflineCacheIntegration is the v1 implementation.
//
//  See docs/M4-IOS-AR-MOBILE.md §2.4 for the spec.
//

import Foundation

/// The protocol-first offline-cache contract. Implementations:
///   - OfflineCacheIntegration.swift — the v1 implementation (singleton)
///   - v2 React Native — the v2 RN-bridge-wrapped impl
///
/// **Read path:** `readWithFallback(_:as:)` returns the cached value
/// if present, else throws (the caller falls through to the network).
/// If the network also fails, the caller surfaces the cached value
/// + a "Showing cached data" banner.
///
/// **Write path:** the caller's `send(...)` / `clockIn(...)` / etc.
/// call wraps the network call. On success, the response is cached.
/// On failure, the request is enqueued for later flush. The caller
/// never sees the offline state — it gets the queued event's ID + a
/// "Will sync when you're back online" status.
protocol OfflineCacheModule {
    /// Try to read a cached value. Returns nil if no entry exists
    /// (or if the entry is corrupt / schema-incompatible).
    func read<T: Codable>(_ key: CacheKey, as type: T.Type) async -> (value: T, envelope: CacheEnvelope)?

    /// Write a value to the cache. The next `read(_:as:)` for the
    /// same key returns this value.
    func write<T: Codable>(_ value: T, forKey key: CacheKey) async

    /// Read a cached value with fallback. If a cached entry exists,
    /// returns it. If not, throws (the caller should then try the
    /// network). The cached entry's TTL is NOT checked here — the
    /// caller decides whether to revalidate based on the envelope's
    /// `expiresAt`.
    func readWithFallback<T: Codable>(_ key: CacheKey, as type: T.Type) async throws -> (value: T, envelope: CacheEnvelope)?

    /// Enqueue a write for offline processing. The event is added
    /// to the queue + persisted to disk. The flusher will retry
    /// the write when connectivity returns.
    func enqueueWrite(_ event: QueuedEventPayload) async throws -> QueuedEvent

    /// Drain all ready events (FIFO). Returns (succeeded, failed).
    /// Called automatically when the network transitions offline
    /// → online + on app startup + on user "Retry now" tap.
    func drainQueue() async -> (succeeded: Int, failed: Int)

    /// Manually retry a single dead-letter event. Resets its
    /// retryCount to 0 + sets state to pending + drains the queue.
    func retryDeadLetter(_ eventId: UUID) async throws -> Bool

    /// Clear all cache entries + all queued events. Called on
    /// sign-out.
    func clearAll() async

    /// Clear the org-scoped cache entries only. Called on org switch.
    func clearOrgScoped() async

    /// The number of pending events (across all states). Drives
    /// the ConnectivityBanner's "N changes pending" text.
    func pendingEventCount() async -> Int

    /// The current connectivity state. True = online (NWPathMonitor
    /// reports `.satisfied`). False = offline.
    var isOnline: Bool { get async }
}
