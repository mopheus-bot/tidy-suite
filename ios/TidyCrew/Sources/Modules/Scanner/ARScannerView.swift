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
    ///
    /// v2 M4 iOS Session 4 (2026-08-25) — the result is now optional.
    /// When the AR session can't capture (simulator, hardware failure,
    /// user cancels before any data is captured), the wrapper calls
    /// onComplete(nil) so the SwiftUI fullScreenCover can dismiss
    /// cleanly. Before this change, completeWithResult(nil) only
    /// called UIKit's `dismiss(animated: true)` which doesn't reach
    /// the SwiftUI fullScreenCover parent (the parent is gated on
    /// `flow.phase`), so the AR view stayed on screen with the Done
    /// button doing nothing — the bug the user hit on 2026-08-25.
    let onComplete: (ScanResult?) -> Void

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
    private let onComplete: (ScanResult?) -> Void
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
        onComplete: @escaping (ScanResult?) -> Void,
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

        // v2 M4 iOS Session 4 (2026-08-25) — the simulator can't run
        // AR (no LiDAR), so tapping Done on the simulator just calls
        // stop() with no captured room → onComplete(nil). To let the
        // user test the post-AR flow (save-decision sheet + bid
        // creation) on the simulator, we add a "Demo scan" button
        // that synthesizes a realistic ScanResult and proceeds
        // through the rest of the flow. On a real device, the demo
        // button is still useful for showing prospects the bid
        // creation path without having to walk around the room.
        let demoButton = UIButton(type: .system)
        demoButton.setTitle("Demo scan (skip AR)", for: .normal)
        demoButton.titleLabel?.font = .systemFont(ofSize: 14, weight: .medium)
        demoButton.backgroundColor = UIColor.white.withAlphaComponent(0.15)
        demoButton.setTitleColor(.white, for: .normal)
        demoButton.layer.cornerRadius = 8
        demoButton.translatesAutoresizingMaskIntoConstraints = false
        demoButton.addTarget(self, action: #selector(didTapDemoScan), for: .touchUpInside)
        view.addSubview(demoButton)

        NSLayoutConstraint.activate([
            doneButton.leadingAnchor.constraint(equalTo: view.leadingAnchor, constant: 24),
            doneButton.trailingAnchor.constraint(equalTo: view.trailingAnchor, constant: -24),
            doneButton.bottomAnchor.constraint(equalTo: view.safeAreaLayoutGuide.bottomAnchor, constant: -24),
            doneButton.heightAnchor.constraint(equalToConstant: 56),

            demoButton.leadingAnchor.constraint(equalTo: view.leadingAnchor, constant: 24),
            demoButton.trailingAnchor.constraint(equalTo: view.trailingAnchor, constant: -24),
            demoButton.bottomAnchor.constraint(equalTo: doneButton.topAnchor, constant: -8),
            demoButton.heightAnchor.constraint(equalToConstant: 36)
        ])
    }

    @objc private func didTapDemoScan() {
        guard !hasCompleted else { return }
        hasCompleted = true
        // Synthesize a representative 1500 sqft office scan: 1
        // "Open Office" room + 3 surfaces (carpet + hardwood + tile).
        // The numbers are plausible enough to drive the post-AR
        // demo flow without being unrealistic.
        let demoResult = ScanResult(
            totalSqft: 1500,
            rooms: [
                Room(
                    label: "Open Office",
                    lengthM: 12.0,
                    widthM: 10.0,
                    heightM: 2.7,
                    sqft: 1290
                )
            ],
            surfaces: [
                Surface(category: "carpet", sqft: 1100),
                Surface(category: "hardwood", sqft: 250),
                Surface(category: "tile", sqft: 150)
            ],
            capturedAt: Date(),
            r2Key: nil
        )
        print("🎬 Demo scan synthesized: \(Int(demoResult.totalSqft)) sqft")
        // onCapturedRoom gets nil (no .usdz for the demo), then
        // onComplete fires with the synthetic result, which
        // transitions flow.phase to .savingDecision.
        onCapturedRoom?(nil)
        onComplete(demoResult)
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

        // v2 M4 iOS Session 4 (2026-08-25) — fallback for the
        // simulator (no LiDAR). RoomCaptureSession.run() can fail
        // silently on the simulator: didStartWith never fires and
        // didEndWith never fires either. Without this fallback, the
        // user taps Done and nothing happens. After 2 seconds, if
        // didEndWith hasn't fired, we force-call onComplete(nil)
        // ourselves so the SwiftUI fullScreenCover dismisses.
        // On a real device, didEndWith fires within ~100ms so this
        // timer is a no-op.
        DispatchQueue.main.asyncAfter(deadline: .now() + 2.0) { [weak self] in
            guard let self = self else { return }
            // If we already completed (via didEndWith → completeWithResult),
            // pendingResult is nil and the flow is finished — do nothing.
            // Otherwise: the AR session never produced a result, so we
            // surface nil to the caller. The ScannerTabView handler
            // treats nil as "discard the scan and dismiss".
            if self.pendingResult != nil || self.latestRoom != nil { return }
            // No room captured, no pending result. Force-complete.
            self.completeWithResult(nil)
        }
    }

    // MARK: - RoomCaptureViewDelegate

    func captureView(shouldPresent roomDataForProcessing: CapturedRoomData, error: Error?) -> Bool {
        // v2 M4 iOS Session 4 (2026-08-25) — temporarily skip
        // RoomCaptureView's built-in post-processing view. The
        // 3D model preview is a nice-to-have, but the dismissal
        // path is unreliable: Apple's Done button on the
        // post-processing modal doesn't trigger our VC's
        // viewDidAppear (the modal is owned by RoomCaptureView,
        // not by us), so the user gets stuck on the 3D model
        // with no way to proceed. The fix is either (a) wait for
        // a reliable Apple callback (doesn't exist), (b) build
        // our own 3D preview sheet (separate work), or (c) skip
        // the post-processing for now and let the
        // SaveDecisionSheet carry the "wow" (the big sqft
        // number). Going with (c) for the demo. The 3D model
        // is preserved on the scan + can be shown in a future
        // custom sheet if needed.
        return false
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
    ///
    /// v2 M4 iOS Session 4 (2026-08-25) — onComplete is now called
    /// with an OPTIONAL result. When the AR session can't capture
    /// (simulator, hardware failure), we pass nil so the SwiftUI
    /// parent's `flow.phase` can transition out of `.scanning` and
    /// the fullScreenCover can dismiss. Before this change, we
    /// called UIKit's `dismiss(animated:)` which doesn't reach
    /// the SwiftUI fullScreenCover parent — the AR view stayed on
    /// screen with the Done button doing nothing.
    private func completeWithResult(_ result: ScanResult?) {
        pendingResult = nil
        onCapturedRoom?(latestRoom)
        onComplete(result)
        // The caller's handler (ScannerTabView's onComplete) is
        // responsible for transitioning `flow.phase` to dismiss
        // the SwiftUI fullScreenCover. If the result is nil, the
        // handler transitions to .idle (cleaning up the failed
        // scan). If non-nil, it transitions to .savingDecision.
    }
}
