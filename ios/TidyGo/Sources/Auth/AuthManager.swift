//
//  AuthManager.swift
//  Tidy Go
//
//  The single source of truth for "who is signed in." Lives at the
//  app root (injected via @StateObject in TidyGoApp) + read via
//  @EnvironmentObject in the views.
//
//  The flow:
//   1. **App launch** — call /api/me. If 200, populate user/org/role
//      + set isSignedIn = true. If 401, leave everything nil +
//      isSignedIn = false (the SignInView shows up).
//   2. **Sign-in** — call the appropriate endpoint (/api/auth/
//      sign-in/email OR /api/crew/magic-link/verify), then /api/me
//      to fetch the user/org/role. Set isSignedIn = true.
//   3. **Sign-out** — call /api/auth/sign-out, clear all
//      @Published state, set isSignedIn = false. URLSession's
//      HTTPCookieStorage.shared is cleared by the better-auth
//      sign-out response (it sets the cookie with Max-Age=0).
//
//  Session persistence: the session cookie lives in URLSession's
//  shared HTTPCookieStorage. The iOS app does NOT persist anything
//  locally — the cookie IS the persistence (HttpOnly + 30-day
//  Max-Age). This matches the web app's behavior (the browser's
//  cookie storage is the persistence layer there too).
//
//  See docs/M4-IOS-AR-MOBILE.md §3.3 for the role-aware design.
//
//  Per-app-version: 2a (Session 2 of 3 for the M4 iOS Scanner
//  buildout, 2026-08-23).
//

import Foundation
import SwiftUI

// MARK: - PendingTwoFactorState

/// The 2FA challenge pending state. Set by `signIn` when better-auth
/// returns `twoFactorRedirect: true`. Cleared by `verifyTwoFactor` on
/// success, by `cancelTwoFactor` on cancel, and by `signOut`.
///
/// 2026-08-25: added so the iOS app can handle corporate-tier users
/// (which require 2FA on every sign-in). The SignInView reads this
/// + shows the challenge form when it's non-nil.
struct PendingTwoFactorState: Equatable {
    /// The email the user is signing in as. Display-only — the
    /// challenge form's API call doesn't need it (better-auth reads
    /// the `tidy.two_factor` cookie to identify the user).
    let email: String

    /// The 2FA methods the user has enrolled. For v1, only "totp"
    /// is supported (per DB-HARDEN.md §1.12). Other methods (e.g.
    /// "backup-codes") are listed for future expansion.
    let availableMethods: [String]
}

@MainActor
final class AuthManager: ObservableObject {
    // MARK: - Published state

    /// The signed-in user. Nil when not signed in.
    @Published private(set) var user: User?

    /// The active org. Nil when not signed in.
    @Published private(set) var org: Org?

    /// The derived iOS Role enum (per M4 spec §3.3).
    /// Derived from `org.memberType` + `org.memberRole`.
    /// Nil when not signed in.
    @Published private(set) var role: Role?

    /// True after loadSession() finds a valid session cookie.
    /// False otherwise. Drives the ContentView auth gate.
    @Published private(set) var isSignedIn: Bool = false

    /// True while loadSession() / sign-in is in flight.
    /// Drives the loading spinner in the SignInView + the splash
    /// screen on app launch.
    @Published private(set) var isLoading: Bool = false

    /// Last error from a sign-in attempt (cleared on next attempt).
    /// Used to surface user-facing messages on the SignInView.
    @Published var lastError: String?

    /// 2FA pending state. Set when signIn returns
    /// `{ twoFactorRedirect: true, ... }` — the user has to enter
    /// a 6-digit TOTP code at /app/2fa-challenge before the session
    /// is created. Nil when the flow is complete (signed in OR
    /// signed out OR 2FA cancelled).
    ///
    /// Added 2026-08-25 (H1c.hotfix4 follow-on) — the iOS app had
    /// no 2FA flow at all before this, so corporate-tier users
    /// couldn't sign in. AuthManager.signIn now sets this instead
    /// of throwing when it sees twoFactorRedirect. SignInView
    /// reads it to swap to the challenge screen. ContentView
    /// doesn't gate on it (isSignedIn stays false until the
    /// TOTP is verified).
    @Published var pendingTwoFactor: PendingTwoFactorState?

    // MARK: - Init

    init() {
        // AI-agent / manual testing affordance: if the
        // `TIDY_SESSION_TOKEN` env-var is set, inject it as the
        // `tidy.session_token` cookie before we call /api/me.
        // The value should be the URL-decoded cookie value (e.g.
        // "DdpD2zqPqjkJs5H0tAiTyKveOxMNrfvI....="); URLSession
        // handles re-encoding when sending. Pair this with the
        // backend sign-in:
        //
        //   $ TOKEN=$(curl -s -i -X POST $AUTH_URL/api/auth/sign-in/email \
        //       -H 'Content-Type: application/json' \
        //       -H 'Origin: https://tidyhq.app' \
        //       -d "{\"email\":\"$UN\",\"password\":\"$PW\"}" \
        //     | grep -i '^set-cookie: tidy.session_token=' \
        //     | sed 's/.*tidy.session_token=//; s/;.*//' \
        //     | python3 -c 'import sys, urllib.parse; print(urllib.parse.unquote(sys.stdin.read()))')
        //   $ SIMCTL_CHILD_TIDY_SESSION_TOKEN="$TOKEN" \
        //     SIMCTL_CHILD_TIDY_MOCK_AR=1 \
        //     xcrun simctl launch <udid> com.tidyhq.go
        //
        // This is the deterministic-sign-in affordance for AI-agent
        // and CI testing. Production users always sign in via the UI.
        if let raw = ProcessInfo.processInfo.environment["TIDY_SESSION_TOKEN"],
           !raw.isEmpty,
           let cookie = AuthManager.makeSessionCookie(raw) {
            HTTPCookieStorage.shared.setCookie(cookie)
            print("🔐 Injected tidy.session_token from TIDY_SESSION_TOKEN (length: \(raw.count))")
        }
        // Trigger the initial session load on app launch.
        Task {
            await self.loadSession()
        }
    }

    /// Build an HTTPCookie for `tidy.session_token` from a raw value.
    /// The value is whatever the server's Set-Cookie header sent
    /// (URL-encoded); HTTPCookie handles the round-trip correctly.
    private static func makeSessionCookie(_ value: String) -> HTTPCookie? {
        // 30-day expiry matches better-auth's default session length.
        // The actual Max-Age from the server response wins on
        // re-fetch, so this is just a sane default for the agent
        // path.
        HTTPCookie(properties: [
            .domain: "tidyhq.app",
            .path: "/",
            .name: "tidy.session_token",
            .value: value,
            .secure: "TRUE",
            .sameSitePolicy: "Lax",
            .expires: Date(timeIntervalSinceNow: 30 * 24 * 3600)
        ])
    }

    // MARK: - Session lifecycle

    /// Check for an existing session cookie by calling /api/me.
    /// On 200, populates user/org/role + sets isSignedIn = true.
    /// On 401 (or any error), leaves the @Published state nil +
    /// sets isSignedIn = false.
    func loadSession() async {
        isLoading = true
        defer { isLoading = false }
        do {
            let me = try await TidyAPIClient.shared.send(.me, as: MeResponse.self)
            self.user = me.user
            // The /api/me endpoint returns user + session but NOT
            // the active org. Fetch /api/orgs/active separately to
            // get the memberRole + memberType.
            do {
                let orgResp = try await TidyAPIClient.shared.send(.activeOrg, as: ActiveOrgResponse.self)
                self.org = orgResp.org
                self.role = orgResp.org.iOSRole
            } catch {
                // No active org (the user has no membership). Sign
                // out — they need to be invited first.
                self.user = nil
                self.org = nil
                self.role = nil
                self.isSignedIn = false
                return
            }
            self.isSignedIn = true
        } catch {
            // 401 = no active session. Any other error = log + treat
            // as not signed in (the user can retry sign-in).
            self.user = nil
            self.org = nil
            self.role = nil
            self.isSignedIn = false
        }
    }

    /// Sign in with email + password (the office/owner flow).
    /// On success, calls /api/me + /api/orgs/active to populate
    /// user/org/role. Throws on failure (caller surfaces in the UI).
    ///
    /// 2FA branch (2026-08-25): when the user has 2FA enabled,
    /// better-auth returns 200 + `{ twoFactorRedirect: true,
    /// twoFactorMethods: ["totp"] }` + sets the `tidy.two_factor`
    /// cookie (no session cookie yet). The iOS app then needs to
    /// POST the 6-digit TOTP code to /app/2fa-challenge/verify
    /// (the wrapper that forwards Origin for non-browser clients
    /// like iOS URLSession) to complete the sign-in. The app sets
    /// `pendingTwoFactor` instead of `isSignedIn = true`, and the
    /// `SignInView` swaps to the challenge form.
    func signIn(email: String, password: String) async throws {
        isLoading = true
        defer { isLoading = false }
        lastError = nil
        pendingTwoFactor = nil
        do {
            let response = try await TidyAPIClient.shared.send(
                .signInEmail(email: email, password: password),
                as: AuthResponse.self
            )
            if response.twoFactorRedirect == true {
                // 2FA required — set the pending state, DON'T call
                // loadSessionAfterAuth (no session cookie yet).
                // The SignInView reads pendingTwoFactor to swap to
                // the challenge form.
                let methods = response.twoFactorMethods ?? ["totp"]
                pendingTwoFactor = PendingTwoFactorState(
                    email: email,
                    availableMethods: methods
                )
                return
            }
            // Normal sign-in — load the session.
            try await loadSessionAfterAuth()
        } catch let error as APIError {
            lastError = error.message ?? error.error
            throw error
        } catch {
            // 2026-08-25 — H1c.hotfix4 follow-on. The loadSession
            // step decodes /api/me + /api/orgs/active; a model
            // mismatch (e.g. Org struct missing a wire field) throws
            // a DecodingError that the APIError catch above doesn't
            // handle. Without this, the user lands back on the
            // sign-in form with no visible error and no log. Surface
            // it so the failure mode is observable.
            lastError = "Sign-in succeeded but loading your account failed: \(error.localizedDescription)"
            throw error
        }
    }

    /// Verify the 6-digit TOTP code entered by the user. Called
    /// from the challenge view's submit handler. On success, the
    /// wrapper sets the session cookie + returns 200; the
    /// iOS app then calls loadSessionAfterAuth like a normal
    /// sign-in to populate user/org/role.
    ///
    /// 2026-08-25: posted to /app/2fa-challenge/verify (the new
    /// wrapper that forwards Origin), NOT the better-auth direct
    /// endpoint. iOS URLSession doesn't send Origin by default;
    /// the direct endpoint returns 403 MISSING_OR_NULL_ORIGIN.
    func verifyTwoFactor(code: String) async throws {
        isLoading = true
        defer { isLoading = false }
        lastError = nil
        do {
            _ = try await TidyAPIClient.shared.send(
                .verifyTwoFactor(code: code),
                as: AuthResponse.self
            )
            // Code verified. Drop the pending state + load the
            // session.
            pendingTwoFactor = nil
            try await loadSessionAfterAuth()
        } catch let error as APIError {
            lastError = error.message ?? error.error
            throw error
        }
    }

    /// Cancel the 2FA flow (user clicks "Use a different account"
    /// or "Cancel" on the challenge view). Clears the pending
    /// state so SignInView swaps back to the password form.
    func cancelTwoFactor() {
        pendingTwoFactor = nil
        lastError = nil
    }

    /// Create an account with email + password + name (the
    /// orphan-account flow — see Session 2a §10 question 3 for the
    /// user-facing warning we should surface).
    func signUp(email: String, password: String, name: String) async throws {
        isLoading = true
        defer { isLoading = false }
        lastError = nil
        do {
            _ = try await TidyAPIClient.shared.send(.signUpEmail(email: email, password: password, name: name), as: AuthResponse.self)
            try await loadSessionAfterAuth()
        } catch let error as APIError {
            lastError = error.message ?? error.error
            throw error
        }
    }

    /// Request a magic-link email (the crew flow). The email
    /// contains a `tidygo://magic-link?token=...` URL. When the
    /// user taps the link, iOS opens the Tidy Go app + the
    /// deep-link handler in TidyGoApp calls handleMagicLinkCallback.
    func requestMagicLink(email: String) async throws {
        isLoading = true
        defer { isLoading = false }
        lastError = nil
        do {
            _ = try await TidyAPIClient.shared.send(.requestCrewMagicLink(email: email), as: MagicLinkRequestResponse.self)
        } catch let error as APIError {
            lastError = error.message ?? error.error
            throw error
        }
    }

    /// Handle the magic-link deep-link callback. Called from
    /// TidyGoApp's onOpenURL handler when the OS opens
    /// `tidygo://magic-link?token=...`.
    ///
    /// - Parameter url: the full deep-link URL
    /// - Returns: true if the URL was a magic-link callback +
    ///   sign-in succeeded. false otherwise.
    @discardableResult
    func handleMagicLinkCallback(url: URL) async -> Bool {
        guard url.scheme == "tidygo",
              url.host == "magic-link",
              let components = URLComponents(url: url, resolvingAgainstBaseURL: false),
              let token = components.queryItems?.first(where: { $0.name == "token" })?.value
        else {
            return false
        }
        do {
            isLoading = true
            defer { isLoading = false }
            _ = try await TidyAPIClient.shared.send(.verifyCrewMagicLink(token: token), as: AuthResponse.self)
            try await loadSessionAfterAuth()
            return true
        } catch {
            lastError = (error as? APIError)?.message ?? "Magic-link sign-in failed."
            return false
        }
    }

    /// Sign out. Calls /api/auth/sign-out (which clears the cookie)
    /// + clears the local @Published state.
    func signOut() async {
        do {
            _ = try await TidyAPIClient.shared.send(.signOut, as: AuthResponse.self)
        } catch {
            // Even if the sign-out endpoint fails, clear the local
            // state — the user is leaving this device either way.
        }
        // Clear the cookie storage explicitly. better-auth sets
        // the cookie with Max-Age=0 on sign-out, but we clear the
        // entire storage to be safe.
        if let cookies = HTTPCookieStorage.shared.cookies {
            for cookie in cookies {
                HTTPCookieStorage.shared.deleteCookie(cookie)
            }
        }
        self.user = nil
        self.org = nil
        self.role = nil
        self.isSignedIn = false
        // Also clear the 2FA pending state — if the user was
        // mid-2FA when they sign out (rare, but possible).
        self.pendingTwoFactor = nil
    }

    // MARK: - Private helpers

    /// Common post-sign-in flow: load /api/me + /api/orgs/active.
    /// Throws if either call fails (which would indicate the
    /// backend's auth state is in a weird state).
    private func loadSessionAfterAuth() async throws {
        let me = try await TidyAPIClient.shared.send(.me, as: MeResponse.self)
        self.user = me.user
        let orgResp = try await TidyAPIClient.shared.send(.activeOrg, as: ActiveOrgResponse.self)
        self.org = orgResp.org
        self.role = orgResp.org.iOSRole
        self.isSignedIn = true
    }
}
