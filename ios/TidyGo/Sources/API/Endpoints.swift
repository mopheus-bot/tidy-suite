//
//  Endpoints.swift
//  Tidy Go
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
        source: String? = nil,
        // v2 M4 iOS M5.1a (2026-09-03) — "Capture everything" surface.
        // Optional. The backend accepts them; old clients don't send.
        // Default to nil (the backend treats nil as the default).
        // https://docs/M4-IOS-M5-CAPTURE-EVERYTHING.md §3
        capturedObjects: [CapturedObjectPayload]? = nil,
        sections: [CapturedSectionInfoPayload]? = nil,
        roomIdentifier: String? = nil,
        story: Int? = nil,
        schemaVersion: Int? = nil,
        measurementPayload: MeasurementPayloadPayload? = nil,
        // v2 M4 iOS M5.1b (2026-09-04) — per-surface metadata +
        // per-door state + polygon-accurate sqft. Optional for
        // backward compat.
        capturedSurfaces: [CapturedSurfacePayload]? = nil,
        doorStates: [DoorStatePayload]? = nil,
        polygonAccurateSqft: Double? = nil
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

    /// Tidy Go office view (2026-08-27) — GET /api/bids?status=…
    /// General bid list with optional status filter. Used by the
    /// Bids tab. `status` is one of 'draft' | 'sent' | 'viewed' |
    /// 'won' | 'lost' (or nil for all). `limit` defaults to 50
    /// on the backend; the iOS app passes 100 to give the office
    /// view enough history without paginating.
    case bids(status: String?, limit: Int?)

    /// Tidy Go office view (2026-08-27) — GET /api/bids/:id. Returns
    /// the bid with its line items (the detail serializer includes
    /// lineItems; the summary serializer doesn't).
    case bid(id: String)

    /// Tidy Go office view (2026-08-27) — PATCH /api/bids/:id. Edits
    /// a draft bid. Only drafts are editable (the backend returns
    /// 409 if the bid is in 'sent' | 'viewed' | 'won' | 'lost').
    case updateBid(id: String, payload: UpdateBidPayload)

    /// Tidy Go office view (2026-08-27) — DELETE /api/bids/:id. Only
    /// drafts can be deleted (the backend returns 409 for other
    /// statuses).
    case deleteBid(id: String)

    /// Tidy Go office view (2026-08-27) — POST /api/bids/calculate.
    /// Pure preview, no DB write. Used by the BidEditView to show
    /// live totals as the operator edits the form.
    case calculateBid(payload: CalculateBidPayload)

    /// Tidy Go office view (2026-08-27) — POST /api/bids/pdf/preview.
    /// The backend returns a self-contained HTML page (per the
    /// v0.11.14 hotfix; @react-pdf/renderer can't run in Workers
    /// because of the WASM runtime trap — see docs/CONTRIBUTING.md rule #13).
    /// The iOS app renders the HTML in a WKWebView and the user
    /// taps the page's "Print to PDF" button to save the actual
    /// PDF. The response is `text/html`, not `application/pdf`.
    case bidPdfPreview(payload: BidPdfPreviewPayload)

    /// Tidy Go office view (2026-08-27) — GET /api/customers.
    /// Lists the org's customers. The Bids tab uses this to populate
    /// the customer picker on the new-bid form.
    case customers

    /// Tidy Go office view (2026-08-27) — GET /api/customers/:id.
    case customer(id: String)

    /// Tidy Go office view (2026-08-27) — POST /api/customers.
    case createCustomer(payload: CreateCustomerPayload)

    /// Tidy Go office view (2026-08-27) — PATCH /api/customers/:id.
    case updateCustomer(id: String, payload: UpdateCustomerPayload)

    /// Tidy Go office view (2026-08-27) — DELETE /api/customers/:id.
    case deleteCustomer(id: String)

    // MARK: - Prospects (Tidy Go MVP, 2026-08-27)
    //
    // Prospects are the pre-bid leads in the cold-call pipeline.
    // Distinct from customers (a prospect is converted to a customer
    // when a bid is accepted/contract signed, on the web side).
    // Mirrors the customer endpoint surface.

    /// GET /api/prospects — list the org's prospects.
    case prospects

    /// GET /api/prospects/:id — single prospect.
    case prospect(id: String)

    /// POST /api/prospects — create a new prospect.
    case createProspect(payload: CreateProspectPayload)

    /// PATCH /api/prospects/:id — update a prospect.
    case updateProspect(id: String, payload: UpdateProspectPayload)

    /// DELETE /api/prospects/:id — delete a prospect.
    case deleteProspect(id: String)

    /// Tidy Go office view (2026-08-27) — GET /api/buildings/:id.
    /// Returns the building with its areas. The Bids tab uses this
    /// when the operator picks a building — we pre-populate the
    /// bid's areas from the building's areas.
    case building(id: String)

    /// Tidy Go office view (2026-08-27) — PATCH /api/buildings/:id.
    case updateBuilding(id: String, payload: UpdateBuildingPayload)

    /// Tidy Go office view (2026-08-27) — DELETE /api/buildings/:id.
    case deleteBuilding(id: String)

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
             .commitScanPhoto, .verifyTwoFactor, .createBid,
             .createCustomer, .createProspect, .calculateBid, .bidPdfPreview:
            return "POST"
        case .me, .activeOrg, .verifyCrewMagicLink, .scheduleEntries, .buildings,
             .buildingMeasurements, .scanPhotos, .officeDraftBids, .priceProfiles,
             .bids, .bid, .customer, .customers, .building,
             .prospect, .prospects:
            return "GET"
        case .deleteScanPhoto, .deleteBid, .deleteCustomer, .deleteBuilding,
             .deleteProspect, .updateBid, .updateCustomer, .updateBuilding,
             .updateProspect:
            return (self.isPatch ? "PATCH" : "DELETE")
        }
    }

    /// True when this endpoint's HTTP method is PATCH (the `method`
    /// switch above has to pick POST-vs-PATCH-vs-DELETE because
    /// `updateBid` etc. are PATCHes, not DELETEs).
    private var isPatch: Bool {
        switch self {
        case .updateBid, .updateCustomer, .updateBuilding, .updateProspect:
            return true
        default:
            return false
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
        case .createBuildingMeasurement(let buildingId, _, _, _, _, _, _, _, _, _, _, _, _, _, _, _, _):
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
        case .bids(let status, let limit):
            // Tidy Go office view (2026-08-27) — general bid list
            // with optional status filter. limit defaults to 50 on
            // the backend; we pass 100 to give the office view
            // enough history without paginating.
            var qs = ""
            if let status = status, !status.isEmpty {
                let encoded = status.addingPercentEncoding(withAllowedCharacters: .urlQueryAllowed) ?? status
                qs += "status=\(encoded)"
            }
            if let limit = limit {
                qs += qs.isEmpty ? "limit=\(limit)" : "&limit=\(limit)"
            }
            return qs.isEmpty ? "/api/bids" : "/api/bids?\(qs)"
        case .bid(let id):
            let encoded = id.addingPercentEncoding(withAllowedCharacters: .urlQueryAllowed) ?? id
            return "/api/bids/\(encoded)"
        case .updateBid(let id, _):
            let encoded = id.addingPercentEncoding(withAllowedCharacters: .urlQueryAllowed) ?? id
            return "/api/bids/\(encoded)"
        case .deleteBid(let id):
            let encoded = id.addingPercentEncoding(withAllowedCharacters: .urlQueryAllowed) ?? id
            return "/api/bids/\(encoded)"
        case .calculateBid:
            // POST /api/bids/calculate — pure preview, no DB write.
            return "/api/bids/calculate"
        case .bidPdfPreview:
            // POST /api/bids/pdf/preview — returns text/html
            // (per v0.11.14 hotfix; see docs/CONTRIBUTING.md rule #13).
            return "/api/bids/pdf/preview"
        case .customers:
            return "/api/customers"
        case .customer(let id):
            let encoded = id.addingPercentEncoding(withAllowedCharacters: .urlQueryAllowed) ?? id
            return "/api/customers/\(encoded)"
        case .createCustomer:
            return "/api/customers"
        case .updateCustomer(let id, _):
            let encoded = id.addingPercentEncoding(withAllowedCharacters: .urlQueryAllowed) ?? id
            return "/api/customers/\(encoded)"
        case .deleteCustomer(let id):
            let encoded = id.addingPercentEncoding(withAllowedCharacters: .urlQueryAllowed) ?? id
            return "/api/customers/\(encoded)"
        case .building(let id):
            let encoded = id.addingPercentEncoding(withAllowedCharacters: .urlQueryAllowed) ?? id
            return "/api/buildings/\(encoded)"
        case .updateBuilding(let id, _):
            let encoded = id.addingPercentEncoding(withAllowedCharacters: .urlQueryAllowed) ?? id
            return "/api/buildings/\(encoded)"
        case .deleteBuilding(let id):
            let encoded = id.addingPercentEncoding(withAllowedCharacters: .urlQueryAllowed) ?? id
            return "/api/buildings/\(encoded)"
        case .prospects:
            return "/api/prospects"
        case .prospect(let id):
            let encoded = id.addingPercentEncoding(withAllowedCharacters: .urlQueryAllowed) ?? id
            return "/api/prospects/\(encoded)"
        case .createProspect:
            return "/api/prospects"
        case .updateProspect(let id, _):
            let encoded = id.addingPercentEncoding(withAllowedCharacters: .urlQueryAllowed) ?? id
            return "/api/prospects/\(encoded)"
        case .deleteProspect(let id):
            let encoded = id.addingPercentEncoding(withAllowedCharacters: .urlQueryAllowed) ?? id
            return "/api/prospects/\(encoded)"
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
             .officeDraftBids, .priceProfiles,
             .bids, .bid, .customer, .customers, .building,
             .prospect, .prospects,
             .deleteBid, .deleteCustomer, .deleteBuilding, .deleteProspect:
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
                                       let source, let capturedObjects, let sections,
                                       let roomIdentifier, let story, let schemaVersion,
                                       let measurementPayload, let capturedSurfaces,
                                       let doorStates, let polygonAccurateSqft):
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
            // v2 M4 iOS M5.1a (2026-09-03) — "Capture everything" surface.
            // https://docs/M4-IOS-M5-CAPTURE-EVERYTHING.md §3
            // Wire format mirrors the backend's CreateMeasurementBody
            // (app/src/routes/buildings.ts). Optional — the backend
            // defaults to '[]' / null / '{}' if absent.
            if let capturedObjects = capturedObjects, !capturedObjects.isEmpty {
                payload["capturedObjects"] = capturedObjects.map { obj in
                    var entry: [String: Any] = [
                        "id": obj.id,
                        "category": obj.category,
                        "confidence": obj.confidence,
                        "dimensions": [
                            "lengthM": obj.dimensions.lengthM,
                            "widthM": obj.dimensions.widthM,
                            "heightM": obj.dimensions.heightM
                        ],
                        "transform": obj.transform,
                        "attributes": obj.attributes,
                        "story": obj.story
                    ]
                    // The backend's validator accepts parentIdentifier: null
                    // or string. We emit JSON null when the value is nil
                    // (the validator is more lenient than omitting the key).
                    entry["parentIdentifier"] = obj.parentIdentifier ?? NSNull()
                    return entry
                }
            }
            if let sections = sections, !sections.isEmpty {
                payload["sections"] = sections.map { sec in
                    [
                        "id": sec.id,
                        "label": sec.label,
                        "center": ["x": sec.center.x, "y": sec.center.y, "z": sec.center.z],
                        "story": sec.story
                    ]
                }
            }
            if let roomIdentifier = roomIdentifier { payload["roomIdentifier"] = roomIdentifier }
            if let story = story { payload["story"] = story }
            if let schemaVersion = schemaVersion { payload["schemaVersion"] = schemaVersion }
            if let measurementPayload = measurementPayload {
                payload["measurementPayload"] = measurementPayload.dictionary
            }
            // v2 M4 iOS M5.1b (2026-09-04) — per-surface metadata.
            // Optional. The backend defaults to '[]' / null if absent.
            if let capturedSurfaces = capturedSurfaces, !capturedSurfaces.isEmpty {
                payload["capturedSurfaces"] = capturedSurfaces.map { surface in
                    var entry: [String: Any] = [
                        "id": surface.id,
                        "category": surface.category,
                        "confidence": surface.confidence,
                        "dimensions": [
                            "lengthM": surface.dimensions.lengthM,
                            "widthM": surface.dimensions.widthM,
                            "heightM": surface.dimensions.heightM
                        ],
                        "transform": surface.transform,
                        "polygonCorners": surface.polygonCorners.map { c in
                            ["x": c.x, "y": c.y, "z": c.z]
                        },
                        "completedEdges": surface.completedEdges,
                        "story": surface.story
                    ]
                    if let curve = surface.curve {
                        entry["curve"] = [
                            "centerX": curve.centerX,
                            "centerY": curve.centerY,
                            "radius": curve.radius,
                            "startAngleRadians": curve.startAngleRadians,
                            "endAngleRadians": curve.endAngleRadians
                        ]
                    } else {
                        entry["curve"] = NSNull()
                    }
                    entry["parentIdentifier"] = surface.parentIdentifier ?? NSNull()
                    return entry
                }
            }
            if let doorStates = doorStates, !doorStates.isEmpty {
                payload["doorStates"] = doorStates.map { door in
                    ["id": door.id, "isOpen": door.isOpen]
                }
            }
            if let polygonAccurateSqft = polygonAccurateSqft {
                payload["polygonAccurateSqft"] = polygonAccurateSqft
            }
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
            // v2 M4 iOS M5.2c (2026-09-05) — the scan review
            // sidecar. JSON-encode the Codable sidecar back
            // into a [String: Any] dictionary so the backend
            // stores it verbatim. nil for manual + skip paths.
            if let sidecar = payload.scanReviewSidecar {
                if let sidecarData = try? JSONEncoder().encode(sidecar),
                   let sidecarObj = try? JSONSerialization.jsonObject(with: sidecarData),
                   let dict = sidecarObj as? [String: Any] {
                    body["scanReviewSidecar"] = dict
                }
            }
            return try JSONSerialization.data(withJSONObject: body)
        case .createCustomer(let payload):
            // POST /api/customers body. Maps to the backend's
            // CreateBody shape (name required, rest optional).
            var body: [String: Any] = ["name": payload.name]
            if let address = payload.address { body["address"] = address }
            if let contactName = payload.contactName { body["contactName"] = contactName }
            if let contactEmail = payload.contactEmail { body["contactEmail"] = contactEmail }
            if let contactPhone = payload.contactPhone { body["contactPhone"] = contactPhone }
            if let notes = payload.notes { body["notes"] = notes }
            if let taxExempt = payload.taxExempt { body["taxExempt"] = taxExempt }
            return try JSONSerialization.data(withJSONObject: body)
        case .updateCustomer(_, let payload):
            // PATCH /api/customers/:id — only fields present in the
            // payload are sent. The backend applies only what's there.
            var body: [String: Any] = [:]
            if let name = payload.name { body["name"] = name }
            if let address = payload.address { body["address"] = address }
            if let contactName = payload.contactName { body["contactName"] = contactName }
            if let contactEmail = payload.contactEmail { body["contactEmail"] = contactEmail }
            if let contactPhone = payload.contactPhone { body["contactPhone"] = contactPhone }
            if let notes = payload.notes { body["notes"] = notes }
            if let taxExempt = payload.taxExempt { body["taxExempt"] = taxExempt }
            return try JSONSerialization.data(withJSONObject: body)
        case .createProspect(let payload):
            // POST /api/prospects body. Same shape as the customer's
            // CreateBody (name required, rest optional). Prospects
            // don't have a taxExempt field — they're pre-bid leads.
            var body: [String: Any] = ["name": payload.name]
            if let address = payload.address { body["address"] = address }
            if let contactName = payload.contactName { body["contactName"] = contactName }
            if let contactEmail = payload.contactEmail { body["contactEmail"] = contactEmail }
            if let contactPhone = payload.contactPhone { body["contactPhone"] = contactPhone }
            if let notes = payload.notes { body["notes"] = notes }
            return try JSONSerialization.data(withJSONObject: body)
        case .updateProspect(_, let payload):
            // PATCH /api/prospects/:id — only fields present in the
            // payload are sent.
            var body: [String: Any] = [:]
            if let name = payload.name { body["name"] = name }
            if let address = payload.address { body["address"] = address }
            if let contactName = payload.contactName { body["contactName"] = contactName }
            if let contactEmail = payload.contactEmail { body["contactEmail"] = contactEmail }
            if let contactPhone = payload.contactPhone { body["contactPhone"] = contactPhone }
            if let notes = payload.notes { body["notes"] = notes }
            return try JSONSerialization.data(withJSONObject: body)
        case .updateBuilding(_, let payload):
            // PATCH /api/buildings/:id — only fields present in the
            // payload are sent. The backend applies only what's there.
            var body: [String: Any] = [:]
            if let name = payload.name { body["name"] = name }
            if let address = payload.address { body["address"] = address }
            if let sqft = payload.sqft { body["sqft"] = sqft }
            if let numRooms = payload.numRooms { body["numRooms"] = numRooms }
            if let segment = payload.segment { body["segment"] = segment }
            if let notes = payload.notes { body["notes"] = notes }
            if let geofenceRadiusM = payload.geofenceRadiusM { body["geofenceRadiusM"] = geofenceRadiusM }
            return try JSONSerialization.data(withJSONObject: body)
        case .updateBid(_, let payload):
            // PATCH /api/bids/:id — only fields present in the
            // payload are sent. The backend applies only what's there
            // and recalculates line items if areas change.
            var body: [String: Any] = [:]
            if let title = payload.title { body["title"] = title }
            if let customerId = payload.customerId { body["customerId"] = customerId }
            if let prospectId = payload.prospectId { body["prospectId"] = prospectId }
            if let buildingId = payload.buildingId { body["buildingId"] = buildingId }
            if let priceProfileId = payload.priceProfileId { body["priceProfileId"] = priceProfileId }
            if let coverSubtitle = payload.coverSubtitle { body["coverSubtitle"] = coverSubtitle }
            if let visitsPerMonth = payload.visitsPerMonth { body["visitsPerMonth"] = visitsPerMonth }
            if let taxRateBps = payload.taxRateBps { body["taxRateBps"] = taxRateBps }
            if let areas = payload.areas, !areas.isEmpty {
                body["areas"] = areas.map { area in
                    var obj: [String: Any] = ["name": area.name, "sqft": area.sqft]
                    if let task = area.task { obj["task"] = task }
                    return obj
                }
            }
            return try JSONSerialization.data(withJSONObject: body)
        case .calculateBid(let payload):
            // POST /api/bids/calculate body. Mirrors the backend's
            // CalculateBody shape. Either buildingId OR areas is
            // required (the form always provides one of them).
            var body: [String: Any] = [:]
            if let profileId = payload.profileId { body["profileId"] = profileId }
            if let buildingId = payload.buildingId { body["buildingId"] = buildingId }
            if let areas = payload.areas, !areas.isEmpty {
                body["areas"] = areas.map { area in
                    var obj: [String: Any] = ["name": area.name, "sqft": area.sqft]
                    if let task = area.task { obj["task"] = task }
                    return obj
                }
            }
            if let visitsPerMonth = payload.visitsPerMonth { body["visitsPerMonth"] = visitsPerMonth }
            if let defaultTask = payload.defaultTask { body["defaultTask"] = defaultTask }
            if let minHoursPerVisit = payload.minHoursPerVisit { body["minHoursPerVisit"] = minHoursPerVisit }
            return try JSONSerialization.data(withJSONObject: body)
        case .bidPdfPreview(let payload):
            // POST /api/bids/pdf/preview body. The backend returns
            // text/html (per v0.11.14 hotfix). profileId is required.
            var body: [String: Any] = ["profileId": payload.profileId]
            if let title = payload.title { body["title"] = title }
            if let coverSubtitle = payload.coverSubtitle { body["coverSubtitle"] = coverSubtitle }
            if let visitsPerMonth = payload.visitsPerMonth { body["visitsPerMonth"] = visitsPerMonth }
            if let customerId = payload.customerId { body["customerId"] = customerId }
            if let buildingId = payload.buildingId { body["buildingId"] = buildingId }
            if let areas = payload.areas, !areas.isEmpty {
                body["areas"] = areas.map { area in
                    var obj: [String: Any] = ["name": area.name, "sqft": area.sqft]
                    if let task = area.task { obj["task"] = task }
                    return obj
                }
            }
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

// MARK: - M5.1a payload types (POST /api/buildings/:id/measurements)

/// Wire-format version of `CapturedObject` (iOS Scanner type). The
/// backend stores this as the `captured_objects` JSON column on
/// `building_measurements`. Mirrors the backend's
/// `CreateMeasurementBody.capturedObjects` shape.
struct CapturedObjectPayload: Codable, Equatable {
    let id: String           // UUID
    let category: String
    let confidence: String
    let dimensions: DimensionsPayload
    let transform: [Double]  // 16 doubles, column-major 4x4
    let attributes: [String]
    let story: Int
    let parentIdentifier: String?

    struct DimensionsPayload: Codable, Equatable {
        let lengthM: Double
        let widthM: Double
        let heightM: Double
    }
}

struct CapturedSectionInfoPayload: Codable, Equatable {
    let id: String           // section label (used as the wire ID)
    let label: String        // "livingRoom" | "bedroom" | ...
    let center: CenterPayload
    let story: Int

    struct CenterPayload: Codable, Equatable {
        let x: Double
        let y: Double
        let z: Double
    }
}

/// Sidecar JSON for granular per-surface metadata. Stored in the
/// `measurement_payload` column on `building_measurements`. Currently
/// holds surfaceConfidence counts + doorIsOpenCount. Free-form —
/// future additions don't require a schema change.
struct MeasurementPayloadPayload: Codable, Equatable {
    let surfaceConfidence: SurfaceConfidencePayload?
    let doorIsOpenCount: Int?

    struct SurfaceConfidencePayload: Codable, Equatable {
        let wallHigh: Int
        let wallMedium: Int
        let wallLow: Int
        let floorHigh: Int
        let floorMedium: Int
        let floorLow: Int
        let doorHigh: Int
        let doorMedium: Int
        let doorLow: Int
        let windowHigh: Int
        let windowMedium: Int
        let windowLow: Int
    }

    /// JSONSerialization-friendly dictionary (we build the wire
    /// payload as [String: Any] elsewhere — the body encoder can't
    /// round-trip Swift structs through JSONSerialization).
    var dictionary: [String: Any] {
        var d: [String: Any] = [:]
        if let sc = surfaceConfidence {
            d["surfaceConfidence"] = [
                "wallHigh": sc.wallHigh, "wallMedium": sc.wallMedium, "wallLow": sc.wallLow,
                "floorHigh": sc.floorHigh, "floorMedium": sc.floorMedium, "floorLow": sc.floorLow,
                "doorHigh": sc.doorHigh, "doorMedium": sc.doorMedium, "doorLow": sc.doorLow,
                "windowHigh": sc.windowHigh, "windowMedium": sc.windowMedium, "windowLow": sc.windowLow
            ]
        }
        if let open = doorIsOpenCount { d["doorIsOpenCount"] = open }
        return d
    }
}

// MARK: - M5.1b payload types (POST /api/buildings/:id/measurements)

/// Wire-format version of `CapturedSurface` (iOS Scanner type).
/// One per surface (wall / door / window / floor / opening) with
/// the full metadata: category, confidence, dimensions, transform,
/// polygonCorners (iOS 17+, for non-rectangular rooms), curve
/// (iOS 17+, for atriums / rotundas), completedEdges, story,
/// parentIdentifier. The category includes the door open/closed
/// state in the wire string ("door_open" / "door_closed") so the
/// consumer doesn't have to join against `doorStates`.
struct CapturedSurfacePayload: Codable, Equatable {
    let id: String
    /// "wall" | "door" | "floor" | "window" | "opening" | "door_open" | "door_closed"
    let category: String
    let confidence: String
    let dimensions: CapturedSurfacePayload.DimensionsPayload
    let transform: [Double]
    let polygonCorners: [Point3DPayload]
    let curve: CurvePayload?
    let completedEdges: [String]
    let story: Int
    let parentIdentifier: String?

    struct DimensionsPayload: Codable, Equatable {
        let lengthM: Double
        let widthM: Double
        let heightM: Double
    }

    struct CurvePayload: Codable, Equatable {
        let centerX: Double
        let centerY: Double
        let radius: Double
        let startAngleRadians: Double
        let endAngleRadians: Double
    }
}

struct Point3DPayload: Codable, Equatable {
    let x: Double
    let y: Double
    let z: Double
}

/// Per-door state (M5.1b). One entry per door RoomPlan detected
/// in the scan. The `isOpen` Boolean is the per-door equivalent
/// of `doorIsOpenCount` — we now know WHICH doors are open, not
/// just how many.
struct DoorStatePayload: Codable, Equatable {
    let id: String
    let isOpen: Bool
}

// MARK: - Create bid payload (POST /api/bids)

/// Inline payload for the `createBid` endpoint. Mirrors the
/// CreateBidBody shape on the backend (app/src/routes/bids.ts:313):
///   { title, profileId, visitsPerMonth, areas: [{name, sqft}],
///     customerId?, prospectId?, coverSubtitle?,
///     scanReviewSidecar? }   // M5.2c
/// `areas` is the scan's surface breakdown (e.g. "Floor — 1500 sqft").
struct CreateBidPayload: Codable, Equatable {
    let title: String
    let profileId: String
    let visitsPerMonth: Int
    let areas: [BidAreaPayload]
    let customerId: String?
    let prospectId: String?
    let coverSubtitle: String?
    /// v2 M4 iOS M5.2c (2026-09-05) — the operator's scan
    /// review decisions. The backend stores this verbatim in
    /// the `scan_review_sidecar` column. nil for manual + skip
    /// paths (no scan to review).
    let scanReviewSidecar: ScanReviewSidecar?
}

struct BidAreaPayload: Codable, Equatable {
    let name: String       // "Floor", "Restroom", etc.
    let sqft: Double
    let task: String?      // optional default task for the area
}
