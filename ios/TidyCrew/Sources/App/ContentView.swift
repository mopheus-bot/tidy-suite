//
//  ContentView.swift
//  Tidy Crew
//
//  The 4-tab SwiftUI app shell. Bottom-nav only, no top tab bar,
//  no hamburger. See docs/M4-IOS-AR-MOBILE.md §3 for the
//  canonical tab structure.
//
//  Session 2a rewrite:
//   - Reads AuthManager from the environment (the @StateObject
//     is created in TidyCrewApp + injected here).
//   - Gates the TabView on AuthManager.isSignedIn:
//     - false → SignInView (the pre-auth landing surface).
//     - true → the 4-tab TabView with role-aware content.
//   - During the initial session check (isLoading=true), shows a
//     splash spinner so the app doesn't flash the sign-in screen
//     on launch when the cookie is still valid.
//   - The Scanner tab still uses the W4 spike (ScannerTabView).
//     Session 2b rewire is deferred per the locked 2a-iota scope.
//
//  Per-app-version: 2a.
//

import SwiftUI

struct ContentView: View {
    @EnvironmentObject var auth: AuthManager

    var body: some View {
        Group {
            if auth.isLoading {
                // Splash screen — shown for the brief moment
                // between app launch + the /api/me response. Once
                // isLoading flips to false, we either show the
                // sign-in screen or the TabView.
                splashView
            } else if !auth.isSignedIn {
                SignInView()
            } else {
                mainTabs
            }
        }
    }

    private var splashView: some View {
        ZStack {
            Color(red: 0.40, green: 0.20, blue: 0.60)
                .ignoresSafeArea()
            VStack(spacing: 16) {
                Image(systemName: "sparkles")
                    .font(.system(size: 48, weight: .semibold))
                    .foregroundStyle(.white)
                ProgressView()
                    .tint(.white)
            }
        }
    }

    private var mainTabs: some View {
        TabView {
            TodayView(role: auth.role ?? .office)
                .tabItem {
                    Label("Today", systemImage: "sun.max")
                }

            ScheduleView(role: auth.role ?? .office)
                .tabItem {
                    Label("Schedule", systemImage: "calendar")
                }

            ScannerTabView(role: auth.role ?? .office)
                .tabItem {
                    Label("Scanner", systemImage: "viewfinder")
                }

            ProfileView(role: auth.role ?? .office)
                .tabItem {
                    Label("Profile", systemImage: "person.crop.circle")
                }
        }
        // Tidy primary purple — matches the web app's accent color
        // per the design system (DESIGN.md). Exact hex #663399.
        .tint(Color(red: 0.40, green: 0.20, blue: 0.60))
    }
}

#Preview {
    ContentView()
        .environmentObject(AuthManager())
}
