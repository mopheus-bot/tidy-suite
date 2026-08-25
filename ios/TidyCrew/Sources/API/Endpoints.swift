//
//  Endpoints.swift
//  Tidy Crew
//
//  The typed endpoint surface. One case per API call. URL strings
//  live here, NOT scattered through views. Adding a new endpoint
//  means adding one case here + (optionally) one wrapper on
//  TidyAPIClient.
//
//  See docs/M4-IOS-AR-MOBILE.md §3 for the role-aware design +
//  the API surface used by the 4 tabs.
//
//  Per-app-version: 2a (Session 2 of 3 for the M4 iOS Scanner
//  buildout, 2026-08-23).
//

import Foundation

// MARK: - Endpoint enum

/// A typed endpoint. Each case maps to one HTTP route + method.
/// Cases with parameters include them as associated values — the
/// `path` + `method` + `body` computed properties read them.
///
/// Adding an endpoint:
///   1. Add a case here with the parameters as associated values.
///   2. Compute `method` + `path` + `body` for it.
///   3. Add a typed wrapper on TidyAPIClient (e.g.
///      `signIn(email:password:) async throws -> AuthResponse`).
///   4. Update `EndpointsTests.swift` to assert the URL/method shape.
///   5. Add the underlying Models.swift struct if needed.
///
/// Pattern: this enum is the source of truth for HTTP routes. Views
/// + AuthManager + ScannerTabView all go through the TidyAPIClient
/// wrappers, never constructing URLRequest directly.
enum Endpoint {
    // MARK: - Auth (better-auth catch-all at /api/auth/*)

    /// POST /api/auth/sign-in/email
    case signInEmail(email: String, password: String)

    /// POST /api/auth/sign-up/email
    case signUpEmail(email: String, password: String, name: String)

    /// POST /api/auth/sign-out
    case signOut

    /// POST /api/auth/get-session (used for initial cookie validation)
    case getSession

    /// POST /app/2fa-challenge/verify
    /// Body: `{ code: "123456" }` (the 6-digit TOTP).
    ///
    /// The 2FA challenge flow (2026-08-25, H1c.hotfix4 follow-on):
    /// the iOS app's signIn returns 200 + { twoFactorRedirect: true,
    /// twoFactorMethods: ["totp"] } when the user has 2FA enabled.
    /// The app then prompts for the 6-digit TOTP code and POSTs
    /// it to this endpoint, which proxies to better-auth's
    /// /api/auth/two-factor/verify-totp with the Origin header
    /// the iOS URLSession doesn't send by default. (The direct
    /// /api/auth/two-factor/verify-totp endpoint requires Origin
    /// for trustedOrigins; iOS URLSession doesn't send it → 403
    /// MISSING_OR_NULL_ORIGIN.) On 200, sets the session cookie
    /// + redirects to /app.
    case verifyTwoFactor(code: String)

    // MARK: - Me

    /// GET /api/me
    case me

    /// GET /api/orgs/active
    case activeOrg

    // MARK: - Crew magic-link

    /// POST /api/crew/magic-link/request
    /// Body: { email }
    case requestCrewMagicLink(email: String)

    /// GET /api/crew/magic-link/verify?token=...
    /// Returns 200 + sets the session cookie on success.
    /// The iOS app calls this from the deep-link callback handler.
    case verifyCrewMagicLink(token: String)

    // MARK: - Schedule (used by TodayView + ScheduleView in 2a)

    /// GET /api/schedule/entries?from=...&to=...&crewUserId=...
    case scheduleEntries(from: Date, to: Date, crewUserId: String?)

    // MARK: - Buildings (used by Session 2b building picker)

    /// GET /api/buildings
    case buildings(customerId: String?, prospectId: String?)

    /// POST /api/buildings — create a new building (the Session 2b
    /// "New building" flow). Body has name (required), address,
    /// segment, notes. Returns the created building.
    case createBuilding(
        name: String,
        address: String?,
        segment: String?,
        notes: String?
    )

    // MARK: - Building measurements (Session 2b)

    /// GET /api/buildings/:id/measurements
    case buildingMeasurements(buildingId: String)

    /// POST /api/buildings/:id/measurements (the save flow)
    case createBuildingMeasurement(
        buildingId: String,
        totalSqft: Double,
        surfaces: [SurfacePayload],
        rooms: [RoomPayload],
        capturedAt: Date,
        r2UsdzKey: String?,
        notes: String?,
        // v2 M4 Session 3 (2026-08-23) — source defaults to
        // 'mobile_scanner' (the W4 spike + Session 2c flow). The
        // manual entry view uses 'manual'.
        source: String? = nil
    )

    // MARK: - Scan photos (Session 2b)

    /// POST /api/scans/:id/photos (initiate)
    case initiateScanPhoto(
        measurementId: String,
        kind: String,
        capturedAt: Date,
        lat: Double?,
        lng: Double?,
        contentType: String,
        sizeBytes: Int
    )

    /// PUT /api/scans/:id/photos/:photoId/upload (bytes)
    /// The bytes go in the request body, NOT in the Endpoint case —
    /// use `TidyAPIClient.uploadScanPhotoBytes(...)` instead.
    // (not in the enum — body is bytes, not a Codable struct)

    /// GET /api/scans/:id/photos
    case scanPhotos(measurementId: String)

    /// DELETE /api/scans/:id/photos/:photoId
    case deleteScanPhoto(measurementId: String, photoId: String)

    /// POST /api/scans/:id/photos/:photoId/commit (the photo
    /// upload's commit step — flips the photo's status from
    /// 'pending' to 'uploaded'). Body: { status: 'uploaded' | 'failed' }.
    case commitScanPhoto(measurementId: String, photoId: String, status: String)

    // MARK: - Crew clock-in (M3.5 §1.5 — Session 2c)

    /// POST /api/crew/clock-in
    /// Body: { lat, lng, buildingId?, scheduleEntryId?, notes? }
    /// Returns: 201 with the time entry, OR 422 with a
    /// `geofence_soft_warning` shape (when gps_required=false)
    /// OR 422 with `outside_geofence` (when gps_required=true).
    case clockIn(
        lat: Double,
        lng: Double,
        buildingId: String?,
        scheduleEntryId: String?,
        notes: String?
    )

    /// POST /api/crew/clock-in/override — the dedicated override
    /// route (per the M3.5 §1.5 spec). The route validates the
    /// softOverrideToken from the previous 422 against
    /// (orgId + buildingId + distanceM) before committing the
    /// override.
    case clockInOverride(
        lat: Double,
        lng: Double,
        buildingId: String?,
        scheduleEntryId: String?,
        notes: String?,
        softOverrideToken: String
    )

    // MARK: - Building measurements (Session 2c — .usdz upload)

    /// PUT /api/buildings/:id/measurements/:measurementId/usdz
    /// Body: raw .usdz bytes. Content-Type: model/vnd.usdz+zip.
    /// Returns: 200 with `{ ok: true, r2Key: "..." }`.
    /// The TidyAPIClient has a dedicated `uploadUSDZ` helper that
    /// builds the request via `uploadBytes(...)` — the bytes go
    /// directly in the body, NOT in an Endpoint case.
    // (not in the enum — body is bytes, not a Codable struct)

    /// GET /api/bids?status=draft — the Session 3 office-scanner
    /// flow uses this to list the office's pending draft bids (the
    /// user picks one before scanning).
    case officeDraftBids

    /// v2 M4 iOS Session 4 (2026-08-25) — POST /api/bids.
    /// Body: { title, profileId, visitsPerMonth, areas: [{name, sqft}], ... }
    /// Returns the created bid. Used by the "Create new bid from scan"
    /// path in the post-scan save-decision sheet.
    case createBid(payload: CreateBidPayload)

    /// v2 M4 iOS Session 4 (2026-08-25) — GET /api/profiles.
    /// Lists the org's price profiles. The first is the default
    /// (isDefault=true on the server).
    case priceProfiles

    // MARK: - Computed properties

    var method: String {
        switch self {
        case .signInEmail, .signUpEmail, .signOut, .getSession,
             .requestCrewMagicLink, .createBuildingMeasurement, .initiateScanPhoto,
             .createBuilding, .clockIn, .clockInOverride,
             .commitScanPhoto, .verifyTwoFactor, .createBid:
            return "POST"
        case .me, .activeOrg, .verifyCrewMagicLink, .scheduleEntries, .buildings,
             .buildingMeasurements, .scanPhotos, .officeDraftBids, .priceProfiles:
            return "GET"
        case .deleteScanPhoto:
            return "DELETE"
        }
    }

    var path: String {
        switch self {
        case .signInEmail:
            return "/api/auth/sign-in/email"
        case .signUpEmail:
            return "/api/auth/sign-up/email"
        case .signOut:
            return "/api/auth/sign-out"
        case .getSession:
            return "/api/auth/get-session"
        case .verifyTwoFactor:
            return "/app/2fa-challenge/verify"
        case .me:
            return "/api/me"
        case .activeOrg:
            return "/api/orgs/active"
        case .requestCrewMagicLink:
            return "/api/crew/magic-link/request"
        case .verifyCrewMagicLink(let token):
            // The token goes in the query string. URL-encode it so
            // special chars (e.g. `+`, `/`, `=`) don't break the parse.
            let encoded = token.addingPercentEncoding(withAllowedCharacters: .urlQueryAllowed) ?? token
            return "/api/crew/magic-link/verify?token=\(encoded)"
        case .scheduleEntries(let from, let to, let crewUserId):
            // from + to are unix-ms. The backend accepts unix-ms in
            // the ?from= and ?to= query params (per the existing
            // schedule route convention).
            let fromMs = Int(from.timeIntervalSince1970 * 1000)
            let toMs = Int(to.timeIntervalSince1970 * 1000)
            var qs = "from=\(fromMs)&to=\(toMs)"
            if let crewUserId = crewUserId {
                let encoded = crewUserId.addingPercentEncoding(withAllowedCharacters: .urlQueryAllowed) ?? crewUserId
                qs += "&crewUserId=\(encoded)"
            }
            return "/api/schedule/entries?\(qs)"
        case .buildings(let customerId, let prospectId):
            var qs = ""
            if let customerId = customerId {
                let encoded = customerId.addingPercentEncoding(withAllowedCharacters: .urlQueryAllowed) ?? customerId
                qs += "customerId=\(encoded)"
            }
            if let prospectId = prospectId {
                let encoded = prospectId.addingPercentEncoding(withAllowedCharacters: .urlQueryAllowed) ?? prospectId
                qs += qs.isEmpty ? "prospectId=\(encoded)" : "&prospectId=\(encoded)"
            }
            return qs.isEmpty ? "/api/buildings" : "/api/buildings?\(qs)"
        case .createBuilding:
            return "/api/buildings"
        case .buildingMeasurements(let buildingId):
            let encoded = buildingId.addingPercentEncoding(withAllowedCharacters: .urlQueryAllowed) ?? buildingId
            return "/api/buildings/\(encoded)/measurements"
        case .createBuildingMeasurement(let buildingId, _, _, _, _, _, _, _):
            let encoded = buildingId.addingPercentEncoding(withAllowedCharacters: .urlQueryAllowed) ?? buildingId
            return "/api/buildings/\(encoded)/measurements"
        case .initiateScanPhoto(let measurementId, _, _, _, _, _, _):
            let encoded = measurementId.addingPercentEncoding(withAllowedCharacters: .urlQueryAllowed) ?? measurementId
            return "/api/scans/\(encoded)/photos"
        case .scanPhotos(let measurementId):
            let encoded = measurementId.addingPercentEncoding(withAllowedCharacters: .urlQueryAllowed) ?? measurementId
            return "/api/scans/\(encoded)/photos"
        case .deleteScanPhoto(let measurementId, let photoId):
            let mEncoded = measurementId.addingPercentEncoding(withAllowedCharacters: .urlQueryAllowed) ?? measurementId
            let pEncoded = photoId.addingPercentEncoding(withAllowedCharacters: .urlQueryAllowed) ?? photoId
            return "/api/scans/\(mEncoded)/photos/\(pEncoded)"
        case .commitScanPhoto(let measurementId, let photoId, _):
            let mEncoded = measurementId.addingPercentEncoding(withAllowedCharacters: .urlQueryAllowed) ?? measurementId
            let pEncoded = photoId.addingPercentEncoding(withAllowedCharacters: .urlQueryAllowed) ?? photoId
            return "/api/scans/\(mEncoded)/photos/\(pEncoded)/commit"
        case .clockIn, .clockInOverride:
            return "/api/crew/clock-in"
        case .officeDraftBids:
            // Session 3 office-scanner flow — the office view of
            // the Scanner tab lists draft bids so the user can
            // attach the scan to a specific bid.
            return "/api/bids?status=draft"
        case .createBid:
            // v2 M4 iOS Session 4 (2026-08-25) — "Create new bid
            // from scan" path. The scanner flow now lets office
            // users spin up a fresh draft bid from the scan result
            // (no building picker in front). The bid's `areas` are
            // pre-populated from the scan's surface breakdown.
            return "/api/bids"
        case .priceProfiles:
            // v2 M4 iOS Session 4 (2026-08-25) — listing the org's
            // price profiles so the "create new bid" form can show
            // a profile picker. The default profile is highlighted
            // (isDefault=true) so the form can pre-select it.
            return "/api/profiles"
        }
    }

    /// Returns the JSON body for POST endpoints, or nil for GET/DELETE.
    /// Encoded by TidyAPIClient using its shared JSONEncoder.
    func body() throws -> Data? {
        let encoder = JSONEncoder()
        encoder.dateEncodingStrategy = .millisecondsSince1970
        switch self {
        case .signInEmail(let email, let password):
            return try encoder.encode(["email": email, "password": password])
        case .signUpEmail(let email, let password, let name):
            return try encoder.encode(["email": email, "password": password, "name": name])
        case .signOut, .getSession, .me, .activeOrg, .verifyCrewMagicLink,
             .scheduleEntries, .buildings, .buildingMeasurements, .scanPhotos, .deleteScanPhoto,
             .officeDraftBids, .priceProfiles:
            return nil
        case .createBuilding(let name, let address, let segment, let notes):
            // Maps to the backend's CreateBuildingBody shape:
            //   name: required, ≤200 chars
            //   address: optional string
            //   segment: optional, must be 'commercial' | 'residential'
            //   notes: optional string, ≤2000 chars
            var payload: [String: Any] = ["name": name]
            if let address = address { payload["address"] = address }
            if let segment = segment { payload["segment"] = segment }
            if let notes = notes { payload["notes"] = notes }
            return try JSONSerialization.data(withJSONObject: payload)
        case .requestCrewMagicLink(let email):
            return try encoder.encode(["email": email])
        case .createBuildingMeasurement(_, let totalSqft, let surfaces, let rooms,
                                       let capturedAt, let r2UsdzKey, let notes,
                                       let source):
            var payload: [String: Any] = [
                "totalSqft": totalSqft,
                "surfaces": surfaces.map { ["category": $0.category, "sqft": $0.sqft] },
                "rooms": rooms.map { room in
                    [
                        "label": room.label,
                        "lengthM": room.lengthM,
                        "widthM": room.widthM,
                        "heightM": room.heightM,
                        "sqft": room.sqft,
                    ]
                },
                "capturedAt": Int(capturedAt.timeIntervalSince1970 * 1000),
            ]
            if let r2UsdzKey = r2UsdzKey { payload["r2UsdzKey"] = r2UsdzKey }
            if let notes = notes { payload["notes"] = notes }
            if let source = source { payload["source"] = source }
            return try JSONSerialization.data(withJSONObject: payload)
        case .initiateScanPhoto(_, let kind, let capturedAt, let lat, let lng,
                               let contentType, let sizeBytes):
            var payload: [String: Any] = [
                "kind": kind,
                "capturedAt": Int(capturedAt.timeIntervalSince1970 * 1000),
                "contentType": contentType,
                "sizeBytes": sizeBytes,
            ]
            if let lat = lat { payload["lat"] = lat }
            if let lng = lng { payload["lng"] = lng }
            return try JSONSerialization.data(withJSONObject: payload)
        case .clockIn(let lat, let lng, let buildingId, let scheduleEntryId, let notes):
            // POST /api/crew/clock-in body shape (per
            // app/src/routes/crew.ts:382).
            var clockInPayload: [String: Any] = ["lat": lat, "lng": lng]
            if let buildingId = buildingId { clockInPayload["buildingId"] = buildingId }
            if let scheduleEntryId = scheduleEntryId { clockInPayload["scheduleEntryId"] = scheduleEntryId }
            if let notes = notes { clockInPayload["notes"] = notes }
            return try JSONSerialization.data(withJSONObject: clockInPayload)
        case .clockInOverride(let lat, let lng, let buildingId, let scheduleEntryId, let notes, let token):
            var overridePayload: [String: Any] = [
                "lat": lat,
                "lng": lng,
                "softOverrideToken": token,
            ]
            if let buildingId = buildingId { overridePayload["buildingId"] = buildingId }
            if let scheduleEntryId = scheduleEntryId { overridePayload["scheduleEntryId"] = scheduleEntryId }
            if let notes = notes { overridePayload["notes"] = notes }
            return try JSONSerialization.data(withJSONObject: overridePayload)
        case .commitScanPhoto(_, _, let status):
            // POST /api/scans/:id/photos/:photoId/commit body: { status }
            return try JSONSerialization.data(withJSONObject: ["status": status])
        case .verifyTwoFactor(let code):
            // POST /app/2fa-challenge/verify body: { code: "123456" }.
            return try encoder.encode(["code": code])
        case .createBid(let payload):
            // POST /api/bids body shape (per
            // app/src/routes/bids.ts:632 CreateBidBody). The
            // backend wants the snake_case wire format the web app
            // sends; Encode via JSONSerialization so we can mix
            // string + number + array without writing per-field
            // CodingKeys.
            var body: [String: Any] = [
                "title": payload.title,
                "profileId": payload.profileId,
                "visitsPerMonth": payload.visitsPerMonth,
            ]
            if !payload.areas.isEmpty {
                body["areas"] = payload.areas.map { area in
                    var obj: [String: Any] = ["name": area.name, "sqft": area.sqft]
                    if let task = area.task { obj["task"] = task }
                    return obj
                }
            }
            if let customerId = payload.customerId { body["customerId"] = customerId }
            if let prospectId = payload.prospectId { body["prospectId"] = prospectId }
            if let coverSubtitle = payload.coverSubtitle { body["coverSubtitle"] = coverSubtitle }
            return try JSONSerialization.data(withJSONObject: body)
        }
    }

    /// Whether this endpoint requires an authenticated session cookie.
    /// Used by TidyAPIClient to short-circuit unauthorized requests
    /// (so we don't burn a network roundtrip on a request that
    /// would 401 anyway).
    var requiresAuth: Bool {
        switch self {
        case .signInEmail, .signUpEmail, .requestCrewMagicLink, .verifyCrewMagicLink,
             .verifyTwoFactor:
            return false
        default:
            return true
        }
    }
}

// MARK: - Body payload types

/// Inline payload struct for the `createBuildingMeasurement`
/// endpoint. Lives here (not in Models.swift) because the backend
/// expects a specific shape that's distinct from the read-side
/// BuildingMeasurement model.
struct SurfacePayload: Codable, Equatable {
    let category: String
    let sqft: Double
}

struct RoomPayload: Codable, Equatable {
    let label: String
    let lengthM: Double
    let widthM: Double
    let heightM: Double
    let sqft: Double
}

// MARK: - Create bid payload (POST /api/bids)

/// Inline payload for the `createBid` endpoint. Mirrors the
/// CreateBidBody shape on the backend (app/src/routes/bids.ts:313):
///   { title, profileId, visitsPerMonth, areas: [{name, sqft}],
///     customerId?, prospectId?, coverSubtitle? }
/// `areas` is the scan's surface breakdown (e.g. "Floor — 1500 sqft").
struct CreateBidPayload: Codable, Equatable {
    let title: String
    let profileId: String
    let visitsPerMonth: Int
    let areas: [BidAreaPayload]
    let customerId: String?
    let prospectId: String?
    let coverSubtitle: String?
}

struct BidAreaPayload: Codable, Equatable {
    let name: String       // "Floor", "Restroom", etc.
    let sqft: Double
    let task: String?      // optional default task for the area
}
