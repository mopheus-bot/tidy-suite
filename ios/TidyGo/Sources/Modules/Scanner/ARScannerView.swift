//
//  ARScannerView.swift
//  Tidy Go
//
//  SwiftUI wrapper around UIKit's RoomCaptureViewController. The Scanner
//  tab presents this as a fullScreenCover, the user walks around the room
//  capturing it, taps our custom Done button (or the Take Photo button
//  for screengrabs), the AR session ends, and the result comes back via
//  the callback.
//
//  Per-room detection is done in `RoomPlanProcessor.process(_:)` — the
//  per-room dimensions + sqft populate the `rooms[]` array in the
//  ScanResult (the billable unit for the bid calculator).
//
//  The 3D model preview strategy is:
//  • REAL AR PATH (device with LiDAR): return `true` from
//    `captureView(shouldPresent:)` so Apple's system 3D post-processing
//    overview shows the scanned room. Apple's overview is the only
//    properly-lit, interactive 3D surface that ships in the SDK. Its
//    "Done" button dismisses the modal hosted by RoomCaptureView's
//    INTERNAL VC, not ours — so we poll the captureView's subview
//    hierarchy for the post-processing view. When it disappears, we
//    fire `onComplete`. See `startPostProcessingDismissalPolling()`.
//  • DEMO PATH (simulator, no LiDAR): no CapturedRoom exists, so
//    Apple's overview has no data. We present our own `ScanPreview-
//    ViewController` which shows a SceneKit scene (a translucent
//    purple box sized to the demo scan's total sqft) + a custom Done
//    button that fires `onComplete` directly. The user gets the "wow"
//    of a rotating 3D model even on simulator.
//  • CACHED .usdz (re-viewing a saved scan): `ScanPreviewViewController`
//    shows the file via `QLPreviewController` (Quick Look).
//
//  Hardware requirement: iPhone Pro or iPad Pro with LiDAR.
//

import SwiftUI
import RoomPlan
import UIKit
import QuickLook
import SceneKit

// MARK: - Mock AR Mode (AI-agent / manual testing affordance)
//
// The real AR pipeline requires a LiDAR-equipped device. The
// simulator (and non-Pro devices) get the synthesized "demo" path
// automatically via `#if targetEnvironment(simulator)`.
//
// For AI-agent / automated testing, we also need the mock path to
// be drivable on a real device, and to be overridable on the
// simulator. The `TIDY_MOCK_AR` launch arg / env-var controls this:
//
//   simulator: defaults to mock; set TIDY_MOCK_AR=0 to force real
//   device:    defaults to real;  set TIDY_MOCK_AR=1 to force mock
//
// Pass it via `xcrun simctl launch <udid> com.tidyhq.go TIDY_MOCK_AR=1`
// (simctl forwards `KEY=VALUE` args as env-vars to the launched
// process). On a real device, set the scheme's "Arguments Passed
// On Launch" or "Environment Variables" in Xcode, or pass via
// `xcrun devicectl device process launch --env TIDY_MOCK_AR=1`.
private var shouldUseMockAR: Bool {
    let env = ProcessInfo.processInfo.environment["TIDY_MOCK_AR"]
    #if targetEnvironment(simulator)
    // Default: mock (real AR doesn't work without LiDAR).
    // "0" forces the real path; any other value keeps the default.
    return env != "0"
    #else
    // Default: real (this is a device, LiDAR is available).
    // "1" forces the mock path; anything else (including nil) keeps
    // the default.
    return env == "1"
    #endif
}

// MARK: - SwiftUI Wrapper

/// SwiftUI wrapper around the UIKit RoomCaptureViewController. The
/// Scanner tab presents this as a fullScreenCover. The user walks
/// around the room capturing it, taps our custom Done button (or the
/// Take Photo button for screengrabs), the AR session ends, and the
/// result comes back via the callback.
struct ARScannerView: UIViewControllerRepresentable {
    /// Called when the user has finished reviewing the 3D model
    /// (or when an error occurs). The result is the computed sqft
    /// + per-room breakdown + per-surface breakdown. The view
    /// dismisses itself before calling.
    let onComplete: (ScanResult?) -> Void

    /// Optional callback that receives the raw `CapturedRoom` so the
    /// caller can export + upload the .usdz file.
    var onCapturedRoom: ((CapturedRoom?) -> Void)?

    /// v2 M5 iOS Scanner (2026-08-27) — fired when the user taps the
    /// "Take Photo" button during the AR session. The closure receives
    /// a `PendingScan.PendingPhoto` (the screenshot is already
    /// packaged with localId + capturedAt + jpegData + width + height).
    /// The ScannerTabView wires this to `flow.addPhoto(...)` so the
    /// photo is included in the eventual `POST /api/buildings/:id/
    /// measurements/:id/photos/:photoId/upload`.
    var onTakePhoto: ((PendingScan.PendingPhoto) -> Void)?

    /// Optional file URL for a `.usdz` cached on disk — passed when
    /// this ARScannerView is being used to display an existing scan's
    /// 3D model (e.g. the ScannerFlowState re-presents the AR view to
    /// show the .usdz after the AR session ends). When non-nil, the
    /// view skips the AR session and just shows the QLPreviewController.
    /// When nil, the view starts a fresh AR session.
    var cachedUSDZURL: URL?

    /// v2 M4 iOS M5.2c (2026-09-05) — the live bottom sheet model
    /// (per design doc §3.2). The AR session pushes incremental
    /// updates to this model as RoomPlan detects new sections +
    /// objects; the `LiveARSheet` SwiftUI view subscribes and
    /// renders the per-room mini-list in real time. The wizard
    /// creates one of these and shares it with both this view
    /// and the `LiveARSheet` overlay.
    var liveSheetModel: LiveARSheetModel?

    func makeUIViewController(context: Context) -> RoomCaptureViewController {
        RoomCaptureViewController(
            onComplete: onComplete,
            onCapturedRoom: onCapturedRoom,
            onTakePhoto: onTakePhoto,
            cachedUSDZURL: cachedUSDZURL,
            liveSheetModel: liveSheetModel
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
    private let onTakePhoto: ((PendingScan.PendingPhoto) -> Void)?
    /// When non-nil, the view skips the AR session and just shows the
    /// QLPreviewController for this .usdz. Used by the "review an
    /// existing scan's 3D model" path.
    private let cachedUSDZURL: URL?
    /// v2 M4 iOS M5.2c (2026-09-05) — the live bottom sheet model.
    /// Pushed to from the RoomCaptureSession delegate as the
    /// session detects new sections + objects.
    private let liveSheetModel: LiveARSheetModel?
    private var hasCompleted = false
    /// Latches true the moment we fire `onComplete` so the polling
    /// path and the manual-Done path can't double-fire. The user's
    /// custom Done button works in BOTH states (AR active AND system
    /// 3D overview showing) — whichever fires first wins.
    private var hasCalledOnComplete = false

    /// The most recent CapturedRoom delivered by didUpdate. We cache
    /// this because didEndWith delivers an empty CapturedRoomData —
    /// the actual room data was delivered via didAdd/didUpdate.
    private var latestRoom: CapturedRoom?

    /// The computed ScanResult, waiting to be returned to the parent
    /// after the user dismisses the QLPreviewController (the custom
    /// 3D model preview).
    private var pendingResult: ScanResult?

    /// The file URL for the .usdz export. Set after `didEndWith`
    /// exports the file, used by the QLPreviewController. Stays alive
    /// until `uploadAssetsAfterSave` reads the bytes + deletes the
    /// file (it's on the scanner flow state, not here, after
    /// completeWithResult fires).
    private var usdzFileURL: URL?

    /// The currently-presented 3D model preview. We keep a strong
    /// reference so the QLPreviewController (embedded as a child of
    /// `ScanPreviewViewController`) isn't deallocated mid-presentation.
    /// Typed as `UIViewController?` because the new preview is a
    /// `ScanPreviewViewController` (a custom container) — not a raw
    /// `QLPreviewController` — see the class doc below for why.
    private var previewController: UIViewController?

    /// Timer that polls for Apple's system 3D post-processing view
    /// to be dismissed. Active only on the real AR path. The system
    /// overview is presented by RoomCaptureView's INTERNAL VC, so we
    /// can't rely on `viewDidAppear`/`viewWillDisappear` of our VC
    /// — we watch the captureView's subview tree instead. See
    /// `startPostProcessingDismissalPolling()`.
    private var postProcessingDismissalTimer: Timer?

    init(
        onComplete: @escaping (ScanResult?) -> Void,
        onCapturedRoom: ((CapturedRoom?) -> Void)? = nil,
        onTakePhoto: ((PendingScan.PendingPhoto) -> Void)? = nil,
        cachedUSDZURL: URL? = nil,
        liveSheetModel: LiveARSheetModel? = nil
    ) {
        self.onComplete = onComplete
        self.onCapturedRoom = onCapturedRoom
        self.onTakePhoto = onTakePhoto
        self.cachedUSDZURL = cachedUSDZURL
        self.liveSheetModel = liveSheetModel
        super.init(nibName: nil, bundle: nil)
    }

    required init?(coder: NSCoder) {
        fatalError("init(coder:) is not supported for RoomCaptureViewController")
    }

    override func viewWillDisappear(_ animated: Bool) {
        super.viewWillDisappear(animated)
        // Stop polling if the user navigates away before the system
        // overview is dismissed (e.g. swipes down to dismiss the
        // SwiftUI fullScreenCover).
        stopPostProcessingDismissalPolling()
    }

    override func viewDidLoad() {
        super.viewDidLoad()
        view.backgroundColor = .black

        if cachedUSDZURL != nil {
            // Review path: skip AR entirely, just show the .usdz
            // in QLPreviewController.
            presentCachedUSDZPreview()
        } else {
            // Capture path: start the AR session.
            setupCaptureView()
            setupDoneButton()
            setupTakePhotoButton()
            startSession()
        }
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

        // v2 M5 (2026-08-27) — escape hatches within the scanner.
        // Two SEPARATE buttons stacked above the Done button:
        //
        // • **Manual entry** — opens a SwiftUI sheet (presented
        //   from this VC via `presentManualEntry()`) where the
        //   operator types in total sqft + optional surface
        //   breakdown. The result is returned as a real
        //   `ScanResult` so the bid form's prefill is the same
        //   shape as a scanned room. For prospects whose space
        //   isn't LiDAR-scannable on-site (or for the operator
        //   who has a recent measurement to reuse).
        //
        // • **Skip** — for when the operator wants to spin up a
        //   bid without ANY measurements (e.g. they have their
        //   own numbers, or they're scaffolding a draft to fill
        //   in later). Returns nil from `onComplete` — the bid
        //   form opens with empty areas.
        //
        // Per the 2026-08-27 author direction: "the skip button
        // within the scanner, but separate them a little more".
        // Two distinct escape hatches — Manual entry and Skip —
        // sit above the primary Done button.
        let manualEntryButton = UIButton(type: .system)
        manualEntryButton.setTitle("Manual entry", for: .normal)
        manualEntryButton.titleLabel?.font = .systemFont(ofSize: 14, weight: .semibold)
        manualEntryButton.backgroundColor = UIColor.white.withAlphaComponent(0.25)
        manualEntryButton.setTitleColor(.white, for: .normal)
        manualEntryButton.layer.cornerRadius = 8
        manualEntryButton.translatesAutoresizingMaskIntoConstraints = false
        manualEntryButton.addTarget(self, action: #selector(didTapManualEntry), for: .touchUpInside)
        manualEntryButton.accessibilityLabel = "Enter measurements manually"
        view.addSubview(manualEntryButton)

        let skipButton = UIButton(type: .system)
        skipButton.setTitle("Skip — create bid without measurements", for: .normal)
        skipButton.titleLabel?.font = .systemFont(ofSize: 13, weight: .regular)
        skipButton.backgroundColor = .clear
        skipButton.setTitleColor(.white.withAlphaComponent(0.7), for: .normal)
        skipButton.translatesAutoresizingMaskIntoConstraints = false
        skipButton.addTarget(self, action: #selector(didTapSkip), for: .touchUpInside)
        skipButton.accessibilityLabel = "Skip and create bid without measurements"
        view.addSubview(skipButton)

        NSLayoutConstraint.activate([
            doneButton.leadingAnchor.constraint(equalTo: view.leadingAnchor, constant: 24),
            doneButton.trailingAnchor.constraint(equalTo: view.trailingAnchor, constant: -24),
            doneButton.bottomAnchor.constraint(equalTo: view.safeAreaLayoutGuide.bottomAnchor, constant: -24),
            doneButton.heightAnchor.constraint(equalToConstant: 56),

            // Manual entry — directly above Done, with an 8pt gap.
            manualEntryButton.leadingAnchor.constraint(equalTo: view.leadingAnchor, constant: 24),
            manualEntryButton.trailingAnchor.constraint(equalTo: view.trailingAnchor, constant: -24),
            manualEntryButton.bottomAnchor.constraint(equalTo: doneButton.topAnchor, constant: -8),
            manualEntryButton.heightAnchor.constraint(equalToConstant: 40),

            // Skip — text-only button above Manual entry. Lower
            // visual weight on purpose (it's the "I just want out"
            // escape hatch, not a primary action).
            skipButton.leadingAnchor.constraint(equalTo: view.leadingAnchor, constant: 24),
            skipButton.trailingAnchor.constraint(equalTo: view.trailingAnchor, constant: -24),
            skipButton.bottomAnchor.constraint(equalTo: manualEntryButton.topAnchor, constant: -4),
            skipButton.heightAnchor.constraint(equalToConstant: 32)
        ])
    }

    /// v2 M5 iOS Scanner (2026-08-27) — the "Take Photo" button.
    /// Floats on the right side of the AR view (above the Done
    /// button), available throughout the entire scan session. A
    /// single tap captures a screenshot of the current AR view
    /// (with the room overlay) and packages it as a PendingPhoto
    /// for the eventual save flow.
    ///
    /// Implementation: `UIGraphicsImageRenderer` + `drawHierarchy`
    /// renders the captureView to a UIImage. The image is the
    /// screengrab the user expects — the AR room with the
    /// detected surfaces overlay. JPEG-compressed to ~70% quality
    /// (AR screengrabs are visually busy, lower quality is fine).
    private func setupTakePhotoButton() {
        let photoButton = UIButton(type: .system)
        let config = UIImage.SymbolConfiguration(pointSize: 22, weight: .semibold)
        photoButton.setImage(UIImage(systemName: "camera.fill", withConfiguration: config), for: .normal)
        photoButton.tintColor = .white
        photoButton.backgroundColor = UIColor.white.withAlphaComponent(0.2)
        photoButton.layer.cornerRadius = 28
        photoButton.translatesAutoresizingMaskIntoConstraints = false
        photoButton.addTarget(self, action: #selector(didTapTakePhoto), for: .touchUpInside)
        photoButton.accessibilityLabel = "Take photo"
        view.addSubview(photoButton)

        NSLayoutConstraint.activate([
            photoButton.trailingAnchor.constraint(equalTo: view.trailingAnchor, constant: -24),
            photoButton.bottomAnchor.constraint(equalTo: view.safeAreaLayoutGuide.bottomAnchor, constant: -24),
            photoButton.widthAnchor.constraint(equalToConstant: 56),
            photoButton.heightAnchor.constraint(equalToConstant: 56)
        ])
    }

    @objc private func didTapTakePhoto() {
        guard let captureView = self.captureView else { return }
        // Render the captureView (AR view + RoomPlan overlay) to a
        // UIImage. UIGraphicsImageRenderer is the right tool — it
        // handles the off-screen render context + scale factor for
        // the device's display.
        let renderer = UIGraphicsImageRenderer(bounds: captureView.bounds)
        let image = renderer.image { _ in
            captureView.drawHierarchy(in: captureView.bounds, afterScreenUpdates: false)
        }
        guard let jpegData = image.jpegData(compressionQuality: 0.7) else { return }
        let photo = PendingScan.PendingPhoto(
            localId: UUID().uuidString,
            capturedAt: Date(),
            lat: nil,
            lng: nil,
            jpegData: jpegData,
            width: Int(image.size.width),
            height: Int(image.size.height)
        )
        onTakePhoto?(photo)
    }

    /// Synthesize a representative 1500 sqft office scan: 2
    /// rooms (Open Office + Conference Room) + 3 surfaces
    /// (carpet + hardwood + tile). The numbers are plausible
    /// enough to drive the post-AR flow on the simulator (where
    /// the real AR pipeline never delivers a CapturedRoom).
    ///
    /// Called from `didTapDone` on the simulator — Done on the
    /// simulator routes here so the user gets the same 3D preview
    /// → SaveDecisionSheet flow as a real scan.
    ///
    /// v2 M4 iOS M5.1a (2026-09-03) — the demo also populates the
    /// new "capture everything" surface (capturedObjects + sections +
    /// surfaceConfidence + doorIsOpenCount). Real-device scans will
    /// produce similar data from RoomPlan; the demo shows what a
    /// typical furnished office looks like.
    private func synthesizeAndCompleteWithDemo() {
        let demoResult = ScanResult(
            totalSqft: 1500,
            rooms: [
                Room(
                    label: "Open Office",
                    lengthM: 12.0,
                    widthM: 10.0,
                    heightM: 2.7,
                    sqft: 1290
                ),
                Room(
                    label: "Conference Room",
                    lengthM: 5.0,
                    widthM: 4.0,
                    heightM: 2.7,
                    sqft: 215
                )
            ],
            surfaces: [
                Surface(category: "carpet", sqft: 1100),
                Surface(category: "hardwood", sqft: 250),
                Surface(category: "tile", sqft: 150)
            ],
            wallCount: 8,
            doorCount: 2,
            windowCount: 3,
            openingCount: 0,
            capturedAt: Date(),
            r2Key: nil,
            // M5.1a — realistic demo objects for a 1500 sqft furnished
            // office. Mirrors what a real LiDAR scan of an open-office
            // + conference room would detect.
            capturedObjects: demoCapturedObjects(),
            sections: demoSections(),
            roomIdentifier: UUID(),  // synthetic UUID for the demo
            story: 0,
            version: 1,
            surfaceConfidence: SurfaceConfidence(
                wallHigh: 8, wallMedium: 0, wallLow: 0,
                floorHigh: 2, floorMedium: 0, floorLow: 0,
                doorHigh: 2, doorMedium: 0, doorLow: 0,
                windowHigh: 3, windowMedium: 0, windowLow: 0
            ),
            doorIsOpenCount: 1,  // 1 of the 2 doors is open
            // M5.1b — per-surface metadata + per-door state +
            // polygon-accurate sqft. The Open Office is rectangular
            // (12m × 10m = 120 m² = 1290 sqft), but the Conference
            // Room is L-shaped (5m × 4m minus a 2m × 2m notch =
            // 16 m² = 172 sqft). The polygon-accurate area
            // (16 × 10.7639 = 172 sqft) differs from the
            // bounding-box approximation (5 × 4 × 10.7639 = 215
            // sqft) — this is the wedge v2 in action.
            capturedSurfaces: demoCapturedSurfaces(),
            doorStates: demoDoorStates(),
            polygonAccurateSqft: 1290.0 + 172.0  // 1462 sqft (vs 1505 bounding-box)
        )
        print("🎬 Demo scan synthesized: \(Int(demoResult.totalSqft)) sqft (bounding-box) / \(Int(demoResult.polygonAccurateSqft ?? 0)) sqft (polygon-accurate), \(demoResult.rooms.count) rooms, \(demoResult.capturedObjects.count) objects, \(demoResult.capturedSurfaces.count) surfaces")
        onCapturedRoom?(nil)  // no .usdz for the demo
        completeWithResult(demoResult)
    }

    /// M5.1a — the demo's per-object data. Realistic for a 1500 sqft
    /// furnished office: a meeting table + 4 chairs + 2 desks + 2
    /// office chairs + 1 sofa + 1 sink + 1 toilet + 1 refrigerator +
    /// 1 stove + 1 TV + 3 storage cabinets. The category + attribute
    /// pairs are what make the M5.2 review screen interesting (the
    /// operator can uncheck the chairs if the prospect doesn't want
    /// chair cleaning).
    private func demoCapturedObjects() -> [CapturedObject] {
        // Helper to make a CapturedObject with a transform that's
        // plausibly positioned in the room. The transform is just
        // an identity translation (we don't model rotation in the
        // demo); the demo focuses on the data shape, not the
        // rendering.
        func obj(
            id: UUID = UUID(),
            category: String,
            confidence: String = "high",
            lengthM: Double,
            widthM: Double,
            heightM: Double,
            x: Double = 0,
            y: Double = 0,
            z: Double = 0,
            attributes: [String] = [],
            story: Int = 0
        ) -> CapturedObject {
            // Identity rotation, translation = (x, y, z). Column-major
            // 4x4: column 0 = (1,0,0,0), column 1 = (0,1,0,0),
            // column 2 = (0,0,1,0), column 3 = (x, y, z, 1).
            let transform = SIMDTransform(m: [
                1, 0, 0, 0,    // column 0
                0, 1, 0, 0,    // column 1
                0, 0, 1, 0,    // column 2
                x, y, z, 1,    // column 3 (translation)
            ])
            return CapturedObject(
                id: id,
                category: category,
                confidence: confidence,
                dimensions: SIMDLengths(lengthM: lengthM, widthM: widthM, heightM: heightM),
                transform: transform,
                attributes: attributes,
                story: story,
                parentIdentifier: nil
            )
        }

        return [
            // Conference room furniture
            obj(category: "table", lengthM: 2.4, widthM: 1.2, heightM: 0.75,
                x: 5, y: 0.4, z: 5,
                attributes: ["table.dining"]),
            obj(category: "chair", lengthM: 0.5, widthM: 0.5, heightM: 0.9,
                x: 4.5, y: 0.45, z: 5,
                attributes: ["chair.dining", "chair.arms"]),
            obj(category: "chair", lengthM: 0.5, widthM: 0.5, heightM: 0.9,
                x: 5.5, y: 0.45, z: 5,
                attributes: ["chair.dining", "chair.arms"]),
            obj(category: "chair", lengthM: 0.5, widthM: 0.5, heightM: 0.9,
                x: 5, y: 0.45, z: 4.5,
                attributes: ["chair.dining", "chair.arms"]),
            obj(category: "chair", lengthM: 0.5, widthM: 0.5, heightM: 0.9,
                x: 5, y: 0.45, z: 5.5,
                attributes: ["chair.dining", "chair.arms"]),
            obj(category: "television", lengthM: 1.2, widthM: 0.05, heightM: 0.7,
                x: 5, y: 1.2, z: 7),

            // Open-office furniture
            obj(category: "table", lengthM: 1.6, widthM: 0.8, heightM: 0.75,
                x: 10, y: 0.4, z: 3,
                attributes: ["table.coffee"]),
            obj(category: "sofa", lengthM: 2.0, widthM: 0.9, heightM: 0.85,
                x: 10, y: 0.4, z: 7,
                attributes: ["sofa.rectangular", "sofa.singleSeat"]),
            obj(category: "storage", lengthM: 1.2, widthM: 0.4, heightM: 1.8,
                x: 11, y: 0.9, z: 1,
                attributes: ["storage.cabinet"]),
            obj(category: "storage", lengthM: 1.2, widthM: 0.4, heightM: 1.8,
                x: 11, y: 0.9, z: 2,
                attributes: ["storage.cabinet"]),
            obj(category: "storage", lengthM: 0.8, widthM: 0.3, heightM: 1.5,
                x: 11, y: 0.75, z: 3,
                attributes: ["storage.shelf"]),

            // Bathroom fixtures
            obj(category: "sink", lengthM: 0.6, widthM: 0.5, heightM: 0.85,
                x: 1, y: 0.85, z: 8),
            obj(category: "toilet", lengthM: 0.4, widthM: 0.7, heightM: 0.4,
                x: 2, y: 0.2, z: 8),

            // Kitchenette appliances
            obj(category: "refrigerator", lengthM: 0.7, widthM: 0.7, heightM: 1.8,
                x: 13, y: 0.9, z: 9),
            obj(category: "stove", lengthM: 0.6, widthM: 0.6, heightM: 0.9,
                x: 12.5, y: 0.45, z: 9),
        ]
    }

    /// M5.1a — the demo's per-section data. A typical 1500 sqft
    /// office has 3 semantic regions: an open office, a conference
    /// room, and a small kitchenette/bathroom area. The labels
    /// drive the M5.3 per-region pricing (kitchen rate ≠ bedroom
    /// rate).
    private func demoSections() -> [CapturedSectionInfo] {
        [
            CapturedSectionInfo(
                label: "livingRoom",  // RoomPlan calls the open office this
                center: SIMD3DPoint(x: 8, y: 0, z: 5),
                story: 0
            ),
            CapturedSectionInfo(
                label: "diningRoom",  // the conference room
                center: SIMD3DPoint(x: 5, y: 0, z: 5),
                story: 0
            ),
            CapturedSectionInfo(
                label: "kitchen",  // the kitchenette/bathroom area
                center: SIMD3DPoint(x: 12, y: 0, z: 9),
                story: 0
            )
        ]
    }

    /// M5.1b — the demo's per-surface data. 8 walls + 2 floors
    /// (one rectangular, one L-shaped) + 2 doors (one open, one
    /// closed) + 3 windows. The L-shaped conference room is the
    /// headline: its polygon-accurate area is 172 sqft, but the
    /// bounding-box approximation (5m × 4m = 20 m² = 215 sqft)
    /// over-counts. This is the wedge v2 — "we measure more than
    /// the competition" because we capture the actual shape, not
    /// just the bounding box.
    private func demoCapturedSurfaces() -> [CapturedSurface] {
        // Helper for an identity-rotation 4x4 transform with the
        // given translation.
        func transform(x: Double, y: Double, z: Double) -> SIMDTransform {
            SIMDTransform(m: [
                1, 0, 0, 0,
                0, 1, 0, 0,
                0, 0, 1, 0,
                x, y, z, 1
            ])
        }
        // The Open Office floor — a 12m × 10m rectangle. 4 corners
        // in the XZ plane (Y=0, the floor).
        let openOfficeFloor = CapturedSurface(
            id: UUID(),
            category: "floor",
            confidence: "high",
            dimensions: SIMDLengths(lengthM: 12, widthM: 10, heightM: 0.05),
            transform: transform(x: 6, y: 0, z: 5),
            polygonCorners: [
                SIMD3DPoint(x: 0, y: 0, z: 0),
                SIMD3DPoint(x: 12, y: 0, z: 0),
                SIMD3DPoint(x: 12, y: 0, z: 10),
                SIMD3DPoint(x: 0, y: 0, z: 10)
            ],
            curve: nil,
            completedEdges: ["top", "right", "bottom", "left"],
            story: 0,
            parentIdentifier: nil
        )
        // The Conference Room floor — an L-shape: 5m × 4m minus a
        // 2m × 2m notch in the top-right. 6 corners (the L has 6
        // vertices). Area = (5 × 4) - (2 × 2) = 16 m² = 172 sqft.
        let conferenceRoomFloor = CapturedSurface(
            id: UUID(),
            category: "floor",
            confidence: "high",
            dimensions: SIMDLengths(lengthM: 5, widthM: 4, heightM: 0.05),
            transform: transform(x: 4, y: 0, z: 2.5),
            polygonCorners: [
                SIMD3DPoint(x: 2, y: 0, z: 0),
                SIMD3DPoint(x: 7, y: 0, z: 0),
                SIMD3DPoint(x: 7, y: 0, z: 2),
                SIMD3DPoint(x: 5, y: 0, z: 2),
                SIMD3DPoint(x: 5, y: 0, z: 4),
                SIMD3DPoint(x: 2, y: 0, z: 4)
            ],
            curve: nil,
            completedEdges: ["top", "right", "bottom", "left"],
            story: 0,
            parentIdentifier: nil
        )
        // 8 walls — rectangular, all with high confidence. We
        // don't list them individually here (the real RoomPlan
        // would), but we include a couple for the demo to show
        // the wire shape.
        var walls: [CapturedSurface] = []
        for i in 0..<8 {
            walls.append(CapturedSurface(
                id: UUID(),
                category: "wall",
                confidence: "high",
                dimensions: SIMDLengths(lengthM: 2.7, widthM: 3.5, heightM: 0.15),
                transform: transform(x: Double(i), y: 1.35, z: 0),
                polygonCorners: [
                    SIMD3DPoint(x: -1.75, y: 0, z: 0),
                    SIMD3DPoint(x: 1.75, y: 0, z: 0),
                    SIMD3DPoint(x: 1.75, y: 2.7, z: 0),
                    SIMD3DPoint(x: -1.75, y: 2.7, z: 0)
                ],
                curve: i == 7 ? CapturedSurfaceCurve(
                    centerX: 0, centerY: 1.35, radius: 0.15,
                    startAngleRadians: 0, endAngleRadians: .pi / 2
                ) : nil,  // wall #8 is curved (atrium-style)
                completedEdges: ["top", "right", "bottom", "left"],
                story: 0,
                parentIdentifier: nil
            ))
        }
        return walls + [openOfficeFloor, conferenceRoomFloor]
    }

    /// M5.1b — the demo's per-door state. 2 doors: one open, one
    /// closed. The open one is the conference-room door; the
    /// closed one is the bathroom door.
    private func demoDoorStates() -> [DoorState] {
        [
            DoorState(id: UUID(), isOpen: true),   // conference room
            DoorState(id: UUID(), isOpen: false)   // bathroom
        ]
    }

    /// v2 M5 (2026-08-27) — the "Manual entry" escape hatch within
    /// the scanner. Opens a SwiftUI sheet (presented from this VC
    /// via `presentManualEntry()`) where the operator types in
    /// total sqft + optional surface breakdown. The result is
    /// returned as a real `ScanResult` so the bid form's prefill
    /// is the same shape as a scanned room.
    @objc private func didTapManualEntry() {
        guard !hasCompleted else { return }
        hasCompleted = true
        presentManualEntry()
    }

    /// v2 M5 (2026-08-27) — the "Skip" escape hatch within the
    /// scanner. Returns nil from `onComplete`, which tells the
    /// BidGenerator wizard to open BidEditView with empty areas.
    /// The operator will fill in the measurements later (or via
    /// the building's areas, or manually in the bid form).
    @objc private func didTapSkip() {
        guard !hasCompleted else { return }
        hasCompleted = true
        onComplete(nil)
    }

    /// Presents the ManualMeasurementView as a sheet on top of
    /// the AR view. The sheet calls back via the closure passed
    /// to it; we then call `onComplete` with the result.
    private func presentManualEntry() {
        let onCompleteClosure: (ScanResult?) -> Void = { [weak self] result in
            guard let self = self else { return }
            // Dismiss the sheet, then fire onComplete. The
            // sheet has already set `hasCompleted = true`
            // before the user tapped Save, so we don't
            // double-fire.
            self.dismiss(animated: true) {
                if let result = result {
                    self.onCapturedRoom?(nil)  // no .usdz for manual entry
                    self.onComplete(result)
                } else {
                    // User cancelled — restore the scanner
                    // state so they can try again.
                    self.hasCompleted = false
                }
            }
        }
        let manualView = BidManualMeasurementView(onComplete: onCompleteClosure)
        let manualVC = UIHostingController(rootView: manualView)
        // Page sheet with medium + large detents + grabber for the
        // standard sheet experience (rounded top + drag-to-dismiss).
        manualVC.modalPresentationStyle = UIModalPresentationStyle.pageSheet
        if let sheet = manualVC.sheetPresentationController {
            sheet.detents = [UISheetPresentationController.Detent.medium(), UISheetPresentationController.Detent.large()]
            sheet.prefersGrabberVisible = true
        }
        present(manualVC, animated: true)
    }

    private func startSession() {
        var config = RoomCaptureSession.Configuration()
        config.isCoachingEnabled = true
        captureView.captureSession.delegate = self
        captureView.captureSession.run(configuration: config)
    }

    @objc private func didTapDone() {
        // The custom purple Done button at the bottom of the AR view
        // is the user's ONE reliable dismissal surface. It has to
        // work in three states:
        //
        // • AR session active on a real device: stop the session.
        //   `didEndWith` will fire, `shouldPresent` returns true,
        //   Apple's system 3D overview shows. Polling starts.
        // • AR session active on the SIMULATOR: captureSession.stop()
        //   has no effect (no LiDAR) and `didEndWith` never fires.
        //   Previously the 2s safety-net fallback called
        //   `completeWithResult(nil)` → `flow.discard()`, which made
        //   the AR view collapse with no follow-up — the user saw
        //   the picker never appeared. Now we synthesize a demo
        //   result and show the 3D preview directly, so the user
        //   gets preview → tap Done → SaveDecisionSheet.
        // • System 3D overview showing (hasCompleted already true):
        //   the user is staring at the 3D model, can't easily find
        //   Apple's hidden system Done, taps our visible button —
        //   fire onComplete directly. SwiftUI parent dismisses the
        //   fullScreenCover, which dismisses this VC, which dismisses
        //   the system overview (it's a child of the captureView in
        //   our view hierarchy).
        if hasCompleted {
            // System 3D overview is showing. Dismiss via the
            // polling path's same code so the two paths can't
            // double-fire.
            fireOnCompleteAfterOverviewDismissal()
            return
        }
        // v2 M5 (2026-08-27) — BUG FIX. We previously set
        // `hasCompleted = true` here, but that flag is checked by
        // `captureSession(_:didEndWith:error:)` to short-circuit
        // duplicate processing — setting it before the session
        // actually ended caused `didEndWith` to return early
        // WITHOUT populating `pendingResult`. The 2s safety-net
        // then saw `pendingResult == nil && latestRoom == nil` and
        // called `completeWithResult(nil)` → `onComplete(nil)`,
        // which dismissed the wizard without a measurement and
        // stranded the user on the Bid Generator list instead of
        // showing BidEditView. The correct double-fire guard is
        // `hasCalledOnComplete` in `fireOnCompleteAfterOverview-
        // Dismissal()` — leave `hasCompleted` to be set by
        // `didEndWith` so the result actually gets captured.

        if shouldUseMockAR {
            // Mock AR path — either simulator (no LiDAR) or
            // TIDY_MOCK_AR=1 on a real device. The real AR
            // pipeline never produces a CapturedRoom, so we
            // synthesize a representative scan and proceed through
            // the normal post-scan flow (3D preview →
            // BidEditView). The env-var override exists so
            // AI-agent / automated tests can drive the post-AR
            // flow deterministically on any device.
            synthesizeAndCompleteWithDemo()
        } else {
            // Real AR path. Stop without pausing the underlying AR
            // session (iOS 17+ API) so RoomPlan's post-processing
            // view can use the same ARSession without conflict.
            captureView.captureSession.stop(pauseARSession: false)
            // didEndWith will fire and we'll handle the rest from
            // there. It sets `hasCompleted = true` itself, which
            // is what gates the "overview already showing" branch
            // of this method for the user's second Done tap.

            // Real-device safety net: if didEndWith somehow doesn't
            // fire within 2s (hardware failure, user cancel, capture
            // session in a bad state), force-complete with nil so
            // the AR view doesn't hang. The mock path above handles
            // its own dismissal synchronously, so this never runs
            // in the mock case.
            DispatchQueue.main.asyncAfter(deadline: .now() + 2.0) { [weak self] in
                guard let self = self else { return }
                if self.hasCompleted { return }
                if self.pendingResult != nil || self.latestRoom != nil { return }
                self.completeWithResult(nil)
            }
        }
    }

    // MARK: - RoomCaptureViewDelegate

    func captureView(shouldPresent roomDataForProcessing: CapturedRoomData, error: Error?) -> Bool {
        // Return TRUE: show Apple's system 3D model overview (the "wow"
        // surface the user asked for). Apple's overview is the only
        // way to deliver a properly-lit, interactive 3D model of the
        // scanned room. The dismissal callback doesn't reach our VC
        // (the modal is hosted by RoomCaptureView's INTERNAL VC, not
        // ours) — so we poll the captureView's subview hierarchy for
        // the post-processing view. When it disappears, we fire
        // `onComplete`. See `startPostProcessingDismissalPolling()`.
        return true
    }

    // MARK: - RoomCaptureSessionDelegate

    func captureSession(_ session: RoomCaptureSession, didStartWith configuration: RoomCaptureSession.Configuration) {
        print("🎬 Room capture session started")
    }

    func captureSession(_ session: RoomCaptureSession, didAdd room: CapturedRoom) {
        latestRoom = room
        pushLiveSheetUpdate(from: room)
    }

    func captureSession(_ session: RoomCaptureSession, didUpdateWith room: CapturedRoom) {
        latestRoom = room
        pushLiveSheetUpdate(from: room)
    }

    func captureSession(_ session: RoomCaptureSession, didChange room: CapturedRoom) {
        latestRoom = room
        pushLiveSheetUpdate(from: room)
    }

    func captureSession(_ session: RoomCaptureSession, didRemove room: CapturedRoom) {
        // A room segment was removed; we keep the latest room.
    }

    /// v2 M4 iOS M5.2c (2026-09-05) — push the current
    /// CapturedRoom's sections + objects to the live sheet
    /// model. Called on every didAdd/didUpdate/didChange. The
    /// model dedupes (we add sections only if they're new), so
    /// repeated calls are cheap.
    ///
    /// Marshals to the main actor because the model is
    /// @MainActor-isolated. The session delegate fires on a
    /// background queue.
    private func pushLiveSheetUpdate(from room: CapturedRoom) {
        guard let model = liveSheetModel else { return }
        // Capture the data we need on the current thread, then
        // jump to main to mutate the model.
        let sectionLabels = room.sections.map { Self.sectionLabelString($0.label) }
        let objectItems: [(category: String, sectionLabel: String?)] = room.objects.map { obj in
            let category = Self.objectCategoryString(obj.category)
            // CapturedRoom.Object has a `parentIdentifier` that
            // links to a surface; for our purposes we just
            // attach to the first detected section (RoomPlan
            // doesn't give a per-object section label directly).
            // A more accurate association would be via
            // spatial proximity, but the M5.2c "wow" is the
            // count, not the precision.
            return (category, sectionLabels.first)
        }
        DispatchQueue.main.async {
            // Sections first.
            for label in sectionLabels {
                model.addSection(label: label)
            }
            // Then objects.
            for item in objectItems {
                model.addItem(category: item.category, sectionLabel: item.sectionLabel)
            }
        }
    }

    /// Convert Apple's `Object.Category` enum to the wire-format
    /// string. The enum's `description` matches the raw value
    /// (e.g. `.table` → "table"), so we just lowercase + use it
    /// directly. This pins the iOS-side wire format for the
    /// live sheet to match the post-scan review's wire format.
    private static func objectCategoryString(_ category: CapturedRoom.Object.Category) -> String {
        return String(describing: category).lowercased()
    }

    /// Convert Apple's `Section.Label` enum to a human-readable
    /// section name. Apple's raw values are camelCase
    /// (e.g. `.livingRoom` → "livingRoom"); the post-scan
    /// review's wire format is also lowercase, so this matches.
    private static func sectionLabelString(_ label: CapturedRoom.Section.Label) -> String {
        return String(describing: label).lowercased()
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
            // CapturedRoomData is an empty Codable wrapper — the
            // actual room data was delivered via didAdd/didUpdate.
            if let finalRoom = self.latestRoom {
                let result = RoomPlanProcessor.process(finalRoom)
                print("🎉 Scan complete: \(Int(result.totalSqft)) sqft, \(result.rooms.count) rooms")
                self.pendingResult = result
            } else {
                print("⚠️ No room captured")
            }

            // We returned TRUE from shouldPresent, so Apple's system
            // 3D post-processing overview is now showing. completeWithResult
            // will (a) start the polling that detects when the user
            // dismisses the system overview, and (b) kick off the .usdz
            // export in the background for the eventual upload.
            self.completeWithResult(self.pendingResult)
        }
    }

    // MARK: - Flow

    /// Process a finished scan. Branches based on whether we have a
    /// real `CapturedRoom` (from a device with LiDAR) or a synthetic
    /// result (from the demo button on simulator):
    ///
    /// • REAL: Apple's system 3D overview is already showing (we
    ///   returned `true` from `captureView(shouldPresent:)`). We start
    ///   a polling timer that watches for the post-processing view to
    ///   disappear from the captureView's subview hierarchy. When it
    ///   does, we fire `onComplete` and clean up. The .usdz export
    ///   runs in the background for the eventual upload.
    /// • DEMO: no CapturedRoom, no system overview to show. We present
    ///   our own `ScanPreviewViewController` with a SceneKit scene
    ///   (a translucent purple box sized to the demo scan's total
    ///   sqft) + a custom Done button. The Done button calls
    ///   `onComplete` directly — no polling needed.
    private func completeWithResult(_ result: ScanResult?) {
        // If the result is nil (sim, hardware failure, user cancel),
        // call onComplete directly — no preview to show.
        guard let result = result else {
            pendingResult = nil
            onComplete(nil)
            return
        }
        pendingResult = result

        if latestRoom != nil {
            // REAL AR PATH. Apple's overview is showing. Start polling
            // for its dismissal.
            startPostProcessingDismissalPolling()

            // Export .usdz in the background for the eventual upload.
            // (Not needed for the preview — Apple already has the data.)
            Task {
                guard let room = self.latestRoom else { return }
                do {
                    let data = try await USDZExporter.export(room)
                    let tempDir = FileManager.default.temporaryDirectory
                    let fileName = "scan-\(UUID().uuidString).usdz"
                    let url = tempDir.appendingPathComponent(fileName)
                    try data.write(to: url)
                    await MainActor.run {
                        self.usdzFileURL = url
                    }
                } catch {
                    print("⚠️ .usdz export failed (for upload): \(error.localizedDescription)")
                    // The user can still complete the flow; the upload
                    // step will retry or skip if the file is missing.
                }
            }
        } else {
            // DEMO PATH (simulator). Show our own preview with a
            // SceneKit placeholder.
            presentDemoPreview(result: result)
        }
    }

    /// Polls the captureView's subview hierarchy for Apple's
    /// post-processing view. When it disappears (user tapped the
    /// system Done button), fires `onComplete` with the pending
    /// result and tears down the timer. Hard cap: 5 minutes — if the
    /// system overview somehow stays up forever, we still proceed.
    ///
    /// v2 M5 (2026-08-27) — race fix. Previously the polling fired
    /// `onComplete` the first time it found the overview NOT visible,
    /// which meant if Apple took >0.2s to present the overview (very
    /// common — Apple's presentation is async), the polling fired
    /// before the user ever saw the 3D model, collapsing the AR view
    /// without showing the post-processing step. Now we only fire
    /// once we've seen the overview visible at least once ("appeared
    /// → dismissed" is the only path that completes the flow). If
    /// the overview never appears within 5s, we force-complete as a
    /// safety net so the user isn't stuck on a blank AR view.
    private func startPostProcessingDismissalPolling() {
        stopPostProcessingDismissalPolling()
        let startedAt = Date()
        var overviewHasBeenVisible = false
        let timer = Timer.scheduledTimer(withTimeInterval: 0.2, repeats: true) { [weak self] timer in
            guard let self = self else {
                timer.invalidate()
                return
            }
            let elapsed = Date().timeIntervalSince(startedAt)
            // Hard cap: 5 minutes.
            if elapsed > 300 {
                print("⚠️ Post-processing polling timed out after 5 min — forcing onComplete")
                timer.invalidate()
                self.postProcessingDismissalTimer = nil
                self.fireOnCompleteAfterOverviewDismissal()
                return
            }
            if self.isPostProcessingViewVisible() {
                overviewHasBeenVisible = true
            } else if overviewHasBeenVisible {
                // Overview appeared, then was dismissed — the user
                // is done with the 3D model. Fire onComplete.
                timer.invalidate()
                self.postProcessingDismissalTimer = nil
                self.fireOnCompleteAfterOverviewDismissal()
            } else if elapsed > 5 {
                // Overview never appeared within 5s. Don't leave the
                // user staring at a blank AR view — force-complete.
                print("⚠️ Post-processing view never appeared — forcing onComplete after 5s")
                timer.invalidate()
                self.postProcessingDismissalTimer = nil
                self.fireOnCompleteAfterOverviewDismissal()
            }
        }
        self.postProcessingDismissalTimer = timer
    }

    private func stopPostProcessingDismissalPolling() {
        postProcessingDismissalTimer?.invalidate()
        postProcessingDismissalTimer = nil
    }

    private func fireOnCompleteAfterOverviewDismissal() {
        // Latch so the polling-detected dismissal and the manual
        // Done tap can't both fire onComplete.
        guard !hasCalledOnComplete else { return }
        hasCalledOnComplete = true
        // Stop the polling — we're done waiting.
        stopPostProcessingDismissalPolling()
        let result = pendingResult
        let room = latestRoom
        pendingResult = nil
        latestRoom = nil
        if let room = room {
            onCapturedRoom?(room)
        }
        onComplete(result)
    }

    /// Walks the captureView's subview tree looking for Apple's
    /// post-processing view. Apple's class is internal but its name
    /// contains "PostProcessing" — that's our marker.
    private func isPostProcessingViewVisible() -> Bool {
        guard let captureView = self.captureView else { return false }
        return Self.containsPostProcessingView(in: captureView)
    }

    private static func containsPostProcessingView(in view: UIView) -> Bool {
        let className = String(describing: type(of: view))
        if className.contains("PostProcessing") || className.contains("RoomCaptureProcessing") {
            return true
        }
        for subview in view.subviews {
            if containsPostProcessingView(in: subview) {
                return true
            }
        }
        return false
    }

    /// Presents the demo-path preview: a SceneKit scene with a
    /// translucent purple box sized to the demo scan's total sqft,
    /// plus a custom Done button. The user gets the "wow" of seeing
    /// a real 3D model on simulator.
    private func presentDemoPreview(result: ScanResult) {
        let previewVC = ScanPreviewViewController(scanResult: result) { [weak self] in
            guard let self = self else { return }
            self.previewController = nil
            self.onCapturedRoom?(nil)  // no CapturedRoom for demo
            self.onComplete(result)
        }
        self.previewController = previewVC
        present(previewVC, animated: true)
    }

    /// Review path: present the 3D model of a previously-saved
    /// scan. Used when the ScannerFlowState re-presents the AR
    /// view to show the .usdz from a prior scan. The flow
    /// doesn't continue after the preview (no onComplete call)
    /// — this is a read-only review.
    private func presentCachedUSDZPreview() {
        guard let url = cachedUSDZURL else { return }
        let previewVC = ScanPreviewViewController(usdzURL: url) { [weak self] in
            self?.previewController = nil
        }
        self.previewController = previewVC
        present(previewVC, animated: true)
    }
}

// MARK: - ScanPreviewViewController
//
// v2 M5 iOS Scanner (2026-08-27) — custom container for the 3D
// model preview. Two display modes:
//
// • `.usdz(URL)` — re-viewing a saved scan. We embed a
//   `QLPreviewController` (Apple Quick Look) as a child VC. The
//   custom Done button at the bottom of the screen calls
//   `onDone` directly — `QLPreviewControllerDelegate.previewCon-
//   trollerDidDismiss(_:)` doesn't fire reliably in all iOS
//   contexts (a known quirk when QL is presented from inside a
//   SwiftUI `fullScreenCover`), so we don't depend on it.
//
// • `.scanResult(ScanResult)` — demo path on simulator. No
//   `CapturedRoom` exists (no LiDAR), so there's no .usdz to show.
//   We build a SceneKit scene with a translucent purple box
//   sized to the scan's total sqft, with a per-room overlay. The
//   user can drag to rotate (SCNView's built-in camera control).
//   Same custom Done button at the bottom.
//
// Either way, the Done button is the only dismissal path. The
// `onDone` closure is invoked synchronously, then the VC
// dismisses. No delegate roundtrip.

class ScanPreviewViewController: UIViewController, QLPreviewControllerDataSource {
    enum Mode {
        case usdz(URL)
        case scanResult(ScanResult)
    }

    private let mode: Mode
    private let onDone: () -> Void
    private let preview = QLPreviewController()
    private let scnView = SCNView()

    init(usdzURL: URL, onDone: @escaping () -> Void) {
        self.mode = .usdz(usdzURL)
        self.onDone = onDone
        super.init(nibName: nil, bundle: nil)
        modalPresentationStyle = .fullScreen
    }

    init(scanResult: ScanResult, onDone: @escaping () -> Void) {
        self.mode = .scanResult(scanResult)
        self.onDone = onDone
        super.init(nibName: nil, bundle: nil)
        modalPresentationStyle = .fullScreen
    }

    required init?(coder: NSCoder) {
        fatalError("init(coder:) is not supported for ScanPreviewViewController")
    }

    override func viewDidLoad() {
        super.viewDidLoad()
        view.backgroundColor = .black

        switch mode {
        case .usdz(let url):
            setupQLPreview(url: url)
        case .scanResult(let result):
            setupSCNView(result: result)
        }

        setupDoneButton()
    }

    private func setupQLPreview(url: URL) {
        addChild(preview)
        view.addSubview(preview.view)
        preview.view.frame = view.bounds
        preview.view.autoresizingMask = [.flexibleWidth, .flexibleHeight]
        preview.dataSource = self
        preview.didMove(toParent: self)
    }

    private func setupSCNView(result: ScanResult) {
        let scene = SCNScene()
        scene.background.contents = UIColor(red: 0.05, green: 0.05, blue: 0.08, alpha: 1.0)

        // Floor plane — gives the box a ground to sit on.
        let floor = SCNFloor()
        floor.firstMaterial?.diffuse.contents = UIColor(white: 0.2, alpha: 1.0)
        floor.firstMaterial?.specular.contents = UIColor(white: 0.3, alpha: 1.0)
        let floorNode = SCNNode(geometry: floor)
        scene.rootNode.addChildNode(floorNode)

        // Translucent purple box sized to the scan's total sqft.
        // The user can drag to rotate via SCNView's camera control.
        let sideMeters = max(2.0, sqrt(result.totalSqft) * 0.3048)
        let box = SCNBox(
            width: CGFloat(sideMeters),
            height: 2.7,
            length: CGFloat(sideMeters),
            chamferRadius: 0.0
        )
        let purple = UIColor(red: 0.40, green: 0.20, blue: 0.60, alpha: 1.0)
        box.firstMaterial?.diffuse.contents = purple.withAlphaComponent(0.35)
        box.firstMaterial?.transparency = 0.35
        box.firstMaterial?.isDoubleSided = true
        let boxNode = SCNNode(geometry: box)
        boxNode.position = SCNVector3(0, 1.35, 0)
        scene.rootNode.addChildNode(boxNode)

        // Per-room overlay — one tinted box per detected room, so
        // the user can see the per-room breakdown the bid calculator
        // is going to use. Tints are derived from the TidySuite
        // primary purple (HSL rotation).
        let roomCount = max(1, result.rooms.count)
        for (i, room) in result.rooms.enumerated() {
            let hue = CGFloat(i) / CGFloat(roomCount)
            let color = UIColor(
                hue: 0.78 + hue * 0.1,  // anchored around TidySuite purple
                saturation: 0.6,
                brightness: 0.95,
                alpha: 0.55
            )
            let roomBox = SCNBox(
                width: CGFloat(max(0.5, room.widthM)),
                height: CGFloat(max(0.5, room.heightM)),
                length: CGFloat(max(0.5, room.lengthM)),
                chamferRadius: 0.0
            )
            roomBox.firstMaterial?.diffuse.contents = color
            roomBox.firstMaterial?.transparency = 0.55
            roomBox.firstMaterial?.isDoubleSided = true
            let roomNode = SCNNode(geometry: roomBox)
            // Stack rooms along the X axis so they're visible side-by-side.
            let xOffset = Float(i) * Float(sideMeters) * 0.4
            roomNode.position = SCNVector3(xOffset, Float(max(0.5, room.heightM)) / 2, 0)
            scene.rootNode.addChildNode(roomNode)
        }

        // Camera — pulled back far enough to see the whole box.
        let cameraNode = SCNNode()
        cameraNode.camera = SCNCamera()
        cameraNode.position = SCNVector3(0, 4, Float(sideMeters) * 1.6)
        cameraNode.eulerAngles = SCNVector3(-Float.pi / 6, 0, 0)
        scene.rootNode.addChildNode(cameraNode)

        // Lighting — omni light from above for even illumination.
        let lightNode = SCNNode()
        lightNode.light = SCNLight()
        lightNode.light?.type = .omni
        lightNode.position = SCNVector3(0, 8, 0)
        scene.rootNode.addChildNode(lightNode)

        // Ambient light so the underside isn't pitch black.
        let ambientNode = SCNNode()
        ambientNode.light = SCNLight()
        ambientNode.light?.type = .ambient
        ambientNode.light?.color = UIColor(white: 0.4, alpha: 1.0)
        scene.rootNode.addChildNode(ambientNode)

        scnView.frame = view.bounds
        scnView.autoresizingMask = [.flexibleWidth, .flexibleHeight]
        scnView.scene = scene
        scnView.allowsCameraControl = true  // user can drag to rotate
        scnView.backgroundColor = .black
        scnView.antialiasingMode = .multisampling4X
        view.addSubview(scnView)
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
        doneButton.accessibilityLabel = "Done viewing 3D model"
        view.addSubview(doneButton)

        NSLayoutConstraint.activate([
            doneButton.leadingAnchor.constraint(equalTo: view.leadingAnchor, constant: 24),
            doneButton.trailingAnchor.constraint(equalTo: view.trailingAnchor, constant: -24),
            doneButton.bottomAnchor.constraint(equalTo: view.safeAreaLayoutGuide.bottomAnchor, constant: -24),
            doneButton.heightAnchor.constraint(equalToConstant: 56)
        ])
    }

    @objc private func didTapDone() {
        onDone()
        dismiss(animated: true)
    }

    // MARK: - QLPreviewControllerDataSource

    func numberOfPreviewItems(in controller: QLPreviewController) -> Int {
        1
    }

    func previewController(_ controller: QLPreviewController, previewItemAt index: Int) -> QLPreviewItem {
        if case .usdz(let url) = mode {
            return url as QLPreviewItem
        }
        return URL(fileURLWithPath: "/dev/null") as QLPreviewItem
    }
}
