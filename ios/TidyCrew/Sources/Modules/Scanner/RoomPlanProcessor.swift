//
//  RoomPlanProcessor.swift
//  Tidy Crew
//
//  Converts Apple's RoomPlan CapturedRoom into a ScanResult. Computes the
//  total floor area in square feet, breaks down the area by surface
//  category (carpet, hardwood, tile, other), and prepares the result for
//  the Scanner tab UI + the future /api/buildings/:id/measurements POST.
//
//  See docs/M4-IOS-AR-MOBILE.md §2.1 for the wedge details.
//

import Foundation
import RoomPlan

enum RoomPlanProcessor {
    /// Process a captured room and return a ScanResult.
    ///
    /// The computation is:
    ///   1. Iterate over room.floors (each floor surface).
    ///   2. For each surface, compute the area in square meters from the
    ///      dimensions (x = width, z = length, in meters).
    ///   3. Convert m² to sqft: 1 m² = 10.7639 sqft.
    ///   4. Sum across all floor surfaces for the total.
    ///   5. Group by surface category for the breakdown.
    static func process(_ room: CapturedRoom) -> ScanResult {
        var totalSqftM2: Double = 0
        var categoryAreas: [String: Double] = [:]

        for surface in room.floors {
            // dimensions is simd_float3: x=width, y=height, z=length (meters)
            // Floor area = width × length
            let areaM2 = Double(surface.dimensions.x) * Double(surface.dimensions.z)
            totalSqftM2 += areaM2

            let category = categoryName(surface.category)
            categoryAreas[category, default: 0] += areaM2
        }

        let surfaces: [Surface] = categoryAreas
            .map { Surface(category: $0.key, sqft: $0.value * 10.7639) }
            .sorted { $0.sqft > $1.sqft }  // largest category first

        return ScanResult(
            totalSqft: totalSqftM2 * 10.7639,
            rooms: [],  // per-room breakdown deferred to v1.1
            surfaces: surfaces,
            capturedAt: Date(),
            r2Key: nil  // R2 upload deferred to W5+
        )
    }

    /// Map RoomPlan's surface category enum to a stable string for
    /// JSON serialization. In iOS 17+ the cases are: .wall, .opening,
    /// .window, .door(isOpen:), .floor. Since we only iterate over
    /// `room.floors` (which are all .floor), the per-surface breakdown
    /// will be a single "floor" entry. Future versions can iterate
    /// over room.sections (iOS 17+) for per-room material detection.
    private static func categoryName(_ category: CapturedRoom.Surface.Category) -> String {
        switch category {
        case .floor: return "floor"
        case .wall: return "wall"
        case .window: return "window"
        case .opening: return "opening"
        case .door: return "door"
        @unknown default: return "other"
        }
    }
}
