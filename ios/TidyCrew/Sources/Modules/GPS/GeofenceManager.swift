//
//  GeofenceManager.swift
//  Tidy Crew
//
//  v2 M4 iOS Scanner Session 2c (2026-08-23) — the geofence
//  distance calculator.
//
//  Pure-function Haversine formula — matches the web app's
//  `app/src/lib/crew-photos.ts:495-506` implementation (the web
//  app uses the same formula for the timesheet display + the
//  dispatch board's geofence badge).
//
//  Geofence semantics (per M3.5 §1.5):
//   - Inside: distance ≤ radius → pass
//   - Outside: distance > radius → soft warning (gps_required=false)
//     OR hard block (gps_required=true)
//   - Building not configured: building has no lat/lng → can't
//     check, surface the "ask the office to add GPS" message
//
//  See docs/M4-IOS-AR-MOBILE.md §1.5 for the spec.
//

import Foundation
import CoreLocation

/// The result of a geofence check.
///
/// Per the M3.5 §1.5 spec:
///   - `.pass` — the user is inside the geofence
///   - `.outside(distanceM:radiusM:)` — the user is outside the
///     geofence; the soft/hard decision depends on `gps_required`
///     (which the API surfaces in the soft-warning response)
///   - `.notConfigured` — the building has no lat/lng; can't check
struct GeofenceResult: Equatable {
    enum Status: Equatable {
        case pass
        case outside(distanceM: Double, radiusM: Double)
        case notConfigured
    }

    let status: Status

    var isPass: Bool {
        if case .pass = status { return true }
        return false
    }

    var distanceM: Double? {
        if case .outside(let d, _) = status { return d }
        return nil
    }

    var radiusM: Double? {
        if case .outside(_, let r) = status { return r }
        return nil
    }
}

enum GeofenceManager {

    /// Earth's mean radius in meters (the WGS84 standard value).
    /// Using 6,371,008.8 m per the IUGG mean radius. Slightly
    /// more accurate than the 6,371,000 m average — the error
    /// vs. the true geodetic radius is < 1m anywhere on Earth.
    private static let earthRadiusM: Double = 6_371_008.8

    /// Compute the geofence check result. Pure function — no
    /// state, no side effects, no async.
    ///
    /// Inputs:
    ///   - buildingLat/Lng: the building's geocoded coordinates
    ///     (from `buildings.lat` + `buildings.lng`)
    ///   - buildingRadiusM: the building's geofence radius
    ///     (from `buildings.geofence_radius_m`, default 200m;
    ///     range 50-1000; 0 = disabled)
    ///   - userLat/Lng: the device's current coordinates
    ///
    /// Returns:
    ///   - `.pass` if `buildingRadiusM == 0` (geofence disabled)
    ///     OR if the Haversine distance ≤ `buildingRadiusM`
    ///   - `.notConfigured` if buildingLat/Lng are nil
    ///   - `.outside` otherwise
    static func check(
        buildingLat: Double?,
        buildingLng: Double?,
        buildingRadiusM: Int,
        userLat: Double,
        userLng: Double
    ) -> GeofenceResult {
        // If the building has no coords, we can't check.
        guard let bLat = buildingLat, let bLng = buildingLng else {
            return GeofenceResult(status: .notConfigured)
        }
        // 0 = geofence disabled (per schema default; the office
        // turned it off). Pass always.
        if buildingRadiusM == 0 {
            return GeofenceResult(status: .pass)
        }
        let distanceM = haversineDistance(
            lat1: bLat, lng1: bLng,
            lat2: userLat, lng2: userLng
        )
        if distanceM <= Double(buildingRadiusM) {
            return GeofenceResult(status: .pass)
        }
        return GeofenceResult(status: .outside(distanceM: distanceM, radiusM: Double(buildingRadiusM)))
    }

    /// The Haversine distance between 2 lat/lng points, in meters.
    ///
    /// Formula:
    ///   a = sin²(Δφ/2) + cos(φ1) × cos(φ2) × sin²(Δλ/2)
    ///   c = 2 × atan2(√a, √(1−a))
    ///   d = R × c
    ///
    /// Accurate to ~0.5% over short distances (under 500km). For
    /// geofence checks at the building scale (50-1000m), the
    /// error is negligible (< 5m).
    static func haversineDistance(
        lat1: Double, lng1: Double,
        lat2: Double, lng2: Double
    ) -> Double {
        let phi1 = lat1 * .pi / 180
        let phi2 = lat2 * .pi / 180
        let dPhi = (lat2 - lat1) * .pi / 180
        let dLambda = (lng2 - lng1) * .pi / 180

        let a = sin(dPhi / 2) * sin(dPhi / 2)
            + cos(phi1) * cos(phi2)
            * sin(dLambda / 2) * sin(dLambda / 2)
        let c = 2 * atan2(sqrt(a), sqrt(1 - a))
        return earthRadiusM * c
    }
}
