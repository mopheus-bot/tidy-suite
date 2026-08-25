//
//  CameraModule.swift
//  Tidy Crew
//
//  v2 M4 iOS Scanner Session 2c (2026-08-23) — the Camera module
//  protocol.
//
//  Per M4 spec §1.2 protocol-first design (so the v2 React Native
//  port can wrap the Swift implementation via the RN bridge).
//
//  The Camera module is intentionally minimal for v1: one
//  method that captures a single photo. Future polish can add
//  burst mode, video, manual controls (would require swapping
//  UIImagePickerController for AVCaptureSession).
//
//  See docs/M4-IOS-AR-MOBILE.md §2.2 for the Camera module spec.
//

import Foundation
import UIKit

/// A captured photo. Includes the JPEG-encoded bytes + the device
/// clock + the GPS (if available — the camera might be invoked
/// from a non-GPS context like a damage report).
struct CapturedPhoto: Equatable {
    /// The JPEG-encoded bytes (compression quality 0.85).
    let jpegData: Data
    /// The width of the source image (for backend thumbnail rendering).
    let width: Int
    /// The height of the source image.
    let height: Int
    /// When the photo was captured (device clock).
    let capturedAt: Date
    /// The GPS at the time of capture. Nil if GPS wasn't available
    /// (the camera can be invoked without a GPS context).
    let lat: Double?
    let lng: Double?
}

/// The protocol-first Camera module contract. Implementations:
///   - CameraView.swift — the v1 UIImagePickerController-backed impl
///   - v2 React Native — the v2 RN-bridge-wrapped impl
///
/// `capturePhoto()` presents the system camera UI as a SwiftUI
/// sheet. The user can either snap a photo (returns the
/// CapturedPhoto) or cancel (throws `CameraError.cancelled`).
protocol CameraModule {
    /// Present the camera UI. Returns the captured photo on success.
    /// Throws `.cancelled` if the user cancels. Throws
    /// `.unavailable` if the device doesn't have a camera
    /// (simulator without camera support).
    func capturePhoto() async throws -> CapturedPhoto
}

enum CameraError: LocalizedError {
    case cancelled
    case unavailable
    case captureFailed(String)
    case encodingFailed

    var errorDescription: String? {
        switch self {
        case .cancelled:
            return "Photo capture cancelled."
        case .unavailable:
            return "Camera isn't available on this device."
        case .captureFailed(let message):
            return "Camera capture failed: \(message)"
        case .encodingFailed:
            return "Couldn't encode the photo as JPEG."
        }
    }
}
