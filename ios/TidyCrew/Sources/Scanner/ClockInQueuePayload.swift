//
//  ClockInQueuePayload.swift
//  Tidy Crew
//
//  v2 M4 iOS Scanner Session 2d (2026-08-23) — the JSON-decodable
//  shape used when enqueueing a clock-in for offline processing.
//  Mirrors the backend's clock-in body validator in
//  app/src/routes/crew.ts.
//

import Foundation

/// The clock-in body that's encoded + base64'd into a
/// QueuedEventPayload.clockIn. The flusher decodes this + calls
/// TidyAPIClient.clockIn(...) with the decoded fields.
struct ClockInQueuePayload: Codable {
    let lat: Double
    let lng: Double
    let buildingId: String?
    let scheduleEntryId: String?
    let notes: String?
    /// When the clock-in was attempted (device clock), as unix-ms.
    let capturedAtMillis: Int64
}
