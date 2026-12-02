//
//  TidyAPIClient.swift
//  Tidy Go
//
//  The URLSession-based API client. One instance per app (singleton
//  via `TidyAPIClient.shared`). All HTTP traffic to tidyhq.app
//  goes through here — views + AuthManager never construct
//  URLRequest directly.
//
//  Cookie strategy: URLSession's default config uses
//  HTTPCookieStorage.shared. better-auth sets HttpOnly + SameSite=Lax
//  + 30-day Max-Age cookies on the API endpoints; URLSession
//  automatically persists them. The iOS app does NOT manage the
//  cookie directly — it relies on URLSession's automatic cookie
//  handling. This means sign-in + sign-out "just work" without any
//  manual cookie storage code.
//
//  Date strategy: the backend returns unix-ms timestamps (per the
//  repo rule "NO timestamps in DATETIME"). The Codable decoders
//  use .millisecondsSince1970 so `Date` fields decode correctly.
//
//  Error strategy: any non-2xx response throws an `APIError` with
//  the backend's error envelope parsed. Callers can `catch`
//  `APIError` to surface user-facing messages. Network errors
//  (no connection, DNS failure) throw a generic `URLError`.
//
//  See docs/M4-IOS-AR-MOBILE.md §3 for the role-aware design +
//  the API surface used by the 4 tabs.
//
//  Per-app-version: 2a (Session 2 of 3 for the M4 iOS Scanner
//  buildout, 2026-08-23).
//

import Foundation

actor TidyAPIClient {
    static let shared = TidyAPIClient()

    /// The base URL — `https://tidyhq.app` by default. Exposed as
    /// `internal` so file-private types like `CameraUpload` can
    /// construct full URLs from the relative paths returned by
    /// the `Endpoint.uploadUrl` cases (e.g.
    /// `/api/scans/:id/photos/:photoId/upload`).
    let baseURL: URL
    /// The shared URLSession — exposed so `CameraUpload` can call
    /// `session.upload(for:from:)` for the photo PUT (which
    /// streams bytes from memory). Uses URLSession's default
    /// cookie storage so the better-auth HttpOnly cookie carries
    /// across requests.
    let session: URLSession
    /// Internal so test files can decode against the same
    /// custom date strategy the client uses (instead of the
    /// .millisecondsSince1970 default that the wire shape
    /// doesn't match).
    let decoder: JSONDecoder
    private let encoder: JSONEncoder

    /// Build the shared JSONDecoder with the custom date strategy
    /// (accepts both unix-ms and ISO 8601 — the backend uses both
    /// across endpoints). Exposed as a static so test code can
    /// decode against the same strategy the client uses without
    /// having to instantiate the actor.
    static func makeDecoder() -> JSONDecoder {
        let dec = JSONDecoder()
        dec.dateDecodingStrategy = .custom { decoder in
            let container = try decoder.singleValueContainer()
            if let ms = try? container.decode(Double.self) {
                return Date(timeIntervalSince1970: ms / 1000.0)
            }
            if let iso = try? container.decode(String.self) {
                // ISO 8601 with fractional seconds (the backend
                // uses .413Z-style precision on /api/me).
                let formatter = ISO8601DateFormatter()
                formatter.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
                if let d = formatter.date(from: iso) { return d }
                // Fallback: no fractional seconds.
                formatter.formatOptions = [.withInternetDateTime]
                if let d = formatter.date(from: iso) { return d }
            }
            throw DecodingError.dataCorruptedError(
                in: container, debugDescription: "Expected unix-ms number or ISO 8601 string"
            )
        }
        return dec
    }

    init(baseURL: URL = URL(string: "https://tidyhq.app")!) {
        self.baseURL = baseURL

        // URLSession config. Default storage + cookie acceptance +
        // automatic cookie setting means the HttpOnly better-auth
        // cookie persists across requests. The cookie storage is
        // process-wide (HTTPCookieStorage.shared) so the cookie
        // carries between App launches (until the 30-day Max-Age
        // expires).
        let config = URLSessionConfiguration.default
        config.httpCookieStorage = HTTPCookieStorage.shared
        config.httpCookieAcceptPolicy = .always
        config.httpShouldSetCookies = true
        // The default timeout (60s) is fine for the iOS app —
        // photo uploads go through TidyAPIClient.uploadScanPhotoBytes
        // with an explicit longer timeout.
        config.timeoutIntervalForRequest = 30
        config.timeoutIntervalForResource = 60
        self.session = URLSession(configuration: config)

        // Decoder: backend returns ISO 8601 date strings on most
        // endpoints (e.g. /api/me, /api/orgs/active) and unix-ms
        // on a few others (the schedule entries, time entries,
        // scan photos). The repo rule says "NO timestamps in
        // DATETIME" but the actual wire format is ISO strings.
        // Use a custom strategy that accepts BOTH — prefer unix-ms
        // (it's cheaper to parse) and fall back to ISO 8601 if the
        // value is a string. This makes the client robust to the
        // mixed format without per-endpoint configuration.
        self.decoder = TidyAPIClient.makeDecoder()

        // Encoder: mirrors the decoder. POST endpoints that carry
        // Date fields (e.g. scheduleEntries, measurements) encode
        // dates as unix-ms.
        let enc = JSONEncoder()
        enc.dateEncodingStrategy = .millisecondsSince1970
        self.encoder = enc
    }

    // MARK: - Generic request helpers

    /// Send a typed request and decode the response as `T`.
    ///
    /// - Parameters:
    ///   - endpoint: the typed endpoint case
    ///   - type: the expected response type (must be `Decodable`)
    /// - Returns: the decoded response
    /// - Throws: `APIError` for non-2xx responses (with the
    ///   backend's error envelope parsed), `URLError` for network
    ///   failures, `DecodingError` for malformed JSON.
    func send<T: Decodable>(_ endpoint: Endpoint, as type: T.Type = T.self) async throws -> T {
        let request = try buildRequest(for: endpoint)
        let (data, response) = try await session.data(for: request)
        try validate(response: response, data: data)
        // For DELETE endpoints that return `{"ok": true}` with no
        // meaningful body, callers can ignore the return value.
        // For endpoints that return `{ "ok": true }`, callers
        // declare T as the OK-shape struct (e.g. AuthResponse).
        if T.self == EmptyResponse.self {
            // Workaround for the common case where the backend
            // returns `{"ok":true}` and we want to decode it into
            // a typed "ok" response.
            return EmptyResponse() as! T
        }
        return try decoder.decode(T.self, from: data)
    }

    /// Send raw bytes via PUT. Used for the scan photo upload
    /// (the Worker expects the raw image bytes in the request body,
    /// not a JSON wrapper).
    ///
    /// - Parameters:
    ///   - url: the full URL (use `Endpoint.uploadURL(...)` to build)
    ///   - data: the raw bytes (JPEG/PNG/HEIC/WebP image)
    ///   - contentType: e.g. "image/jpeg"
    /// - Returns: the decoded response
    func uploadBytes<T: Decodable>(url: URL, data: Data, contentType: String, as type: T.Type = T.self) async throws -> T {
        var request = URLRequest(url: url)
        request.httpMethod = "PUT"
        request.setValue(contentType, forHTTPHeaderField: "Content-Type")
        request.setValue("\(data.count)", forHTTPHeaderField: "Content-Length")
        request.httpBody = data
        let (responseData, response) = try await session.upload(for: request, from: data)
        try validate(response: response, data: responseData)
        return try decoder.decode(T.self, from: responseData)
    }

    /// Build a URLRequest for an endpoint. Used by `send` +
    /// callers that want to inspect the URL (e.g. for debugging).
    func buildRequest(for endpoint: Endpoint) throws -> URLRequest {
        // 2026-08-25 — H1c.hotfix4 follow-on. Endpoint.path() can
        // include query strings (e.g. `/api/bids?status=draft`,
        // `/api/crew/magic-link/verify?token=...`,
        // `/api/schedule/entries?from=...&to=...`).
        // URL.appendingPathComponent percent-encodes the `?` to
        // `%3F`, turning the query string into a literal path
        // segment — the server then 404s because `/api/bids%3Fstatus=draft`
        // doesn't match any route. Build the URL with URLComponents
        // so the query string stays a query string.
        let path = endpoint.path
        let url: URL
        if path.contains("?") {
            // Split into path + query so URLComponents treats the
            // query portion as a query item rather than a path
            // segment.
            let parts = path.split(separator: "?", maxSplits: 1, omittingEmptySubsequences: false)
            let pathPart = String(parts[0])
            let queryPart = parts.count > 1 ? String(parts[1]) : nil
            var components = URLComponents()
            components.scheme = baseURL.scheme
            components.host = baseURL.host
            components.port = baseURL.port
            components.path = pathPart
            components.query = queryPart
            guard let composed = components.url else {
                throw URLError(.badURL)
            }
            url = composed
        } else {
            url = baseURL.appendingPathComponent(path)
        }
        var request = URLRequest(url: url)
        request.httpMethod = endpoint.method
        request.setValue("application/json", forHTTPHeaderField: "Content-Type")
        request.setValue("application/json", forHTTPHeaderField: "Accept")
        // better-auth + the Tidy backend identify the client so
        // server-side analytics can attribute the request to the
        // iOS app (vs. the web app). The User-Agent is what we use
        // — there isn't a dedicated X-Tidy-Client header.
        request.setValue("TidyGo-iOS/0.1.0", forHTTPHeaderField: "User-Agent")
        // v2 M2+ H1c.hotfix4 (2026-08-25) — set Origin explicitly.
        // better-auth's originCheckMiddleware fires on every POST
        // that carries cookies and 403s with MISSING_OR_NULL_ORIGIN
        // if Origin/Referer is absent. iOS URLSession doesn't send
        // Origin by default. The 2FA wrapper at /app/2fa-challenge/
        // verify was the first place we hit this; the same issue
        // surfaces on any better-auth endpoint (sign-in, sign-out,
        // sign-up) when URLSession sends a stale cookie. Setting
        // Origin = baseURL (which is in better-auth's trustedOrigins
        // list) makes the check pass for every request. The wrapper
        // route still works — the wrapper's own Origin header wins
        // when it forwards to better-auth, but our direct calls
        // (signIn, signUp, signOut) now also pass.
        request.setValue(baseURL.absoluteString, forHTTPHeaderField: "Origin")
        if let body = try endpoint.body() {
            request.httpBody = body
        }
        return request
    }

    /// Validate the HTTPURLResponse. Throws APIError on non-2xx.
    private func validate(response: URLResponse, data: Data) throws {
        guard let http = response as? HTTPURLResponse else {
            throw APIError(error: "invalid_response", message: "Response was not HTTPURLResponse", status: nil)
        }
        guard (200..<300).contains(http.statusCode) else {
            // Try to decode the backend's error envelope.
            if let apiError = try? decoder.decode(APIError.self, from: data) {
                throw APIError(error: apiError.error, message: apiError.message, status: http.statusCode)
            }
            // Fallback: throw a generic error with the status code.
            let body = String(data: data, encoding: .utf8) ?? ""
            throw APIError(error: "http_\(http.statusCode)", message: body.isEmpty ? nil : body, status: http.statusCode)
        }
    }
}

// MARK: - EmptyResponse

/// Sentinel for endpoints that return `{"ok":true}` with no
/// meaningful body. Use `as EmptyResponse` as the generic param:
///   try await client.send(.signOut, as: EmptyResponse.self)
struct EmptyResponse: Decodable {
    init() {}
}

// MARK: - Result types for endpoints with non-2xx success shapes

/// The result of POST /api/crew/clock-in. Either:
///   - `.success(ClockInResponse)` — the 201 path
///   - `.softWarning(ClockInSoftWarning)` — the 422 path with a
///     `softOverrideToken` (gps_required=false; crew can override)
///   - `.blocked(ClockInSoftWarning)` — the 422 path WITHOUT a
///     token (gps_required=true; the spec's hard block)
///   - `.alreadyClockedIn` — the 409 path
///   - `.notCrew` — the 403 path (the user is not members.type='crew')
///   - `.insufficientTier` — the 402 path (the org isn't corporate)
enum ClockInResult {
    case success(ClockInResponse)
    case softWarning(ClockInSoftWarning)
    case blocked(ClockInSoftWarning)
    case alreadyClockedIn
    case notCrew
    case insufficientTier
    case error(APIError)
}

extension TidyAPIClient {
    /// POST /api/crew/clock-in. Returns a `ClockInResult` enum
    /// because the response shape varies based on the org's
    /// `gps_required` flag + the geofence check.
    ///
    /// The 201 path returns the time entry directly. The 422 paths
    /// carry a `softOverrideToken` (soft warning) or NO token
    /// (hard block, gps_required=true). Other errors (403/409/402)
    /// are surfaced as enum cases.
    func clockIn(
        lat: Double,
        lng: Double,
        buildingId: String?,
        scheduleEntryId: String?,
        notes: String?
    ) async throws -> ClockInResult {
        let request = try buildRequest(for: .clockIn(
            lat: lat, lng: lng,
            buildingId: buildingId,
            scheduleEntryId: scheduleEntryId,
            notes: notes
        ))
        let (data, response) = try await session.data(for: request)
        guard let http = response as? HTTPURLResponse else {
            return .error(APIError(error: "invalid_response", message: "Response was not HTTPURLResponse", status: nil))
        }
        switch http.statusCode {
        case 200..<300:
            let value = try decoder.decode(ClockInResponse.self, from: data)
            return .success(value)
        case 402:
            return .insufficientTier
        case 403:
            return .notCrew
        case 409:
            return .alreadyClockedIn
        case 422:
            // Try to decode the soft-warning shape.
            if let warning = try? decoder.decode(ClockInSoftWarning.self, from: data) {
                // Distinguish soft (gps_required=false + token present)
                // from hard (gps_required=true + no token).
                if warning.softOverrideToken != nil {
                    return .softWarning(warning)
                } else {
                    return .blocked(warning)
                }
            }
            // Fallback: generic error envelope.
            if let apiError = try? decoder.decode(APIError.self, from: data) {
                return .error(apiError)
            }
            return .error(APIError(error: "http_422", message: nil, status: 422))
        default:
            do {
                let apiError = try decoder.decode(APIError.self, from: data)
                return .error(apiError)
            } catch {
                return .error(APIError(error: "http_\(http.statusCode)", message: nil, status: http.statusCode))
            }
        }
    }

    /// POST /api/crew/clock-in/override. Commits the override
    /// using the softOverrideToken from the previous 422. Returns
    /// the same `ClockInResult` enum as `clockIn`.
    func clockInOverride(
        lat: Double,
        lng: Double,
        buildingId: String?,
        scheduleEntryId: String?,
        notes: String?,
        softOverrideToken: String
    ) async throws -> ClockInResult {
        // The Endpoint.clockInOverride case's body() method handles
        // building the override payload (lat, lng, buildingId,
        // scheduleEntryId, notes, softOverrideToken). Just
        // build the request + send.
        let request = try buildRequest(for: .clockInOverride(
            lat: lat, lng: lng,
            buildingId: buildingId,
            scheduleEntryId: scheduleEntryId,
            notes: notes,
            softOverrideToken: softOverrideToken
        ))
        let (data, response) = try await session.data(for: request)
        guard let http = response as? HTTPURLResponse else {
            return .error(APIError(error: "invalid_response", message: nil, status: nil))
        }
        switch http.statusCode {
        case 200..<300:
            let value = try decoder.decode(ClockInResponse.self, from: data)
            return .success(value)
        case 402:
            return .insufficientTier
        case 403:
            return .notCrew
        case 409:
            return .alreadyClockedIn
        default:
            do {
                let apiError = try decoder.decode(APIError.self, from: data)
                return .error(apiError)
            } catch {
                return .error(APIError(error: "http_\(http.statusCode)", message: nil, status: http.statusCode))
            }
        }
    }

    /// PUT /api/buildings/:id/measurements/:measurementId/usdz
    /// — the .usdz upload. The bytes go in the request body via
    /// `uploadBytes(...)` (which uses URLSession.upload(for:from:))
    /// — NOT through the Endpoint enum (the Endpoint enum only
    /// handles JSON bodies).
    func uploadUSDZ(
        buildingId: String,
        measurementId: String,
        usdzData: Data
    ) async throws -> String {
        let url = baseURL.appendingPathComponent("/api/buildings/\(buildingId)/measurements/\(measurementId)/usdz")
        struct UsdzResponse: Decodable {
            let ok: Bool
            let r2Key: String
        }
        let response = try await uploadBytes(
            url: url,
            data: usdzData,
            contentType: "model/vnd.usdz+zip",
            as: UsdzResponse.self
        )
        return response.r2Key
    }

    // ========================================================================
    // Tidy Go office view (2026-08-27) — Customer + Building + Bid CRUD
    // wrappers used by the Customers / Buildings / Bids tabs. Each method
    // maps 1:1 to a single Endpoint case and returns a typed Decodable.
    // ========================================================================

    // MARK: - Customers

    /// GET /api/customers — list all customers for the active org.
    func customers() async throws -> [Customer] {
        let response = try await send(.customers, as: CustomersResponse.self)
        return response.customers
    }

    /// GET /api/customers/:id — single customer.
    func customer(id: String) async throws -> Customer {
        let response = try await send(.customer(id: id), as: CustomerResponse.self)
        return response.customer
    }

    /// POST /api/customers — create a new customer.
    func createCustomer(_ payload: CreateCustomerPayload) async throws -> Customer {
        let response = try await send(.createCustomer(payload: payload), as: CustomerResponse.self)
        return response.customer
    }

    /// PATCH /api/customers/:id — update an existing customer.
    func updateCustomer(id: String, payload: UpdateCustomerPayload) async throws -> Customer {
        let response = try await send(.updateCustomer(id: id, payload: payload), as: CustomerResponse.self)
        return response.customer
    }

    /// DELETE /api/customers/:id — delete a customer. The backend
    /// returns 409 if the customer has any bids or invoices.
    func deleteCustomer(id: String) async throws {
        _ = try await send(.deleteCustomer(id: id), as: EmptyResponse.self)
    }

    // MARK: - Prospects
    //
    // Pre-bid leads. Distinct from customers — see the `Prospect`
    // model doc in Models.swift for the lifecycle (a prospect is
    // converted to a customer on the web when a bid is accepted;
    // the iOS app just surfaces both lists side-by-side in the
    // Pipeline tab).

    /// GET /api/prospects — list all prospects for the active org.
    func prospects() async throws -> [Prospect] {
        let response = try await send(.prospects, as: ProspectsResponse.self)
        return response.prospects
    }

    /// GET /api/prospects/:id — single prospect.
    func prospect(id: String) async throws -> Prospect {
        let response = try await send(.prospect(id: id), as: ProspectResponse.self)
        return response.prospect
    }

    /// POST /api/prospects — create a new prospect.
    func createProspect(payload: CreateProspectPayload) async throws -> Prospect {
        let response = try await send(.createProspect(payload: payload), as: ProspectResponse.self)
        return response.prospect
    }

    /// PATCH /api/prospects/:id — update an existing prospect.
    func updateProspect(id: String, payload: UpdateProspectPayload) async throws -> Prospect {
        let response = try await send(.updateProspect(id: id, payload: payload), as: ProspectResponse.self)
        return response.prospect
    }

    /// DELETE /api/prospects/:id — delete a prospect.
    func deleteProspect(id: String) async throws {
        _ = try await send(.deleteProspect(id: id), as: EmptyResponse.self)
    }

    // MARK: - Buildings

    /// GET /api/buildings?customerId=…&prospectId=… — list buildings
    /// filtered by customer and/or prospect. Both args are optional;
    /// pass nil for one to skip that filter. The scanner flow used to
    /// wrap this internally; the new Pipeline tab's prospect/customer
    /// detail pages call it directly to show the buildings tied to
    /// each prospect.
    func buildings(customerId: String?, prospectId: String?) async throws -> [Building] {
        let response = try await send(
            .buildings(customerId: customerId, prospectId: prospectId),
            as: BuildingsResponse.self
        )
        return response.buildings
    }

    /// GET /api/buildings/:id — single building with its areas. The list
    /// endpoint (`.buildings`) is already wrapped in the scanner section.
    func building(id: String) async throws -> (BuildingFull, [BuildingArea]) {
        let response = try await send(.building(id: id), as: BuildingDetailResponse.self)
        return (response.building, response.areas ?? [])
    }

    /// POST /api/buildings — create a new building. Returns the lite
    /// shape (the .createBuilding endpoint returns `{ building: lite }`).
    /// The office view's BuildingEditView follows up with a GET to load
    /// the full shape (areas + sqft + segment) for the list refresh.
    func createBuilding(
        name: String,
        address: String?,
        segment: String?,
        notes: String?
    ) async throws -> Building {
        let response = try await send(
            .createBuilding(name: name, address: address, segment: segment, notes: notes),
            as: CreateBuildingResponse.self
        )
        return response.building
    }

    /// PATCH /api/buildings/:id — update an existing building.
    func updateBuilding(id: String, payload: UpdateBuildingPayload) async throws {
        // The backend returns the updated building; we don't need it
        // here, so the response is discarded.
        struct BuildingResponseLocal: Decodable {
            let building: BuildingFull
        }
        _ = try await send(.updateBuilding(id: id, payload: payload), as: BuildingResponseLocal.self)
    }

    /// DELETE /api/buildings/:id — delete a building. Cascades to areas.
    func deleteBuilding(id: String) async throws {
        _ = try await send(.deleteBuilding(id: id), as: EmptyResponse.self)
    }

    // MARK: - Bids

    /// GET /api/bids?status=… — list bids for the active org, optionally
    /// filtered by status. Used by the Bids tab.
    func bids(status: String? = nil, limit: Int? = 100) async throws -> [BidFull] {
        let response = try await send(.bids(status: status, limit: limit), as: BidsListResponse.self)
        return response.bids
    }

    /// GET /api/bids/:id — single bid with line items.
    func bid(id: String) async throws -> BidFull {
        let response = try await send(.bid(id: id), as: BidDetailResponse.self)
        return response.bid
    }

    /// PATCH /api/bids/:id — update an existing draft bid. The backend
    /// returns 409 if the bid is in 'sent' | 'viewed' | 'won' | 'lost'.
    func updateBid(id: String, payload: UpdateBidPayload) async throws -> BidFull {
        let response = try await send(.updateBid(id: id, payload: payload), as: BidDetailResponse.self)
        return response.bid
    }

    /// DELETE /api/bids/:id — delete a draft bid. The backend returns
    /// 409 if the bid is in 'sent' | 'viewed' | 'won' | 'lost'.
    func deleteBid(id: String) async throws {
        _ = try await send(.deleteBid(id: id), as: EmptyResponse.self)
    }

    /// POST /api/bids — create a new draft bid. Returns the created bid
    /// + the calculation (so the BidEditView can show the totals without
    /// a second roundtrip).
    func createBid(_ payload: CreateBidPayload) async throws -> (BidFull, BidCalculation?) {
        let response = try await send(.createBid(payload: payload), as: CreateBidFullResponse.self)
        return (response.bid, response.calculation)
    }

    /// POST /api/bids/calculate — pure preview, no DB write. Used by
    /// the BidEditView to show live totals as the operator edits the
    /// form.
    func calculateBid(_ payload: CalculateBidPayload) async throws -> BidCalculation {
        let response = try await send(.calculateBid(payload: payload), as: CalculateBidResponse.self)
        return response.calculation
    }

    /// POST /api/bids/pdf/preview — the v0.11.14-hotfix HTML renderer.
    /// Returns the raw HTML bytes (Content-Type: text/html). The iOS
    /// app renders this in a WKWebView; the user can print to PDF from
    /// the page. See docs/CONTRIBUTING.md rule #13 — @react-pdf/renderer would 500
    /// in Workers because of the runtime WASM trap.
    func bidPdfPreview(_ payload: BidPdfPreviewPayload) async throws -> String {
        let request = try buildRequest(for: .bidPdfPreview(payload: payload))
        let (data, response) = try await session.data(for: request)
        try validate(response: response, data: data)
        guard let html = String(data: data, encoding: .utf8) else {
            throw APIError(
                error: "invalid_encoding",
                message: "PDF preview response was not valid UTF-8 HTML",
                status: nil
            )
        }
        return html
    }
}
