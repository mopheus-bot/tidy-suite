//
//  Models.swift
//  Tidy Crew
//
//  Codable models matching the JSON shapes the Tidy backend returns.
//  Lean field-by-field mirrors of `app/src/db/schema.ts`. Models
//  with the same shape on the backend + iOS (User, Org, Member) get
//  the same name; backend-specific fields are dropped. Backend-
//  only fields like `password_hash` never make it to the iOS
//  client.
//
//  See docs/M4-IOS-AR-MOBILE.md §3 for the role-aware design + the
//  data shapes used by the 4 tabs.
//
//  Per-app-version: 2a (Session 2 of 3 for the M4 iOS Scanner
//  buildout, 2026-08-23). Models added in 2a: User, Org, Member,
//  ScheduleEntry, Building (lite), BuildingMeasurement, ScanPhoto.
//  Models added in 2b: ScanResult (already exists in
//  Modules/Scanner/ScannerModule.swift — left there), ScanPhoto
//  status enum.
//
//  Date strategy: the backend returns unix-ms timestamps (per the
//  repo rule "NO timestamps in DATETIME"). The Codable decoder
//  uses .millisecondsSince1970 so `Date` fields decode correctly.
//

import Foundation

// MARK: - User

/// Mirror of better-auth's user shape. The fields we actually
/// use in the iOS app: id, name, email, image (optional). The
/// better-auth response includes `emailVerified`, `createdAt`,
/// `updatedAt` — those are decoded but not surfaced in 2a (the
/// Profile tab only shows name + email).
struct User: Codable, Equatable, Identifiable {
    let id: String
    let name: String
    let email: String
    let emailVerified: Bool?
    let image: String?
    let createdAt: Date?
    let updatedAt: Date?

    enum CodingKeys: String, CodingKey {
        case id, name, email, image
        case emailVerified = "emailVerified"
        case createdAt, updatedAt
    }
}

// MARK: - Org

/// Mirror of `app/src/db/schema.ts:organizations` (as returned by
/// /api/orgs/active). The iOS app needs id + name + the member's
/// role + a way to derive memberType for the iOSRole enum.
///
/// The backend's /api/orgs/active response shape (per
/// `app/src/routes/orgs.ts:79-115`) is:
///   { id, name, role, createdAt }
/// — it joins members+organizations but does NOT include `tier` or
/// `memberType` (the route is intended for the iOS app's app-shell
/// header which only needs a name + the role to drive tab visibility).
/// We map `role` → `memberRole` via CodingKeys, default `tier` +
/// `memberType` to nil/'office' (the route is office-only; the
/// crew app uses /api/crew/* not /api/orgs/active), and surface
/// the iOSRole derivation in one place.
struct Org: Codable, Equatable, Identifiable {
    let id: String
    let name: String
    let tier: String?  // 'free' | 'solo' | 'pro' | 'business' | 'corporate'
    let memberRole: String  // 'owner' | 'admin' | 'manager' | 'accountant' | 'member' | 'crew' | 'viewer'
    let memberType: String  // 'office' | 'crew'

    /// Custom decoding: the backend's /api/orgs/active sends `role`
    /// (not `memberRole`). Rename via CodingKeys; default the
    /// other missing fields. The legacy `memberRole` key is
    /// accepted too so older /api/orgs/* endpoints (that still
    /// send the full member shape) keep working.
    enum CodingKeys: String, CodingKey {
        case id, name, tier
        case memberRole = "role"
        case memberRoleLegacy = "memberRole"
        case memberType
    }

    /// Explicit memberwise init — Swift does NOT synthesize this
    /// when a custom `init(from:)` is in the struct body, and the
    /// existing tests use it for the iOSRole derivation cases.
    init(id: String, name: String, tier: String?, memberRole: String, memberType: String) {
        self.id = id
        self.name = name
        self.tier = tier
        self.memberRole = memberRole
        self.memberType = memberType
    }

    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        self.id = try c.decode(String.self, forKey: .id)
        self.name = try c.decode(String.self, forKey: .name)
        self.tier = try c.decodeIfPresent(String.self, forKey: .tier)
        // /api/orgs/active returns the member's role under `role`
        // (the route joins members+organizations and aliases m.role
        // as `role` in the wire response). Older endpoints that
        // include the full org payload (e.g. /api/me for the web
        // app) may use `memberRole` directly — accept either.
        self.memberRole = try c.decodeIfPresent(String.self, forKey: .memberRole)
            ?? c.decodeIfPresent(String.self, forKey: .memberRoleLegacy)
            ?? "owner"
        // /api/orgs/active is office-only by design (the crew app
        // uses /api/crew/* for crew-specific surfaces). The DB
        // doesn't return memberType here, so we default to "office"
        // to keep iOSRole working for owners/admins/managers.
        self.memberType = try c.decodeIfPresent(String.self, forKey: .memberType) ?? "office"
    }

    /// Encodes with memberRole as "role" to match the backend's
    /// wire format. Kept in sync with the decoder above.
    func encode(to encoder: Encoder) throws {
        var c = encoder.container(keyedBy: CodingKeys.self)
        try c.encode(id, forKey: .id)
        try c.encode(name, forKey: .name)
        try c.encodeIfPresent(tier, forKey: .tier)
        try c.encode(memberRole, forKey: .memberRole)
        try c.encode(memberType, forKey: .memberType)
    }

    /// The iOS app's Role enum (per M4 spec §3.3):
    ///   - memberType='crew' → .crew (regardless of memberRole)
    ///   - memberType='office' + memberRole='owner' → .owner
    ///   - memberType='office' + any other memberRole → .office
    var iOSRole: Role {
        if memberType == "crew" { return .crew }
        if memberRole == "owner" { return .owner }
        return .office
    }
}

// MARK: - Session

/// The active session. Better-auth returns this as part of /api/me.
/// The iOS app uses the cookie (set automatically by URLSession's
/// HTTPCookieStorage), not this struct directly — but we decode it
/// so we can show "Last active: X" on the Profile tab.
struct Session: Codable, Equatable {
    let userId: String
    let expiresAt: Date?
    let createdAt: Date?
    let token: String?  // the session token (rarely needed on iOS — cookies carry it)
}

// MARK: - API response envelopes

/// /api/me response. The backend returns `{ user, session }` per
/// `app/src/routes/me.ts:70`. The activeOrg is fetched separately
/// via /api/orgs/active.
struct MeResponse: Codable {
    let user: User
    let session: Session
}

/// /api/auth/sign-in/email + /api/auth/sign-up/email response.
/// Better-auth returns `{ redirect, token, url, user }` on success,
/// OR `{ twoFactorRedirect: true, twoFactorMethods: ["totp"] }` when
/// the user has 2FA enabled and the credentials are valid (no
/// session cookie yet — the user has to verify a TOTP code at
/// /app/2fa-challenge before the session is created).
///
/// The 2FA branch was added 2026-08-25 (H1c.hotfix4 follow-on) when
/// we realized the iOS app was missing the 2FA flow entirely —
/// the AuthResponse decoder silently ignored `twoFactorRedirect`
/// and the app would land on /api/me → 401, showing the user
/// "No active session" with no way to recover.
struct AuthResponse: Codable {
    let redirect: Bool?
    let token: String?
    let url: String?
    let user: User?
    // 2FA branch — present when better-auth's twoFactor plugin
    // intercepts the credential sign-in. The cookie
    // `tidy.two_factor` is set in the same response; the
    // /app/2fa-challenge handler reads it + verifies the TOTP.
    let twoFactorRedirect: Bool?
    let twoFactorMethods: [String]?
}

/// /api/orgs/active response.
struct ActiveOrgResponse: Codable {
    let org: Org
}

/// /api/crew/magic-link/request response. The backend returns
/// `{ ok, sentTo, ... }` after rate-limiting. We only care about
/// ok + a possible error.
struct MagicLinkRequestResponse: Codable {
    let ok: Bool?
    let sentTo: String?
}

/// Error response shape (matches the backend's error envelope used
/// across all routes).
struct APIError: Codable, Error {
    let error: String
    let message: String?
    let status: Int?

    var localizedDescription: String {
        message ?? error
    }
}

// MARK: - Schedule (used by TodayView + ScheduleView)

/// Lite mirror of `app/src/db/schema.ts:scheduleEntries`. Only the
/// fields the iOS app displays on the Today + Schedule tabs. The
/// full row has 30+ fields; we cherry-pick the ones that matter
/// for the crew view of the day.
struct ScheduleEntry: Codable, Equatable, Identifiable {
    let id: String
    let orgId: String
    let crewUserId: String?
    let buildingId: String?
    let startAt: Date
    let endAt: Date
    let status: String?  // 'scheduled' | 'in_progress' | 'completed' | 'cancelled'
    let notes: String?

    /// Joined fields from the buildings table (the route includes
    /// these on the Today tab response).
    let buildingName: String?
    let buildingAddress: String?

    /// Joined fields from the customers table (optional).
    let customerName: String?
}

/// /api/schedule/entries response.
struct ScheduleEntriesResponse: Codable {
    let entries: [ScheduleEntry]
}

// MARK: - Building (lite)

/// Minimal building shape used by the building picker (Session 2b)
/// and by the Scanner tab's "what building am I scanning?" context.
/// The full buildings table has 20+ fields; we just need id +
/// name + address + the customer/prospect name for display.
struct Building: Codable, Equatable, Identifiable {
    let id: String
    let orgId: String?
    let name: String
    let address: String?
    let customerName: String?
    let prospectName: String?
}

/// /api/buildings response (the route supports ?customerId,
/// ?prospectId filters — Session 2b uses these).
struct BuildingsResponse: Codable {
    let buildings: [Building]
}

/// POST /api/buildings response — wraps the single created
/// building (the route returns `{ building: {...} }`).
struct BuildingResponse: Codable {
    let building: Building
}

/// Alias used by the Scanner flow's auto-create path (the new
/// scan-first flow creates a building as part of "Create new bid
/// from scan"). Same wire shape as `BuildingResponse`; the alias
/// is named for clarity at the call site.
typealias CreateBuildingResponse = BuildingResponse

// MARK: - BuildingMeasurement (Session 1 backend)

/// Mirror of `app/src/db/schema.ts:buildingMeasurements`. Used by
/// the Scanner tab in Session 2b (the "recent scans" list) +
/// potentially the building detail page (future). The iOS app
/// reads them but never writes them (the Scanner writes them
/// during the save flow).
struct BuildingMeasurement: Codable, Equatable, Identifiable {
    let id: String
    let orgId: String
    let buildingId: String
    let totalSqft: Double
    /// Surface breakdown from a scan. Category is one of
    /// 'carpet' | 'hardwood' | 'tile' | 'floor' | 'other'.
    /// Uses the canonical `Surface` type from
    /// `Modules/Scanner/ScannerModule.swift` (consolidated in
    /// Session 2b — was `MeasurementSurface` in Session 2a to avoid
    /// a duplicate-definition error with the W4 spike's
    /// `ScannedSurface`; the canonical name is now `Surface`).
    let surfaces: [Surface]
    /// Per-room breakdown. Empty in v1 of the iOS app (per
    /// M4 spec — per-room detection ships in v1.1).
    /// Uses the canonical `Room` type from
    /// `Modules/Scanner/ScannerModule.swift` (consolidated in
    /// Session 2b — was `MeasurementRoom` in Session 2a).
    let rooms: [Room]
    let capturedAt: Date
    let capturedByUserId: String
    let source: String  // 'mobile_scanner' | 'office_scanner' | 'manual'
    let r2UsdzKey: String?
    let notes: String?
    let createdAt: Date
}

// NOTE: Surface + Room are defined in Modules/Scanner/ScannerModule.swift
// (the canonical location since Session 2b consolidation). They're
// re-exported here via the import when Models.swift is used alongside
// the Scanner module — the struct shape is identical.

/// /api/buildings/:id/measurements response.
struct MeasurementsResponse: Codable {
    let measurements: [BuildingMeasurement]
}

// MARK: - Bid (Session 3 office-scanner flow)

/// The iOS app's representation of a bid. Mirrors the backend's
/// `serializeBidSummary` shape (the summary serializer in
/// app/src/routes/bids.ts:351). Only the fields the iOS app uses
/// are surfaced; the full bid shape (with line items, status
/// transitions, etc.) lives in the web app.
struct Bid: Codable, Equatable, Identifiable {
    let id: String
    let orgId: String
    let customerId: String?
    let prospectId: String?
    let buildingId: String?
    let title: String
    let status: String  // 'draft' | 'sent' | 'viewed' | 'won' | 'lost'
    let totalCents: Int
    let createdAt: Date
    let updatedAt: Date
}

/// /api/bids?status=draft response — used by the Session 3
/// office-scanner flow to list the office's pending bid drafts
/// (the user picks one before scanning).
struct OfficeDraftBidsResponse: Codable {
    let bids: [Bid]
}

// MARK: - Price profiles (Session 4)

/// A price profile — the org's tuned calculator (wages, overhead,
/// profit, productivity rates). The web app creates these in
/// Settings; the iOS app reads them to populate the "Create new bid"
/// form's profile picker.
///
/// The wire shape (per /api/profiles — see app/src/routes/profiles.ts:194):
///   { id, name, isDefault, wagePerHourCents, overheadPct, profitPct,
///     productivity: {office, restroom, general}, consumablesPerSqftCents,
///     region?, createdAt, updatedAt }
struct PriceProfile: Codable, Equatable, Identifiable {
    let id: String
    let name: String
    let isDefault: Bool
    let wagePerHourCents: Int
    let overheadPct: Int
    let profitPct: Int
    let consumablesPerSqftCents: Int
    let region: String?
}

/// /api/profiles response — the org's price profile list.
struct ProfilesResponse: Codable {
    let profiles: [PriceProfile]
}

// MARK: - Create bid (Session 4)

/// POST /api/bids response — the created bid. The server returns
/// the full bid (same shape as `Bid`) so the iOS app can navigate
/// to it or refresh its draft list.
struct CreateBidResponse: Codable {
    let bid: Bid
}

// MARK: - ScanPhoto (Session 1 backend)

/// Mirror of `app/src/db/schema.ts:scanPhotos`. Kind is one of
/// 'before_scan' | 'during_scan' | 'after_scan' | 'detail'.
/// Status is 'pending' | 'uploaded' | 'failed'.
struct ScanPhoto: Codable, Equatable, Identifiable {
    let id: String
    let orgId: String
    let measurementId: String
    let kind: String
    let r2Key: String
    let lat: Double?
    let lng: Double?
    let capturedAt: Date
    let capturedByUserId: String?
    let status: String
    let signedUrl: String?
    let expiresAt: Date?
    let createdAt: Date
}

/// /api/scans/:id/photos response (the list endpoint).
struct ScanPhotosResponse: Codable {
    let ok: Bool?
    let photos: [ScanPhoto]
    let counts: ScanPhotoCounts?
}

/// Per-kind counts for the photo list (useful for badges).
struct ScanPhotoCounts: Codable, Equatable {
    let before_scan: Int
    let during_scan: Int
    let after_scan: Int
    let detail: Int
    let totalUploaded: Int
}

// MARK: - Clock-in (Session 2c — M3.5 §1.5)

/// The iOS app's representation of a GPS location. Mirrors
/// `Location` from `Modules/Scanner/ScannerModule.swift` (the
/// W4 spike) but with the additional fields the iOS app cares
/// about (accuracyM + capturedAt as a unix-ms Date).
struct Location: Codable, Equatable {
    let lat: Double
    let lng: Double
    /// The reported horizontal accuracy in meters. CLLocation's
    /// `horizontalAccuracy` value — lower is better. Values < 0
    /// are "invalid" per Apple's docs (the user denied GPS or
    /// the location is unknown).
    let accuracyM: Double
    let capturedAt: Date
}

/// POST /api/crew/clock-in 201 success response. The backend
/// returns the time entry directly (per
/// `app/src/routes/crew.ts:560`).
struct ClockInResponse: Codable {
    let timeEntryId: String
    let userId: String
    let buildingId: String?
    let scheduleEntryId: String?
    let clockInAt: Date
    let geofencePass: Int?  // 1=pass, 0=soft-fail (override), null=not configured
}

/// POST /api/crew/clock-in 422 response shape. Two flavors:
///   - `gps_required=false`: error='geofence_soft_warning' with
///     `softOverrideToken` (the crew can tap "Clock in anyway")
///   - `gps_required=true`: error='outside_geofence' with NO
///     token (the spec's hard block — the crew has to move closer)
struct ClockInSoftWarning: Codable, Error {
    let error: String
    /// Backend returns the user-facing message; may be missing in
    /// edge cases so we treat it as optional.
    let message: String?
    let distanceM: Double?
    let radiusM: Double?
    let buildingName: String?
    let gpsRequired: Bool?
    /// Only present when gpsRequired=false (the override path).
    /// The client retries POST /api/crew/clock-in/override with
    /// this token + the same lat/lng/buildingId to commit the
    /// override.
    let softOverrideToken: String?

    var localizedDescription: String {
        message ?? error
    }
}
