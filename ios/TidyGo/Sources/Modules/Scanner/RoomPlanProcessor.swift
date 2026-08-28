//
//  RoomPlanProcessor.swift
//  Tidy Go
//
//  Converts Apple's RoomPlan CapturedRoom into a ScanResult. Computes
//  the per-room dimensions + sqft (the billable unit — the bid
//  calculator charges per room), the total floor area in square
//  feet, and the per-surface material breakdown (carpet, hardwood,
//  tile, other) for the bid's pricing hints.
//
//  See docs/M4-IOS-AR-MOBILE.md §2.1 for the wedge details.
//

import Foundation
import RoomPlan

enum RoomPlanProcessor {
    /// Process a captured room and return a ScanResult.
    ///
    /// The computation is:
    ///   1. Each contiguous floor surface becomes a "room" for
    ///      billing purposes. The bid model separates rooms from
    ///      cleanings, so we need per-room dimensions + sqft (not
    ///      just the total). In v1 we accept the SDK's floor
    ///      surfaces as the room proxy: a real L-shaped room is 2+
    ///      floor surfaces → 2+ rooms. The bid model can split them
    ///      later. iOS 17+ `room.sections` would give us labeled
    ///      sections (kitchen, bedroom, etc.) but no per-section
    ///      sqft, so it's not a direct upgrade.
    ///   2. For each floor surface, compute the area in m² from
    ///      the bounding-box dimensions (x = width, z = length, in
    ///      meters). Convert to sqft: 1 m² = 10.7639 sqft.
    ///   3. Sum across all floor surfaces for the total sqft.
    ///   4. Build the per-room `rooms[]` array (label + dimensions +
    ///      sqft). The label is "Room 1", "Room 2", etc. — a real
    ///      label like "Bedroom" requires `room.sections` (iOS 17+)
    ///      + a per-section area computation, deferred for v1.1.
    ///   5. Group all floor surfaces by material category for the
    ///      surfaces breakdown (carpet / hardwood / tile / other).
    static func process(_ room: CapturedRoom) -> ScanResult {
        // ---- Per-room breakdown (each floor surface = a "room") ----
        let rooms: [Room] = room.floors.enumerated().map { (idx, surface) in
            let widthM = Double(surface.dimensions.x)
            let lengthM = Double(surface.dimensions.z)
            let heightM = Double(surface.dimensions.y)
            let areaSqft = widthM * lengthM * 10.7639
            return Room(
                label: "Room \(idx + 1)",
                lengthM: lengthM,
                widthM: widthM,
                heightM: heightM,
                sqft: areaSqft
            )
        }
        let totalSqft = rooms.reduce(0) { $0 + $1.sqft }

        // ---- Per-surface material breakdown ----
        var categoryAreas: [String: Double] = [:]
        for surface in room.floors {
            let areaM2 = Double(surface.dimensions.x) * Double(surface.dimensions.z)
            let category = categoryName(surface.category)
            categoryAreas[category, default: 0] += areaM2
        }
        let surfaces: [Surface] = categoryAreas
            .map { Surface(category: $0.key, sqft: $0.value * 10.7639) }
            .sorted { $0.sqft > $1.sqft }  // largest category first

        return ScanResult(
            totalSqft: totalSqft,
            rooms: rooms,
            surfaces: surfaces,
            capturedAt: Date(),
            r2Key: nil
        )
    }

    /// Map RoomPlan's surface category enum to a stable string for
    /// JSON serialization.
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
