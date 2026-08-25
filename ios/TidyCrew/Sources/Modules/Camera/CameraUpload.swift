//
//  CameraUpload.swift
//  Tidy Crew
//
//  v2 M4 iOS Scanner Session 2c (2026-08-23) — the R2 upload path
//  for a captured photo. Wraps the 3-call flow defined on the
//  backend's scan_photos routes:
//
//   1. POST /api/scans/:measurementId/photos { kind, contentType,
//      sizeBytes, capturedAt, lat?, lng? }
//        → 201 with { photoId, uploadUrl, r2Key, expiresAt }
//   2. PUT /api/scans/:measurementId/photos/:photoId/upload
//      (raw JPEG bytes in the body, Content-Type: image/jpeg)
//        → 200 with { photoId, r2Key, status: 'uploaded' }
//   3. POST /api/scans/:measurementId/photos/:photoId/commit
//      { status: 'uploaded' }
//        → 200 with { photoId, status: 'uploaded' }
//
//  On any failure, throws an `APIError` with the backend's error
//  envelope parsed. The caller (SaveScanSheet) surfaces the error
//  inline.
//

import Foundation
import UIKit

enum CameraUpload {

    /// The kind of photo. Per the schema's `scan_photos.kind`
    /// enum (Session 1): 'before_scan' | 'during_scan' |
    /// 'after_scan' | 'detail'. The 2c save sheet uses 'detail'
    /// for all photos (no per-photo kind picker in 2c — that's
    /// a future polish item).
    enum Kind: String {
        case detail
    }

    /// Upload a single photo to the backend. The 3-call flow
    /// returns the final `photoId` + `r2Key` on success.
    ///
    /// On failure, throws an `APIError`. The SaveScanSheet catches
    /// the error + surfaces it inline (no auto-retry — 2d's offline
    /// queue handles that path).
    static func upload(
        measurementId: String,
        photo: CapturedPhoto,
        kind: Kind = .detail
    ) async throws -> UploadedPhoto {
        // Step 1: initiate. The backend creates the row in
        // scan_photos with status='pending' + returns the
        // uploadUrl + r2Key (the row's expected R2 location).
        let initiateResp = try await TidyAPIClient.shared.send(
            .initiateScanPhoto(
                measurementId: measurementId,
                kind: kind.rawValue,
                capturedAt: photo.capturedAt,
                lat: photo.lat,
                lng: photo.lng,
                contentType: "image/jpeg",
                sizeBytes: photo.jpegData.count
            ),
            as: InitiateResponse.self
        )

        // Step 2: PUT the raw JPEG bytes. URLSession.upload(for:from:)
        // streams the bytes from memory (the photo is typically
        // 1-3MB JPEG — fits in memory fine).
        let url = TidyAPIClient.shared.baseURL
            .appendingPathComponent(initiateResp.uploadUrl)
        struct UploadResponse: Decodable {
            let ok: Bool
            let photoId: String
            let r2Key: String
            let status: String
        }
        let _ = try await TidyAPIClient.shared.uploadBytes(
            url: url,
            data: photo.jpegData,
            contentType: "image/jpeg",
            as: UploadResponse.self
        )

        // Step 3: commit. The backend flips status='uploaded'.
        // We use the Endpoint enum's clockIn-style approach —
        // actually wait, there's no commit endpoint in the Endpoint
        // enum yet (Session 2a didn't add it). Add it inline.
        let commitUrl = TidyAPIClient.shared.baseURL
            .appendingPathComponent("/api/scans/\(measurementId)/photos/\(initiateResp.photoId)/commit")
        struct CommitResponse: Decodable {
            let ok: Bool
            let photoId: String
            let status: String
        }
        // Build a POST request manually (the Endpoint enum doesn't
        // have a commit case in 2a — Session 2c could add it but
        // the inline call is cleaner).
        var request = URLRequest(url: commitUrl)
        request.httpMethod = "POST"
        request.setValue("application/json", forHTTPHeaderField: "Content-Type")
        request.httpMethod = "POST"
        request.setValue("TidyCrew-iOS/0.3.0", forHTTPHeaderField: "User-Agent")
        let body = try JSONSerialization.data(withJSONObject: ["status": "uploaded"])
        request.httpBody = body

        // Send via the client's URLSession (so cookies carry).
        // We use the client's data(for:) helper but inline since
        // we need access to the URLSession for cookies.
        let session = TidyAPIClient.shared.session
        let (data, response) = try await session.data(for: request)
        if let http = response as? HTTPURLResponse, !(200..<300).contains(http.statusCode) {
            // Try to parse the backend's error envelope.
            if let apiError = try? JSONDecoder().decode(APIError.self, from: data) {
                throw apiError
            }
            throw APIError(error: "http_\(http.statusCode)", message: nil, status: http.statusCode)
        }
        _ = try JSONDecoder().decode(CommitResponse.self, from: data)

        return UploadedPhoto(
            photoId: initiateResp.photoId,
            r2Key: initiateResp.r2Key,
            width: photo.width,
            height: photo.height,
            capturedAt: photo.capturedAt
        )
    }

    /// The response from POST /api/scans/:id/photos (initiate).
    /// Mirrors the existing ScanPhoto model's `signedUrl` field
    /// but adds the `uploadUrl` for the PUT step.
    private struct InitiateResponse: Decodable {
        let ok: Bool
        let photoId: String
        let uploadUrl: String
        let expiresAt: Date?
        let contentType: String
        let sizeBytes: Int
        let r2Key: String
    }
}

/// The final result of an upload — what's stored in the scan_photos
/// table after the 3-call flow completes successfully.
struct UploadedPhoto: Equatable {
    let photoId: String
    let r2Key: String
    let width: Int
    let height: Int
    let capturedAt: Date
}
