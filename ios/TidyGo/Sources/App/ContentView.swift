//
//  ContentView.swift
//  Tidy Go
//
//  The role-aware SwiftUI app shell. Bottom-nav only, no top tab bar,
//  no hamburger.
//
//  Two views in the iOS app (2026-08-27):
//
//    Leads View:  Pipeline / Bid Generator / Communications / Profile
//    Crew View:   Today / Schedule / Scanner / Profile
//
//  **Naming** — "Leads View" is the branded name (the user picked
//  this over "Operator View" 2026-08-27 because "we're going for a
//  branded voice here"; the action — lead-gen — is the brand, not
//  the role). "Office View" was the v8 term but it was misleading
//  (the operator isn't necessarily office staff, they're the
//  operator of the business).
//
//  **Role-based default:**
//    - .crew role   → Crew View
//    - .office role → Leads View
//    - .owner role  → Leads View (but the .owner can swap to Crew
//      View via the Profile tab picker — a "see what the crew sees"
//      QA / empathy feature; see `AppViewMode.swift`)
//
//  **v8.2 (2026-08-27):** added the view-mode swap. The .owner role
//  can flip a per-device toggle in the Profile tab to render the
//  Crew View. The toggle is stored in UserDefaults; it doesn't
//  sync to the server. The role-based default still applies for
//  non-owner roles (they never see the picker).
//
//  Per-app-version: 8.2 (Tidy Go Leads View rename + view-mode
//  swap, 2026-08-27).
//

import SwiftUI

struct ContentView: View {
    @EnvironmentObject var auth: AuthManager
    /// Per-device view-mode toggle. See `AppViewMode.swift`. Only
    /// the .owner role can change this (Profile tab picker). For
    /// other roles, the role's default wins regardless of this
    /// value.
    @State private var viewMode: AppViewMode = AppViewModeStore.load()

    /// The effective view to render, resolved from `auth.role` and
    /// the .owner-only `viewMode` toggle.
    ///
    /// - .crew role   → always Crew View
    /// - .office role → always Leads View (toggle ignored)
    /// - .owner role  → toggle wins (default: Leads View)
    /// - nil role     → Leads View (loading state fallback)
    private var showsCrewView: Bool {
        switch auth.role {
        case .owner: return viewMode == .crew
        case .office: return false
        case .crew: return true
        case nil: return false
        }
    }

    var body: some View {
        Group {
            if auth.isLoading {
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
            if showsCrewView {
                crewTabs
            } else {
                leadsTabs
            }
        }
        .tint(Color(red: 0.40, green: 0.20, blue: 0.60))
    }

    /// The **Leads View** (branded). Default for .office + .owner
    /// roles. 4 tabs (Tidy Go v8 + v8.2, 2026-08-27):
    ///
    /// 1. **Pipeline** — prospect/customer pipeline (the wedge
    ///    surface; cold-call leads + converted accounts). Shows a
    ///    5-bid-status funnel at the top (Drafts / Sent / Viewed /
    ///    Won / Lost — matches the web's `/app/prospects` funnel
    ///    and `/app/bids/pipeline` kanban). The segmented control
    ///    inside the tab toggles between Prospects and Customers.
    /// 2. **Bid Generator** — the bid-creation tool. Includes the
    ///    AR scanner as a step in the new-bid flow. The Scanner
    ///    is NO LONGER a top-level tab.
    /// 3. **Communications** — the bid tracking surface. List of
    ///    all bids with status (Ready to send / Sent / Accepted /
    ///    Lost). Eventually: actual email/SMS communications.
    /// 4. **Profile** — user info + org + sign out. The .owner
    ///    role sees a "View" section here with a Leads / Crew
    ///    picker (the view-mode swap).
    private var leadsTabs: some View {
        Group {
            PipelineTabView()
                .tabItem {
                    Label("Pipeline", systemImage: "person.2.fill")
                }

            BidGeneratorTabView()
                .tabItem {
                    Label("Bid Generator", systemImage: "doc.text.fill")
                }

            CommunicationsTabView()
                .tabItem {
                    Label("Communications", systemImage: "paperplane")
                }

            // The Profile view reads the viewMode toggle directly
            // (it owns the picker) — pass the binding so changes
            // from the picker re-render the tab set above.
            ProfileView(
                role: auth.role ?? .office,
                viewMode: $viewMode,
                canSwapView: auth.role == .owner
            )
                .tabItem {
                    Label("Profile", systemImage: "person.crop.circle")
                }
        }
    }

    /// The **Crew View** (the field workers). Default for .crew
    /// role. 4 tabs (legacy, kept for the .crew role):
    /// Today / Schedule / Scanner / Profile.
    @ViewBuilder
    private var crewTabs: some View {
        TodayView(role: .crew)
            .tabItem {
                Label("Today", systemImage: "sun.max")
            }

        ScheduleView(role: .crew)
            .tabItem {
                Label("Schedule", systemImage: "calendar")
            }

        ScannerTabView(role: .crew)
            .tabItem {
                Label("Scanner", systemImage: "viewfinder")
            }

        ProfileView(role: .crew, viewMode: .constant(.leads), canSwapView: false)
            .tabItem {
                Label("Profile", systemImage: "person.crop.circle")
            }
    }
}

#Preview {
    ContentView()
        .environmentObject(AuthManager())
}
