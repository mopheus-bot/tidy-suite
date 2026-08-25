//
//  TidyCrewApp.swift
//  Tidy Crew
//
//  @main entry point. Creates the AuthManager + injects it as an
//  @StateObject (the source of truth for the signed-in user).
//  All child views read it via @EnvironmentObject.
//
//  Also handles the magic-link deep-link callback: when the OS
//  opens `tidycrew://magic-link?token=...` (from the user's email
//  tap), the URL is forwarded to AuthManager.handleMagicLinkCallback
//  which calls /api/crew/magic-link/verify + signs the user in.
//
//  Per-app-version: 2d.
//

import SwiftUI

@main
struct TidyCrewApp: App {
    /// Single instance per app launch. Created here so the
    /// environment injection is consistent across all views.
    /// AuthManager's init() kicks off the initial /api/me call
    /// (via Task { await self.loadSession() }) so the splash
    /// spinner is shown until we know whether the user is signed
    /// in.
    @StateObject private var auth = AuthManager()

    /// Single instance per app launch. The Session 2d OfflineCache
    /// integration singleton. Injected as an @EnvironmentObject
    /// so views that need it (TodayView + ScannerTabView +
    /// ClockInFlowView + RecentScansList + SaveScanSheet) can
    /// observe `pendingCount` + `isOnlineState` + enqueue writes.
    ///
    /// The integration's `start()` method kicks off the network
    /// monitor + the initial queue drain (called from `.task` below
    /// so it runs once when the SwiftUI scene is created).
    @StateObject private var offlineCache = OfflineCacheIntegration.shared

    var body: some Scene {
        WindowGroup {
            ContentView()
                .environmentObject(auth)
                .environmentObject(offlineCache)
                // Magic-link deep-link handler. When the user taps
                // the link in their email, the OS opens the app
                // via the URL scheme registered in project.yml +
                // forwards the URL here.
                .onOpenURL { url in
                    Task {
                        await auth.handleMagicLinkCallback(url: url)
                    }
                }
                // Session 2d: kick off the offline-cache integration
                // (network monitor + initial queue drain). Runs once
                // per scene creation. The `.task` modifier guarantees
                // it runs after the view appears, which is what we
                // want (the network monitor + queue drain should
                // NOT block the splash spinner).
                .task {
                    offlineCache.start()
                }
                // Session 2d: sign-out cleanup. When the user signs
                // out (via the Profile tab), the AuthManager flips
                // `isSignedIn` to false. We listen for the transition
                // + clear the offline cache + queue so the next user
                // starts fresh. Uses Combine's `onChange` because
                // `.onChange(of:)` modifier is what SwiftUI provides.
                .onChange(of: auth.isSignedIn) { _, isSignedIn in
                    if !isSignedIn {
                        Task {
                            await offlineCache.clearAll()
                        }
                    }
                }
        }
    }
}
