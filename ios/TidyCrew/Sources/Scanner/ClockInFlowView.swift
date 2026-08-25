//
//  ClockInFlowView.swift
//  Tidy Crew
//
//  v2 M4 iOS Scanner Session 2c (2026-08-23) — the Clock In
//  button + GPS flow + soft-override alert for the Today tab's
//  crew view.
//
//  Flow:
//   1. User taps "Clock In"
//   2. We ask for GPS authorization (if not yet asked) +
//      one-shot location fetch
//   3. We POST /api/crew/clock-in with { lat, lng, buildingId }
//   4. Backend returns one of:
//      - 201 with ClockInResponse → SUCCESS toast, transition
//        the Today tab to "clocked in" state
//      - 422 + softOverrideToken (gps_required=false) →
//        "Clock in anyway?" alert
//      - 422 + no token (gps_required=true) →
//        "Move closer" alert (the spec's hard block)
//      - 402 insufficient_tier → "Clock-in is a Corporate feature"
//      - 403 not_crew → "Not a crew member" alert
//      - 409 already_clocked_in → "Already clocked in" alert
//   5. On soft-override: user taps "Clock in anyway" →
//      POST /api/crew/clock-in/override with the token + the
//      same lat/lng/buildingId → SUCCESS toast
//
//  v1 constraint (per spec §1.5): foreground-only. The
//  CLLocationManager.requestLocation() call doesn't survive the
//  app being backgrounded. If the user backgrounds the app during
//  the GPS fetch, the timeout fires + they see an error.
//

import SwiftUI
import CoreLocation

struct ClockInFlowView: View {
    @EnvironmentObject var auth: AuthManager

    /// The GPS module. Created as @StateObject so the auth
    /// continuation survives view re-renders.
    @StateObject private var locationManager = LocationManager()

    /// The local UI state for the clock-in flow.
    @State private var phase: ClockInPhase = .idle
    @State private var lastError: String?
    @State private var pendingOverride: ClockInSoftWarning?
    @State private var showOverrideAlert: Bool = false

    /// The user's last successful clock-in (for the success
    /// toast). Nil when not clocked in.
    @State private var lastClockInResponse: ClockInResponse?

    /// Today's job the user is most likely clocking in against.
    /// Pre-fills the buildingId in the API call.
    @State private var firstBuildingId: String?

    enum ClockInPhase: Equatable {
        case idle
        case requestingLocation
        case posting
        case success(String)  // timeEntryId
    }

    var body: some View {
        VStack(spacing: 12) {
            statusHeader
            actionButton
            if let error = lastError {
                errorBanner(message: error)
            }
        }
        .alert("Clock in anyway?", isPresented: $showOverrideAlert, presenting: pendingOverride) { warning in
            Button("Cancel", role: .cancel) {
                pendingOverride = nil
            }
            Button("Clock in anyway") {
                Task { await performOverride(warning) }
            }
        } message: { warning in
            if let message = warning.message {
                Text(message)
            }
        }
        .task {
            // Pre-fill the buildingId from today's first job (if any).
            // This is the "default" building for the clock-in —
            // the geofence check uses this building's lat/lng/radius.
            if firstBuildingId == nil {
                firstBuildingId = await fetchFirstTodaysBuildingId()
            }
        }
    }

    // MARK: - Status header

    private var statusHeader: some View {
        HStack(spacing: 12) {
            Image(systemName: isSuccessPhase ? "checkmark.circle.fill" : "play.circle.fill")
                .font(.system(size: 28))
                .foregroundStyle(isSuccessPhase ? Color.green : Color.white)
            Text(buttonLabel)
                .font(.title3.weight(.semibold))
            Spacer()
            if isSuccessPhase {
                Image(systemName: "chevron.right")
                    .font(.system(size: 16, weight: .semibold))
                    .foregroundStyle(.white.opacity(0.8))
            }
        }
        .foregroundStyle(.white)
        .padding(20)
        .frame(maxWidth: .infinity)
        .background(isSuccessPhase ? Color.green : Color(red: 0.40, green: 0.20, blue: 0.60))
        .clipShape(RoundedRectangle(cornerRadius: 16))
        .padding(.horizontal, 24)
    }

    /// True if phase == .success (any timeEntryId). Used for
    /// the visual styling (green checkmark + button background).
    private var isSuccessPhase: Bool {
        if case .success = phase { return true }
        return false
    }

    private var buttonLabel: String {
        switch phase {
        case .idle:
            return "Clock in"
        case .requestingLocation:
            return "Getting GPS…"
        case .posting:
            return "Clocking in…"
        case .success:
            return "Clocked in"
        }
    }

    // MARK: - Action button

    private var actionButton: some View {
        Button {
            Task { await performClockIn() }
        } label: {
            // The visible button surface. The status header above
            // shows the current state; this button is the tappable
            // wrapper.
            Color.clear
                .frame(height: 0)
        }
        .disabled(phase == .requestingLocation || phase == .posting)
    }

    // MARK: - Error banner

    private func errorBanner(message: String) -> some View {
        HStack(alignment: .top, spacing: 12) {
            Image(systemName: "exclamationmark.triangle.fill")
                .foregroundStyle(.orange)
            Text(message)
                .font(.callout)
                .foregroundStyle(.primary)
            Spacer()
        }
        .padding(12)
        .background(Color.orange.opacity(0.12))
        .clipShape(RoundedRectangle(cornerRadius: 10))
        .padding(.horizontal, 24)
    }

    // MARK: - The flow

    private func performClockIn() async {
        // Reset state for a new attempt.
        lastError = nil
        phase = .requestingLocation

        // Step 1: fetch GPS.
        let location: Location
        do {
            location = try await locationManager.getCurrentLocation()
        } catch let error as GPSError {
            phase = .idle
            lastError = error.localizedDescription
            return
        } catch {
            phase = .idle
            lastError = error.localizedDescription
            return
        }

        // Step 2: POST /api/crew/clock-in.
        phase = .posting
        let result: ClockInResult
        do {
            result = try await TidyAPIClient.shared.clockIn(
                lat: location.lat,
                lng: location.lng,
                buildingId: firstBuildingId,
                scheduleEntryId: nil,
                notes: nil
            )
        } catch {
            phase = .idle
            lastError = (error as? APIError)?.localizedDescription ?? error.localizedDescription
            return
        }

        switch result {
        case .success(let response):
            phase = .success(response.timeEntryId)
            lastClockInResponse = response
            lastError = nil
        case .softWarning(let warning):
            // Show the "Clock in anyway?" alert.
            phase = .idle
            pendingOverride = warning
            showOverrideAlert = true
        case .blocked(let warning):
            // Hard block — show the message + return to idle.
            phase = .idle
            lastError = warning.message
        case .alreadyClockedIn:
            phase = .idle
            lastError = "You're already clocked in. Clock out first."
        case .notCrew:
            phase = .idle
            lastError = "You're not a crew member of this org. Office users clock in from the web app."
        case .insufficientTier:
            phase = .idle
            lastError = "Clock-in is a Corporate feature. Your org is on a lower tier."
        case .error(let apiError):
            // Session 2d: any other error (typically a network
            // failure since .notCrew + .alreadyClockedIn +
            // .insufficientTier are all 4xx codes the backend
            // specifically returns) → enqueue the clock-in for
            // offline processing. The user sees the same
            // success-style phase as the online path so they
            // don't lose work when offline.
            await enqueueClockInOffline(lat: location.lat, lng: location.lng)
            phase = .success("queued")
            lastClockInResponse = nil
            lastError = nil
        }
    }

    /// Enqueue the clock-in for offline processing. Called when
    /// the network request fails (per the .error case above).
    private func enqueueClockInOffline(lat: Double, lng: Double) async {
        let payload = ClockInQueuePayload(
            lat: lat,
            lng: lng,
            buildingId: firstBuildingId,
            scheduleEntryId: nil,
            notes: nil,
            capturedAtMillis: Int64(Date().timeIntervalSince1970 * 1000)
        )
        if let payloadData = try? JSONEncoder().encode(payload),
           let base64 = payloadData.base64EncodedString() as String? {
            _ = try? await OfflineCacheIntegration.shared.enqueueWrite(
                .clockIn(payloadBase64: base64, capturedAtMillis: payload.capturedAtMillis)
            )
        }
    }

    private func performOverride(_ warning: ClockInSoftWarning) async {
        guard let token = warning.softOverrideToken else {
            lastError = "Override token missing."
            return
        }
        phase = .requestingLocation
        let location: Location
        do {
            location = try await locationManager.getCurrentLocation()
        } catch let error as GPSError {
            phase = .idle
            lastError = error.localizedDescription
            return
        } catch {
            phase = .idle
            lastError = error.localizedDescription
            return
        }

        phase = .posting
        let result: ClockInResult
        do {
            result = try await TidyAPIClient.shared.clockInOverride(
                lat: location.lat,
                lng: location.lng,
                buildingId: firstBuildingId,
                scheduleEntryId: nil,
                notes: nil,
                softOverrideToken: token
            )
        } catch {
            phase = .idle
            lastError = (error as? APIError)?.localizedDescription ?? error.localizedDescription
            return
        }
        switch result {
        case .success(let response):
            phase = .success(response.timeEntryId)
            lastClockInResponse = response
            lastError = nil
        case .alreadyClockedIn:
            phase = .idle
            lastError = "You're already clocked in."
        case .notCrew:
            phase = .idle
            lastError = "You're not a crew member."
        case .insufficientTier:
            phase = .idle
            lastError = "Clock-in is a Corporate feature."
        case .error(let apiError):
            phase = .idle
            lastError = apiError.message ?? apiError.error
        case .softWarning, .blocked:
            phase = .idle
            lastError = "Override failed. Move closer to the building and try again."
        }
    }

    // MARK: - Helpers

    /// Fetch today's first job's buildingId (if any) — used as
    /// the default building for the geofence check. The crew is
    /// "at" the first building of the day even if they're heading
    /// to a later one.
    private func fetchFirstTodaysBuildingId() async -> String? {
        guard let userId = auth.user?.id else { return nil }
        do {
            let now = Date()
            let startOfDay = Calendar.current.startOfDay(for: now)
            let endOfDay = Calendar.current.date(byAdding: .day, value: 1, to: startOfDay)!
            let resp = try await TidyAPIClient.shared.send(
                .scheduleEntries(from: startOfDay, to: endOfDay, crewUserId: userId),
                as: ScheduleEntriesResponse.self
            )
            return resp.entries.first(where: { $0.buildingId != nil })?.buildingId
        } catch {
            return nil
        }
    }
}
