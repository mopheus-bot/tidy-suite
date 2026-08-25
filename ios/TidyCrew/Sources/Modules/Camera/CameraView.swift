//
//  CameraView.swift
//  Tidy Crew
//
//  v2 M4 iOS Scanner Session 2c (2026-08-23) — the UIImagePickerController
//  wrapper that implements the `CameraModule` protocol.
//
//  Approach: UIImagePickerController, not AVCaptureSession. The
//  simplest way to capture a photo in iOS — `sourceType = .camera`.
//  AVCaptureSession would give more control but is ~3x more code
//  for v1. Future polish can swap to AVCaptureSession if we need
//  manual controls.
//
//  Sheet presentation: the camera appears as a SwiftUI fullScreenCover
//  from the SaveScanSheet. When the user takes a photo + taps "Use Photo",
//  we dismiss the sheet + resolve the continuation with the JPEG data.
//  When the user cancels, we resolve with `CameraError.cancelled`.
//
//  Threading: UIImagePickerController's delegate methods run on the
//  main thread. We bridge to async via a one-shot continuation.
//

import SwiftUI
import UIKit

/// The UIKit bridge for UIImagePickerController. Wraps the picker
/// + handles the delegate callbacks.
struct CameraView: UIViewControllerRepresentable {
    /// Called when the user takes a photo + taps "Use Photo".
    /// The image is the original (untouched) UIImage.
    let onCapture: (UIImage) -> Void
    /// Called when the user cancels.
    let onCancel: () -> Void

    func makeUIViewController(context: Context) -> UIImagePickerController {
        let picker = UIImagePickerController()
        // Use the rear camera if available. Fallback to the photo
        // library if no camera (the simulator without camera support
        // — but in that case the picker shows a "No Camera" alert).
        picker.sourceType = UIImagePickerController.isSourceTypeAvailable(.camera) ? .camera : .photoLibrary
        picker.delegate = context.coordinator
        picker.allowsEditing = false  // we use the original image for max quality
        return picker
    }

    func updateUIViewController(_ uiViewController: UIImagePickerController, context: Context) {
        // No-op — the picker is self-contained.
    }

    func makeCoordinator() -> Coordinator {
        Coordinator(onCapture: onCapture, onCancel: onCancel)
    }

    final class Coordinator: NSObject, UIImagePickerControllerDelegate, UINavigationControllerDelegate {
        let onCapture: (UIImage) -> Void
        let onCancel: () -> Void

        init(onCapture: @escaping (UIImage) -> Void, onCancel: @escaping () -> Void) {
            self.onCapture = onCapture
            self.onCancel = onCancel
        }

        func imagePickerController(_ picker: UIImagePickerController, didFinishPickingMediaWithInfo info: [UIImagePickerController.InfoKey: Any]) {
            // The original image is in info[.originalImage]. Use it
            // (not the edited version, which the user would have to
            // confirm via the editing UI we don't show).
            if let image = info[.originalImage] as? UIImage {
                onCapture(image)
            } else {
                onCancel()
            }
        }

        func imagePickerControllerDidCancel(_ picker: UIImagePickerController) {
            onCancel()
        }
    }
}

/// The SwiftUI wrapper that presents the camera + handles the
/// async result. Used by the SaveScanSheet (and any future UI
/// that needs a photo).
///
/// Usage:
/// ```swift
/// .sheet(isPresented: $showingCamera) {
///     CameraCaptureSheet { result in
///         switch result {
///         case .captured(let photo):
///             // photo.jpegData ready to upload
///         case .cancelled:
///             // user backed out
///         }
///     }
/// }
/// ```
struct CameraCaptureSheet: View {
    @Environment(\.dismiss) private var dismiss
    /// Called when the sheet dismisses (whether by capture or cancel).
    let onComplete: (CameraCaptureResult) -> Void

    /// Internal state — `true` while the picker is up.
    @State private var isShowingCamera: Bool = true

    var body: some View {
        ZStack {
            if isShowingCamera {
                CameraView(
                    onCapture: { image in
                        Task {
                            await handleCapture(image)
                        }
                    },
                    onCancel: {
                        isShowingCamera = false
                        onComplete(.cancelled)
                        dismiss()
                    }
                )
                .ignoresSafeArea()
            } else {
                // Brief black screen while we dismiss.
                Color.black
                    .ignoresSafeArea()
            }
        }
    }

    private func handleCapture(_ image: UIImage) async {
        // Encode the UIImage to JPEG bytes (quality 0.85). 0.85 is
        // the iOS standard for "high quality, not max" — the visual
        // difference from 1.0 is minimal + the file size is ~3x
        // smaller. The backend re-encodes anyway on upload.
        guard let jpegData = image.jpegData(compressionQuality: 0.85) else {
            await MainActor.run {
                onComplete(.failed(CameraError.encodingFailed))
                dismiss()
            }
            return
        }
        let capturedAt = Date()
        // No GPS context here (the camera is invoked from the
        // SaveScanSheet which doesn't pass a location). The photo
        // gets uploaded without lat/lng; the backend stores the
        // capture context separately.
        let photo = CapturedPhoto(
            jpegData: jpegData,
            width: Int(image.size.width),
            height: Int(image.size.height),
            capturedAt: capturedAt,
            lat: nil,
            lng: nil
        )
        await MainActor.run {
            onComplete(.captured(photo))
            dismiss()
        }
    }
}

/// The result of a camera capture attempt.
enum CameraCaptureResult {
    case captured(CapturedPhoto)
    case cancelled
    case failed(CameraError)
}
