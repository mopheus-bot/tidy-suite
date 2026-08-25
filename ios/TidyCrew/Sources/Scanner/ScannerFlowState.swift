//
//  ScannerFlowState.swift
//  Tidy Crew
//
//  The state machine that drives the Scanner tab's flow.
//
//  Per M4 spec §2.1 + the Session 2b plan §1, the Scanner flow
//  has 6 states + 2 async transitions. Modeling this as a state
//  machine (vs. scattered @State booleans) prevents illegal state
//  combinations like "scanning + saving" simultaneously, and
//  makes the transitions explicit.
//
//  The flow:
//    [idle] → tap "Start Scan" → [picking building]
//    [picking building] → pick today/org/new → [building selected]
//    [building selected] → tap "Scan this building" → [scanning]
//    [scanning] → scan completes + post-processing dismisses → [result ready]
//    [result ready] → tap "Save" → [saving] → success → [saved]
//    [saved] → 3s toast → [idle]
//    At any point: tap "Discard" → [idle] (discards the current scan)
//
//  Per-app-version: 2b (Session 2 of 3 for the M4 iOS Scanner
//  buildout, 2026-08-23).
//

import Foundation
import Combine
import RoomPlan

/// The 6 phases of the Scanner flow. Each phase corresponds to
/// one visible state of the Scanner tab.
enum ScannerPhase: Equatable {
    case idle
    /// The building picker sheet is presented. User hasn't picked
    /// a building yet.
    case pickingBuilding
    /// The AR session is active (full-screen overlay shown).
    case scanning
    /// The scan completed + the post-processing view dismissed.
    /// The save sheet is presented with the scan result.
    case resultReady
    /// The save network call is in flight.
    case saving
    /// The save succeeded. The success toast is showing.
    case saved
}

/// The selected building context for the scan. Set when the user
/// picks "Today at <X>" or from the org list. Nil during
/// [pickingBuilding] and after [idle].
enum BuildingContext: Equatable {
    /// A pre-existing building (selected from today's jobs or the
    /// org list). The `Building` struct comes from `API/Models.swift`.
    case existing(Building)
    /// A freshly-created building from the "New building" form.
    /// The `Building` struct is the response from POST /api/buildings.
    case newBuilding(Building)

    var building: Building {
        switch self {
        case .existing(let b), .newBuilding(let b):
            return b
        }
    }

    var displayName: String {
        building.name
    }
}

/// The result of a scan, pending save. Captured at the moment the
/// AR session dismisses (the scan finished + the post-processing
/// view showed the 3D model).
///
/// NOT Equatable because PendingScan contains `Data` (the photo
/// bytes) + `CapturedRoom` (Apple's ARKit type, which isn't
/// Equatable). The fields that ARE equatable are compared
/// individually where needed (the ScannerFlowState compares
/// `pendingScan.scanResult.id` for dedup checks).
struct PendingScan {
    let scanResult: ScanResult
    var notes: String
    /// Photo references captured during the scan. Session 2b
    /// leaves this empty (photos are a Session 2c deliverable —
    /// the placeholder Add Photo button didn't fire).
    /// Session 2c: the SaveScanSheet adds photos to this array
    /// before the user taps Save.
    var photos: [PendingPhoto]

    /// The raw CapturedRoom from the AR session. Session 2c: the
    /// ScannerFlowState exports this to a .usdz file + uploads
    /// it to R2 via the new /usdz endpoint. Nil if the scan failed
    /// or the user cancelled before the post-processing view
    /// dismissed (in which case we skip the .usdz upload).
    var capturedRoom: CapturedRoom?

    struct PendingPhoto {
        let localId: String  // client-side UUID for the photo
        let capturedAt: Date
        let lat: Double?
        let lng: Double?
        // The JPEG bytes + image dimensions. Session 2c.
        let jpegData: Data
        let width: Int
        let height: Int
    }
}

/// The main state holder. Lives inside ScannerTabView as an
/// `@StateObject` so the view re-renders on every state change.
///
/// The state is the source of truth for which surface the Scanner
/// tab renders. Views observe the @Published properties and
/// switch their body accordingly.
@MainActor
final class ScannerFlowState: ObservableObject {

    /// The current phase. Drives the visible surface.
    @Published var phase: ScannerPhase = .idle

    /// The selected building context. Set when the user picks a
    /// building from the picker sheet; cleared on [idle].
    @Published var buildingContext: BuildingContext?

    /// The scan result waiting to be saved. Set when the AR session
    /// completes; cleared after the save succeeds or is discarded.
    @Published var pendingScan: PendingScan?

    /// v2 M4 Session 3 (2026-08-23) — the bid context for office
    /// scans. Set by BidContextSheet when an office/owner user
    /// picks a draft bid. Used as the measurement's `notes` field
    /// prefix (full bid-measurement linking is a future schema
    /// migration). Nil for crew scans (which use the building picker
    /// directly).
    @Published var activeBidId: String?

    /// The last successful scan (the one that just saved). Used by
    /// the success toast + the recent scans list refresh.
    @Published var lastSavedMeasurement: BuildingMeasurement?

    /// The raw CapturedRoom from the AR session's most recent
    /// completion (Session 2c). Stashed here by ScannerTabView's
    /// ARScannerView.onCapturedRoom callback, then consumed by
    /// `uploadAssetsAfterSave` to export + upload the .usdz file.
    /// Cleared on discard + resetForSignOut.
    @Published var lastCapturedRoom: CapturedRoom?

    /// The photos waiting to be uploaded. Set by the SaveScanSheet's
    /// "Add photo" button. Cleared after the save succeeds or is
    /// discarded.
    @Published var pendingPhotos: [PendingScan.PendingPhoto] = []

    /// The recent scans list for the currently-selected building.
    /// Repopulated when a new scan is saved (so the user sees
    /// their scan at the top immediately).
    @Published var recentScans: [BuildingMeasurement] = []

    /// The last error message from a save attempt. Cleared on the
    /// next attempt.
    @Published var saveError: String?

    /// The last error message from a building-list load. Cleared
    /// on retry.
    @Published var loadError: String?

    // MARK: - State transitions

    /// Start the flow: show the building picker.
    func startScan() {
        guard phase == .idle || phase == .saved else { return }
        phase = .pickingBuilding
    }

    /// The user picked a building from the picker (today's jobs,
    /// org list, OR the new-building form). Stores the context +
    /// pre-loads the recent scans list.
    func didSelectBuilding(_ context: BuildingContext) async {
        buildingContext = context
        phase = .idle
        await loadRecentScans()
    }

    /// The user tapped "Scan this building" on the Scanner tab.
    /// Transitions to [scanning] so the full-screen AR overlay
    /// shows.
    func startARSession() {
        guard buildingContext != nil else { return }
        phase = .scanning
    }

    /// The notes the user typed in the SaveScanSheet. Synced
    /// from the SaveScanSheet's local @State when the user taps Save.
    /// (Per the save flow in SaveScanSheet.)
    var notes: String = ""

    /// The AR session completed + the post-processing view
    /// dismissed. Stores the result + transitions to [resultReady].
    /// `room` is the raw CapturedRoom (for .usdz export in 2c);
    /// nil if the scan failed or the user cancelled.
    func didFinishScan(_ result: ScanResult, room: CapturedRoom? = nil) {
        pendingScan = PendingScan(
            scanResult: result,
            notes: notes,
            photos: pendingPhotos,  // carry over any photos added before scan
            capturedRoom: room
        )
        phase = .resultReady
    }

    /// Add a photo to the pending photos list. Called from the
    /// SaveScanSheet's "Add photo" button (Session 2c).
    func addPhoto(_ photo: PendingScan.PendingPhoto) {
        pendingPhotos.append(photo)
    }

    /// Remove a photo from the pending photos list (the photo
    /// thumbnail's delete button in the SaveScanSheet).
    func removePhoto(localId: String) {
        pendingPhotos.removeAll { $0.localId == localId }
    }

    /// The user tapped "Save" in the save sheet. Posts to the
    /// backend (POST /api/buildings/:id/measurements) + on success
    /// transitions to [saved].
    ///
    /// Session 2d: if the POST fails (network down, server down),
    /// the measurement save is ENQUEUED via OfflineCacheIntegration
    /// (instead of erroring). The user sees a "Will sync when you're
    /// back online" success state + the flusher retries the save
    /// when connectivity returns.
    func saveMeasurement() async {
        guard let scan = pendingScan,
              let building = buildingContext else {
            return
        }
        phase = .saving
        saveError = nil

        do {
            let endpoint = Endpoint.createBuildingMeasurement(
                buildingId: building.building.id,
                totalSqft: scan.scanResult.totalSqft,
                surfaces: scan.scanResult.surfaces.map {
                    SurfacePayload(category: $0.category, sqft: $0.sqft)
                },
                rooms: scan.scanResult.rooms.map { room in
                    RoomPayload(
                        label: room.label,
                        lengthM: room.lengthM,
                        widthM: room.widthM,
                        heightM: room.heightM,
                        sqft: room.sqft
                    )
                },
                capturedAt: scan.scanResult.capturedAt,
                r2UsdzKey: scan.scanResult.r2Key,
                notes: scan.notes.isEmpty ? nil : scan.notes
            )
            let resp = try await TidyAPIClient.shared.send(
                endpoint,
                as: MeasurementsResponse.self
            )
            try await handleSaveSuccess(
                measurement: resp.measurements[0],
                pendingScan: scan
            )
            // Clear the pending state + transition to [saved].
            pendingScan = nil
            pendingPhotos = []
            phase = .saved
            // After 3 seconds, return to idle so the next "Start
            // Scan" tap doesn't show the success state.
            Task {
                try? await Task.sleep(nanoseconds: 3_000_000_000)
                if phase == .saved { phase = .idle }
            }
        } catch {
            // Session 2d: POST failed (network or server). Enqueue for
            // offline processing + show "Will sync" success (the user
            // doesn't see the error — the queue handles it transparently).
            await enqueueMeasurementSave(scan: scan, buildingId: building.building.id)
            await handleSaveSuccessOfflinePending(buildingName: building.displayName)
            saveError = nil
        }
    }

    /// Called after a successful measurement POST. Updates the recent
    /// list + uploads the .usdz + photos.
    private func handleSaveSuccess(
        measurement: BuildingMeasurement,
        pendingScan: PendingScan
    ) async {
        recentScans.insert(measurement, at: 0)
        lastSavedMeasurement = measurement

        // Session 2c: upload the .usdz + photos AFTER the
        // measurement saves. The measurement endpoint returns
        // 201 fast; the asset uploads are best-effort
        // (failures don't roll back the measurement).
        await uploadAssetsAfterSave(
            measurement: measurement,
            pendingScan: pendingScan
        )
    }

    /// Called when the measurement POST failed and the scan was
    /// enqueued for offline processing. Shows the user a "saved
    /// (pending sync)" success state + transitions to idle after
    /// 3 seconds. The recent-scans list can't show this scan until
    /// the queue drains (because we don't have a real measurement
    /// ID yet — the backend assigns it on POST).
    private func handleSaveSuccessOfflinePending(buildingName: String) async {
        phase = .saved
        Task {
            try? await Task.sleep(nanoseconds: 3_000_000_000)
            if phase == .saved { phase = .idle }
        }
    }

    /// Enqueue the measurement save + photos + .usdz for offline
    /// processing. Called when the POST fails (network down).
    /// Each piece becomes a separate QueuedEvent that the flusher
    /// will retry when connectivity returns.
    private func enqueueMeasurementSave(
        scan: PendingScan,
        buildingId: String
    ) async {
        let integration = OfflineCacheIntegration.shared
        // 1. Enqueue the measurement POST itself.
        let payload = MeasurementQueuePayload(
            totalSqft: scan.scanResult.totalSqft,
            surfaces: scan.scanResult.surfaces.map { SurfacePayload(category: $0.category, sqft: $0.sqft) },
            rooms: scan.scanResult.rooms.map { room in
                RoomPayload(
                    label: room.label,
                    lengthM: room.lengthM,
                    widthM: room.widthM,
                    heightM: room.heightM,
                    sqft: room.sqft
                )
            },
            capturedAtMillis: Int64(scan.scanResult.capturedAt.timeIntervalSince1970 * 1000),
            r2UsdzKey: scan.scanResult.r2Key,
            notes: scan.notes.isEmpty ? nil : scan.notes
        )
        if let payloadData = try? JSONEncoder().encode(payload),
           let base64 = payloadData.base64EncodedString() as String? {
            _ = try? await integration.enqueueWrite(
                .createMeasurement(
                    buildingId: buildingId,
                    payloadBase64: base64,
                    capturedAtMillis: payload.capturedAtMillis
                )
            )
        }
        // 2. Enqueue each photo (the flusher runs the 3-call
        // CameraUpload.upload flow once the measurement ID is known).
        for photo in scan.photos {
            let base64 = photo.jpegData.base64EncodedString()
            _ = try? await integration.enqueueWrite(
                .createPhoto(
                    measurementId: "_pending_",  // backend assigns the real ID on flush
                    kind: "detail",
                    contentType: "image/jpeg",
                    sizeBytes: photo.jpegData.count,
                    capturedAtMillis: Int64(photo.capturedAt.timeIntervalSince1970 * 1000),
                    payloadBase64: base64
                )
            )
        }
        // 3. Enqueue the .usdz upload (also pending measurement ID).
        if let room = lastCapturedRoom,
           let usdzData = try? await USDZExporter.export(room) {
            let base64 = usdzData.base64EncodedString()
            _ = try? await integration.enqueueWrite(
                .uploadUSDZ(
                    buildingId: buildingId,
                    measurementId: "_pending_",
                    payloadBase64: base64
                )
            )
        }
    }

    /// Best-effort upload of the .usdz file + the photos AFTER the
    /// measurement saves. Failures are logged but don't roll back
    /// the measurement (the sqft + surfaces data is the important
    /// part; the 3D model + photos are nice-to-have).
    ///
    /// The flow:
    ///   1. Export the CapturedRoom → .usdz file → PUT /usdz
    ///   2. For each pending photo: POST /photos + PUT /upload +
    ///      POST /commit (the 3-call CameraUpload flow)
    private func uploadAssetsAfterSave(
        measurement: BuildingMeasurement,
        pendingScan: PendingScan
    ) async {
        // Step 1: .usdz upload (if we have a CapturedRoom). The
        // CapturedRoom is stored separately in `lastCapturedRoom`
        // (set by the ARScannerView's onCapturedRoom callback in
        // ScannerTabView) — not on pendingScan. This is because
        // pendingScan gets cleared after a successful save, but the
        // .usdz upload happens AFTER the save.
        if let room = lastCapturedRoom {
            do {
                let usdzData = try await USDZExporter.export(room)
                _ = try await TidyAPIClient.shared.uploadUSDZ(
                    buildingId: measurement.buildingId,
                    measurementId: measurement.id,
                    usdzData: usdzData
                )
            } catch {
                // Log + move on — the measurement is saved. The
                // .usdz is nice-to-have; the user can re-scan if
                // they want the 3D model.
                print("⚠️ .usdz upload failed: \(error)")
            }
            // Clear so the next scan doesn't try to re-upload.
            lastCapturedRoom = nil
        }

        // Step 2: photo uploads (if any). The CameraUpload flow
        // is sequential — we don't upload multiple photos in
        // parallel because the 3-call-per-photo pattern doesn't
        // benefit from parallelism (each upload is bounded by
        // network round-trip latency, not server concurrency).
        for photo in pendingScan.photos {
            let capturedPhoto = CapturedPhoto(
                jpegData: photo.jpegData,
                width: photo.width,
                height: photo.height,
                capturedAt: photo.capturedAt,
                lat: photo.lat,
                lng: photo.lng
            )
            do {
                _ = try await CameraUpload.upload(
                    measurementId: measurement.id,
                    photo: capturedPhoto
                )
            } catch {
                // Log + move on — same rationale as the .usdz upload.
                print("⚠️ photo upload failed: \(error)")
            }
        }
    }

    /// The user tapped "Discard" in the save sheet OR cancelled
    /// the building picker. Resets to [idle] + clears any pending
    /// scan + keeps the building context (so the next scan goes
    /// against the same building).
    func discard() {
        pendingScan = nil
        pendingPhotos = []
        lastCapturedRoom = nil
        activeBidId = nil
        saveError = nil
        phase = .idle
    }

    /// Sign-out cleanup. Resets everything so the next user gets
    /// a fresh state.
    func resetForSignOut() {
        buildingContext = nil
        recentScans = []
        pendingScan = nil
        pendingPhotos = []
        lastCapturedRoom = nil
        saveError = nil
        loadError = nil
        phase = .idle
    }

    // MARK: - Network loads

    /// Fetch the recent scans for the currently-selected building.
    /// Called after the user picks a building + after each save.
    func loadRecentScans() async {
        guard let buildingContext = buildingContext else {
            recentScans = []
            return
        }
        do {
            let resp = try await TidyAPIClient.shared.send(
                .buildingMeasurements(buildingId: buildingContext.building.id),
                as: MeasurementsResponse.self
            )
            // Sort newest first (the backend already does this,
            // but explicit sort guards against schema drift).
            recentScans = resp.measurements.sorted { $0.capturedAt > $1.capturedAt }
            loadError = nil
        } catch {
            loadError = (error as? APIError)?.localizedDescription
                ?? "Couldn't load recent scans."
        }
    }
}
