//
//  ARScannerView.swift
//  Tidy Crew
//
//  SwiftUI wrapper around UIKit's RoomCaptureViewController. The Scanner
//  tab presents this as a fullScreenCover, the user walks around the room
//  capturing it, taps our custom Done button, the AR session ends, and
//  the result comes back via the callback.
//
//  The 3D model (RoomPlan's built-in post-processing view) is the WOW
//  factor — we WANT to show it. The fix is to keep the capture view
//  alive while the post-processing is showing, then complete the flow
//  when the user dismisses the post-processing (detected via viewDidAppear).
//
//  Hardware requirement: iPhone Pro or iPad Pro with LiDAR.
//
//  See docs/M4-IOS-AR-MOBILE.md §2.1 for the wedge details.
//

import SwiftUI
import RoomPlan
import UIKit

// MARK: - SwiftUI Wrapper

/// SwiftUI wrapper around the UIKit RoomCaptureViewController. The
/// Scanner tab presents this as a fullScreenCover, the user walks
/// around the room capturing it, taps our custom Done button, and
/// the AR session ends. The completion callback receives the
/// captured room so the caller can export + upload the .usdz file
/// (Session 2c).
struct ARScannerView: UIViewControllerRepresentable {
    /// Called when the user has finished reviewing the 3D model
    /// (or when an error occurs). The result is the computed sqft
    /// + per-surface breakdown. The view dismisses itself before calling.
    let onComplete: (ScanResult) -> Void

    /// Optional callback that receives the raw `CapturedRoom` so the
    /// caller can export + upload the .usdz file (Session 2c).
    /// Nil if the scan failed or the user cancelled.
    var onCapturedRoom: ((CapturedRoom?) -> Void)?

    func makeUIViewController(context: Context) -> RoomCaptureViewController {
        RoomCaptureViewController(
            onComplete: onComplete,
            onCapturedRoom: onCapturedRoom
        )
    }

    func updateUIViewController(_ uiViewController: RoomCaptureViewController, context: Context) {
        // No-op — the AR session is self-contained.
    }
}

// MARK: - UIKit View Controller

class RoomCaptureViewController: UIViewController, RoomCaptureViewDelegate, RoomCaptureSessionDelegate {
    private var captureView: RoomCaptureView!
    private let onComplete: (ScanResult) -> Void
    private let onCapturedRoom: ((CapturedRoom?) -> Void)?
    private var hasCompleted = false

    /// The most recent CapturedRoom delivered by didUpdate. We cache this
    /// because didEndWith: delivers an empty CapturedRoomData — the actual
    /// room data was delivered via didAdd/didUpdate.
    private var latestRoom: CapturedRoom?

    /// The computed ScanResult, waiting to be returned to the parent
    /// after the post-processing view dismisses.
    private var pendingResult: ScanResult?

    /// Whether RoomPlan's post-processing view (the 3D model viewer) is
    /// currently presented. Used to gate the onComplete call: we wait
    /// until the post-processing dismisses (detected via viewDidAppear)
    /// before calling onComplete, so the user gets to review the 3D
    /// model AND the sqft result.
    private var isShowingPostProcessing = false

    init(
        onComplete: @escaping (ScanResult) -> Void,
        onCapturedRoom: ((CapturedRoom?) -> Void)? = nil
    ) {
        self.onComplete = onComplete
        self.onCapturedRoom = onCapturedRoom
        super.init(nibName: nil, bundle: nil)
    }

    required init?(coder: NSCoder) {
        fatalError("init(coder:) is not supported for RoomCaptureViewController")
    }

    override func viewDidLoad() {
        super.viewDidLoad()
        view.backgroundColor = .black

        setupCaptureView()
        setupDoneButton()
        startSession()
    }

    private func setupCaptureView() {
        captureView = RoomCaptureView(frame: view.bounds)
        captureView.autoresizingMask = [.flexibleWidth, .flexibleHeight]
        captureView.delegate = self
        view.addSubview(captureView)
    }

    private func setupDoneButton() {
        let doneButton = UIButton(type: .system)
        doneButton.setTitle("Done", for: .normal)
        doneButton.titleLabel?.font = .systemFont(ofSize: 18, weight: .semibold)
        doneButton.backgroundColor = UIColor(red: 0.4, green: 0.2, blue: 0.6, alpha: 1.0)
        doneButton.setTitleColor(.white, for: .normal)
        doneButton.layer.cornerRadius = 12
        doneButton.translatesAutoresizingMaskIntoConstraints = false
        doneButton.addTarget(self, action: #selector(didTapDone), for: .touchUpInside)
        view.addSubview(doneButton)

        NSLayoutConstraint.activate([
            doneButton.leadingAnchor.constraint(equalTo: view.leadingAnchor, constant: 24),
            doneButton.trailingAnchor.constraint(equalTo: view.trailingAnchor, constant: -24),
            doneButton.bottomAnchor.constraint(equalTo: view.safeAreaLayoutGuide.bottomAnchor, constant: -24),
            doneButton.heightAnchor.constraint(equalToConstant: 56)
        ])
    }

    private func startSession() {
        var config = RoomCaptureSession.Configuration()
        // The crosshair coaching overlay is built into RoomCaptureView;
        // Configuration only has isCoachingEnabled (iOS 16+).
        config.isCoachingEnabled = true

        // captureSession is an implicitly-unwrapped optional in the SDK
        // (RoomCaptureSession!). Call methods directly to avoid the optional
        // binding dance — the SDK guarantees it's non-nil after viewDidLoad.
        captureView.captureSession.delegate = self
        captureView.captureSession.run(configuration: config)
    }

    @objc private func didTapDone() {
        guard !hasCompleted else { return }
        hasCompleted = true

        // iOS 17+ API: stop without pausing the underlying AR session.
        // The default `stop(pauseARSession: true)` pauses AR, which
        // conflicts with RoomPlan's post-processing view trying to use
        // the same ARSession. `pauseARSession: false` lets RoomPlan
        // clean up its own resources without leaving the ARSession in
        // a half-paused state that triggers FigXPCUtilities errors.
        captureView.captureSession.stop(pauseARSession: false)
        // didEndWith will fire and we'll handle the rest from there.
    }

    // MARK: - RoomCaptureViewDelegate

    func captureView(shouldPresent roomDataForProcessing: CapturedRoomData, error: Error?) -> Bool {
        // Return TRUE to show the 3D model (the WOW factor).
        //
        // We then track this state so the onComplete call is deferred
        // until the user dismisses the post-processing view (detected
        // via viewDidAppear on this VC). Without this deferral, the
        // SwiftUI fullScreenCover would dismiss immediately and the
        // 3D model would be torn down before the user could see it.
        if error == nil {
            isShowingPostProcessing = true
        }
        return error == nil
    }

    // MARK: - RoomCaptureSessionDelegate

    func captureSession(_ session: RoomCaptureSession, didStartWith configuration: RoomCaptureSession.Configuration) {
        print("🎬 Room capture session started")
    }

    func captureSession(_ session: RoomCaptureSession, didAdd room: CapturedRoom) {
        latestRoom = room
    }

    func captureSession(_ session: RoomCaptureSession, didUpdateWith room: CapturedRoom) {
        latestRoom = room
    }

    func captureSession(_ session: RoomCaptureSession, didChange room: CapturedRoom) {
        latestRoom = room
    }

    func captureSession(_ session: RoomCaptureSession, didRemove room: CapturedRoom) {
        // A room segment was removed; we keep the latest room.
    }

    func captureSession(_ session: RoomCaptureSession, didProvide instruction: RoomCaptureSession.Instruction) {
        // Could surface coaching hints ("move left", "slow down") in a future polish.
    }

    func captureSession(_ session: RoomCaptureSession, didEndWith data: CapturedRoomData, error: Error?) {
        DispatchQueue.main.async { [weak self] in
            guard let self = self, !self.hasCompleted else { return }
            self.hasCompleted = true

            if let error = error {
                print("⚠️ Room capture error: \(error.localizedDescription)")
                self.completeWithResult(nil)
                return
            }

            // Use the most recent room from the live updates.
            // CapturedRoomData is an empty Codable wrapper in this SDK —
            // the actual room data was delivered via didAdd/didUpdate.
            if let finalRoom = self.latestRoom {
                let result = RoomPlanProcessor.process(finalRoom)
                print("🎉 Scan complete: \(Int(result.totalSqft)) sqft")
                self.pendingResult = result
            } else {
                print("⚠️ No room captured")
            }

            // If the post-processing view is being shown, DON'T complete here.
            // The user will tap Apple's Done in the post-processing, which
            // dismisses the modal, which triggers viewDidAppear on this VC.
            // We complete from there so the user sees the WOW factor FIRST,
            // then the sqft result.
            //
            // If shouldPresent returned false (error case), isShowingPostProcessing
            // is false, so we complete immediately.
            if !self.isShowingPostProcessing {
                self.completeWithResult(self.pendingResult)
            }
        }
    }

    // MARK: - View lifecycle

    override func viewDidAppear(_ animated: Bool) {
        super.viewDidAppear(animated)

        // This fires both:
        // 1. When the view first appears (right after viewDidLoad)
        // 2. When the post-processing modal is dismissed
        //
        // We only want to complete on case #2 (after the post-processing
        // is shown and then dismissed). The hasCompleted && pendingResult != nil
        // && isShowingPostProcessing check distinguishes the two cases —
        // case #1 has isShowingPostProcessing = false (post-processing hasn't
        // been requested yet), case #2 has isShowingPostProcessing = true.
        if hasCompleted && pendingResult != nil && isShowingPostProcessing {
            print("👋 Post-processing dismissed — completing flow")
            isShowingPostProcessing = false
            completeWithResult(pendingResult)
        }
    }

    // MARK: - Helpers

    /// Calls onComplete with the result (if any) and dismisses if needed.
    /// Called from didEndWith (when no post-processing) or viewDidAppear
    /// (when the post-processing was shown and dismissed).
    private func completeWithResult(_ result: ScanResult?) {
        if let result = result {
            pendingResult = nil
            // v2 M4 iOS Scanner Session 2c (2026-08-23) — pass the
            // raw CapturedRoom to the caller so it can export + upload
            // the .usdz file. The latestRoom may be nil if the scan
            // failed; the caller handles nil gracefully (just skips
            // the .usdz upload).
            onCapturedRoom?(latestRoom)
            onComplete(result)
            // onComplete sets isScanning = false in ScannerTabView,
            // which dismisses the fullScreenCover.
        } else {
            // No result (error or no room captured) — just dismiss.
            // Also pass nil for the captured room so the caller
            // knows there's nothing to upload.
            onCapturedRoom?(nil)
            dismiss(animated: true)
        }
    }
}
