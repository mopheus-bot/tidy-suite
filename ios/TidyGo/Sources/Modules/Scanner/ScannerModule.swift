//
//  ScannerModule.swift
//  Tidy Go
//
//  The Scanner module's protocol + data models. Per M4 spec §1.2,
//  every native module is designed protocol-first so a v2 React Native
//  port can wrap the Swift code via the RN bridge without rewriting.
//
//  See docs/M4-IOS-AR-MOBILE.md §1.2 for the protocol design rationale.
//

import Foundation

// MARK: - Scanner Module Protocol

/// The contract for the AR room scanner. Implementations include
/// ARScannerCoordinator (v1, native ARKit + RoomPlan) and the v2
/// React Native wrapper that delegates to the same Swift implementation.
///
/// In v1, the ARScannerView UIViewController calls into
/// ARScannerCoordinator.scanRoom() (added in W5+). For the W4 spike,
/// the ARScannerView returns a ScanResult directly via its callback.
protocol ScannerModule {
    /// Launch an AR room capture session and return the result.
    /// Throws on capture failure (user denied camera, device not LiDAR,
    /// capture session crashed, etc.).
    func scanRoom() async throws -> ScanResult
}

// MARK: - Scan Result Models

/// The result of an AR room scan. Returned by ScannerModule.scanRoom()
/// and serialized to JSON when posting to /api/buildings/:id/measurements
/// (crew role) or /api/bid-drafts/:id/measurements (office role).
struct ScanResult: Codable, Equatable, Identifiable {
    /// Stable identity for SwiftUI's `.sheet(item:)` and
    /// `ForEach` loops. We use `capturedAt` as the ID (it has
    /// microsecond precision so two scans in the same session
    /// produce different IDs).
    var id: Date { capturedAt }
    /// Total floor area in square feet, summed across all floor surfaces.
    /// Total floor area in square feet, summed across all floor surfaces.
    let totalSqft: Double

    /// Per-room dimensions. Empty in v1.1; populated in v1.2.
    let rooms: [Room]

    /// Surface breakdown by category (carpet, hardwood, tile, other).
    let surfaces: [Surface]

    /// v2 M5 (2026-08-28) — the scan captures more than just floors.
    /// These counts let the bid form show a meaningful summary banner
    /// even when no floor surfaces came through (e.g. operator scanned
    /// walls + doors only, which is a common partial-scan pattern).
    /// Without these the form opened blank because the only surfaces
    /// it knew about were `room.floors`-derived.
    let wallCount: Int
    let doorCount: Int
    let windowCount: Int
    let openingCount: Int

    /// When the scan was captured.
    let capturedAt: Date

    /// The R2 key for the .usdz file (the 3D room capture). Populated
    /// after the R2 upload completes. Nil for the W4 spike (no upload).
    var r2Key: String?
}

/// Per-room dimensions from a RoomPlan scan. Empty in v1 of the
/// iOS app (per M4 spec — per-room detection ships in v1.1).
///
/// v2 M4 iOS Scanner Session 2b (2026-08-23) — renamed from
/// `ScannedRoom` to `Room` to consolidate with the Session 2a
/// model `MeasurementRoom` (they have identical shapes; Session 2b
/// uses `Room` as the canonical name). The old `ScannedRoom` name
/// was a duplicate that broke Session 2a (the Models.swift copy
/// was renamed `MeasurementRoom` to avoid the conflict).
struct Room: Codable, Equatable {
    let label: String
    let lengthM: Double
    let widthM: Double
    let heightM: Double
    let sqft: Double
}

/// Surface breakdown from a RoomPlan scan. One of:
/// "carpet" | "hardwood" | "tile" | "other" | "floor".
///
/// v2 M4 iOS Scanner Session 2b (2026-08-23) — renamed from
/// `ScannedSurface` to `Surface` (consolidation with the Session 2a
/// model `MeasurementSurface`).
struct Surface: Codable, Equatable {
    /// One of: "carpet" | "hardwood" | "tile" | "other" | "floor"
    let category: String
    let sqft: Double
}
