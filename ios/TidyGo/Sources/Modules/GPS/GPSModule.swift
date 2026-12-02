//
//  GPSModule.swift
//  Tidy Go
//
//  v2 M4 iOS Scanner Session 2c (2026-08-23) — the GPS module
//  protocol. Per M4 spec §1.2 protocol-first design (so the v2
//  React Native port can wrap the Swift implementation via the
//  RN bridge without rewriting).
//
//  Two methods:
//   1. `requestAuthorization()` — async, returns the current
//      authorization status (or the new status after the user
//      responds to the system prompt). First call triggers the
//      prompt; subsequent calls return immediately.
//   2. `getCurrentLocation()` — async, throws. One-shot get per
//      spec §2.3 ("foreground-only" — no continuous updates).
//      Throws if GPS is denied, restricted, or unavailable.
//
//  See docs/M4-IOS-AR-MOBILE.md §1.5 + §2.3 for the spec.
//

import Foundation
import CoreLocation

/// The protocol-first GPS module contract. Implementations:
///   - LocationManager.swift — the v1 CoreLocation-backed impl
///   - v2 React Native — the v2 RN-bridge-wrapped impl
///
/// Why the protocol: the v2 React Native port will wrap the
/// Swift code via the RN bridge without rewriting. Same pattern
/// as ScannerModule.swift (W4 spike) + CameraModule.swift
/// (Session 2c).
protocol GPSModule {
    /// Request "When In Use" authorization if not yet asked. Returns
    /// the authorization status (before OR after the user responds).
    /// Safe to call multiple times — iOS only shows the system prompt
    /// the first time.
    func requestAuthorization() async -> GPSAuthorizationStatus

    /// One-shot get of the current location. Throws on:
    ///   - .denied (the author decided no to GPS)
    ///   - .restricted (parental controls / MDM)
    ///   - .unavailable (no GPS hardware, airplane mode, etc.)
    /// The thrown error carries enough context for the UI to surface
    /// the right message.
    func getCurrentLocation() async throws -> Location
}

/// The 4 GPS authorization states from CLAuthorizationStatus,
/// lifted into our own enum so the views don't depend on CoreLocation.
enum GPSAuthorizationStatus: Equatable {
    /// The user hasn't been asked yet (or the system is still
    /// processing the answer).
    case notDetermined
    /// The user said yes to "When In Use" (foreground).
    case authorizedWhenInUse
    /// The user said yes to "Always" (background too). v1 doesn't
    /// use this but the enum carries it for future-proofing.
    case authorizedAlways
    /// The user said no.
    case denied
    /// Parental controls, MDM, or device-level restriction.
    case restricted

    /// True if the user has granted any level of location access.
    var isAuthorized: Bool {
        self == .authorizedWhenInUse || self == .authorizedAlways
    }
}
