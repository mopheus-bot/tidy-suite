//
//  AuthManager.swift
//  Tidy Crew
//
//  The single source of truth for "who is signed in." Lives at the
//  app root (injected via @StateObject in TidyCrewApp) + read via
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

    // MARK: - Init

    init() {
        // Trigger the initial session load on app launch.
        Task {
            await self.loadSession()
        }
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
    func signIn(email: String, password: String) async throws {
        isLoading = true
        defer { isLoading = false }
        lastError = nil
        do {
            // The sign-in endpoint returns an AuthResponse shape
            // but the actual user/org are loaded separately.
            _ = try await TidyAPIClient.shared.send(.signInEmail(email: email, password: password), as: AuthResponse.self)
            // Now load the session.
            try await loadSessionAfterAuth()
        } catch let error as APIError {
            lastError = error.message ?? error.error
            throw error
        }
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
    /// contains a `tidycrew://magic-link?token=...` URL. When the
    /// user taps the link, iOS opens the Tidy Crew app + the
    /// deep-link handler in TidyCrewApp calls handleMagicLinkCallback.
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
    /// TidyCrewApp's onOpenURL handler when the OS opens
    /// `tidycrew://magic-link?token=...`.
    ///
    /// - Parameter url: the full deep-link URL
    /// - Returns: true if the URL was a magic-link callback +
    ///   sign-in succeeded. false otherwise.
    @discardableResult
    func handleMagicLinkCallback(url: URL) async -> Bool {
        guard url.scheme == "tidycrew",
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
