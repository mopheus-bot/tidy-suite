//
//  QueuedEvent.swift
//  Tidy Crew
//
//  v2 M4 iOS Scanner Session 2d (2026-08-23) — the typed write
//  queue event. Codable enum with cases for each offline-safe
//  write endpoint. Each event carries enough state to re-fire the
//  request on flush.
//
//  See docs/M4-IOS-AR-MOBILE.md §2.4 + the Session 2d plan §1.2
//  for the queue design.
//

import Foundation

/// The state of a queued event. Drives the EventQueue's drain logic.
enum QueuedEventState: String, Codable {
    /// Waiting to be tried or retried (idle in the queue).
    case pending
    /// Currently being processed by the flusher.
    case inflight
    /// Failed all retries; the user must manually re-trigger.
    case deadLetter
}

/// A single write request that was queued for offline processing.
/// The `payloadBase64` carries the JSON-encoded body for the request
/// (base64'd so the envelope itself stays JSON-parseable for
/// debugging).
///
/// Each event corresponds to one backend write call. The flusher
/// re-fires the call by calling the corresponding TidyAPIClient
/// method.
struct QueuedEvent: Codable, Identifiable {
    /// Unique event ID (UUID). Used as the filename in the queue
    /// directory so we can update + delete events atomically.
    let id: UUID

    /// When the event was first enqueued. Used for FIFO ordering.
    let enqueuedAt: Date

    /// When the next retry attempt should fire. Updated on each
    /// failure with exponential backoff.
    var nextRetryAt: Date

    /// Number of times we've tried to flush this event. When it
    /// reaches `maxRetries`, the event moves to `deadLetter`.
    var retryCount: Int

    /// The current state. `pending` until the flusher picks it up
    /// → `inflight` → either removed (success) or back to `pending`
    /// with `nextRetryAt` updated (failure) or `deadLetter` (5 fails).
    var state: QueuedEventState

    /// The actual event payload. One case per offline-safe write.
    let event: QueuedEventPayload

    /// The max retries before the event moves to deadLetter.
    /// Per the Session 2d plan §1.2.
    static let maxRetries: Int = 5

    /// Exponential backoff schedule: 1s, 5s, 30s, 5m, 30m. After
    /// `maxRetries` retries the event moves to `deadLetter`.
    static let retryBackoffSeconds: [TimeInterval] = [
        1,        // retry 1
        5,        // retry 2
        30,       // retry 3
        5 * 60,   // retry 4
        30 * 60,  // retry 5
    ]

    /// Compute the next retry time based on the current retry count.
    /// Returns `Date.distantFuture` if the event has exhausted its
    /// retries (the flusher checks for this to detect dead-letter).
    func nextRetryDate() -> Date {
        guard retryCount < Self.retryBackoffSeconds.count else {
            return Date.distantFuture
        }
        let delay = Self.retryBackoffSeconds[retryCount]
        return nextRetryAt.addingTimeInterval(delay)
    }
}

/// The actual event payload. One case per offline-safe write
/// endpoint. Each case carries the parameters needed to re-fire
/// the request (the flusher reconstructs the URLRequest from these).
enum QueuedEventPayload: Codable {
    /// POST /api/buildings/:id/measurements
    /// Body: CreateMeasurementBody
    case createMeasurement(
        buildingId: String,
        payloadBase64: String,
        capturedAtMillis: Int64  // for ordering + display
    )

    /// POST /api/scans/:measurementId/photos (initiate) +
    /// PUT /api/scans/:measurementId/photos/:photoId/upload +
    /// POST /api/scans/:measurementId/photos/:photoId/commit
    /// Carries the JPEG bytes (base64-encoded) + the kind + the
    /// content type + the size. The flusher runs the 3-call
    /// CameraUpload.upload(...) flow.
    case createPhoto(
        measurementId: String,
        kind: String,
        contentType: String,
        sizeBytes: Int,
        capturedAtMillis: Int64,
        payloadBase64: String  // the JPEG bytes
    )

    /// PUT /api/buildings/:id/measurements/:measurementId/usdz
    /// Carries the .usdz bytes (base64-encoded).
    case uploadUSDZ(
        buildingId: String,
        measurementId: String,
        payloadBase64: String
    )

    /// POST /api/crew/clock-in
    /// Body: { lat, lng, buildingId, scheduleEntryId, notes }
    case clockIn(
        payloadBase64: String,
        capturedAtMillis: Int64
    )

    /// POST /api/crew/clock-in/override
    /// Body: { lat, lng, buildingId, scheduleEntryId, notes, softOverrideToken }
    case clockInOverride(
        payloadBase64: String,
        capturedAtMillis: Int64
    )

    /// A human-readable summary of the event (for the UI's
    /// "You're offline — N changes pending" banner).
    var summary: String {
        switch self {
        case .createMeasurement:
            return "Save measurement"
        case .createPhoto:
            return "Upload photo"
        case .uploadUSDZ:
            return "Upload 3D model"
        case .clockIn:
            return "Clock in"
        case .clockInOverride:
            return "Clock in (override)"
        }
    }
}
