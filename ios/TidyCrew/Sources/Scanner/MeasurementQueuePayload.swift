//
//  MeasurementQueuePayload.swift
//  Tidy Crew
//
//  v2 M4 iOS Scanner Session 2d (2026-08-23) — the JSON-decodable
//  shape used when enqueueing a measurement save for offline
//  processing. The QueuedEventPayload stores this as base64-encoded
//  JSON (so the envelope itself stays JSON-parseable for debugging).
//
//  Mirrors the backend's CreateMeasurementBody validator in
//  app/src/routes/buildings.ts.
//

import Foundation

/// The measurement body that's encoded + base64'd into a
/// QueuedEventPayload.createMeasurement. The flusher decodes
/// this + calls TidyAPIClient.send(.createBuildingMeasurement(...))
/// with the decoded fields.
struct MeasurementQueuePayload: Codable {
    let totalSqft: Double
    let surfaces: [SurfacePayload]
    let rooms: [RoomPayload]
    /// When the measurement was captured (device clock), as unix-ms.
    let capturedAtMillis: Int64
    let r2UsdzKey: String?
    let notes: String?
}
