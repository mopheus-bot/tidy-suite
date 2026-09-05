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
import simd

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
///
/// v2 M4 iOS M5.1a (2026-09-03) — extended with the "capture everything"
/// surface (per https://docs/M4-IOS-M5-CAPTURE-EVERYTHING.md §3).
/// All M5.1a fields are OPTIONAL with sensible defaults so the wire
/// format is backward-compatible with pre-M5.1a clients.
struct ScanResult: Codable, Equatable, Identifiable {
    /// Stable identity for SwiftUI's `.sheet(item:)` and
    /// `ForEach` loops. We use `capturedAt` as the ID (it has
    /// microsecond precision so two scans in the same session
    /// produce different IDs).
    var id: Date { capturedAt }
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

    // =================================================================
    // v2 M4 iOS M5.1a (2026-09-03) — "Capture everything" surface.
    // All optional. Defaults: empty arrays, nil, 0.
    // https://docs/M4-IOS-M5-CAPTURE-EVERYTHING.md §3
    // =================================================================

    /// Per-object data from RoomPlan's `CapturedRoom.objects` (iOS 17+).
    /// One entry per furniture / fixture RoomPlan detected — chair,
    /// table, sink, toilet, etc. (16 categories). The wedge: this is
    /// the data that makes us "measure more than the competition."
    /// Empty array for skip / manual / pre-M5.1a paths.
    let capturedObjects: [CapturedObject]

    /// Per-region data from RoomPlan's `CapturedRoom.sections` (iOS 17+).
    /// One entry per semantic region — kitchen, bedroom, etc. (6 labels).
    /// Drives per-room pricing in M5.3 (kitchen rate ≠ bedroom rate).
    let sections: [CapturedSectionInfo]

    /// The top-level `CapturedRoom.identifier` UUID. Cross-reference
    /// key for the M5.4 building cache ("this building's last
    /// measurement had identifier X — match on the next scan").
    let roomIdentifier: UUID?

    /// The top-level `CapturedRoom.story` int (iOS 17+). Multi-floor
    /// support. Most cleaning is single story so this is usually 0.
    let story: Int?

    /// The top-level `CapturedRoom.version` int (iOS 17+). Schema
    /// version. Forward compat — if Apple bumps the RoomPlan schema,
    /// we can detect old data and migrate.
    let version: Int?

    /// Per-surface confidence counts (high/medium/low per surface
    /// category). Lives in a `measurement_payload` sidecar on the
    /// backend because it's too granular for a column but feeds the
    /// M5.2 review UI's "low confidence on this chair" warning.
    let surfaceConfidence: SurfaceConfidence?

    /// Count of doors currently open (from `Surface.Category.door(isOpen:)`).
    /// Cleaning context — was the door left open while the crew was
    /// working? Lives in the sidecar for the same reason as
    /// `surfaceConfidence`.
    let doorIsOpenCount: Int?

    // =================================================================
    // v2 M4 iOS M5.1b (2026-09-04) — per-surface metadata.
    // https://docs/M4-IOS-M5-CAPTURE-EVERYTHING.md §3
    // =================================================================

    /// Per-surface metadata (iOS 17+). One entry per wall / door /
    /// window / floor / opening that RoomPlan detected. Carries the
    /// full surface state: category, confidence, dimensions,
    /// transform, **polygon corners** (iOS 17+ — the actual
    /// polygon shape, not just a bounding box), **curve** (iOS 17+
    /// — for atriums / rotundas / curved walls), completedEdges,
    /// story, parentIdentifier. The wedge v2: polygon-accurate
    /// sqft for L-shaped offices, atriums, rotundas (the
    /// bounding-box `dimensions.x * dimensions.z` was
    /// undercounting them).
    let capturedSurfaces: [CapturedSurface]

    /// Per-door state (M5.1b). One entry per door RoomPlan
    /// detected. The `isOpen` Boolean is the per-door equivalent
    /// of `doorIsOpenCount` — we now know WHICH doors are open,
    /// not just how many.
    let doorStates: [DoorState]

    /// Total sqft computed via the polygon-accurate shoelace
    /// formula across all floor surfaces. Falls back to the
    /// bounding-box approximation when no polygon corners are
    /// present. Nil when the scan didn't capture floors.
    let polygonAccurateSqft: Double?

    init(
        totalSqft: Double,
        rooms: [Room],
        surfaces: [Surface],
        wallCount: Int,
        doorCount: Int,
        windowCount: Int,
        openingCount: Int,
        capturedAt: Date,
        r2Key: String? = nil,
        capturedObjects: [CapturedObject] = [],
        sections: [CapturedSectionInfo] = [],
        roomIdentifier: UUID? = nil,
        story: Int? = nil,
        version: Int? = nil,
        surfaceConfidence: SurfaceConfidence? = nil,
        doorIsOpenCount: Int? = nil,
        capturedSurfaces: [CapturedSurface] = [],
        doorStates: [DoorState] = [],
        polygonAccurateSqft: Double? = nil
    ) {
        self.totalSqft = totalSqft
        self.rooms = rooms
        self.surfaces = surfaces
        self.wallCount = wallCount
        self.doorCount = doorCount
        self.windowCount = windowCount
        self.openingCount = openingCount
        self.capturedAt = capturedAt
        self.r2Key = r2Key
        self.capturedObjects = capturedObjects
        self.sections = sections
        self.roomIdentifier = roomIdentifier
        self.story = story
        self.version = version
        self.surfaceConfidence = surfaceConfidence
        self.doorIsOpenCount = doorIsOpenCount
        self.capturedSurfaces = capturedSurfaces
        self.doorStates = doorStates
        self.polygonAccurateSqft = polygonAccurateSqft
    }

    // Custom decoder to keep the wire format backward-compatible: any
    // missing M5.1a / M5.1b field decodes to its default. This lets
    // pre-M5.1a clients + the simulator demo path (which sends an
    // empty payload for objects) still round-trip through Codable.
    enum CodingKeys: String, CodingKey {
        case totalSqft, rooms, surfaces
        case wallCount, doorCount, windowCount, openingCount
        case capturedAt, r2Key
        case capturedObjects, sections
        case roomIdentifier, story, version
        case surfaceConfidence, doorIsOpenCount
        case capturedSurfaces, doorStates
        case polygonAccurateSqft
    }

    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        self.totalSqft = try c.decode(Double.self, forKey: .totalSqft)
        self.rooms = try c.decodeIfPresent([Room].self, forKey: .rooms) ?? []
        self.surfaces = try c.decode([Surface].self, forKey: .surfaces)
        self.wallCount = try c.decodeIfPresent(Int.self, forKey: .wallCount) ?? 0
        self.doorCount = try c.decodeIfPresent(Int.self, forKey: .doorCount) ?? 0
        self.windowCount = try c.decodeIfPresent(Int.self, forKey: .windowCount) ?? 0
        self.openingCount = try c.decodeIfPresent(Int.self, forKey: .openingCount) ?? 0
        self.capturedAt = try c.decode(Date.self, forKey: .capturedAt)
        self.r2Key = try c.decodeIfPresent(String.self, forKey: .r2Key)
        self.capturedObjects = try c.decodeIfPresent([CapturedObject].self, forKey: .capturedObjects) ?? []
        self.sections = try c.decodeIfPresent([CapturedSectionInfo].self, forKey: .sections) ?? []
        self.roomIdentifier = try c.decodeIfPresent(UUID.self, forKey: .roomIdentifier)
        self.story = try c.decodeIfPresent(Int.self, forKey: .story)
        self.version = try c.decodeIfPresent(Int.self, forKey: .version)
        self.surfaceConfidence = try c.decodeIfPresent(SurfaceConfidence.self, forKey: .surfaceConfidence)
        self.doorIsOpenCount = try c.decodeIfPresent(Int.self, forKey: .doorIsOpenCount)
        self.capturedSurfaces = try c.decodeIfPresent([CapturedSurface].self, forKey: .capturedSurfaces) ?? []
        self.doorStates = try c.decodeIfPresent([DoorState].self, forKey: .doorStates) ?? []
        self.polygonAccurateSqft = try c.decodeIfPresent(Double.self, forKey: .polygonAccurateSqft)
    }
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

// MARK: - M5.1a "Capture everything" types

/// One object (furniture / fixture) detected by RoomPlan (iOS 17+).
/// Mirrors `CapturedRoom.Object`. The category is one of the 16
/// RoomPlan object categories (string form). The attributes array
/// is the sub-type metadata — `["chair.dining", "chair.arms"]` etc.
/// — the wedge surface ("we measure more than the competition").
struct CapturedObject: Codable, Equatable, Identifiable {
    /// Mirrors `CapturedRoom.Object.identifier` (UUID).
    let id: UUID

    /// One of: "storage", "refrigerator", "stove", "bed", "sink",
    /// "washerDryer", "toilet", "bathtub", "oven", "dishwasher",
    /// "table", "sofa", "chair", "fireplace", "television", "stairs".
    let category: String

    /// "high" | "medium" | "low" — RoomPlan's per-object confidence.
    /// Drives the M5.2 review UI's "low confidence on this chair"
    /// warning.
    let confidence: String

    /// Physical dimensions in meters (length × width × height).
    let dimensions: SIMDLengths

    /// Position + orientation as a column-major 4x4 matrix (16
    /// doubles). Matches `simd_float4x4`'s memory layout. We store
    /// as a 16-element array (NOT a 2D array) because the wire
    /// format and the simd_float4x4 init from an array both want
    /// a flat array.
    let transform: SIMDTransform

    /// Sub-category metadata. Dotted strings: `["chair.dining",
    /// "chair.arms", "sofa.lShaped", "table.coffee",
    /// "storage.cabinet", ...]`. The M5.2 review UI groups
    /// `CapturedObject`s by these; the M5.3 bid calculator uses
    /// them for per-line-item pricing.
    let attributes: [String]

    /// Which story (floor) the object is on. iOS 17+ multi-floor
    /// support. Most cleaning is single story so usually 0.
    let story: Int

    /// If this object is grouped under a parent (e.g. a chair on a
    /// specific floor surface), the parent's UUID. iOS 17+ only.
    let parentIdentifier: UUID?
}

/// Length triple in meters. Mirrors `simd_float3` for the dimensions
/// of a CapturedRoom.Object. Codable so the wire format is JSON.
struct SIMDLengths: Codable, Equatable {
    let lengthM: Double
    let widthM: Double
    let heightM: Double

    init(lengthM: Double, widthM: Double, heightM: Double) {
        self.lengthM = lengthM
        self.widthM = widthM
        self.heightM = heightM
    }

    init(_ v: SIMD3<Double>) {
        self.lengthM = v.x
        self.widthM = v.y
        self.heightM = v.z
    }
}

/// 4x4 transform matrix as a flat array of 16 doubles, column-major
/// (matches simd_float4x4's memory layout). Codable as a JSON
/// array of 16 numbers. We use a flat array (NOT nested) because
/// the wire format and the simd_float4x4 init from an array both
/// want flat. The backend stores it as `transform: number[]`.
struct SIMDTransform: Codable, Equatable {
    /// Column-major: [m00, m10, m20, m30, m01, m11, m21, m31, ...]
    let m: [Double]

    init(m: [Double]) {
        precondition(m.count == 16, "SIMDTransform must have exactly 16 elements")
        self.m = m
    }

    /// Convenience initializer from simd_float4x4. Reads columns in
    /// order (column-major) and stores as flat array.
    init(_ t: simd_float4x4) {
        // simd_float4x4 is column-major: t.columns.0 is the first
        // column, etc. We flatten column-by-column.
        var flat: [Double] = []
        flat.reserveCapacity(16)
        for col in 0..<4 {
            let column = t[col]
            flat.append(Double(column.x))
            flat.append(Double(column.y))
            flat.append(Double(column.z))
            flat.append(Double(column.w))
        }
        self.m = flat
    }

    /// Inverse: reconstruct simd_float4x4 from the flat array.
    func toSIMD() -> simd_float4x4 {
        var result = matrix_identity_float4x4
        for col in 0..<4 {
            let base = col * 4
            result[col] = SIMD4<Float>(
                Float(m[base + 0]),
                Float(m[base + 1]),
                Float(m[base + 2]),
                Float(m[base + 3])
            )
        }
        return result
    }
}

/// One semantic region detected by RoomPlan (iOS 17+). Mirrors
/// `CapturedRoom.Section`. Drives per-room pricing in M5.3 —
/// a kitchen and a bedroom in the same building have different
/// rate cards.
struct CapturedSectionInfo: Codable, Equatable, Identifiable {
    /// Stable ID — the label itself (e.g. "kitchen"). Sections
    /// with the same label in the same scan are aggregated by the
    /// processor before this type is built.
    var id: String { label }

    /// One of: "livingRoom", "bedroom", "bathroom", "kitchen",
    /// "diningRoom", "unidentified".
    let label: String

    /// The region's center point in the room's coordinate system
    /// (meters). For the M5.4 building cache.
    let center: SIMD3DPoint

    /// Which story (floor) the section is on. iOS 17+ multi-floor.
    let story: Int
}

/// 3D point as 3 doubles. Mirrors `simd_float3`. Codable.
struct SIMD3DPoint: Codable, Equatable {
    let x: Double
    let y: Double
    let z: Double

    init(x: Double, y: Double, z: Double) {
        self.x = x
        self.y = y
        self.z = z
    }

    init(_ v: SIMD3<Double>) {
        self.x = v.x
        self.y = v.y
        self.z = v.z
    }
}

/// Per-surface confidence counts. Used by the M5.2 review UI to
/// flag low-confidence surfaces ("the scanner isn't sure about this
/// wall — please verify"). Lives in the `measurement_payload`
/// sidecar on the backend (too granular for a column).
struct SurfaceConfidence: Codable, Equatable {
    let wallHigh: Int
    let wallMedium: Int
    let wallLow: Int
    let floorHigh: Int
    let floorMedium: Int
    let floorLow: Int
    let doorHigh: Int
    let doorMedium: Int
    let doorLow: Int
    let windowHigh: Int
    let windowMedium: Int
    let windowLow: Int

    /// Total surfaces across all categories. Convenience for the
    /// banner ("X of Y surfaces at high confidence").
    var totalHigh: Int { wallHigh + floorHigh + doorHigh + windowHigh }
    var total: Int {
        wallHigh + wallMedium + wallLow
            + floorHigh + floorMedium + floorLow
            + doorHigh + doorMedium + doorLow
            + windowHigh + windowMedium + windowLow
    }
}

// MARK: - M5.1b "Capture everything" — per-surface metadata

/// One surface (wall / door / window / floor / opening) with the
/// full metadata we capture per-surface. Mirrors `CapturedRoom.Surface`
/// (iOS 17+). The category is the wire-format value
/// (e.g. "wall", "door", "floor", "window", "opening"). Doors carry
/// the `isOpen` state via the category string ("door_open" /
/// "door_closed") so it's discoverable in the wire format without
/// joining against the separate `doorStates` array.
///
/// The polygon-accurate sqft (when `polygonCorners` is non-empty)
/// supersedes the bounding-box `dimensions.x * dimensions.z` for
/// non-rectangular rooms. L-shaped offices, atrium floors, and
/// curved rotundas all have non-rectangular footprints — the
/// dimensions approximation was undercounting them. The shoelace
/// formula in the XZ plane gives the true area for floors (which
/// are always horizontal); for walls, we use the dimensions
/// approximation (height × width).
///
/// `curve != nil` indicates a curved surface (atrium, rotunda,
/// curved wall). The bid calculator uses this to apply a curve
/// multiplier (M5.3).
struct CapturedSurface: Codable, Equatable, Identifiable {
    let id: UUID
    /// "wall" | "door" | "floor" | "window" | "opening" | "door_open" | "door_closed"
    let category: String
    let confidence: String
    let dimensions: SIMDLengths
    let transform: SIMDTransform
    let polygonCorners: [SIMD3DPoint]
    let curve: CapturedSurfaceCurve?
    let completedEdges: [String]   // ["top", "right", "bottom", "left"]
    let story: Int
    let parentIdentifier: UUID?

    /// Polygon-accurate area in sqft. For surfaces with a
    /// `polygonCorners` array, uses the 3D shoelace formula (the
    /// 2D projection onto the surface's dominant plane). For
    /// surfaces without a polygon (older scans, walls that don't
    /// have polygon data), falls back to `dimensions.lengthM *
    /// dimensions.widthM * 10.7639` (the bounding-box
    /// approximation).
    ///
    /// Why `lengthM * widthM` and not `widthM * heightM` (the
    /// pre-2026-09-04 buggy form): RoomPlan reports a 2D
    /// surface as a 3D `simd_float3` with the THIRD component
    /// being the surface thickness (floor: 0.05m, wall: 0.15m,
    /// etc.) — the two meaningful components for area are
    /// `lengthM` and `widthM`. The demo data (ARScannerView's
    /// `synthesizeAndCompleteWithDemo`) confirms: every floor +
    /// every wall has `heightM` ≤ 0.15m, and the expected area
    /// is always `lengthM * widthM`. The pre-fix formula
    /// returned 0 for every surface without polygon corners
    /// (because `heightM` is near-zero for 2D surfaces).
    var accurateSqft: Double {
        if polygonCorners.count >= 3 {
            return Self.surfaceArea(polygonCorners)
        }
        return dimensions.lengthM * dimensions.widthM * 10.7639
    }

    /// 3D shoelace formula for the surface area. The polygon is in
    /// 3D space (x, y, z) but represents a flat surface — we project
    /// onto the dominant plane (largest cross product of two
    /// consecutive edges) and use the 2D shoelace formula. The
    /// result is the true area in m², then converted to sqft.
    static func surfaceArea(_ corners: [SIMD3DPoint]) -> Double {
        guard corners.count >= 3 else { return 0 }
        // Take the first three corners to determine the surface's
        // dominant plane (the normal vector). Then project the rest
        // onto that plane and compute the 2D polygon area.
        let p0 = SIMD3<Double>(corners[0].x, corners[0].y, corners[0].z)
        let p1 = SIMD3<Double>(corners[1].x, corners[1].y, corners[1].z)
        let p2 = SIMD3<Double>(corners[2].x, corners[2].y, corners[2].z)
        let e1 = p1 - p0
        let e2 = p2 - p0
        let normal = simd_cross(e1, e2)
        let normalMag = simd_length(normal)
        guard normalMag > 1e-6 else { return 0 }
        // Pick the dominant axis (largest component) and project
        // onto the other two. For floors (Y up), the XZ plane is
        // dominant. For walls (X or Z normal), the YZ or XY plane
        // is dominant.
        let absN = simd_abs(normal)
        let normalUnit = normal / normalMag
        // Build a 2D basis on the surface: pick the world axis most
        // aligned with the surface plane (the one NOT aligned with
        // the normal), and use the surface's first edge as the
        // second axis. Then project all corners onto this 2D basis.
        let droppedAxis: Int
        if absN.x >= absN.y && absN.x >= absN.z {
            droppedAxis = 0  // drop X → use Y, Z
        } else if absN.y >= absN.x && absN.y >= absN.z {
            droppedAxis = 1  // drop Y → use X, Z
        } else {
            droppedAxis = 2  // drop Z → use X, Y
        }
        // Project the 2D coordinates of each corner (dropping the
        // axis perpendicular to the surface).
        let projected2D: [(Double, Double)] = corners.map { c in
            let v = SIMD3<Double>(c.x, c.y, c.z)
            switch droppedAxis {
            case 0: return (v.y, v.z)  // Y, Z
            case 1: return (v.x, v.z)  // X, Z
            default: return (v.x, v.y) // X, Y
            }
        }
        // 2D shoelace formula. For a polygon with vertices in
        // (x, y) order, area = 0.5 * |Σ (x_i * y_{i+1} - x_{i+1} * y_i)|.
        var sum: Double = 0
        for i in 0..<projected2D.count {
            let j = (i + 1) % projected2D.count
            sum += projected2D[i].0 * projected2D[j].1
            sum -= projected2D[j].0 * projected2D[i].1
        }
        let areaM2 = abs(sum) / 2.0
        return areaM2 * 10.7639  // m² → sqft
    }
}

/// Curved surface metadata (iOS 17+ `CapturedRoom.Surface.Curve`).
/// The center is in the surface's local 2D plane; the radius +
/// start/end angles describe the arc that replaces a straight edge.
/// Used for atriums, rotundas, curved walls, and any non-rectilinear
/// architectural feature. M5.3 will use this to apply a curve
/// multiplier to per-line-item pricing.
struct CapturedSurfaceCurve: Codable, Equatable {
    let centerX: Double
    let centerY: Double
    let radius: Double
    let startAngleRadians: Double
    let endAngleRadians: Double
}

/// Per-door state (M5.1b). Captures the `isOpen` Boolean we were
/// losing pre-M5.1a. Each entry is one door, with the door's
/// identifier + isOpen state. Used for the cleaning-context signal
/// ("was the door left open while the crew was working?") and the
/// M5.3 bid calculator (some customers charge extra for open-door
/// cleaning because of the noise / traffic).
struct DoorState: Codable, Equatable, Identifiable {
    var id: UUID
    /// True if the door is currently open per the AR scan.
    let isOpen: Bool
}
