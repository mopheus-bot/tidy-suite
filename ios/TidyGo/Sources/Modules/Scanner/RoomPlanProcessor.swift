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
        var totalSqft = rooms.reduce(0) { $0 + $1.sqft }

        // v2 M5 (2026-08-28) — fallback for walls-only / partial scans.
        // RoomPlan sometimes detects a floor surface but reports its
        // dimensions as (0, 0, 0) — the floor was seen visually but
        // couldn't be measured. Without this fallback, the bid form
        // opened with "Scanned 0 sqft" and the operator had no idea
        // the scan had actually captured a room. When the floor
        // surfaces give us 0 area but we have walls, estimate the
        // floor footprint from the walls' bounding box (the walls
        // define the room's perimeter, so their positions give us a
        // reasonable approximation). Real device, iOS 17+.
        if totalSqft == 0 && !room.walls.isEmpty {
            totalSqft = estimateAreaFromWalls(room.walls)
        }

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

        // v2 M4 iOS M5.1b (2026-09-04) — per-surface metadata.
        // https://docs/M4-IOS-M5-CAPTURE-EVERYTHING.md §3
        // One entry per surface RoomPlan detected (walls, doors,
        // windows, openings, floors). Each carries the full
        // metadata: category + confidence + dimensions + transform +
        // polygonCorners (iOS 17+, for non-rectangular rooms) +
        // curve (iOS 17+, for atriums / rotundas) + completedEdges
        // + story + parentIdentifier. The wedge v2: polygon-accurate
        // sqft for L-shaped offices, atriums, rotundas.
        let capturedSurfaces = collectCapturedSurfaces(
            walls: room.walls,
            doors: room.doors,
            windows: room.windows,
            openings: room.openings,
            floors: room.floors
        )

        // Per-door state — one entry per door with its isOpen
        // boolean. M5.1b: we now know WHICH doors are open, not
        // just how many (the M5.1a `doorIsOpenCount` is the rollup).
        let doorStates: [DoorState] = room.doors.compactMap { door in
            if case .door(let isOpen) = door.category {
                return DoorState(id: door.identifier, isOpen: isOpen)
            }
            return nil
        }

        // Polygon-accurate sqft (sum of polygon areas across all
        // floor surfaces that have polygonCorners). Falls back to
        // the bounding-box approximation (totalSqft) when no
        // polygon corners are present. Nil when the scan didn't
        // capture floors.
        let polygonAccurateSqft = computePolygonAccurateSqft(
            capturedSurfaces: capturedSurfaces
        )

        return ScanResult(
            totalSqft: totalSqft,
            rooms: rooms,
            surfaces: surfaces,
            // v2 M5 (2026-08-28) — capture the non-floor surfaces too
            // so the bid form's scan-summary banner can show what was
            // actually scanned. Without these, a walls-only scan
            // (totalSqft=0, surfaces=[]) opened the bid form blank.
            wallCount: room.walls.count,
            doorCount: room.doors.count,
            windowCount: room.windows.count,
            openingCount: room.openings.count,
            capturedAt: Date(),
            r2Key: nil,
            // =================================================================
            // v2 M4 iOS M5.1a (2026-09-03) — "Capture everything" surface.
            // https://docs/M4-IOS-M5-CAPTURE-EVERYTHING.md §3
            // =================================================================
            capturedObjects: collectCapturedObjects(room.objects),
            sections: collectSections(room.sections),
            roomIdentifier: room.identifier,
            story: room.story,
            version: room.version,
            surfaceConfidence: computeSurfaceConfidence(
                walls: room.walls,
                floors: room.floors,
                doors: room.doors,
                windows: room.windows
            ),
            doorIsOpenCount: countDoorsOpen(room.doors),
            // =================================================================
            // v2 M4 iOS M5.1b (2026-09-04) — per-surface metadata.
            // =================================================================
            capturedSurfaces: capturedSurfaces,
            doorStates: doorStates,
            polygonAccurateSqft: polygonAccurateSqft
        )
    }

    /// v2 M4 iOS M5.1a (2026-09-03) — convert each RoomPlan Object
    /// (chair, table, sink, toilet, etc., 16 categories) to a
    /// `CapturedObject` for the wire format. Each carries its
    /// category + confidence + dimensions + transform + attributes
    /// (sub-type metadata — the wedge surface) + story + parentIdentifier.
    private static func collectCapturedObjects(_ objects: [CapturedRoom.Object]) -> [CapturedObject] {
        objects.map { object in
            // The category case name is the wire format value
            // (e.g. "chair", "sofa", "refrigerator"). Object.Category
            // is CaseIterable but doesn't conform to CapturedRoomAttribute
            // (the protocol that has shortIdentifier), so we use the
            // Swift case-name reflection.
            let categoryName = String(describing: object.category)
            // Dotted string form for attributes: "chair.dining" — the
            // category name + the attribute's shortIdentifier. The
            // attribute DOES conform to CapturedRoomAttribute, so it
            // has shortIdentifier (lowercase, e.g. "dining", "lShaped",
            // "rectangular", "cabinet").
            let attributeStrings = object.attributes.map { attribute -> String in
                "\(categoryName).\(attribute.shortIdentifier)"
            }
            return CapturedObject(
                id: object.identifier,
                category: categoryName,
                confidence: confidenceString(object.confidence),
                dimensions: SIMDLengths(
                    lengthM: Double(object.dimensions.x),
                    widthM: Double(object.dimensions.y),
                    heightM: Double(object.dimensions.z)
                ),
                transform: SIMDTransform(object.transform),
                attributes: attributeStrings,
                story: object.story,
                parentIdentifier: object.parentIdentifier
            )
        }
    }

    /// v2 M4 iOS M5.1a (2026-09-03) — convert each RoomPlan Section
    /// (kitchen, bedroom, etc., 6 labels) to a `CapturedSectionInfo`
    /// for the wire format. Drives per-room pricing in M5.3.
    private static func collectSections(_ sections: [CapturedRoom.Section]) -> [CapturedSectionInfo] {
        sections.map { section in
            // Section.Label's case names are the wire format values
            // (e.g. "kitchen", "bedroom", "livingRoom"). String(describing:)
            // gives the camelCase form which matches the enum's rawValue
            // since Section.Label is a String-rawValue enum.
            CapturedSectionInfo(
                label: section.label.rawValue,
                center: SIMD3DPoint(
                    x: Double(section.center.x),
                    y: Double(section.center.y),
                    z: Double(section.center.z)
                ),
                story: section.story
            )
        }
    }

    /// v2 M4 iOS M5.1a (2026-09-03) — count doors currently open.
    /// `Surface.Category.door(isOpen:)` carries a Bool that we were
    /// losing pre-M5.1a (we just counted doors). Now we capture the
    /// state for the cleaning-context signal.
    private static func countDoorsOpen(_ doors: [CapturedRoom.Surface]) -> Int {
        doors.filter { door in
            if case .door(let isOpen) = door.category { return isOpen }
            return false
        }.count
    }

    /// v2 M4 iOS M5.1b (2026-09-04) — collect every surface RoomPlan
    /// detected (walls + doors + windows + openings + floors) into
    /// a flat `[CapturedSurface]` array, with the full metadata:
    /// category, confidence, dimensions, transform, polygonCorners
    /// (iOS 17+), curve (iOS 17+), completedEdges, story,
    /// parentIdentifier. The wire format carries this as
    /// `captured_surfaces` on the measurement. The bid form's
    /// scan-summary banner reads it to show polygon-accurate
    /// sqft, curved-wall indicators, and per-surface confidence.
    private static func collectCapturedSurfaces(
        walls: [CapturedRoom.Surface],
        doors: [CapturedRoom.Surface],
        windows: [CapturedRoom.Surface],
        openings: [CapturedRoom.Surface],
        floors: [CapturedRoom.Surface]
    ) -> [CapturedSurface] {
        let all = walls + doors + windows + openings + floors
        return all.map { surface in
            convertSurface(surface)
        }
    }

    /// Convert a single `CapturedRoom.Surface` to `CapturedSurface`.
    /// The category is the wire-format string: "wall", "floor",
    /// "window", "opening", "door", "door_open", "door_closed". The
    /// door(isOpen:) variant is expanded to "door_open" /
    /// "door_closed" so the consumer can filter on the state
    /// without joining the `doorStates` array.
    private static func convertSurface(_ surface: CapturedRoom.Surface) -> CapturedSurface {
        let category: String
        if case .door(let isOpen) = surface.category {
            category = isOpen ? "door_open" : "door_closed"
        } else {
            category = categoryName(surface.category)
        }
        // polygonCorners is iOS 17+ only. `simd_float3` per corner
        // (x, y, z in meters in the room's coordinate system).
        let polygonCorners: [SIMD3DPoint] = surface.polygonCorners.map { corner in
            SIMD3DPoint(
                x: Double(corner.x),
                y: Double(corner.y),
                z: Double(corner.z)
            )
        }
        // Curve is iOS 17+ only. `Measurement<UnitAngle>` is
        // converted to radians for JSON portability (the unit is
        // the consumer's choice — radian is the math convention).
        let curve: CapturedSurfaceCurve? = surface.curve.map { c in
            CapturedSurfaceCurve(
                centerX: Double(c.center.x),
                centerY: Double(c.center.y),
                radius: Double(c.radius),
                startAngleRadians: c.startAngle.converted(to: .radians).value,
                endAngleRadians: c.endAngle.converted(to: .radians).value
            )
        }
        // completedEdges is a Set<Edge>. We serialize as an array
        // of lowercase string names.
        let completedEdges: [String] = surface.completedEdges.map { edge in
            switch edge {
            case .top: return "top"
            case .right: return "right"
            case .bottom: return "bottom"
            case .left: return "left"
            @unknown default: return "unknown"
            }
        }
        return CapturedSurface(
            id: surface.identifier,
            category: category,
            confidence: confidenceString(surface.confidence),
            dimensions: SIMDLengths(
                lengthM: Double(surface.dimensions.x),
                widthM: Double(surface.dimensions.y),
                heightM: Double(surface.dimensions.z)
            ),
            transform: SIMDTransform(surface.transform),
            polygonCorners: polygonCorners,
            curve: curve,
            completedEdges: completedEdges,
            story: surface.story,
            parentIdentifier: surface.parentIdentifier
        )
    }

    /// v2 M4 iOS M5.1b (2026-09-04) — sum the polygon-accurate area
    /// of all floor surfaces that have polygon corners. Returns
    /// nil when no floors have polygon data (fall back to the
    /// bounding-box `totalSqft`).
    private static func computePolygonAccurateSqft(
        capturedSurfaces: [CapturedSurface]
    ) -> Double? {
        let floorSurfaces = capturedSurfaces.filter { $0.category == "floor" }
        let polygonFloors = floorSurfaces.filter { $0.polygonCorners.count >= 3 }
        guard !polygonFloors.isEmpty else { return nil }
        return polygonFloors.reduce(0.0) { acc, surface in
            acc + surface.accurateSqft
        }
    }

    /// Map RoomPlan's `Confidence` enum to a stable lowercase string
    /// for JSON serialization. The wire format uses "high" / "medium" /
    /// "low"; the case names are capitalized.
    private static func confidenceString(_ confidence: CapturedRoom.Confidence) -> String {
        switch confidence {
        case .high: return "high"
        case .medium: return "medium"
        case .low: return "low"
        @unknown default: return "low"
        }
    }

    /// v2 M4 iOS M5.1a (2026-09-03) — compute per-surface confidence
    /// counts across all the surface categories. Each surface has
    /// its own confidence; we tally high/medium/low per category.
    /// Used by the M5.2 review UI to flag low-confidence surfaces.
    private static func computeSurfaceConfidence(
        walls: [CapturedRoom.Surface],
        floors: [CapturedRoom.Surface],
        doors: [CapturedRoom.Surface],
        windows: [CapturedRoom.Surface]
    ) -> SurfaceConfidence {
        func tally(_ surfaces: [CapturedRoom.Surface]) -> (high: Int, medium: Int, low: Int) {
            var h = 0, m = 0, l = 0
            for s in surfaces {
                switch s.confidence {
                case .high: h += 1
                case .medium: m += 1
                case .low: l += 1
                @unknown default: l += 1
                }
            }
            return (h, m, l)
        }
        let w = tally(walls)
        let f = tally(floors)
        let d = tally(doors)
        let wi = tally(windows)
        return SurfaceConfidence(
            wallHigh: w.high, wallMedium: w.medium, wallLow: w.low,
            floorHigh: f.high, floorMedium: f.medium, floorLow: f.low,
            doorHigh: d.high, doorMedium: d.medium, doorLow: d.low,
            windowHigh: wi.high, windowMedium: wi.medium, windowLow: wi.low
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

    /// Estimate the room's floor area from the walls' positions when
    /// the floor surfaces themselves have no measurable dimensions
    /// (a common RoomPlan quirk in walls-only / partial scans). The
    /// walls are arranged around the room's perimeter; their
    /// positions' bounding box gives us a rough footprint. Not as
    /// accurate as a measured floor, but orders of magnitude better
    /// than 0 — which is what the bid form needs to render anything
    /// useful.
    private static func estimateAreaFromWalls(_ walls: [CapturedRoom.Surface]) -> Double {
        guard !walls.isEmpty else { return 0 }
        var minX: Float =  .greatestFiniteMagnitude
        var maxX: Float = -.greatestFiniteMagnitude
        var minZ: Float =  .greatestFiniteMagnitude
        var maxZ: Float = -.greatestFiniteMagnitude
        for wall in walls {
            // transform.columns.3 is the translation column of the
            // 4x4 matrix — the wall's center position in the room's
            // coordinate system.
            let pos = wall.transform.columns.3
            minX = min(minX, pos.x)
            maxX = max(maxX, pos.x)
            minZ = min(minZ, pos.z)
            maxZ = max(maxZ, pos.z)
        }
        let widthM = Double(maxX - minX)
        let lengthM = Double(maxZ - minZ)
        let areaM2 = max(widthM * lengthM, 0)
        return areaM2 * 10.7639
    }
}
