//
//  USDZExporter.swift
//  Tidy Crew
//
//  v2 M4 iOS Scanner Session 2c (2026-08-23) — exports the
//  CapturedRoom (from a finished AR scan session) to a .usdz file
//  in the app's temp directory, then hands the bytes to the
//  caller for upload via TidyAPIClient.uploadUSDZ(...).
//
//  Apple's RoomPlan API: `CapturedRoom.export(to: URL)` (iOS 16+)
//  writes the 3D model + the room metadata + the surface breakdown
//  to a .usdz file at the given URL. The .usdz is then uploaded
//  to R2 (tidy-scans bucket) via the new
//  PUT /api/buildings/:id/measurements/:measurementId/usdz
//  endpoint.
//
//  See docs/M4-IOS-AR-MOBILE.md §2.1 for the wedge context.
//

import Foundation
import RoomPlan

enum USDZExportError: LocalizedError {
    case exportFailed(String)
    case fileReadFailed

    var errorDescription: String? {
        switch self {
        case .exportFailed(let message):
            return "Failed to export the 3D model: \(message)"
        case .fileReadFailed:
            return "Couldn't read the exported .usdz file."
        }
    }
}

enum USDZExporter {

    /// Export the CapturedRoom to a .usdz file in the app's temp
    /// directory. Returns the raw bytes ready for upload.
    ///
    /// Apple's `CapturedRoom.export(to:)` writes the file
    /// synchronously on the calling thread. For a typical
    /// multi-room scan, the export takes ~1-2 seconds + the
    /// resulting .usdz is 5-50MB depending on room count.
    ///
    /// The caller is responsible for the upload — this function
    /// does NOT touch the network. After upload (or on failure),
    /// the caller should delete the temp file to free disk space.
    static func export(_ room: CapturedRoom) async throws -> Data {
        // Create a unique temp URL for this export. RoomPlan's
        // export(to:) takes a URL — it writes the .usdz file there.
        let tempDir = FileManager.default.temporaryDirectory
        let fileName = "scan-\(UUID().uuidString).usdz"
        let tempURL = tempDir.appendingPathComponent(fileName)

        // Apple's export API is synchronous on the calling thread.
        // RoomCaptureSession docs say export can take a few
        // seconds — we run it on a background thread to avoid
        // blocking the UI.
        return try await Task.detached(priority: .userInitiated) {
            // Remove any existing file at the path (the export
            // errors if the file already exists).
            try? FileManager.default.removeItem(at: tempURL)

            // Export. The closure captures `room` by reference;
            // CapturedRoom is a value type so it's a copy.
            do {
                try room.export(to: tempURL)
            } catch {
                // Surface the underlying error message.
                throw USDZExportError.exportFailed(error.localizedDescription)
            }

            // Read the bytes back. Foundation's Data(contentsOf:)
            // throws if the read fails.
            do {
                return try Data(contentsOf: tempURL)
            } catch {
                throw USDZExportError.fileReadFailed
            }
        }.value
    }

    /// Delete the temp .usdz file after a successful upload (or a
    /// permanent failure). Best-effort — the OS will clean up the
    /// temp dir eventually.
    static func cleanup(tempFileName: String) {
        let tempDir = FileManager.default.temporaryDirectory
        let tempURL = tempDir.appendingPathComponent(tempFileName)
        try? FileManager.default.removeItem(at: tempURL)
    }
}
