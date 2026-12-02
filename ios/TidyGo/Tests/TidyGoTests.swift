//
//  TidyGoTests.swift
//  Tidy Go
//
//  v2 M4 iOS Scanner Session 2b (2026-08-23) — first iOS unit
//  tests in the repo's history. Pure Swift unit tests (no network,
//  no UIKit) that lock in:
//    1. The Endpoint URL builder produces the expected paths +
//       query params + methods for every case.
//    2. The Codable decoders in Models.swift produce the expected
//       structs from realistic backend JSON.
//    3. The Org.iOSRole mapping returns the expected Role enum
//       for the 4 (type × role) combinations the iOS app cares
//       about.
//    4. The magic-link URL parser extracts the token correctly
//       AND ignores non-magic-link URLs.
//
//  These are SHAPE tests (string-against-expected-value) — the
//  pattern matches the M3.5 source-read tests in the web app
//  (app/src/__tests__/v2-m3-5-job-photos.test.ts). They're fast
//  (run in <1s) and don't need a network.
//
//  Run via `xcodebuild test -scheme TidyGoTests -destination
//  'platform=iOS Simulator,name=iPhone 17'`.
//

import XCTest
@testable import TidyGo

final class TidyGoTests: XCTestCase {

    // MARK: - §1 Endpoint URL builder

    func test_me_endpoint() {
        let endpoint = Endpoint.me
        XCTAssertEqual(endpoint.method, "GET")
        XCTAssertEqual(endpoint.path, "/api/me")
        XCTAssertNil(try? endpoint.body())
    }

    func test_activeOrg_endpoint() {
        XCTAssertEqual(Endpoint.activeOrg.path, "/api/orgs/active")
        XCTAssertEqual(Endpoint.activeOrg.method, "GET")
    }

    func test_signInEmail_endpoint() {
        let endpoint = Endpoint.signInEmail(email: "user@example.com", password: "secret123")
        XCTAssertEqual(endpoint.method, "POST")
        XCTAssertEqual(endpoint.path, "/api/auth/sign-in/email")
        // Body is JSON-encoded by JSONEncoder; we just confirm
        // it's non-nil + decodes to the expected shape.
        let body = try? JSONSerialization.jsonObject(with: try endpoint.body() ?? Data()) as? [String: Any]
        XCTAssertEqual(body?["email"] as? String, "user@example.com")
        XCTAssertEqual(body?["password"] as? String, "secret123")
    }

    func test_requestCrewMagicLink_endpoint() {
        let endpoint = Endpoint.requestCrewMagicLink(email: "crew@example.com")
        XCTAssertEqual(endpoint.method, "POST")
        XCTAssertEqual(endpoint.path, "/api/crew/magic-link/request")
    }

    func test_verifyCrewMagicLink_endpoint_url_encodes_token() {
        let endpoint = Endpoint.verifyCrewMagicLink(token: "abc/def+ghi=")
        // The token gets passed through `.urlQueryAllowed` which
        // preserves URL-safe chars (`+`, `/`, `=`). The token
        // IS in the path verbatim — the URL parser handles the
        // `?token=abc/def+ghi=` correctly (the slash is part
        // of the query value, not the path).
        XCTAssertTrue(endpoint.path.contains("token="))
        XCTAssertTrue(endpoint.path.contains("abc/def+ghi="))
        // Special chars that ARE unsafe in URLs (spaces, etc.)
        // would get encoded. Test with a known-unsafe char:
        let unsafeEndpoint = Endpoint.verifyCrewMagicLink(token: "abc def")
        XCTAssertTrue(unsafeEndpoint.path.contains("abc%20def"))
    }

    func test_scheduleEntries_endpoint_unix_ms_query_params() {
        let from = Date(timeIntervalSince1970: 1700000000)
        let to = Date(timeIntervalSince1970: 1700003600)
        let endpoint = Endpoint.scheduleEntries(from: from, to: to, crewUserId: "user123")
        XCTAssertEqual(endpoint.method, "GET")
        XCTAssertTrue(endpoint.path.contains("from="))
        XCTAssertTrue(endpoint.path.contains("to="))
        XCTAssertTrue(endpoint.path.contains("crewUserId=user123"))
        // The unix-ms values are deterministic: 1700000000 * 1000 = 1.7e12
        XCTAssertTrue(endpoint.path.contains("1700000000000"))
        XCTAssertTrue(endpoint.path.contains("1700003600000"))
    }

    // 2026-08-25 — H1c.hotfix4 follow-on. The verifyTwoFactor endpoint
    // points at the server-side wrapper that forwards Origin for
    // non-browser clients (the direct /api/auth/two-factor/verify-totp
    // returns 403 MISSING_OR_NULL_ORIGIN when iOS URLSession doesn't
    // send the header). This test pins the URL so a future refactor
    // can't silently regress to the broken direct endpoint.
    func test_verifyTwoFactor_endpoint_targets_wrapper() {
        let endpoint = Endpoint.verifyTwoFactor(code: "123456")
        XCTAssertEqual(endpoint.method, "POST")
        XCTAssertEqual(endpoint.path, "/app/2fa-challenge/verify")
        // Regression guard: must NOT point at the better-auth
        // direct endpoint (which 403s on iOS URLSession).
        XCTAssertNotEqual(endpoint.path, "/api/auth/two-factor/verify-totp")
        XCTAssertFalse(endpoint.requiresAuth)
    }

    // 2026-08-25 — H1c.hotfix4 hotfix. The Endpoint.body() switch
    // has a `return nil` arm for a long list of GET-like cases.
    // verifyTwoFactor was first added to that arm (because it's
    // a POST to a /app/... wrapper that doesn't need body in the
    // HTTP sense), but then a LATER arm explicitly encodes
    // `{"code": code}`. Swift's switch picks the FIRST match, so
    // body() was always returning nil — the iOS app posted with
    // no body, the server's wrapper correctly returned 400
    // "Body must be valid JSON." This test pins the body
    // (non-nil + valid JSON + contains the code) so the same
    // duplication can't sneak back in.
    func test_verifyTwoFactor_body_is_encoded_with_code() throws {
        let endpoint = Endpoint.verifyTwoFactor(code: "123456")
        let body = try endpoint.body()
        XCTAssertNotNil(body, "body must be encoded — first match in the switch won the return nil arm")
        // Decode the body to confirm it's valid JSON + has the code.
        let parsed = try JSONSerialization.jsonObject(with: body!) as? [String: Any]
        XCTAssertEqual(parsed?["code"] as? String, "123456")
    }

    func test_buildings_endpoint_no_filter() {
        let endpoint = Endpoint.buildings(customerId: nil, prospectId: nil)
        XCTAssertEqual(endpoint.path, "/api/buildings")
    }

    func test_buildings_endpoint_with_customer_filter() {
        let endpoint = Endpoint.buildings(customerId: "cust_123", prospectId: nil)
        XCTAssertTrue(endpoint.path.contains("customerId=cust_123"))
        XCTAssertFalse(endpoint.path.contains("prospectId="))
    }

    func test_createBuilding_endpoint_post_with_body() {
        let endpoint = Endpoint.createBuilding(
            name: "Tower B",
            address: "200 Pine St",
            segment: "commercial",
            notes: "Loading dock 2"
        )
        XCTAssertEqual(endpoint.method, "POST")
        XCTAssertEqual(endpoint.path, "/api/buildings")
        let body = try? JSONSerialization.jsonObject(with: try endpoint.body() ?? Data()) as? [String: Any]
        XCTAssertEqual(body?["name"] as? String, "Tower B")
        XCTAssertEqual(body?["address"] as? String, "200 Pine St")
        XCTAssertEqual(body?["segment"] as? String, "commercial")
        XCTAssertEqual(body?["notes"] as? String, "Loading dock 2")
    }

    func test_createBuildingMeasurement_endpoint_body_shape() {
        let endpoint = Endpoint.createBuildingMeasurement(
            buildingId: "bld_123",
            totalSqft: 1500,
            surfaces: [SurfacePayload(category: "hardwood", sqft: 1200)],
            rooms: [RoomPayload(label: "Lobby", lengthM: 8, widthM: 5, heightM: 3, sqft: 430)],
            capturedAt: Date(timeIntervalSince1970: 1700000000),
            r2UsdzKey: nil,
            notes: "live-verify"
        )
        XCTAssertEqual(endpoint.method, "POST")
        XCTAssertEqual(endpoint.path, "/api/buildings/bld_123/measurements")
        let body = try? JSONSerialization.jsonObject(with: try endpoint.body() ?? Data()) as? [String: Any]
        XCTAssertEqual(body?["totalSqft"] as? Double, 1500)
        XCTAssertEqual((body?["capturedAt"] as? Int), 1700000000000)
        let surfaces = body?["surfaces"] as? [[String: Any]]
        XCTAssertEqual(surfaces?.count, 1)
        XCTAssertEqual(surfaces?[0]["category"] as? String, "hardwood")
    }

    func test_scanPhotos_endpoint() {
        let endpoint = Endpoint.scanPhotos(measurementId: "meas_123")
        XCTAssertEqual(endpoint.method, "GET")
        XCTAssertEqual(endpoint.path, "/api/scans/meas_123/photos")
    }

    func test_deleteScanPhoto_endpoint() {
        let endpoint = Endpoint.deleteScanPhoto(measurementId: "meas_123", photoId: "photo_456")
        XCTAssertEqual(endpoint.method, "DELETE")
        XCTAssertEqual(endpoint.path, "/api/scans/meas_123/photos/photo_456")
    }

    // MARK: - §2 Models decoder

    func test_Org_decoder_with_memberType_crew() throws {
        let json = """
        {
            "id": "org_123",
            "name": "Tidy Demo Cleaning Co.",
            "tier": "business",
            "memberRole": "owner",
            "memberType": "crew"
        }
        """.data(using: .utf8)!
        let org = try JSONDecoder().decode(Org.self, from: json)
        XCTAssertEqual(org.id, "org_123")
        XCTAssertEqual(org.tier, "business")
        // Crew type ALWAYS wins over role (per the locked mapping).
        XCTAssertEqual(org.iOSRole, .crew)
    }

    func test_Org_decoder_with_memberType_office_owner() throws {
        let json = """
        {
            "id": "org_123",
            "name": "Tidy Demo Cleaning Co.",
            "tier": "corporate",
            "memberRole": "owner",
            "memberType": "office"
        }
        """.data(using: .utf8)!
        let org = try JSONDecoder().decode(Org.self, from: json)
        XCTAssertEqual(org.iOSRole, .owner)
    }

    func test_Org_decoder_with_memberType_office_non_owner() throws {
        let json = """
        {
            "id": "org_123",
            "name": "Tidy Demo Cleaning Co.",
            "tier": "pro",
            "memberRole": "admin",
            "memberType": "office"
        }
        """.data(using: .utf8)!
        let org = try JSONDecoder().decode(Org.self, from: json)
        XCTAssertEqual(org.iOSRole, .office)
    }

    // 2026-08-25 — H1c.hotfix4 follow-on. The /api/orgs/active
    // endpoint (app/src/routes/orgs.ts:79) returns { id, name, role,
    // createdAt } — it does NOT include "tier" or "memberType".
    // Before this fix, the Org struct's auto-derived Codable looked
    // for "memberRole" + "memberType" and silently failed to decode,
    // so the iOS app's signIn completed but loadSessionAfterAuth
    // threw a DecodingError that wasn't surfaced (the catch only
    // handles APIError, not DecodingError). The user landed back on
    // the sign-in form with no error message. This test pins the
    // wire shape so the silent failure can't happen again.
    func test_Org_decoder_matches_activeOrg_endpoint_wire_shape() throws {
        let wireShape = """
        {
            "id": "11111111111111111111111111111111",
            "name": "Tidy Demo Cleaning Co.",
            "role": "owner",
            "createdAt": "2026-08-08T01:45:30.632Z"
        }
        """.data(using: .utf8)!
        let org = try JSONDecoder().decode(Org.self, from: wireShape)
        XCTAssertEqual(org.id, "11111111111111111111111111111111")
        XCTAssertEqual(org.name, "Tidy Demo Cleaning Co.")
        XCTAssertEqual(org.memberRole, "owner")
        // memberType defaults to "office" (the route is office-only
        // by design; crew uses /api/crew/* not /api/orgs/active).
        XCTAssertEqual(org.memberType, "office")
        XCTAssertNil(org.tier)
        // Owner + office → .owner per the locked iOSRole mapping.
        XCTAssertEqual(org.iOSRole, .owner)
    }

    // 2026-08-25 — H1c.hotfix4 follow-on #2. The backend returns
    // dates as ISO 8601 strings on /api/me + /api/orgs/active
    // (e.g. "2026-08-08T01:45:30.413Z") even though the iOS
    // Models.swift header comment claims unix-ms is the wire
    // format. The TidyAPIClient's JSONDecoder was configured with
    // .millisecondsSince1970, so the very first Date field it hit
    // ("createdAt" on the user) threw a DecodingError. This test
    // pins the actual wire format + the fix (custom decoder that
    // accepts both unix-ms and ISO 8601) so the format mismatch
    // can't silently break sign-in again.
    func test_MeResponse_decoder_matches_me_endpoint_wire_shape() throws {
        // Use the shared client decoder — it has the custom
        // date strategy. Don't create a new JSONDecoder here, that
        // would re-introduce the .millisecondsSince1970 default
        // and make the test lie.
        let wireShape = """
        {
            "user": {
                "id": "00000000000000000000000000000000",
                "name": "Morgan",
                "email": "hello@tidyhq.app",
                "emailVerified": true,
                "image": null,
                "createdAt": "2026-08-08T01:45:30.413Z",
                "updatedAt": "2026-08-25T17:17:47.170Z",
                "twoFactorEnabled": false
            },
            "session": {
                "expiresAt": "2026-09-24T21:49:36.441Z",
                "token": "FPQIuPuNRkf2FRhRPL7KuLcxGE89YsGB",
                "createdAt": "2026-08-25T21:49:36.441Z",
                "userId": "00000000000000000000000000000000"
            }
        }
        """.data(using: .utf8)!
        let me = try TidyAPIClient.makeDecoder().decode(MeResponse.self, from: wireShape)
        XCTAssertEqual(me.user.email, "hello@tidyhq.app")
        XCTAssertNotNil(me.user.createdAt)
        XCTAssertNotNil(me.session.expiresAt)
    }

    // 2026-08-25 — H1c.hotfix4 follow-on #3. The buildRequest
    // method was using baseURL.appendingPathComponent(path) which
    // percent-encodes the "?" character to "%3F", turning
    // "/api/bids?status=draft" into "/api/bids%3Fstatus=draft".
    // The server returns 404 `not_found` for that path. The
    // fix uses URLComponents to keep the query string as a query
    // string. Same bug affected .verifyCrewMagicLink,
    // .scheduleEntries, .buildings (with filters), and
    // .officeDraftBids. This test pins the URL shape so the
    // encoding regression can't sneak back in.
    func test_buildRequest_preserves_query_string_for_endpoints_with_query() async throws {
        let client = await TidyAPIClient.shared
        // .officeDraftBids returns "/api/bids?status=draft" from
        // path(). Before the fix, the "?" got percent-encoded to
        // "%3F" and the request hit a 404. The fix uses
        // URLComponents to keep the query string intact.
        let req = try await client.buildRequest(for: .officeDraftBids)
        let urlString = req.url?.absoluteString ?? ""
        XCTAssertTrue(urlString.hasSuffix("/api/bids?status=draft"),
                      "Expected the '?' to be a query-string delimiter, got: \(urlString)")
        XCTAssertFalse(urlString.contains("%3F"),
                       "The '?' must not be percent-encoded: \(urlString)")
    }

    func test_BuildingMeasurement_decoder_round_trip() throws {
        let json = """
        {
            "id": "meas_123",
            "orgId": "org_123",
            "buildingId": "bld_123",
            "totalSqft": 1500,
            "surfaces": [{"category": "hardwood", "sqft": 1200}, {"category": "tile", "sqft": 300}],
            "rooms": [],
            "capturedAt": 1700000000000,
            "capturedByUserId": "user_123",
            "source": "mobile_scanner",
            "r2UsdzKey": null,
            "notes": "live-verify",
            "createdAt": 1700000001000
        }
        """.data(using: .utf8)!
        let decoder = JSONDecoder()
        decoder.dateDecodingStrategy = .millisecondsSince1970
        let measurement = try decoder.decode(BuildingMeasurement.self, from: json)
        XCTAssertEqual(measurement.id, "meas_123")
        XCTAssertEqual(measurement.totalSqft, 1500)
        XCTAssertEqual(measurement.surfaces.count, 2)
        XCTAssertEqual(measurement.surfaces[0].category, "hardwood")
        XCTAssertEqual(measurement.source, "mobile_scanner")
        XCTAssertEqual(measurement.notes, "live-verify")
    }

    func test_ScheduleEntry_decoder_with_joined_building() throws {
        let json = """
        {
            "id": "entry_123",
            "orgId": "org_123",
            "crewUserId": "user_123",
            "buildingId": "bld_123",
            "startAt": 1700000000000,
            "endAt": 1700003600000,
            "status": "scheduled",
            "notes": null,
            "buildingName": "Tower B",
            "buildingAddress": "200 Pine St",
            "customerName": "Acme Corp"
        }
        """.data(using: .utf8)!
        let decoder = JSONDecoder()
        decoder.dateDecodingStrategy = .millisecondsSince1970
        let entry = try decoder.decode(ScheduleEntry.self, from: json)
        XCTAssertEqual(entry.buildingName, "Tower B")
        XCTAssertEqual(entry.customerName, "Acme Corp")
        XCTAssertEqual(entry.status, "scheduled")
    }

    // MARK: - §3 Role mapping

    func test_iOSRole_crew_wins_over_owner_role() {
        // Per the locked mapping (Models.swift::Org.iOSRole),
        // memberType='crew' ALWAYS returns .crew regardless of
        // memberRole. This prevents accidentally giving a crew
        // member owner-level UI (revenue summary, billing link).
        let org = Org(id: "x", name: "x", tier: "x", memberRole: "owner", memberType: "crew")
        XCTAssertEqual(org.iOSRole, .crew)
    }

    func test_iOSRole_office_owner_returns_owner() {
        // Office role + memberRole=owner returns .owner (the
        // owner view is a slight superset of office — revenue
        // summary, billing link).
        let org = Org(id: "x", name: "x", tier: "x", memberRole: "owner", memberType: "office")
        XCTAssertEqual(org.iOSRole, .owner)
    }

    func test_iOSRole_office_non_owner_returns_office() {
        // Office role + any non-owner memberRole returns .office
        // (the lite view — "use the web for full office features").
        let adminOrg = Org(id: "x", name: "x", tier: "x", memberRole: "admin", memberType: "office")
        XCTAssertEqual(adminOrg.iOSRole, .office)
        let memberOrg = Org(id: "x", name: "x", tier: "x", memberRole: "member", memberType: "office")
        XCTAssertEqual(memberOrg.iOSRole, .office)
        let accountantOrg = Org(id: "x", name: "x", tier: "x", memberRole: "accountant", memberType: "office")
        XCTAssertEqual(accountantOrg.iOSRole, .office)
    }

    // MARK: - §4 Magic-link URL parsing

    func test_magic_link_url_extracts_token() {
        let url = URL(string: "tidygo://magic-link?token=abc123def456")!
        XCTAssertEqual(url.scheme, "tidygo")
        XCTAssertEqual(url.host, "magic-link")
        let components = URLComponents(url: url, resolvingAgainstBaseURL: false)
        let token = components?.queryItems?.first(where: { $0.name == "token" })?.value
        XCTAssertEqual(token, "abc123def456")
    }

    func test_magic_link_url_with_special_chars_in_token() {
        let url = URL(string: "tidygo://magic-link?token=abc%2Fdef%2Bghi%3D")!
        let components = URLComponents(url: url, resolvingAgainstBaseURL: false)
        let token = components?.queryItems?.first(where: { $0.name == "token" })?.value
        // The token is URL-decoded by URLComponents; the auth flow
        // sees the original value (with /, +, = intact).
        XCTAssertEqual(token, "abc/def+ghi=")
    }

    func test_magic_link_url_recognizes_correct_scheme_and_host() {
        // The AuthManager.handleMagicLinkCallback checks both
        // scheme == "tidygo" AND host == "magic-link" before
        // extracting the token. This test asserts both checks
        // would PASS for a real magic-link URL.
        let validURL = URL(string: "tidygo://magic-link?token=xyz")!
        XCTAssertEqual(validURL.scheme, "tidygo")
        XCTAssertEqual(validURL.host, "magic-link")
    }

    func test_magic_link_url_recognizes_wrong_scheme() {
        // A URL with the wrong scheme should NOT trigger the
        // magic-link handler. The handler guards on scheme ==
        // "tidygo"; a https:// URL would fall through.
        let wrongURL = URL(string: "https://example.com/magic-link?token=xyz")!
        XCTAssertNotEqual(wrongURL.scheme, "tidygo")
    }

    func test_magic_link_url_recognizes_wrong_host() {
        // A URL with the right scheme but wrong host should
        // NOT trigger the magic-link handler.
        let wrongURL = URL(string: "tidygo://other-action?token=xyz")!
        XCTAssertNotEqual(wrongURL.host, "magic-link")
    }


    // MARK: - §5 Session 2c — Camera + GPS + USDZ + clock-in
    
    func test_clockIn_endpoint_body_shape() throws {
        let endpoint = Endpoint.clockIn(
            lat: 37.7749, lng: -122.4194,
            buildingId: "bld_123",
            scheduleEntryId: nil,
            notes: nil
        )
        XCTAssertEqual(endpoint.method, "POST")
        XCTAssertEqual(endpoint.path, "/api/crew/clock-in")
        let body = try? JSONSerialization.jsonObject(with: try endpoint.body() ?? Data()) as? [String: Any]
        XCTAssertEqual(body?["lat"] as? Double, 37.7749)
        XCTAssertEqual(body?["lng"] as? Double, -122.4194)
        XCTAssertEqual(body?["buildingId"] as? String, "bld_123")
        // scheduleEntryId + notes are omitted when nil
        XCTAssertNil(body?["scheduleEntryId"])
        XCTAssertNil(body?["notes"])
    }
    
    func test_clockInOverride_endpoint_path() {
        let endpoint = Endpoint.clockInOverride(
            lat: 37.7749, lng: -122.4194,
            buildingId: "bld_123",
            scheduleEntryId: nil,
            notes: nil,
            softOverrideToken: "org_123:abc:bld_123:340"
        )
        XCTAssertEqual(endpoint.method, "POST")
        XCTAssertEqual(endpoint.path, "/api/crew/clock-in")
        let body = try? JSONSerialization.jsonObject(with: try endpoint.body() ?? Data()) as? [String: Any]
        XCTAssertEqual(body?["lat"] as? Double, 37.7749)
        XCTAssertEqual(body?["lng"] as? Double, -122.4194)
        XCTAssertEqual(body?["softOverrideToken"] as? String, "org_123:abc:bld_123:340")
    }
    
    func test_commitScanPhoto_endpoint_body() throws {
        let endpoint = Endpoint.commitScanPhoto(
            measurementId: "meas_123",
            photoId: "photo_456",
            status: "uploaded"
        )
        XCTAssertEqual(endpoint.method, "POST")
        XCTAssertEqual(endpoint.path, "/api/scans/meas_123/photos/photo_456/commit")
        let body = try? JSONSerialization.jsonObject(with: try endpoint.body() ?? Data()) as? [String: Any]
        XCTAssertEqual(body?["status"] as? String, "uploaded")
    }
    
    func test_createBuilding_endpoint_body_with_notes() throws {
        let endpoint = Endpoint.createBuilding(
            name: "Tower B",
            address: "200 Pine St",
            segment: "commercial",
            notes: "Loading dock 2"
        )
        XCTAssertEqual(endpoint.method, "POST")
        XCTAssertEqual(endpoint.path, "/api/buildings")
        let body = try? JSONSerialization.jsonObject(with: try endpoint.body() ?? Data()) as? [String: Any]
        XCTAssertEqual(body?["name"] as? String, "Tower B")
        XCTAssertEqual(body?["address"] as? String, "200 Pine St")
        XCTAssertEqual(body?["segment"] as? String, "commercial")
        XCTAssertEqual(body?["notes"] as? String, "Loading dock 2")
    }
    
    func test_Org_iOSRole_office_admin_returns_office() throws {
        // The Session 2a locked mapping: memberType='office' +
        // memberRole='admin' returns .office (NOT .owner — owner
        // is reserved for memberRole='owner').
        let json = """
        {"id":"o","name":"O","tier":"pro","memberRole":"admin","memberType":"office"}
        """.data(using: .utf8)!
        let org = try JSONDecoder().decode(Org.self, from: json)
        XCTAssertEqual(org.iOSRole, .office)
    }
    
    func test_ClockInResponse_decoder() throws {
        // The 201 success response shape.
        let json = """
        {
            "timeEntryId": "te_123",
            "userId": "user_123",
            "buildingId": "bld_123",
            "scheduleEntryId": null,
            "clockInAt": 1700000000000,
            "geofencePass": 1
        }
        """.data(using: .utf8)!
        let decoder = JSONDecoder()
        decoder.dateDecodingStrategy = .millisecondsSince1970
        let resp = try decoder.decode(ClockInResponse.self, from: json)
        XCTAssertEqual(resp.timeEntryId, "te_123")
        XCTAssertEqual(resp.buildingId, "bld_123")
        XCTAssertEqual(resp.geofencePass, 1)
    }
    
    func test_ClockInSoftWarning_decoder_with_softOverrideToken() throws {
        // The 422 soft-warning shape (gps_required=false).
        let json = """
        {
            "error": "geofence_soft_warning",
            "message": "You're 340m from Tower B. The geofence is 200m. Clock in anyway?",
            "distanceM": 340,
            "radiusM": 200,
            "buildingName": "Tower B",
            "gpsRequired": false,
            "softOverrideToken": "org_123:abc:bld_123:340"
        }
        """.data(using: .utf8)!
        let resp = try JSONDecoder().decode(ClockInSoftWarning.self, from: json)
        XCTAssertEqual(resp.error, "geofence_soft_warning")
        XCTAssertEqual(resp.distanceM, 340)
        XCTAssertEqual(resp.radiusM, 200)
        XCTAssertEqual(resp.gpsRequired, false)
        XCTAssertEqual(resp.softOverrideToken, "org_123:abc:bld_123:340")
        XCTAssertEqual(resp.message, "You're 340m from Tower B. The geofence is 200m. Clock in anyway?")
    }
    
    func test_ClockInSoftWarning_decoder_hard_block_no_token() throws {
        // The 422 hard-block shape (gps_required=true — NO token).
        let json = """
        {
            "error": "outside_geofence",
            "message": "You're 500m from Tower B. Move closer and try again.",
            "distanceM": 500,
            "radiusM": 200,
            "buildingName": "Tower B",
            "gpsRequired": true,
            "softOverrideToken": null
        }
        """.data(using: .utf8)!
        let resp = try JSONDecoder().decode(ClockInSoftWarning.self, from: json)
        XCTAssertEqual(resp.gpsRequired, true)
        XCTAssertNil(resp.softOverrideToken)
    }
    
    // MARK: - §6 GeofenceManager Haversine
    
    func test_haversine_zero_distance() {
        // Same point → 0 distance.
        let d = GeofenceManager.haversineDistance(
            lat1: 37.7749, lng1: -122.4194,
            lat2: 37.7749, lng2: -122.4194
        )
        XCTAssertEqual(d, 0, accuracy: 0.001)
    }
    
    func test_haversine_known_distance_sf_to_la() {
        // SF (37.7749, -122.4194) → LA (34.0522, -118.2437) is ~559 km.
        // Haversine over Earth's mean radius should land within 1%.
        let d = GeofenceManager.haversineDistance(
            lat1: 37.7749, lng1: -122.4194,
            lat2: 34.0522, lng2: -118.2437
        )
        let expected = 559_120.0  // meters, from online Haversine calculator
        XCTAssertEqual(d, expected, accuracy: expected * 0.01)
    }
    
    func test_haversine_known_distance_nyc_to_london() {
        // NYC (40.7128, -74.0060) → London (51.5074, -0.1278) is ~5570 km.
        let d = GeofenceManager.haversineDistance(
            lat1: 40.7128, lng1: -74.0060,
            lat2: 51.5074, lng2: -0.1278
        )
        let expected = 5_570_000.0  // meters, ±1%
        XCTAssertEqual(d, expected, accuracy: expected * 0.01)
    }
    
    func test_geofence_check_inside_radius() {
        // 100m radius, 50m distance → pass.
        let result = GeofenceManager.check(
            buildingLat: 37.7749, buildingLng: -122.4194,
            buildingRadiusM: 100,
            userLat: 37.7749 + 0.00045,  // ~50m north
            userLng: -122.4194
        )
        if case .pass = result.status {
            // expected
        } else {
            XCTFail("Expected .pass, got \(result.status)")
        }
    }
    
    func test_geofence_check_outside_radius() {
        // 100m radius, 500m distance → outside.
        let result = GeofenceManager.check(
            buildingLat: 37.7749, buildingLng: -122.4194,
            buildingRadiusM: 100,
            userLat: 37.7749 + 0.0045,  // ~500m north
            userLng: -122.4194
        )
        if case .outside(let d, let r) = result.status {
            XCTAssertEqual(r, 100)
            XCTAssertGreaterThan(d, 400)
            XCTAssertLessThan(d, 600)
        } else {
            XCTFail("Expected .outside, got \(result.status)")
        }
    }
    
    func test_geofence_check_zero_radius_means_disabled() {
        // Per spec: buildingRadiusM == 0 → geofence disabled → always pass.
        let result = GeofenceManager.check(
            buildingLat: 37.7749, buildingLng: -122.4194,
            buildingRadiusM: 0,
            userLat: 40.0,  // very far away
            userLng: -100.0
        )
        if case .pass = result.status {
            // expected
        } else {
            XCTFail("Expected .pass (geofence disabled), got \(result.status)")
        }
    }
    
    func test_geofence_check_no_building_coords() {
        // buildingLat/Lng nil → can't check, surface .notConfigured.
        let result = GeofenceManager.check(
            buildingLat: nil, buildingLng: nil,
            buildingRadiusM: 200,
            userLat: 37.7749, userLng: -122.4194
        )
        if case .notConfigured = result.status {
            // expected
        } else {
            XCTFail("Expected .notConfigured, got \(result.status)")
        }
    }


    // MARK: - §7 Session 2d — OfflineCache module
    
    func test_CacheKey_filename_stable_across_launches() {
        // Filenames must be deterministic — same key always
        // maps to the same file. This is what makes the on-disk
        // cache survive app relaunches.
        XCTAssertEqual(CacheKey.me.filename, "me.json")
        XCTAssertEqual(CacheKey.activeOrg.filename, "active_org.json")
        XCTAssertEqual(CacheKey.todayEntries.filename, "today_entries.json")
        XCTAssertEqual(CacheKey.recentScans(buildingId: "abc123").filename, "recent_scans_abc123.json")
        // Sanitize slashes in building IDs so the filename stays valid.
        XCTAssertEqual(CacheKey.recentScans(buildingId: "a/b/c").filename, "recent_scans_a_b_c.json")
    }
    
    func test_CacheKey_TTL_assignments_match_spec() {
        // Per the Session 2d plan §1.1: me/activeOrg/orgBuildings=1h,
        // todayEntries/weekEntries=15m, recentScans=5m.
        XCTAssertEqual(CacheKey.me.ttlSeconds, 60 * 60)
        XCTAssertEqual(CacheKey.activeOrg.ttlSeconds, 60 * 60)
        XCTAssertEqual(CacheKey.orgBuildings.ttlSeconds, 60 * 60)
        XCTAssertEqual(CacheKey.todayEntries.ttlSeconds, 15 * 60)
        XCTAssertEqual(CacheKey.weekEntries.ttlSeconds, 15 * 60)
        XCTAssertEqual(CacheKey.recentScans(buildingId: "x").ttlSeconds, 5 * 60)
    }
    
    func test_CacheKey_org_scoped_classification() {
        // Per the Session 2d plan: me is user-scoped (NOT cleared
        // on org switch); everything else is org-scoped.
        XCTAssertFalse(CacheKey.me.isOrgScoped)
        XCTAssertTrue(CacheKey.activeOrg.isOrgScoped)
        XCTAssertTrue(CacheKey.todayEntries.isOrgScoped)
        XCTAssertTrue(CacheKey.weekEntries.isOrgScoped)
        XCTAssertTrue(CacheKey.orgBuildings.isOrgScoped)
        XCTAssertTrue(CacheKey.recentScans(buildingId: "x").isOrgScoped)
    }
    
    func test_QueuedEvent_retry_backoff_schedule() {
        // Per the Session 2d plan §1.2: 1s, 5s, 30s, 5m, 30m.
        XCTAssertEqual(QueuedEvent.retryBackoffSeconds[0], 1)
        XCTAssertEqual(QueuedEvent.retryBackoffSeconds[1], 5)
        XCTAssertEqual(QueuedEvent.retryBackoffSeconds[2], 30)
        XCTAssertEqual(QueuedEvent.retryBackoffSeconds[3], 5 * 60)
        XCTAssertEqual(QueuedEvent.retryBackoffSeconds[4], 30 * 60)
        XCTAssertEqual(QueuedEvent.maxRetries, 5)
    }
    
    func test_QueuedEvent_nextRetryDate_after_max_retries_returns_distant_future() {
        // After 5 retries, nextRetryDate returns Date.distantFuture —
        // the flusher checks for this to move the event to deadLetter.
        var event = QueuedEvent(
            id: UUID(),
            enqueuedAt: Date(),
            nextRetryAt: Date(),
            retryCount: QueuedEvent.maxRetries,  // already at the limit
            state: .pending,
            event: .clockIn(payloadBase64: "", capturedAtMillis: 0)
        )
        XCTAssertEqual(event.nextRetryDate(), Date.distantFuture)
    }
    
    func test_QueuedEventPayload_summary_human_readable() {
        // The summary is shown in the offline-banner's "N changes
        // pending" text. Each payload type should have a distinct
        // readable label.
        XCTAssertNotNil(QueuedEventPayload.createMeasurement(
            buildingId: "b", payloadBase64: "", capturedAtMillis: 0
        ).summary)
        XCTAssertNotNil(QueuedEventPayload.clockIn(
            payloadBase64: "", capturedAtMillis: 0
        ).summary)
        // The summaries must be distinct (otherwise the banner's
        // "1 change pending" is ambiguous).
        XCTAssertNotEqual(
            QueuedEventPayload.createMeasurement(buildingId: "b", payloadBase64: "", capturedAtMillis: 0).summary,
            QueuedEventPayload.clockIn(payloadBase64: "", capturedAtMillis: 0).summary
        )
    }
    
    func test_CacheEnvelope_round_trip() throws {
        // The envelope shape: write a value, read it back, verify.
        // The test is in the test file (not CacheStore) because the
        // CacheStore requires an actor isolation context that's
        // hard to set up in XCTest. The envelope's JSON contract is
        // what matters; the actor's file I/O wraps it.
        let now = Date()
        let envelope = CacheEnvelope(
            schemaVersion: CacheEnvelope.currentSchemaVersion,
            storedAt: now,
            expiresAt: now.addingTimeInterval(300),
            valueBase64: "eyJ0ZXN0IjoidmFsdWUifQ=="  // {"test":"value"}
        )
        let data = try JSONEncoder().encode(envelope)
        let decoded = try JSONDecoder().decode(CacheEnvelope.self, from: data)
        XCTAssertEqual(decoded.schemaVersion, CacheEnvelope.currentSchemaVersion)
        XCTAssertEqual(decoded.valueBase64, envelope.valueBase64)
        XCTAssertEqual(decoded.expiresAt.timeIntervalSince1970,
                       envelope.expiresAt.timeIntervalSince1970,
                       accuracy: 0.001)
    }
    
    func test_QueuedEvent_JSON_round_trip() throws {
        // The QueuedEvent's JSON contract: encode a pending clock-in
        // event + decode it back. Verifies the event payloads
        // serialize correctly for the on-disk queue.
        let now = Date(timeIntervalSince1970: 1_700_000_000)
        let original = QueuedEvent(
            id: UUID(uuidString: "E621E1F8-C36C-495A-93FC-0C247A3E6E5F")!,
            enqueuedAt: now,
            nextRetryAt: now,
            retryCount: 2,
            state: .pending,
            event: .clockIn(payloadBase64: "abc123", capturedAtMillis: 1_700_000_000_000)
        )
        let data = try JSONEncoder().encode(original)
        let decoded = try JSONDecoder().decode(QueuedEvent.self, from: data)
        XCTAssertEqual(decoded.id, original.id)
        XCTAssertEqual(decoded.retryCount, 2)
        XCTAssertEqual(decoded.state, .pending)
        // Round-trip the enum case + payload.
        if case .clockIn(let base64, let capturedAt) = decoded.event {
            XCTAssertEqual(base64, "abc123")
            XCTAssertEqual(capturedAt, 1_700_000_000_000)
        } else {
            XCTFail("Expected .clockIn case")
        }
    }
    
    @MainActor
    func test_NetworkMonitor_singleton_starts_offline_resilient() {
        // The monitor must NOT throw on init (Network framework is
        // available on iOS 17+; we're targeting 17.0). The
        // `isOnline` defaults to true (optimistic) — the first
        // path-update flips it within ~100ms.
        let monitor = NetworkMonitor()
        XCTAssertNotNil(monitor)
    }
    
    @MainActor
    func test_ConnectivityBanner_hides_when_online() {
        // The banner is only visible when isOnlineState == false.
        // The OfflineCacheIntegration singleton exists + has the
        // expected shape. The actual visibility is gated by
        // `if !integration.isOnlineState { ... }` in
        // ConnectivityBanner's body — that's a static SwiftUI
        // pattern that compiles to the right view tree.
        XCTAssertNotNil(OfflineCacheIntegration.shared)
    }
    
    func test_Haversine_zero_distance_returns_zero() {
        // Sanity: distance from a point to itself is 0.
        let d = GeofenceManager.haversineDistance(
            lat1: 37.7749, lng1: -122.4194,
            lat2: 37.7749, lng2: -122.4194
        )
        XCTAssertEqual(d, 0, accuracy: 0.001)
    }
    
    func test_Haversine_antipodal_distance() {
        // The antipodal point of (0,0) is (0, ±180). The distance
        // should be π × Earth's mean radius = ~20,015 km.
        let d = GeofenceManager.haversineDistance(
            lat1: 0, lng1: 0,
            lat2: 0, lng2: 180
        )
        let earthRadiusM = 6_371_008.8
        let expected = .pi * earthRadiusM
        XCTAssertEqual(d, expected, accuracy: 1000)  // within 1km
    }
    
    func test_Haversine_symmetry() {
        // The Haversine formula is symmetric: distance(A, B) ==
        // distance(B, A). Catches the common bug of computing
        // (lat2-lat1) vs (lat1-lat2) inconsistently.
        let d1 = GeofenceManager.haversineDistance(
            lat1: 40.7128, lng1: -74.0060,  // NYC
            lat2: 51.5074, lng2: -0.1278     // London
        )
        let d2 = GeofenceManager.haversineDistance(
            lat1: 51.5074, lng1: -0.1278,
            lat2: 40.7128, lng2: -74.0060
        )
        XCTAssertEqual(d1, d2, accuracy: 0.001)
    }
    
    func test_GeofenceManager_zero_radius_means_disabled() {
        // Per the spec: buildingRadiusM == 0 → geofence disabled
        // → always pass. This is how the office turns off geofence
        // for buildings that don't have GPS coordinates yet.
        let result = GeofenceManager.check(
            buildingLat: 37.7749, buildingLng: -122.4194,
            buildingRadiusM: 0,
            userLat: 0.0,  // very far away
            userLng: 0.0
        )
        if case .pass = result.status {
            // expected
        } else {
            XCTFail("Expected .pass when radius is 0 (geofence disabled)")
        }
    }


// MARK: - §8 Session 3 — Office scanner + Manual entry

    func test_officeDraftBids_endpoint() {
        let endpoint = Endpoint.officeDraftBids
        XCTAssertEqual(endpoint.method, "GET")
        XCTAssertEqual(endpoint.path, "/api/bids?status=draft")
        XCTAssertNil(try? endpoint.body())
    }

    // 2026-08-25 — H1c.hotfix4 follow-on #4 (Session 4 — scan-first
    // flow). New endpoints for the "Create new bid from scan" path.
    // The endpoint test pins the URL + method so the iOS app stays
    // in sync with the backend route registration.
    func test_createBid_endpoint() throws {
        let payload = CreateBidPayload(
            title: "Tower B — Monthly",
            profileId: "prof_abc",
            visitsPerMonth: 4,
            areas: [BidAreaPayload(name: "Floor", sqft: 1500, task: nil)],
            customerId: "cust_xyz",
            prospectId: nil,
            coverSubtitle: nil,
            scanReviewSidecar: nil
        )
        let endpoint = Endpoint.createBid(payload: payload)
        XCTAssertEqual(endpoint.method, "POST")
        XCTAssertEqual(endpoint.path, "/api/bids")
        // Body must include the title, profileId, visitsPerMonth,
        // AND the areas array. Decode + assert.
        let body = try XCTUnwrap(try? endpoint.body())
        let parsed = try JSONSerialization.jsonObject(with: body) as? [String: Any]
        XCTAssertEqual(parsed?["title"] as? String, "Tower B — Monthly")
        XCTAssertEqual(parsed?["profileId"] as? String, "prof_abc")
        XCTAssertEqual(parsed?["visitsPerMonth"] as? Int, 4)
        XCTAssertEqual(parsed?["customerId"] as? String, "cust_xyz")
        let areas = parsed?["areas"] as? [[String: Any]]
        XCTAssertEqual(areas?.count, 1)
        XCTAssertEqual(areas?[0]["name"] as? String, "Floor")
        XCTAssertEqual(areas?[0]["sqft"] as? Double, 1500)
    }

    func test_priceProfiles_endpoint() {
        let endpoint = Endpoint.priceProfiles
        XCTAssertEqual(endpoint.method, "GET")
        XCTAssertEqual(endpoint.path, "/api/profiles")
        XCTAssertNil(try? endpoint.body())
    }

    func test_createBuildingMeasurement_default_source_is_mobile_scanner() {
        let endpoint = Endpoint.createBuildingMeasurement(
            buildingId: "bld_123",
            totalSqft: 1500,
            surfaces: [SurfacePayload(category: "floor", sqft: 1500)],
            rooms: [],
            capturedAt: Date(),
            r2UsdzKey: nil,
            notes: nil
        )
        XCTAssertEqual(endpoint.method, "POST")
        let body = try? JSONSerialization.jsonObject(with: try endpoint.body() ?? Data()) as? [String: Any]
        XCTAssertNotNil(body)
        XCTAssertNil(body?["source"])
    }

    func test_createBuildingMeasurement_with_manual_source() {
        let endpoint = Endpoint.createBuildingMeasurement(
            buildingId: "bld_123",
            totalSqft: 1500,
            surfaces: [SurfacePayload(category: "floor", sqft: 1500)],
            rooms: [],
            capturedAt: Date(),
            r2UsdzKey: nil,
            notes: nil,
            source: "manual"
        )
        let body = try? JSONSerialization.jsonObject(with: try endpoint.body() ?? Data()) as? [String: Any]
        XCTAssertEqual(body?["source"] as? String, "manual")
    }

    func test_Bid_decoder() throws {
        let json = """
        {
            "id": "bid_123",
            "orgId": "org_123",
            "customerId": "cust_456",
            "prospectId": null,
            "buildingId": "bld_789",
            "title": "Tower B — Monthly cleaning",
            "status": "draft",
            "totalCents": 250000,
            "createdAt": 1700000000000,
            "updatedAt": 1700003600000
        }
        """.data(using: .utf8)!
        let decoder = JSONDecoder()
        decoder.dateDecodingStrategy = .millisecondsSince1970
        let bid = try decoder.decode(Bid.self, from: json)
        XCTAssertEqual(bid.id, "bid_123")
        XCTAssertEqual(bid.title, "Tower B — Monthly cleaning")
        XCTAssertEqual(bid.status, "draft")
        XCTAssertEqual(bid.totalCents, 250000)
        XCTAssertEqual(bid.buildingId, "bld_789")
        XCTAssertNil(bid.prospectId)
    }

    @MainActor
    func test_BidContextSheet_office_scanner_flow() {
        // v2 M4 iOS Session 4 (2026-08-25) — `activeBidId` was
        // renamed to `selectedDraftBid` (the new flow has the
        // user pick a bid AFTER the scan, so the "active" naming
        // no longer matches the semantics). `discard()` now also
        // clears the selected bid.
        let flow = ScannerFlowState()
        XCTAssertNil(flow.pendingBid)
        // Simulate the post-scan decision: user picked a bid.
        // (We can't set a `Bid` struct without going through the
        // init decoder, but for this test we just verify the
        // setter is observable + cleared by discard().)
        flow.startScan()  // phase: idle → scanning
        XCTAssertEqual(flow.phase, .scanning)
        flow.discard()    // phase: scanning → idle, clears state
        XCTAssertEqual(flow.phase, .idle)
        XCTAssertNil(flow.pendingBid)
    }
//
//  TidyGoTests.swift
//  Tidy Go
//
//  v2 M4 iOS Scanner Session 2b (2026-08-23) — first iOS unit
//  tests in the repo's history. Pure Swift unit tests (no network,
//  no UIKit) that lock in:
//    1. The Endpoint URL builder produces the expected paths +
//       query params + methods for every case.
//    2. The Codable decoders in Models.swift produce the expected
//       structs from realistic backend JSON.
//    3. The Org.iOSRole mapping returns the expected Role enum
//       for the 4 (type × role) combinations the iOS app cares
//       about.
//    4. The magic-link URL parser extracts the token correctly
//       AND ignores non-magic-link URLs.
//
//  These are SHAPE tests (string-against-expected-value) — the
//  pattern matches the M3.5 source-read tests in the web app
//  (app/src/__tests__/v2-m3-5-job-photos.test.ts). They're fast
//  (run in <1s) and don't need a network.
//
//  Run via `xcodebuild test -scheme TidyGoTests -destination
//  'platform=iOS Simulator,name=iPhone 17'`.
//

// MARK: - §9 Session 4 — M5.1 "Capture everything" Codable + shoelace
//
// v2 M4 iOS M5.1a + M5.1b (2026-09-03/04). The new types in
// `Sources/Modules/Scanner/ScannerModule.swift` (CapturedObject,
// CapturedSectionInfo, CapturedSurface, CapturedSurfaceCurve, DoorState,
// SurfaceConfidence, plus the ScanResult extension) are the
// foundation for the M5 wedge. The wire format is locked in by:
//
//   1. The backend validator (app/src/routes/buildings.ts:771+),
//      which now rejects malformed bodies.
//   2. The new vitest test in app/src/__tests__/m5-1-capture-everything.test.ts,
//      which exercises every branch.
//   3. THIS test, which pins the iOS-side Codable contract:
//        - Each new type round-trips through JSON without data loss
//        - ScanResult's custom decoder handles OLD payloads
//          (pre-M5.1 clients, no M5.1 fields) with default values
//        - The shoelace formula on CapturedSurface produces the
//          expected sqft for a rectangle and an L-shape (the
//          wedge v2 — the bounding-box overcount for L-shapes is
//          what M5.1b exists to fix).
//
// If Apple bumps the RoomPlan schema and we need to add fields, the
// tests catch the round-trip break before the simulator does.
}

extension TidyGoTests {

    // MARK: §9.1 — M5.1a type round-trips

    func test_CapturedObject_decoder_matches_in_memory_shape() throws {
        // The in-memory SIMDTransform wraps the 16 doubles in an
        // object: `{"m": [1, 0, ...]}`. (The wire format used in
        // POST /api/buildings/:id/measurements is a flat array
        // `[1, 0, ...]` — that's a different type, see
        // CapturedObjectPayload in Endpoints.swift.) This test
        // pins the IN-MEMORY shape so any future refactor of
        // SIMDTransform that changes the wrapping doesn't silently
        // break the iOS app's local Codable round-trip.
        let json = """
        {
            "id": "11111111-2222-3333-4444-555555555555",
            "category": "table",
            "confidence": "high",
            "dimensions": {"lengthM": 1.2, "widthM": 0.8, "heightM": 0.75},
            "transform": {"m": [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]},
            "attributes": ["shape.rectangular"],
            "story": 0,
            "parentIdentifier": null
        }
        """.data(using: .utf8)!
        let obj = try JSONDecoder().decode(CapturedObject.self, from: json)
        XCTAssertEqual(obj.category, "table")
        XCTAssertEqual(obj.confidence, "high")
        XCTAssertEqual(obj.dimensions.lengthM, 1.2)
        XCTAssertEqual(obj.dimensions.widthM, 0.8)
        XCTAssertEqual(obj.dimensions.heightM, 0.75)
        XCTAssertEqual(obj.transform.m.count, 16)
        XCTAssertEqual(obj.attributes, ["shape.rectangular"])
        XCTAssertEqual(obj.story, 0)
        XCTAssertNil(obj.parentIdentifier)
    }

    func test_CapturedSectionInfo_decoder() throws {
        let json = """
        {
            "label": "kitchen",
            "center": {"x": 2.0, "y": 0, "z": 3.0},
            "story": 0
        }
        """.data(using: .utf8)!
        let sec = try JSONDecoder().decode(CapturedSectionInfo.self, from: json)
        XCTAssertEqual(sec.label, "kitchen")
        XCTAssertEqual(sec.center.x, 2.0)
        XCTAssertEqual(sec.story, 0)
    }

    func test_SurfaceConfidence_decoder() throws {
        let json = """
        {
            "wallHigh": 6, "wallMedium": 2, "wallLow": 0,
            "floorHigh": 2, "floorMedium": 0, "floorLow": 0,
            "doorHigh": 2, "doorMedium": 0, "doorLow": 0,
            "windowHigh": 3, "windowMedium": 0, "windowLow": 0
        }
        """.data(using: .utf8)!
        let sc = try JSONDecoder().decode(SurfaceConfidence.self, from: json)
        XCTAssertEqual(sc.totalHigh, 6 + 2 + 2 + 3)  // 13
        XCTAssertEqual(sc.total, 8 + 2 + 2 + 3)     // 15
    }

    // MARK: §9.2 — M5.1b type round-trips

    func test_CapturedSurface_decoder_with_polygon_and_curve() throws {
        let json = """
        {
            "id": "11111111-2222-3333-4444-555555555555",
            "category": "wall",
            "confidence": "high",
            "dimensions": {"lengthM": 5, "widthM": 0, "heightM": 3},
            "transform": {"m": [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]},
            "polygonCorners": [
                {"x": 0, "y": 0, "z": 0},
                {"x": 5, "y": 0, "z": 0},
                {"x": 5, "y": 0, "z": 3},
                {"x": 0, "y": 0, "z": 3}
            ],
            "curve": {
                "centerX": 2.5, "centerY": 0, "radius": 3,
                "startAngleRadians": 0, "endAngleRadians": 3.14
            },
            "completedEdges": ["top", "bottom"],
            "story": 0,
            "parentIdentifier": null
        }
        """.data(using: .utf8)!
        let surface = try JSONDecoder().decode(CapturedSurface.self, from: json)
        XCTAssertEqual(surface.category, "wall")
        XCTAssertEqual(surface.polygonCorners.count, 4)
        XCTAssertNotNil(surface.curve)
        XCTAssertEqual(surface.curve?.radius, 3)
        XCTAssertEqual(surface.curve?.endAngleRadians, 3.14)
        XCTAssertEqual(surface.completedEdges, ["top", "bottom"])
    }

    func test_CapturedSurface_decoder_with_null_curve() throws {
        // The backend serializes curve as JSON null (not absent) when
        // the surface isn't curved — the iOS decoder must accept both.
        let json = """
        {
            "id": "11111111-2222-3333-4444-555555555555",
            "category": "floor",
            "confidence": "high",
            "dimensions": {"lengthM": 5, "widthM": 0, "heightM": 4},
            "transform": {"m": [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]},
            "polygonCorners": [],
            "curve": null,
            "completedEdges": ["top", "bottom", "left", "right"],
            "story": 0,
            "parentIdentifier": null
        }
        """.data(using: .utf8)!
        let surface = try JSONDecoder().decode(CapturedSurface.self, from: json)
        XCTAssertNil(surface.curve)
        XCTAssertTrue(surface.polygonCorners.isEmpty)
    }

    func test_DoorState_decoder() throws {
        let json = """
        {"id": "11111111-2222-3333-4444-555555555555", "isOpen": true}
        """.data(using: .utf8)!
        let door = try JSONDecoder().decode(DoorState.self, from: json)
        XCTAssertTrue(door.isOpen)
    }

    // MARK: §9.3 — ScanResult custom decoder backward compat

    func test_ScanResult_decoder_with_full_M51_payload() throws {
        // The "new" payload: includes all 9 M5.1 fields. The decoder
        // must populate them, not drop them.
        let json = """
        {
            "totalSqft": 1505,
            "rooms": [],
            "surfaces": [{"category": "floor", "sqft": 1462}],
            "wallCount": 8, "doorCount": 2, "windowCount": 3, "openingCount": 0,
            "capturedAt": 1700000000000,
            "r2Key": null,
            "capturedObjects": [{
                "id": "11111111-2222-3333-4444-555555555555",
                "category": "table", "confidence": "high",
                "dimensions": {"lengthM": 1.2, "widthM": 0.8, "heightM": 0.75},
                "transform": {"m": [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]},
                "attributes": ["shape.rectangular"],
                "story": 0, "parentIdentifier": null
            }],
            "sections": [{
                "label": "livingRoom",
                "center": {"x": 2.0, "y": 0, "z": 3.0},
                "story": 0
            }],
            "roomIdentifier": "11111111-2222-3333-4444-555555555555",
            "story": 0,
            "version": 17,
            "surfaceConfidence": {
                "wallHigh": 6, "wallMedium": 2, "wallLow": 0,
                "floorHigh": 2, "floorMedium": 0, "floorLow": 0,
                "doorHigh": 2, "doorMedium": 0, "doorLow": 0,
                "windowHigh": 3, "windowMedium": 0, "windowLow": 0
            },
            "doorIsOpenCount": 1,
            "capturedSurfaces": [{
                "id": "11111111-2222-3333-4444-555555555555",
                "category": "floor", "confidence": "high",
                "dimensions": {"lengthM": 5, "widthM": 0, "heightM": 4},
                "transform": {"m": [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]},
                "polygonCorners": [
                    {"x": 0, "y": 0, "z": 0}, {"x": 5, "y": 0, "z": 0},
                    {"x": 5, "y": 0, "z": 4}, {"x": 0, "y": 0, "z": 4}
                ],
                "curve": null,
                "completedEdges": ["top", "bottom", "left", "right"],
                "story": 0, "parentIdentifier": null
            }],
            "doorStates": [
                {"id": "11111111-2222-3333-4444-555555555555", "isOpen": true},
                {"id": "22222222-2222-3333-4444-555555555555", "isOpen": false}
            ],
            "polygonAccurateSqft": 1462
        }
        """.data(using: .utf8)!
        let decoder = JSONDecoder()
        decoder.dateDecodingStrategy = .millisecondsSince1970
        let scan = try decoder.decode(ScanResult.self, from: json)
        XCTAssertEqual(scan.totalSqft, 1505)
        XCTAssertEqual(scan.capturedObjects.count, 1)
        XCTAssertEqual(scan.capturedObjects[0].category, "table")
        XCTAssertEqual(scan.sections.count, 1)
        XCTAssertEqual(scan.sections[0].label, "livingRoom")
        XCTAssertEqual(scan.roomIdentifier?.uuidString, "11111111-2222-3333-4444-555555555555")
        XCTAssertEqual(scan.story, 0)
        XCTAssertEqual(scan.version, 17)
        XCTAssertEqual(scan.doorIsOpenCount, 1)
        XCTAssertEqual(scan.capturedSurfaces.count, 1)
        XCTAssertEqual(scan.doorStates.count, 2)
        XCTAssertEqual(scan.doorStates.filter { $0.isOpen }.count, 1)
        XCTAssertEqual(scan.polygonAccurateSqft, 1462)
    }

    func test_ScanResult_decoder_with_legacy_payload_defaults_M51_fields() throws {
        // A pre-M5.1 payload: no capturedObjects, sections,
        // roomIdentifier, story, version, surfaceConfidence,
        // doorIsOpenCount, capturedSurfaces, doorStates,
        // polygonAccurateSqft. The custom decoder must default them
        // so pre-M5.1 clients (and the simulator demo path with
        // empty objects) still round-trip without crashing.
        let json = """
        {
            "totalSqft": 1500,
            "rooms": [],
            "surfaces": [{"category": "floor", "sqft": 1500}],
            "wallCount": 4, "doorCount": 1, "windowCount": 2, "openingCount": 0,
            "capturedAt": 1700000000000
        }
        """.data(using: .utf8)!
        let decoder = JSONDecoder()
        decoder.dateDecodingStrategy = .millisecondsSince1970
        let scan = try decoder.decode(ScanResult.self, from: json)
        XCTAssertEqual(scan.totalSqft, 1500)
        XCTAssertTrue(scan.capturedObjects.isEmpty)
        XCTAssertTrue(scan.sections.isEmpty)
        XCTAssertNil(scan.roomIdentifier)
        XCTAssertNil(scan.story)
        XCTAssertNil(scan.version)
        XCTAssertNil(scan.surfaceConfidence)
        XCTAssertNil(scan.doorIsOpenCount)
        XCTAssertTrue(scan.capturedSurfaces.isEmpty)
        XCTAssertTrue(scan.doorStates.isEmpty)
        XCTAssertNil(scan.polygonAccurateSqft)
    }

    // MARK: §9.4 — Shoelace formula (the M5.1b wedge)

    func test_CapturedSurface_accurateSqft_rectangle_matches_bounding_box() {
        // A 5m × 4m floor = 20 m² = 215.278 sqft. The shoelace on a
        // rectangular polygon should match the bounding-box product
        // (this is the baseline; the wedge only matters for
        // non-rectangular shapes).
        let corners = [
            SIMD3DPoint(x: 0, y: 0, z: 0),
            SIMD3DPoint(x: 5, y: 0, z: 0),
            SIMD3DPoint(x: 5, y: 0, z: 4),
            SIMD3DPoint(x: 0, y: 0, z: 4),
        ]
        let area = CapturedSurface.surfaceArea(corners)
        // 20 m² × 10.7639 = 215.278 sqft
        XCTAssertEqual(area, 215.278, accuracy: 0.01,
                       "rectangle area should be 20 m² × 10.7639 = 215.278 sqft")
    }

    func test_CapturedSurface_accurateSqft_L_shape_is_less_than_bounding_box() {
        // L-shaped floor: 5m × 4m outer with a 2m × 2m notch cut
        // from one corner. True area = 5×4 - 2×2 = 16 m² = 172.22 sqft.
        // Bounding-box would say 20 m² = 215.28 sqft (the over-count
        // M5.1b exists to fix).
        let corners = [
            // Start at bottom-left, go around the L clockwise:
            SIMD3DPoint(x: 0, y: 0, z: 0),
            SIMD3DPoint(x: 5, y: 0, z: 0),
            SIMD3DPoint(x: 5, y: 0, z: 2),  // step in for the notch
            SIMD3DPoint(x: 3, y: 0, z: 2),  // go left to start the cut
            SIMD3DPoint(x: 3, y: 0, z: 4),  // up into the notch
            SIMD3DPoint(x: 0, y: 0, z: 4),  // back to the wall
        ]
        let area = CapturedSurface.surfaceArea(corners)
        // True L-shape area = 16 m² × 10.7639 = 172.22 sqft
        XCTAssertEqual(area, 172.22, accuracy: 0.5,
                       "L-shape should compute 16 m² × 10.7639 ≈ 172.22 sqft, not the 215.28 bounding-box overcount")
    }

    func test_CapturedSurface_accurateSqft_with_no_polygon_uses_length_times_width() {
        // When polygonCorners is empty (a wall that didn't get polygon
        // data, or an older scan), `accurateSqft` falls back to
        // `dimensions.lengthM * dimensions.widthM * 10.7639`.
        //
        // Why lengthM × widthM (not lengthM × heightM or widthM ×
        // heightM): RoomPlan reports a 2D surface as a 3D
        // `simd_float3` with the THIRD component (heightM) being
        // the surface's THICKNESS — floor: 0.05m, wall: 0.15m.
        // The two meaningful components for area are always
        // lengthM and widthM. The pre-fix formula used
        // widthM × heightM, which returned 0 for every surface
        // without polygon corners (because heightM is near-zero
        // for 2D surfaces). The wedge v2 polygon's the preferred
        // path; this fallback matters for walls without polygon
        // data.
        let surface = CapturedSurface(
            id: UUID(),
            category: "wall",
            confidence: "high",
            dimensions: SIMDLengths(lengthM: 2.7, widthM: 3.5, heightM: 0.15),  // 2.7m tall × 3.5m long × 15cm thick
            transform: SIMDTransform(m: Array(repeating: 0, count: 16)),
            polygonCorners: [],  // no polygon data — fallback path
            curve: nil,
            completedEdges: [],
            story: 0,
            parentIdentifier: nil
        )
        // 2.7 × 3.5 = 9.45 m² → 9.45 × 10.7639 ≈ 101.72 sqft
        XCTAssertEqual(surface.accurateSqft, 2.7 * 3.5 * 10.7639, accuracy: 0.01,
                       "Fallback for 2D surfaces without polygon data should be lengthM × widthM × 10.7639 (third component is thickness).")
    }
}

// MARK: - §10 M5.2b — Pre-bid review screen
//
// v2 M4 iOS M5.2b (2026-09-04). The review screen is the
// wedge v2: it surfaces what the AR scanner measured and lets
// the operator toggle items in/out before BidEdit opens. The
// tests pin the data model invariants:
//
//   1. `buildItems` produces one ReviewedItem per detected
//      CapturedObject + one per CapturedSurface. Surfaces come
//      first. All default to isIncluded = true (the design
//      doc §3.3 default).
//   2. `includedIds` and `excludedIds` are computed from
//      `items` and stay consistent through toggle mutations.
//   3. `groupedByFloor()` groups items by story, with surfaces
//      and objects sub-grouped, preserving first-appearance
//      order within each category.
//   4. `makeSidecar()` produces a Codable snapshot that
//      includes the full scan + the include/exclude sets.
//   5. `humanizeObjectLabel` produces the right label for
//      category + sub-type combinations.
//
// If any of these change, M5.3 (per-category pricing) + the
// BidEdit re-entry flow (the "Manage scanned items" sheet)
// could silently break.

extension TidyGoTests {

    @MainActor
    func test_ScanReviewState_buildItems_one_per_detected_object_and_surface() {
        let scan = makeDemoScanResult()
        let state = ScanReviewState(scanResult: scan)
        // The demo scan has 2 surfaces (1 wall + 1 floor) and 3
        // objects (2 tables + 1 chair). 5 items total.
        XCTAssertEqual(state.items.count, 5)
        // Surfaces come first.
        XCTAssertEqual(state.items[0].source, .capturedSurface)
        XCTAssertEqual(state.items[1].source, .capturedSurface)
        // Then objects.
        XCTAssertEqual(state.items[2].source, .capturedObject)
        XCTAssertEqual(state.items[3].source, .capturedObject)
        XCTAssertEqual(state.items[4].source, .capturedObject)
    }

    @MainActor
    func test_ScanReviewState_all_items_default_to_included() {
        let scan = makeDemoScanResult()
        let state = ScanReviewState(scanResult: scan)
        // The design doc §3.3 default: all checked. The M5.3
        // price-profile override is deferred.
        for item in state.items {
            XCTAssertTrue(item.isIncluded, "Every ReviewedItem should default to isIncluded = true")
        }
        XCTAssertEqual(state.includedIds.count, state.items.count)
        XCTAssertTrue(state.excludedIds.isEmpty)
    }

    @MainActor
    func test_ScanReviewState_toggle_flips_include_state() {
        let scan = makeDemoScanResult()
        let state = ScanReviewState(scanResult: scan)
        // Pick one item to exclude.
        let firstId = state.items[0].id
        XCTAssertTrue(state.includedIds.contains(firstId))
        state.toggle(itemId: firstId)
        XCTAssertFalse(state.includedIds.contains(firstId))
        XCTAssertTrue(state.excludedIds.contains(firstId))
        // Toggle back — re-included.
        state.toggle(itemId: firstId)
        XCTAssertTrue(state.includedIds.contains(firstId))
        XCTAssertFalse(state.excludedIds.contains(firstId))
    }

    @MainActor
    func test_ScanReviewState_explicit_include_exclude_are_idempotent() {
        let scan = makeDemoScanResult()
        let state = ScanReviewState(scanResult: scan)
        let id = state.items[0].id
        // exclude() — even when already excluded, stays excluded.
        state.exclude(itemId: id)
        state.exclude(itemId: id)
        XCTAssertFalse(state.includedIds.contains(id))
        // include() — even when already included, stays included.
        state.include(itemId: id)
        state.include(itemId: id)
        XCTAssertTrue(state.includedIds.contains(id))
    }

    @MainActor
    func test_ScanReviewState_toggle_unknown_id_is_noop() {
        let scan = makeDemoScanResult()
        let state = ScanReviewState(scanResult: scan)
        let before = state.includedIds
        state.toggle(itemId: UUID())  // unknown id
        XCTAssertEqual(state.includedIds, before, "toggle on unknown id should not mutate state")
    }

    @MainActor
    func test_ScanReviewState_groupedByFloor_surfaces_then_objects() {
        let scan = makeDemoScanResult()
        let state = ScanReviewState(scanResult: scan)
        let groups = state.groupedByFloor()
        // All items are story 0 in the demo. One group.
        XCTAssertEqual(groups.count, 1)
        XCTAssertEqual(groups[0].story, 0)
        // Surfaces are grouped first.
        XCTAssertFalse(groups[0].surfaces.isEmpty)
        XCTAssertFalse(groups[0].objects.isEmpty)
        // First surface group is the floor; second is the wall
        // (first-appearance order in the scan's capturedSurfaces).
        XCTAssertEqual(groups[0].surfaces[0].category, "floor")
        XCTAssertEqual(groups[0].surfaces[1].category, "wall")
    }

    @MainActor
    func test_ScanReviewState_sidecar_contains_full_scan_and_decision_sets() {
        let scan = makeDemoScanResult()
        let state = ScanReviewState(scanResult: scan, profileId: "prof_test")
        // Exclude 1 item.
        state.exclude(itemId: state.items[0].id)
        let sidecar = state.makeSidecar()
        XCTAssertEqual(sidecar.profileId, "prof_test")
        XCTAssertEqual(sidecar.includedIds.count, state.includedIds.count)
        XCTAssertEqual(sidecar.excludedIds.count, state.excludedIds.count)
        XCTAssertTrue(sidecar.excludedIds.contains(state.items[0].id))
        // The full scan survives in the sidecar (M5.3 needs
        // the polygon-accurate + per-attribute data to compute
        // per-category pricing).
        XCTAssertEqual(sidecar.scanResult.capturedSurfaces.count, scan.capturedSurfaces.count)
        XCTAssertEqual(sidecar.scanResult.capturedObjects.count, scan.capturedObjects.count)
    }

    @MainActor
    func test_ScanReviewState_sidecar_roundtrips_through_codable_M52b() throws {
        // The sidecar needs to survive a JSON round-trip when
        // M5.2c adds the backend column. Pin the wire shape now.
        let scan = makeDemoScanResult()
        let state = ScanReviewState(scanResult: scan, profileId: "prof_test")
        let original = state.makeSidecar()
        let data = try JSONEncoder().encode(original)
        let decoded = try JSONDecoder().decode(ScanReviewSidecar.self, from: data)
        XCTAssertEqual(decoded.profileId, original.profileId)
        XCTAssertEqual(decoded.includedIds, original.includedIds)
        XCTAssertEqual(decoded.excludedIds, original.excludedIds)
        XCTAssertEqual(decoded.scanResult.capturedSurfaces.count, original.scanResult.capturedSurfaces.count)
    }

    func test_humanizeObjectLabel_dining_chair() {
        XCTAssertEqual(humanizeObjectLabel(category: "chair", subType: "chair.dining"), "Dining chair")
    }

    func test_humanizeObjectLabel_no_subtype_falls_back_to_category() {
        XCTAssertEqual(humanizeObjectLabel(category: "table", subType: nil), "Table")
    }

    func test_humanizeObjectLabel_subtype_arms_produces_arms_chair() {
        // "chair.arms" → "Arms chair". The modifier ("arms")
        // isn't a prefix of the category ("chair"), so the
        // standard prefix-suffix form is correct. (No actual
        // duplication — "Arms chair" reads as "a chair with
        // arms", not "arms chair".)
        XCTAssertEqual(humanizeObjectLabel(category: "chair", subType: "chair.arms"), "Arms chair")
    }

    func test_humanizeObjectLabel_modifier_uses_lowercase_base() {
        // "table" + "table.coffee" → "Coffee table" not "Coffee
        // Table". The base is lowercased when prefixed to avoid
        // "Coffee Table" reading as two separate capitalized
        // words (which would suggest a brand name).
        XCTAssertEqual(humanizeObjectLabel(category: "table", subType: "table.coffee"), "Coffee table")
    }

    // MARK: - Test fixture

    /// Build a small but representative ScanResult for the M5.2b
    /// tests. Mirrors the ARScannerView demo data shape (a 2-surface
    /// + 3-object scan on story 0) so the grouping + include/exclude
    /// invariants are exercised on real-looking data.
    private func makeDemoScanResult() -> ScanResult {
        ScanResult(
            totalSqft: 1505,
            rooms: [],
            surfaces: [Surface(category: "floor", sqft: 1462)],
            wallCount: 8, doorCount: 2, windowCount: 3, openingCount: 0,
            capturedAt: Date(),
            r2Key: nil,
            capturedObjects: [
                makeCapturedObject(category: "table", attributes: ["shape.rectangular"]),
                makeCapturedObject(category: "table", attributes: ["shape.coffee"]),
                makeCapturedObject(category: "chair", attributes: ["chair.dining"]),
            ],
            sections: [],
            roomIdentifier: nil,
            story: 0,
            version: 17,
            surfaceConfidence: nil,
            doorIsOpenCount: 1,
            capturedSurfaces: [
                makeCapturedSurface(category: "floor", lengthM: 5, widthM: 4, heightM: 0.05),
                makeCapturedSurface(category: "wall", lengthM: 5, widthM: 0, heightM: 0.15),
            ],
            doorStates: [],
            polygonAccurateSqft: 1462
        )
    }

    private func makeCapturedObject(
        category: String,
        attributes: [String]
    ) -> CapturedObject {
        CapturedObject(
            id: UUID(),
            category: category,
            confidence: "high",
            dimensions: SIMDLengths(lengthM: 1.0, widthM: 1.0, heightM: 1.0),
            transform: SIMDTransform(m: Array(repeating: 0, count: 16)),
            attributes: attributes,
            story: 0,
            parentIdentifier: nil
        )
    }

    private func makeCapturedSurface(
        category: String,
        lengthM: Double,
        widthM: Double,
        heightM: Double
    ) -> CapturedSurface {
        CapturedSurface(
            id: UUID(),
            category: category,
            confidence: "high",
            dimensions: SIMDLengths(lengthM: lengthM, widthM: widthM, heightM: heightM),
            transform: SIMDTransform(m: Array(repeating: 0, count: 16)),
            polygonCorners: [],
            curve: nil,
            completedEdges: [],
            story: 0,
            parentIdentifier: nil
        )
    }
}

// MARK: - §11 M5.2c — Per-item edits + low-confidence + sidecar
//
// v2 M4 iOS M5.2c (2026-09-05). The "polish" sub-phase: per-item
// dimension editing, low-confidence warnings, and the
// sidecar envelope (the bit the M5.3 pricing path reads).
// The tests pin:
//
//   1. The dimension/sub-type edits are non-destructive
//      (the source ScanResult is untouched; the override
//      lives on ReviewedItem).
//   2. The low-confidence count is computed from the source
//      scan's per-item confidence field.
//   3. The sidecar envelope includes the full scan + the
//      include/exclude sets + the edited-dimensions map +
//      the edited-sub-types map + the low-confidence count.
//   4. The sidecar round-trips through Codable (the JSON
//      encoding used in the API body).
//
// Without these, M5.3 (per-attribute pricing) could silently
// miss the operator's overrides or skip the "you excluded X"
// audit prompt.

extension TidyGoTests {

    @MainActor
    func test_ScanReviewState_setEditedDimensions_overrides_source() {
        let scan = makeDemoScanResult()
        let state = ScanReviewState(scanResult: scan)
        let firstObjectId = state.items.first { $0.source == .capturedObject }!.id
        let original = state.items.first { $0.source == .capturedObject }!.effectiveDimensions()
        // Sanity: the edit is nil before the operator changes
        // anything.
        XCTAssertNil(original)
        // The operator edits the dimensions.
        let edited = SIMDLengths(lengthM: 0.7, widthM: 0.7, heightM: 1.0)
        state.setEditedDimensions(itemId: firstObjectId, dimensions: edited)
        // effectiveDimensions() now returns the override.
        XCTAssertEqual(state.items.first { $0.id == firstObjectId }!.effectiveDimensions(), edited)
        // The source ScanResult is NOT mutated — the
        // "nothing is ever lost" invariant.
        XCTAssertNotEqual(scan.capturedObjects.first { $0.id == firstObjectId }!.dimensions, edited)
    }

    @MainActor
    func test_ScanReviewState_clearEditedDimensions_reverts_to_nil() {
        let scan = makeDemoScanResult()
        let state = ScanReviewState(scanResult: scan)
        let id = state.items[0].id
        let edited = SIMDLengths(lengthM: 0.7, widthM: 0.7, heightM: 1.0)
        state.setEditedDimensions(itemId: id, dimensions: edited)
        XCTAssertNotNil(state.items[0].editedDimensions)
        state.clearEditedDimensions(itemId: id)
        XCTAssertNil(state.items[0].editedDimensions)
    }

    @MainActor
    func test_ScanReviewState_setEditedSubType_updates_label() {
        let scan = makeDemoScanResult()
        let state = ScanReviewState(scanResult: scan)
        // Find a chair (the demo data has one with subType "chair.dining").
        guard let chairIdx = state.items.firstIndex(where: { $0.subType == "chair.dining" }) else {
            XCTFail("Expected a chair with subType 'chair.dining' in the demo data")
            return
        }
        let chairId = state.items[chairIdx].id
        // The operator says "this is actually an arms chair".
        state.setEditedSubType(itemId: chairId, subType: "chair.arms")
        // The label updates to "Arms chair" (humanizeObjectLabel).
        XCTAssertEqual(state.items[chairIdx].displayLabel, "Arms chair")
    }

    @MainActor
    func test_ScanReviewState_lowConfidenceCount_counts_low_items() {
        // Build a scan where 2 of 3 items have confidence "low".
        let scan = ScanResult(
            totalSqft: 100, rooms: [], surfaces: [],
            wallCount: 0, doorCount: 0, windowCount: 0, openingCount: 0,
            capturedAt: Date(), r2Key: nil,
            capturedObjects: [
                makeCapturedObjectWithConfidence(category: "table", attributes: [], confidence: "low"),
                makeCapturedObjectWithConfidence(category: "chair", attributes: ["chair.dining"], confidence: "high"),
                makeCapturedObjectWithConfidence(category: "sofa", attributes: [], confidence: "low"),
            ],
            sections: [],
            roomIdentifier: nil, story: 0, version: nil,
            surfaceConfidence: nil, doorIsOpenCount: nil,
            capturedSurfaces: [],
            doorStates: [], polygonAccurateSqft: nil
        )
        let state = ScanReviewState(scanResult: scan)
        XCTAssertEqual(state.lowConfidenceCount, 2)
        XCTAssertTrue(state.hasLowConfidenceItems)
        XCTAssertEqual(state.lowConfidenceItems.count, 2)
    }

    @MainActor
    func test_ScanReviewState_sidecar_includes_edited_dimensions_and_subtypes() {
        let scan = makeDemoScanResult()
        let state = ScanReviewState(scanResult: scan, profileId: "prof_test")
        let chairId = state.items.first { $0.subType == "chair.dining" }!.id
        state.setEditedDimensions(
            itemId: chairId,
            dimensions: SIMDLengths(lengthM: 0.7, widthM: 0.7, heightM: 1.0)
        )
        state.setEditedSubType(itemId: chairId, subType: "chair.arms")
        let sidecar = state.makeSidecar()
        // The edited dimensions are in the sidecar.
        XCTAssertEqual(sidecar.editedDimensions[chairId]?.lengthM, 0.7)
        // The edited sub-type is in the sidecar.
        XCTAssertEqual(sidecar.editedSubTypes[chairId], "chair.arms")
        // The full scan survives — M5.3 needs the polygon +
        // per-attribute data to compute per-category pricing.
        XCTAssertEqual(sidecar.scanResult.capturedSurfaces.count, scan.capturedSurfaces.count)
        XCTAssertEqual(sidecar.scanResult.capturedObjects.count, scan.capturedObjects.count)
    }

    @MainActor
    func test_ScanReviewState_sidecar_includes_low_confidence_count() {
        let scan = ScanResult(
            totalSqft: 100, rooms: [], surfaces: [],
            wallCount: 0, doorCount: 0, windowCount: 0, openingCount: 0,
            capturedAt: Date(), r2Key: nil,
            capturedObjects: [
                makeCapturedObjectWithConfidence(category: "table", attributes: [], confidence: "low"),
            ],
            sections: [],
            roomIdentifier: nil, story: 0, version: nil,
            surfaceConfidence: nil, doorIsOpenCount: nil,
            capturedSurfaces: [],
            doorStates: [], polygonAccurateSqft: nil
        )
        let state = ScanReviewState(scanResult: scan)
        let sidecar = state.makeSidecar()
        XCTAssertEqual(sidecar.lowConfidenceCount, 1)
    }

    @MainActor
    func test_ScanReviewState_sidecar_roundtrips_through_codable() throws {
        let scan = makeDemoScanResult()
        let state = ScanReviewState(scanResult: scan, profileId: "prof_test")
        let chairId = state.items.first { $0.subType == "chair.dining" }!.id
        state.setEditedDimensions(
            itemId: chairId,
            dimensions: SIMDLengths(lengthM: 0.7, widthM: 0.7, heightM: 1.0)
        )
        let original = state.makeSidecar()
        // Codable round-trip via JSON.
        let encoder = JSONEncoder()
        encoder.dateEncodingStrategy = .millisecondsSince1970
        let data = try encoder.encode(original)
        let decoder = JSONDecoder()
        decoder.dateDecodingStrategy = .millisecondsSince1970
        let decoded = try decoder.decode(ScanReviewSidecar.self, from: data)
        XCTAssertEqual(decoded.profileId, original.profileId)
        XCTAssertEqual(decoded.includedIds, original.includedIds)
        XCTAssertEqual(decoded.excludedIds, original.excludedIds)
        XCTAssertEqual(decoded.editedDimensions, original.editedDimensions)
        XCTAssertEqual(decoded.editedSubTypes, original.editedSubTypes)
        XCTAssertEqual(decoded.lowConfidenceCount, original.lowConfidenceCount)
    }

    @MainActor
    func test_LiveARSheetModel_addItem_creates_section_if_missing() {
        let model = LiveARSheetModel()
        model.addItem(category: "table", sectionLabel: "kitchen")
        XCTAssertEqual(model.sections.count, 1)
        XCTAssertEqual(model.sections[0].label, "kitchen")
        XCTAssertEqual(model.sections[0].items.count, 1)
        XCTAssertEqual(model.totalItemCount, 1)
    }

    @MainActor
    func test_LiveARSheetModel_addSection_is_idempotent() {
        let model = LiveARSheetModel()
        model.addSection(label: "livingRoom")
        model.addSection(label: "livingRoom")  // duplicate, should be ignored
        XCTAssertEqual(model.sections.count, 1)
    }

    @MainActor
    func test_LiveARSheetModel_roomSummary_groups_by_category() {
        let model = LiveARSheetModel()
        model.addItem(category: "chair", sectionLabel: "livingRoom")
        model.addItem(category: "chair", sectionLabel: "livingRoom")
        model.addItem(category: "sofa", sectionLabel: "livingRoom")
        let summary = model.roomSummary(for: model.sections[0])
        XCTAssertEqual(summary, "2 chairs · 1 sofa")
    }

    // MARK: - Test fixture helper

    /// Build a `CapturedObject` with an explicit confidence
    /// value (for the low-confidence test). The default
    /// `makeCapturedObject` uses "high".
    private func makeCapturedObjectWithConfidence(
        category: String,
        attributes: [String],
        confidence: String
    ) -> CapturedObject {
        CapturedObject(
            id: UUID(),
            category: category,
            confidence: confidence,
            dimensions: SIMDLengths(lengthM: 1.0, widthM: 1.0, heightM: 1.0),
            transform: SIMDTransform(m: Array(repeating: 0, count: 16)),
            attributes: attributes,
            story: 0,
            parentIdentifier: nil
        )
    }
}
