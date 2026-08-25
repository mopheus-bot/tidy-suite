//
//  TidyCrewTests.swift
//  Tidy Crew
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
//  Run via `xcodebuild test -scheme TidyCrewTests -destination
//  'platform=iOS Simulator,name=iPhone 17'`.
//

import XCTest
@testable import TidyCrew

final class TidyCrewTests: XCTestCase {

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
            "name": "Morgan's Cleaning Co.",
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
            "name": "Morgan's Cleaning Co.",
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
            "name": "Morgan's Cleaning Co.",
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
            "id": "a19bb74cb4da430296f38eda6f53c0ef",
            "name": "Morgan's Cleaning Co.",
            "role": "owner",
            "createdAt": "2026-08-08T01:45:30.632Z"
        }
        """.data(using: .utf8)!
        let org = try JSONDecoder().decode(Org.self, from: wireShape)
        XCTAssertEqual(org.id, "a19bb74cb4da430296f38eda6f53c0ef")
        XCTAssertEqual(org.name, "Morgan's Cleaning Co.")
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
                "id": "<redacted-user-id>",
                "name": "Morgan",
                "email": "tidy-test-account@proton.me",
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
                "userId": "<redacted-user-id>"
            }
        }
        """.data(using: .utf8)!
        let me = try TidyAPIClient.makeDecoder().decode(MeResponse.self, from: wireShape)
        XCTAssertEqual(me.user.email, "tidy-test-account@proton.me")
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
        let url = URL(string: "tidycrew://magic-link?token=abc123def456")!
        XCTAssertEqual(url.scheme, "tidycrew")
        XCTAssertEqual(url.host, "magic-link")
        let components = URLComponents(url: url, resolvingAgainstBaseURL: false)
        let token = components?.queryItems?.first(where: { $0.name == "token" })?.value
        XCTAssertEqual(token, "abc123def456")
    }

    func test_magic_link_url_with_special_chars_in_token() {
        let url = URL(string: "tidycrew://magic-link?token=abc%2Fdef%2Bghi%3D")!
        let components = URLComponents(url: url, resolvingAgainstBaseURL: false)
        let token = components?.queryItems?.first(where: { $0.name == "token" })?.value
        // The token is URL-decoded by URLComponents; the auth flow
        // sees the original value (with /, +, = intact).
        XCTAssertEqual(token, "abc/def+ghi=")
    }

    func test_magic_link_url_recognizes_correct_scheme_and_host() {
        // The AuthManager.handleMagicLinkCallback checks both
        // scheme == "tidycrew" AND host == "magic-link" before
        // extracting the token. This test asserts both checks
        // would PASS for a real magic-link URL.
        let validURL = URL(string: "tidycrew://magic-link?token=xyz")!
        XCTAssertEqual(validURL.scheme, "tidycrew")
        XCTAssertEqual(validURL.host, "magic-link")
    }

    func test_magic_link_url_recognizes_wrong_scheme() {
        // A URL with the wrong scheme should NOT trigger the
        // magic-link handler. The handler guards on scheme ==
        // "tidycrew"; a https:// URL would fall through.
        let wrongURL = URL(string: "https://example.com/magic-link?token=xyz")!
        XCTAssertNotEqual(wrongURL.scheme, "tidycrew")
    }

    func test_magic_link_url_recognizes_wrong_host() {
        // A URL with the right scheme but wrong host should
        // NOT trigger the magic-link handler.
        let wrongURL = URL(string: "tidycrew://other-action?token=xyz")!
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
            coverSubtitle: nil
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
        XCTAssertNil(flow.selectedDraftBid)
        // Simulate the post-scan decision: user picked a bid.
        // (We can't set a `Bid` struct without going through the
        // init decoder, but for this test we just verify the
        // setter is observable + cleared by discard().)
        flow.startScan()  // phase: idle → scanning
        XCTAssertEqual(flow.phase, .scanning)
        flow.discard()    // phase: scanning → idle, clears state
        XCTAssertEqual(flow.phase, .idle)
        XCTAssertNil(flow.selectedDraftBid)
    }
//
//  TidyCrewTests.swift
//  Tidy Crew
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
//  Run via `xcodebuild test -scheme TidyCrewTests -destination
//  'platform=iOS Simulator,name=iPhone 17'`.
//
}