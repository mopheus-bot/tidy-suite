//
//  ScannerFlowState.swift
//  Tidy Crew
//
//  The state machine that drives the office/owner Scanner tab's
//  flow. v2 M4 iOS Session 4 (2026-08-25) — REWRITE for the
//  scan-first, no-building-picker ordering.
//
//  Locked flow:
//    [idle] → tap "Start Scan" → [scanning]   (AR opens immediately)
//    [scanning] → didFinishScan → [savingDecision]
//    [savingDecision] → tap "Attach to draft bid" → [saving] → [saved]
//    [savingDecision] → tap "Create new bid" → [creatingBid] → [saving] → [saved]
//    [saved] → 3s → [idle]
//    At any point: tap "Discard" → [idle]
//
//  Removed in this rewrite:
//    - BuildingContext enum (no more upfront building picker)
//    - .pickingBuilding phase
//    - didSelectBuilding + startARSession methods
//    - per-building recentScans list (replaced with a global
//      recentMeasurements list, since the scan no longer needs
//      to be associated with a building at scan time)
//
//  Per-app-version: 2b → 4 (Session 4 — flow rework, 2026-08-25).
//

import Foundation
import Combine
import RoomPlan

/// The 5 phases of the office/owner Scanner flow. Each phase
/// corresponds to one visible state of the Scanner tab. The
/// crew flow has its own phases + UI (see crewFlow if it
/// exists; if not, the crew view reuses officeView with the
/// pre-rewrite behavior).
enum ScannerPhase: Equatable {
    /// Initial state. The big "Start Scan" button is shown.
    case idle
    /// AR session is running (full-screen overlay).
    case scanning
    /// The AR session completed + the post-processing view
    /// dismissed. The save-decision sheet is presented with
    /// the scan result, asking the user to either attach to
    /// an existing draft bid or create a new bid from the
    /// scan.
    case savingDecision
    /// The "Create new bid" path is in flight (form open +
    /// user hasn't tapped Save yet, OR a network call is in
    /// flight to POST /api/buildings + /api/bids).
    case creatingBid
    /// The save network call is in flight. UI shows a spinner.
    case saving
    /// The save succeeded. The success toast is showing.
    case saved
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
    /// Photo references captured during the scan. The Session 2c
    /// Add Photo flow adds to this array before the user taps
    /// Save. On the new scan-first flow, the user adds photos
    /// in the savingDecision phase (between AR done and bid
    /// choice).
    var photos: [PendingPhoto]

    /// The raw CapturedRoom from the AR session. The Session 2c
    /// .usdz export uses this. Nil if the scan failed or the
    /// user cancelled before the post-processing view
    /// dismissed.
    var capturedRoom: CapturedRoom?

    struct PendingPhoto {
        let localId: String  // client-side UUID for the photo
        let capturedAt: Date
        let lat: Double?
        let lng: Double?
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

    /// The scan result waiting to be saved. Set when the AR session
    /// completes; cleared after the save succeeds or is discarded.
    @Published var pendingScan: PendingScan?

    /// The notes the user typed in the save sheet. Synced from
    /// the sheet's local @State when the user taps Save.
    var notes: String = ""

    /// The draft bid the user picked to attach the scan to. Set
    /// when the user taps "Attach to draft bid" in the
    /// savingDecision sheet. Cleared after save or discard.
    @Published var selectedDraftBid: Bid?

    /// The last successful scan (the one that just saved). Used by
    /// the success toast + the recent measurements list refresh.
    @Published var lastSavedMeasurement: BuildingMeasurement?

    /// The raw CapturedRoom from the AR session's most recent
    /// completion. Stashed here by ScannerTabView's
    /// ARScannerView.onCapturedRoom callback, then consumed by
    /// `uploadAssetsAfterSave` to export + upload the .usdz file.
    @Published var lastCapturedRoom: CapturedRoom?

    /// The photos waiting to be uploaded. Set by the
    /// savingDecision sheet's "Add photo" button. Cleared after
    /// the save succeeds or is discarded.
    @Published var pendingPhotos: [PendingScan.PendingPhoto] = []

    /// The org's recent measurements, across all buildings. The
    /// Scanner tab's recent-scans list shows this (replacing the
    /// old per-building list — the new flow has no upfront
    /// building selection, so the list is org-wide).
    /// Repopulated on tab appearance + after each save.
    @Published var recentMeasurements: [BuildingMeasurement] = []

    /// The last error message from a save attempt. Cleared on the
    /// next attempt.
    @Published var saveError: String?

    /// The last error message from a recent-measurements load.
    /// Cleared on retry.
    @Published var loadError: String?

    // MARK: - State transitions

    /// Tap "Start Scan" on the Scanner tab. Opens the AR session
    /// IMMEDIATELY (no building picker, no bid picker, no
    /// confirmation). This is the demo "wow" — tap → camera.
    func startScan() {
        guard phase == .idle || phase == .saved else { return }
        phase = .scanning
    }

    /// The AR session completed + the post-processing view
    /// dismissed. Stores the result + transitions to
    /// [savingDecision] (the post-scan decision sheet).
    func didFinishScan(_ result: ScanResult, room: CapturedRoom? = nil) {
        pendingScan = PendingScan(
            scanResult: result,
            notes: notes,
            photos: pendingPhotos,
            capturedRoom: room
        )
        phase = .savingDecision
    }

    /// Add a photo to the pending photos list. Called from the
    /// savingDecision sheet's "Add photo" button.
    func addPhoto(_ photo: PendingScan.PendingPhoto) {
        pendingPhotos.append(photo)
    }

    /// Remove a photo from the pending photos list (the photo
    /// thumbnail's delete button).
    func removePhoto(localId: String) {
        pendingPhotos.removeAll { $0.localId == localId }
    }

    /// The user picked "Attach to existing draft bid" + selected
    /// a bid from the picker. Sets the bid, transitions to
    /// [saving], kicks off the save.
    ///
    /// The bid's buildingId is the destination for the
    /// measurement POST. If the bid has no buildingId, we
    /// surface an error (the user has to pick a different bid
    /// or use "Create new bid" instead).
    func attachToBid(_ bid: Bid) async {
        guard pendingScan != nil else { return }
        selectedDraftBid = bid
        await saveMeasurementToBid(bid)
    }

    /// The user picked "Create new bid from scan" + filled the
    /// form + tapped Save. Performs the 3-call flow:
    ///   1. POST /api/buildings        (auto-create the building)
    ///   2. POST /api/bids              (create the bid)
    ///   3. POST /api/buildings/:id/measurements (save the scan)
    /// On any failure, transitions back to [savingDecision] with
    /// the error inline.
    func createNewBidAndSaveScan(
        title: String,
        profileId: String,
        visitsPerMonth: Int
    ) async {
        guard let scan = pendingScan else { return }
        phase = .creatingBid
        saveError = nil

        do {
            // 1. Auto-create the building. The name is the bid
            // title with a "space" suffix so it's clear this is
            // a generated placeholder, not a customer-facing name.
            let buildingName = "\(title) space"
            let buildingReq = Endpoint.createBuilding(
                name: buildingName,
                address: nil,
                segment: nil,
                notes: nil
            )
            let buildingResp = try await TidyAPIClient.shared.send(
                buildingReq,
                as: CreateBuildingResponse.self
            )
            let building = buildingResp.building

            // 2. Create the bid. The `areas` are the scan's
            // surface breakdown (one area per surface category).
            // The bid's `buildingId` is the new building.
            let areas = scan.scanResult.surfaces.map { surface in
                BidAreaPayload(
                    name: surface.category.capitalized,
                    sqft: surface.sqft,
                    task: nil
                )
            }
            let bidPayload = CreateBidPayload(
                title: title,
                profileId: profileId,
                visitsPerMonth: visitsPerMonth,
                areas: areas,
                customerId: nil,
                prospectId: nil,
                coverSubtitle: nil
            )
            let bidResp = try await TidyAPIClient.shared.send(
                .createBid(payload: bidPayload),
                as: CreateBidResponse.self
            )
            selectedDraftBid = bidResp.bid

            // 3. Save the measurement to the new building.
            await saveMeasurementToBid(bidResp.bid, buildingIdOverride: building.id)
        } catch {
            saveError = (error as? APIError)?.localizedDescription
                ?? "Couldn't create the bid: \(error.localizedDescription)"
            phase = .savingDecision
        }
    }

    /// The "attach to existing bid" path. POSTs the scan as a
    /// measurement to the bid's building. The bid's id is
    /// stored in the measurement's `notes` as a marker
    /// (`[bid:abc123]`) so the web app can correlate scans
    /// back to bids until a proper foreign key migration lands.
    ///
    /// If `buildingIdOverride` is provided, use it instead of
    /// the bid's buildingId (used by the create-new-bid path
    /// where the building is fresh).
    private func saveMeasurementToBid(_ bid: Bid, buildingIdOverride: String? = nil) async {
        guard let scan = pendingScan else { return }
        let buildingId = buildingIdOverride ?? bid.buildingId
        guard let buildingId = buildingId else {
            saveError = "That bid doesn't have a building assigned. Pick another or create a new one."
            phase = .savingDecision
            return
        }
        phase = .saving
        saveError = nil

        do {
            // Compose the notes with the bid marker so the web
            // app can correlate scans to bids. Format: first
            // line is the bid marker, then the user's notes.
            var notesWithBidMarker = scan.notes
            if !notesWithBidMarker.isEmpty {
                notesWithBidMarker = "[bid:\(bid.id)] " + notesWithBidMarker
            } else {
                notesWithBidMarker = "[bid:\(bid.id)]"
            }

            let endpoint = Endpoint.createBuildingMeasurement(
                buildingId: buildingId,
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
                notes: notesWithBidMarker
            )
            let resp = try await TidyAPIClient.shared.send(
                endpoint,
                as: MeasurementsResponse.self
            )
            let measurement = resp.measurements[0]
            await handleSaveSuccess(measurement: measurement, pendingScan: scan)
            // Clear the pending state + transition to [saved].
            pendingScan = nil
            pendingPhotos = []
            // Refresh the recent-measurements list in the background
            // so the next time the user opens the Scanner tab the
            // new scan is at the top.
            Task { await loadRecentMeasurements() }
            phase = .saved
            // After 3 seconds, return to idle so the next "Start
            // Scan" tap doesn't show the success state.
            Task {
                try? await Task.sleep(nanoseconds: 3_000_000_000)
                if phase == .saved { phase = .idle }
            }
        } catch {
            // The save failed. Stay on [savingDecision] with the
            // error inline so the user can retry (without losing
            // the scan). The bid was already created in the
            // create-new-bid path — we don't roll it back (the
            // user can attach the next scan to it).
            saveError = (error as? APIError)?.localizedDescription
                ?? error.localizedDescription
            phase = .savingDecision
        }
    }

    /// Called after a successful measurement POST. Updates the
    /// recent list + uploads the .usdz + photos.
    private func handleSaveSuccess(
        measurement: BuildingMeasurement,
        pendingScan: PendingScan
    ) async {
        lastSavedMeasurement = measurement

        // Best-effort upload of the .usdz + photos. Failures
        // are logged but don't roll back the measurement.
        await uploadAssetsAfterSave(measurement: measurement, pendingScan: pendingScan)
    }

    /// Best-effort upload of the .usdz file + the photos AFTER
    /// the measurement saves. Failures are logged but don't
    /// roll back the measurement.
    private func uploadAssetsAfterSave(
        measurement: BuildingMeasurement,
        pendingScan: PendingScan
    ) async {
        // Step 1: .usdz upload (if we have a CapturedRoom).
        if let room = lastCapturedRoom {
            do {
                let usdzData = try await USDZExporter.export(room)
                _ = try await TidyAPIClient.shared.uploadUSDZ(
                    buildingId: measurement.buildingId,
                    measurementId: measurement.id,
                    usdzData: usdzData
                )
            } catch {
                print("⚠️ .usdz upload failed: \(error)")
            }
            lastCapturedRoom = nil
        }

        // Step 2: photo uploads (if any).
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
                print("⚠️ photo upload failed: \(error)")
            }
        }
    }

    /// The user tapped "Discard" (in the savingDecision sheet's
    /// top-left cancel button) OR cancelled the AR session. Resets
    /// to [idle] + clears any pending scan + clears the selected
    /// bid (if any).
    func discard() {
        pendingScan = nil
        pendingPhotos = []
        lastCapturedRoom = nil
        selectedDraftBid = nil
        saveError = nil
        phase = .idle
    }

    /// Sign-out cleanup. Resets everything so the next user gets
    /// a fresh state.
    func resetForSignOut() {
        recentMeasurements = []
        pendingScan = nil
        pendingPhotos = []
        lastCapturedRoom = nil
        selectedDraftBid = nil
        saveError = nil
        loadError = nil
        phase = .idle
    }

    // MARK: - Network loads

    /// Fetch the org's recent measurements. Called on Scanner
    /// tab appearance + after each save. The list is org-wide
    /// (no per-building filter) because the new flow has no
    /// upfront building selection.
    func loadRecentMeasurements() async {
        // The backend doesn't have a single endpoint that lists
        // all measurements for an org. We get them via the
        // buildings list + per-building measurement lists. For
        // the demo, we cap at the first 5 buildings to keep
        // the load fast.
        do {
            let buildingsResp = try await TidyAPIClient.shared.send(
                .buildings(customerId: nil, prospectId: nil),
                as: BuildingsResponse.self
            )
            let buildingIds = buildingsResp.buildings.prefix(5).map { $0.id }
            var all: [BuildingMeasurement] = []
            for buildingId in buildingIds {
                let resp = try await TidyAPIClient.shared.send(
                    .buildingMeasurements(buildingId: buildingId),
                    as: MeasurementsResponse.self
                )
                all.append(contentsOf: resp.measurements)
            }
            // Sort newest first; cap at 5.
            recentMeasurements = Array(
                all.sorted { $0.capturedAt > $1.capturedAt }.prefix(5)
            )
            loadError = nil
        } catch {
            loadError = (error as? APIError)?.localizedDescription
                ?? "Couldn't load recent scans."
        }
    }
}
