//
//  ScannerFlowState.swift
//  Tidy Go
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

    /// The building the user picked (or created) for the scan. Set
    /// by the SaveDecisionSheet's "Building" section. The measurement
    /// POST targets this building. Cleared after save or discard.
    @Published var pendingBuilding: BuildingFull?

    /// The bid the user picked (attach to draft) or created from
    /// the scan. Optional — the user can skip the bid. The bid is
    /// associated with `pendingBuilding` (the bid's `buildingId` is
    /// the same as the building we picked). Cleared after save or
    /// discard.
    ///
    /// Typed as `BidFull` (the full model) so the new-bid path
    /// (which gets the full shape from POST /api/bids) and the
    /// attach-to-draft path (which converts the lite `Bid` from
    /// the draft list) can both store the same type. The full
    /// shape carries the lineItems that the detail view needs;
    /// the chosenBidRow only shows title + totalCents + status.
    @Published var pendingBid: BidFull?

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
    /// a bid from the picker. Records the choice (sets
    /// `pendingBid`); the user then taps Save in the
    /// SaveDecisionSheet to trigger the measurement POST.
    ///
    /// v2 M5 (2026-08-27) — this no longer auto-saves. The
    /// save flow is gated on the user tapping Save after
    /// picking a building + bid. The `[bid:abc123]` marker in
    /// the measurement notes correlates the measurement to the
    /// bid.
    ///
    /// The lite `Bid` (from the draft list) is wrapped into a
    /// minimal `BidFull` (the lineItems + extended fields are
    /// nil — the chosenBidRow only needs title + totalCents +
    /// status, all of which the lite has).
    func attachToBid(_ bid: Bid) {
        guard pendingScan != nil else { return }
        pendingBid = BidFull(
            id: bid.id,
            orgId: bid.orgId,
            customerId: bid.customerId,
            prospectId: bid.prospectId,
            buildingId: bid.buildingId,
            priceProfileId: nil,
            title: bid.title,
            coverSubtitle: nil,
            status: bid.status,
            subtotalCents: nil,
            taxCents: nil,
            taxRateBps: nil,
            totalCents: bid.totalCents,
            visitsPerMonth: nil,
            sentAt: nil,
            viewedAt: nil,
            decidedAt: nil,
            followUpCount: nil,
            pdfR2Key: nil,
            createdAt: bid.createdAt,
            updatedAt: bid.updatedAt,
            lineItems: nil
        )
    }

    /// (Removed in v2 M5.) The old "create new bid from scan"
    /// method that did the 3-call flow (create building + create
    /// bid + save measurement) all in one. The building-first
    /// flow splits this into 3 separate user-driven steps:
    /// createNewBuildingFromScan → createNewBidFromBuilding →
    /// saveMeasurement. Kept as a deprecation comment to make
    /// the migration path clear for any future cleanup.
    ///
    /// v2 M4 (2026-08-25) — removed the inline status flip
    /// that fired before the 302; the new flow does it AFTER
    /// the email is sent.

    // MARK: - v2 M5 (2026-08-27) — building-first save flow
    //
    // The scanner's job per the user's direction: create new
    // building or update existing building, THEN (optionally)
    // attach to a draft bid or create a new bid from the scan.
    // The previous flow conflated building + bid into a single
    // 3-call sequence; this version separates the two: the
    // building is the primary artifact, the bid is secondary
    // and can be skipped.

    /// POST /api/buildings. Creates a fresh building from the
    /// scan's metadata + the operator's form input. The
    /// returned `BuildingFull` is set as `pendingBuilding`; the
    /// SaveDecisionSheet's "Bid" section becomes visible.
    /// Throws on network/validation failure; the caller shows
    /// the error inline.
    func createNewBuildingFromScan(
        name: String,
        customerId: String?,
        address: String?,
        segment: String?,
        notes: String?
    ) async throws -> BuildingFull {
        saveError = nil
        let lite = try await TidyAPIClient.shared.createBuilding(
            name: name,
            address: address,
            segment: segment,
            notes: notes
        )
        // Fetch the full version (sqft, segment, customer name
        // join) so the SaveDecisionSheet's "Building" section
        // can show the rich row.
        let (full, _) = try await TidyAPIClient.shared.building(id: lite.id)
        pendingBuilding = full
        return full
    }

    /// Operator selected an existing building from the picker.
    /// Records the choice (no API call) and surfaces the
    /// building in the SaveDecisionSheet's "Building" section.
    func useExistingBuilding(_ building: BuildingFull) {
        saveError = nil
        pendingBuilding = building
    }

    /// POST /api/bids. Creates a bid linked to the chosen
    /// building. The new bid is pre-filled with the building's
    /// customer (if any) + the scan's surface breakdown as the
    /// initial `areas`. Set as `pendingBid`; the measurement POST
    /// that follows includes the bid marker in the notes.
    /// Throws on network/validation failure.
    func createNewBidFromBuilding(
        building: BuildingFull,
        title: String,
        profileId: String,
        visitsPerMonth: Int
    ) async throws -> BidFull {
        saveError = nil
        let areas = (pendingScan?.scanResult.surfaces ?? []).map { surface in
            BidAreaPayload(
                name: surface.category.capitalized,
                sqft: surface.sqft,
                task: nil
            )
        }
        // If the scan found rooms, use them as the bid's areas
        // (the bid calculator charges per room). Fall back to
        // surfaces if no rooms were detected.
        let bidAreas: [BidAreaPayload] = areas.isEmpty
            ? (pendingScan?.scanResult.rooms ?? []).map { room in
                BidAreaPayload(
                    name: room.label,
                    sqft: room.sqft,
                    task: nil
                )
            }
            : areas
        let payload = CreateBidPayload(
            title: title,
            profileId: profileId,
            visitsPerMonth: visitsPerMonth,
            areas: bidAreas,
            customerId: building.customerId,
            prospectId: nil,
            coverSubtitle: nil,
            scanReviewSidecar: nil  // v2 M4 iOS M5.2c — crew scanner flow doesn't have a review screen
        )
        let (bid, _) = try await TidyAPIClient.shared.createBid(payload)
        pendingBid = bid
        return bid
    }

    /// POST /api/buildings/:id/measurements. Saves the scan's
    /// measurements (sqft + surfaces + per-room + photos) on the
    /// `pendingBuilding`. Called after the operator chooses
    /// "Save" on the SaveDecisionSheet (regardless of bid
    /// choice — measurement is independent of the bid).
    ///
    /// If `pendingBid` is set, the notes get the `[bid:abc123]`
    /// marker so the web app can correlate scans to bids until
    /// a proper FK migration lands.
    ///
    /// On success: phase → .saved. The recent-measurements list
    /// refreshes in the background; the success toast is shown
    /// for 3s before returning to .idle.
    func saveMeasurement() async {
        guard let scan = pendingScan, let building = pendingBuilding else {
            saveError = "Pick or create a building first."
            return
        }
        phase = .saving
        saveError = nil

        do {
            var notesWithBidMarker = scan.notes
            if let bid = pendingBid {
                if !notesWithBidMarker.isEmpty {
                    notesWithBidMarker = "[bid:\(bid.id)] " + notesWithBidMarker
                } else {
                    notesWithBidMarker = "[bid:\(bid.id)]"
                }
            }
            let endpoint = Endpoint.createBuildingMeasurement(
                buildingId: building.id,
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
            saveError = (error as? APIError)?.localizedDescription
                ?? error.localizedDescription
            phase = .savingDecision
        }
    }

    /// Backward-compat: the old "attach to draft" path used
    /// the bid's buildingId as the measurement's buildingId.
    /// The v2 M5 building-first flow uses `pendingBuilding`
    /// directly + the `[bid:abc123]` marker in the notes to
    /// correlate. This private method is no longer called from
    /// the UI — kept as a comment-only reference for the
    /// migration path.
    ///
    /// v2 M4 (2026-08-25) — removed the inline status flip
    /// that fired before the 302; the new flow does it AFTER
    /// the email is sent.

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
    /// building + bid (if any).
    func discard() {
        pendingScan = nil
        pendingPhotos = []
        lastCapturedRoom = nil
        pendingBuilding = nil
        pendingBid = nil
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
        pendingBuilding = nil
        pendingBid = nil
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
