//
//  LocationManager.swift
//  Tidy Crew
//
//  v2 M4 iOS Scanner Session 2c (2026-08-23) — the CoreLocation
//  wrapper that implements the `GPSModule` protocol.
//
//  Foreground-only per spec §1.5. Uses
//  `CLLocationManager.requestLocation()` (one-shot) — NOT
//  `startUpdatingLocation()` (continuous, drains battery).
//
//  Authorization:
//   - First `getCurrentLocation()` call: requests "When In Use"
//     authorization if the user hasn't been asked yet.
//   - Subsequent calls: returns the cached status immediately.
//
//  Per spec §2.3, the location is fetched with
//  `kCLLocationAccuracyBest` (the most accurate option; the
//  user is in a building checking in, not running a marathon
//  where battery matters).
//
//  See docs/M4-IOS-AR-MOBILE.md §2.3 for the GPS module spec.
//

import Foundation
import CoreLocation

/// CoreLocation errors that can surface from the GPS module.
/// Mapped to plain Swift cases so the views don't need to
/// import CoreLocation directly.
enum GPSError: LocalizedError {
    case denied
    case restricted
    case unavailable
    case timeout
    case unknown(String)

    var errorDescription: String? {
        switch self {
        case .denied:
            return "Location access is denied. Enable it in Settings → Privacy → Location to clock in."
        case .restricted:
            return "Location is restricted on this device (parental controls or MDM)."
        case .unavailable:
            return "Location is temporarily unavailable. Try again in a few seconds."
        case .timeout:
            return "Couldn't get a GPS fix in time. Move to a window or step outside."
        case .unknown(let message):
            return message
        }
    }
}

/// The CoreLocation-backed GPS module implementation.
///
/// Lifecycle: a single `LocationManager` instance is created as
/// an `@StateObject` somewhere in the view hierarchy (today:
/// the TodayView's Clock In flow). It holds the `CLLocationManager`
/// strongly (the delegate is `self`, set in `init()`).
///
/// Thread safety: the protocol methods are `async`. The CL delegate
/// callbacks run on the main thread (per CL docs); the methods
/// use `withCheckedContinuation` for the async bridging. The
/// class is NOT `@MainActor` because that would prevent the
/// CL delegate callbacks (which are `nonisolated`) from setting
/// `continuation` on `self`. Instead we use a serial-actor-style
/// pattern: the delegate callbacks hop to the main thread via
/// `Task { @MainActor in ... }` before touching `self.continuation`.
final class LocationManager: NSObject, ObservableObject, GPSModule {

    private let cl: CLLocationManager

    /// One-shot continuation for the in-flight location request.
    /// Cleared after each request completes.
    private var continuation: CheckedContinuation<Location, Error>?

    /// Timeout for the one-shot location request (10 seconds).
    /// CLLocationManager.requestLocation() can hang indefinitely
    /// in some edge cases (e.g. simulator with no GPS). The timeout
    /// guarantees the UI doesn't wait forever.
    private let timeoutSeconds: TimeInterval = 10

    override init() {
        self.cl = CLLocationManager()
        super.init()
        cl.delegate = self
        cl.desiredAccuracy = kCLLocationAccuracyBest
        cl.distanceFilter = kCLDistanceFilterNone  // we only do one-shot
    }

    // MARK: - GPSModule

    func requestAuthorization() async -> GPSAuthorizationStatus {
        let current = mapAuthorizationStatus(cl.authorizationStatus)
        // If the user already answered, return immediately.
        // Otherwise request + wait for the delegate callback.
        switch current {
        case .notDetermined:
            return await withCheckedContinuation { cont in
                // The CL callback `locationManagerDidChangeAuthorization`
                // fires after the user responds. We bridge to async via
                // a one-shot closure + continuation.
                self.authContinuation = cont
                cl.requestWhenInUseAuthorization()
            }
        default:
            return current
        }
    }

    func getCurrentLocation() async throws -> Location {
        // Verify authorization first. If not yet asked, request.
        let status = await requestAuthorization()
        guard status.isAuthorized else {
            if status == .denied {
                throw GPSError.denied
            } else if status == .restricted {
                throw GPSError.restricted
            } else {
                throw GPSError.unavailable
            }
        }

        // One-shot location request with a timeout.
        return try await withThrowingTaskGroup(of: Location.self) { group in
            group.addTask { [self] in
                try await withCheckedThrowingContinuation { cont in
                    self.continuation = cont
                    self.cl.requestLocation()
                }
            }
            group.addTask { [timeoutSeconds] in
                try await Task.sleep(nanoseconds: UInt64(timeoutSeconds * 1_000_000_000))
                throw GPSError.timeout
            }
            // Whichever completes first wins; cancel the other.
            do {
                let result = try await group.next()!
                group.cancelAll()
                return result
            } catch {
                group.cancelAll()
                // If our location continuation is still pending,
                // resume it with the timeout error so the CL callback
                // doesn't leak.
                if let cont = self.continuation {
                    self.continuation = nil
                    cont.resume(throwing: error)
                }
                throw error
            }
        }
    }

    // MARK: - Helpers

    /// One-shot continuation for the in-flight authorization request.
    /// Cleared after the request completes.
    private var authContinuation: CheckedContinuation<GPSAuthorizationStatus, Never>?

    /// Maps CLAuthorizationStatus → our GPSAuthorizationStatus enum.
    private func mapAuthorizationStatus(_ cl: CLAuthorizationStatus) -> GPSAuthorizationStatus {
        switch cl {
        case .notDetermined: return .notDetermined
        case .authorizedWhenInUse: return .authorizedWhenInUse
        case .authorizedAlways: return .authorizedAlways
        case .denied: return .denied
        case .restricted: return .restricted
        @unknown default: return .restricted
        }
    }
}

// MARK: - CLLocationManagerDelegate

extension LocationManager: CLLocationManagerDelegate {
    nonisolated func locationManagerDidChangeAuthorization(_ manager: CLLocationManager) {
        Task { @MainActor in
            let status = self.mapAuthorizationStatus(manager.authorizationStatus)
            if let cont = self.authContinuation {
                self.authContinuation = nil
                cont.resume(returning: status)
            }
        }
    }

    nonisolated func locationManager(_ manager: CLLocationManager, didUpdateLocations locations: [CLLocation]) {
        Task { @MainActor in
            guard let cl = locations.last else {
                if let cont = self.continuation {
                    self.continuation = nil
                    cont.resume(throwing: GPSError.unavailable)
                }
                return
            }
            let location = Location(
                lat: cl.coordinate.latitude,
                lng: cl.coordinate.longitude,
                accuracyM: cl.horizontalAccuracy,
                capturedAt: cl.timestamp
            )
            if let cont = self.continuation {
                self.continuation = nil
                cont.resume(returning: location)
            }
        }
    }

    nonisolated func locationManager(_ manager: CLLocationManager, didFailWithError error: Error) {
        Task { @MainActor in
            let mapped: GPSError = {
                let clError = error as? CLError
                if let clError = clError {
                    switch clError.code {
                    case .denied: return .denied
                    case .network: return .unavailable
                    case .locationUnknown: return .timeout
                    default: return .unknown(clError.localizedDescription)
                    }
                }
                return .unknown(error.localizedDescription)
            }()
            if let cont = self.continuation {
                self.continuation = nil
                cont.resume(throwing: mapped)
            }
        }
    }
}
