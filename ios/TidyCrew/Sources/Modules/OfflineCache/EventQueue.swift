//
//  EventQueue.swift
//  Tidy Crew
//
//  v2 M4 iOS Scanner Session 2d (2026-08-23) — the FIFO write
//  queue. One QueuedEvent per file in the offline-queue/ directory.
//  Events are drained serially by the QueueFlusher. On failure
//  the event's retryCount increments + nextRetryAt is bumped via
//  exponential backoff (see QueuedEvent.retryBackoffSeconds).
//
//  State transitions (driven by QueueFlusher):
//    pending → inflight → (success) [file deleted]
//                          | (failure) → pending with nextRetryAt + retryCount++
//                                       → deadLetter when retryCount >= maxRetries
//
//  See docs/M4-IOS-AR-MOBILE.md §2.4 for the queue design.
//

import Foundation

/// The on-disk write queue. One QueuedEvent per file in the
/// offline-queue/ directory (sibling to the cache directory).
///
/// **Concurrency:** the queue is drained SERIALLY by the
/// QueueFlusher (one event at a time). This avoids race conditions
/// where two events target the same measurement + simplifies the
/// retry logic. For v1's volume (1-3 photos per scan, max ~5 scans
/// per day) the serial drain is fine.
actor EventQueue {

    /// The directory where queue files live. `~/Library/Caches/<bundle-id>/offline-queue/`.
    private let directory: URL

    /// The current events (cached in memory after the first load
    /// — we don't want to hit the disk on every `peek` call).
    /// `nil` until the first `loadAll()` call.
    private var events: [QueuedEvent]?

    init(directoryName: String = "offline-queue") {
        let caches = FileManager.default.urls(for: .cachesDirectory, in: .userDomainMask).first
        let baseDir = caches ?? FileManager.default.temporaryDirectory
        self.directory = baseDir.appendingPathComponent(directoryName, isDirectory: true)
        try? FileManager.default.createDirectory(at: self.directory, withIntermediateDirectories: true)
    }

    // MARK: - Public API

    /// Enqueue a new event. Writes it to disk + adds to the
    /// in-memory cache. The `nextRetryAt` is set to "now" so the
    /// next flush attempts it immediately.
    func enqueue(_ payload: QueuedEventPayload) async throws -> QueuedEvent {
        let now = Date()
        let event = QueuedEvent(
            id: UUID(),
            enqueuedAt: now,
            nextRetryAt: now,
            retryCount: 0,
            state: .pending,
            event: payload
        )
        try await writeToDisk(event)
        if events != nil { events!.append(event) }
        return event
    }

    /// All events in the queue (across all states). Loads from disk
    /// on first call; subsequent calls return the in-memory cache.
    func all() async -> [QueuedEvent] {
        if events == nil { await loadAll() }
        return events ?? []
    }

    /// Pending events ready to be processed (state=pending OR
    /// state=inflight from a previous attempt, AND nextRetryAt <=
    /// now). Returns them sorted by enqueuedAt (FIFO).
    func readyEvents(now: Date = Date()) async -> [QueuedEvent] {
        let allEvents = await all()
        return allEvents
            .filter { $0.state == .pending && $0.nextRetryAt <= now }
            .sorted { $0.enqueuedAt < $1.enqueuedAt }
    }

    /// All events in the dead-letter state (failed 5 retries).
    /// Surfaces in the UI as the "Failed to sync" rows.
    func deadLetters() async -> [QueuedEvent] {
        return (await all()).filter { $0.state == .deadLetter }
    }

    /// Mark an event as currently being processed (called by the
    /// flusher right before firing the request). On crash mid-
    /// request, the event stays `inflight` forever — the next
    /// flusher run resets `inflight` events to `pending` on startup.
    func markInflight(_ eventId: UUID) async {
        guard var idx = events?.firstIndex(where: { $0.id == eventId }) else { return }
        events![idx].state = .inflight
        try? await writeToDisk(events![idx])
    }

    /// Mark an event as successfully flushed (called by the flusher
    /// after a 2xx response). Removes the file + the in-memory entry.
    func markDone(_ eventId: UUID) async {
        events?.removeAll { $0.id == eventId }
        let url = directory.appendingPathComponent("\(eventId).json")
        try? FileManager.default.removeItem(at: url)
    }

    /// Mark an event as failed this attempt. Increments retryCount +
    /// bumps nextRetryAt via exponential backoff. If the new
    /// retryCount >= maxRetries, moves the event to deadLetter.
    /// Returns the updated event (or nil if not found).
    @discardableResult
    func markFailure(_ eventId: UUID) async -> QueuedEvent? {
        guard var idx = events?.firstIndex(where: { $0.id == eventId }) else { return nil }
        var event = events![idx]
        event.retryCount += 1
        if event.retryCount >= QueuedEvent.maxRetries {
            event.state = .deadLetter
        } else {
            event.state = .pending
            // Use the retry-backoff schedule. `nextRetryAt` is the
            // BASELINE; the actual next attempt is `nextRetryAt +
            // backoffSeconds[retryCount]`. We set the baseline to
            // `now` so the schedule starts fresh from this failure.
            event.nextRetryAt = Date()
        }
        events![idx] = event
        try? await writeToDisk(event)
        return event
    }

    /// Reset any `inflight` events to `pending`. Called on app
    /// startup (the previous session might have crashed mid-flush,
    /// leaving events stuck `infllight`).
    func resetInflight() async {
        await loadAll()
        guard let idxs = events?.indices.filter({ events![$0].state == .inflight }) else { return }
        for idx in idxs {
            events![idx].state = .pending
            try? await writeToDisk(events![idx])
        }
    }

    /// Remove an event from the queue (called when the user
    /// manually retries a dead-letter event that succeeds, OR when
    /// the user explicitly dismisses a failed event from the UI).
    func remove(_ eventId: UUID) async {
        events?.removeAll { $0.id == eventId }
        let url = directory.appendingPathComponent("\(eventId).json")
        try? FileManager.default.removeItem(at: url)
    }

    /// The number of events in the queue (pending + inflight +
    /// deadLetter). Used by the ConnectivityBanner's "N changes
    /// pending" text.
    func count() async -> Int {
        return (await all()).count
    }

    // MARK: - Disk I/O

    /// Load all events from disk into memory. Called lazily on
    /// the first `all()` / `readyEvents()` / `deadLetters()` call.
    private func loadAll() async {
        let urls = (try? FileManager.default.contentsOfDirectory(at: directory, includingPropertiesForKeys: nil)) ?? []
        var loaded: [QueuedEvent] = []
        for url in urls where url.pathExtension == "json" {
            guard let data = try? Data(contentsOf: url),
                  let event = try? JSONDecoder().decode(QueuedEvent.self, from: data) else {
                continue
            }
            loaded.append(event)
        }
        // Sort by enqueuedAt (FIFO).
        loaded.sort { $0.enqueuedAt < $1.enqueuedAt }
        events = loaded
    }

    /// Write an event to disk atomically (write-to-temp + rename).
    private func writeToDisk(_ event: QueuedEvent) async throws {
        let url = directory.appendingPathComponent("\(event.id).json")
        let data = try JSONEncoder().encode(event)
        let tempURL = url.appendingPathExtension("tmp")
        try data.write(to: tempURL, options: .atomic)
        if FileManager.default.fileExists(atPath: url.path) {
            _ = try FileManager.default.replaceItemAt(url, withItemAt: tempURL)
        } else {
            try FileManager.default.moveItem(at: tempURL, to: url)
        }
    }
}
