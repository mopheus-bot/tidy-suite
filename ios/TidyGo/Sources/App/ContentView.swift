//
//  ContentView.swift
//  Tidy Go
//
//  The role-aware SwiftUI app shell. Bottom-nav only, no top tab bar,
//  no hamburger.
//
//  Per Tidy Go's MVP pivot (2026-08-27) + post-pivot feedback
//  (2026-08-27 evening), the office view's tab surface settled
//  on **4 tabs** focused on the cold-call → beta cohort wedge:
//
//    Office / owner:  Pipeline / Bid Generator / Communications / Profile
//    Crew:             Today / Schedule / Scanner / Profile
//
//  The Pipeline tab is Tab 1 — it shows BOTH prospects (cold-call
//  leads) AND customers (converted leads) via a segmented
//  control, so the user can switch between the pre-bid pipeline
//  and the active accounts. Buildings are NO LONGER a top-level
//  tab; they're surfaced inside each prospect/customer's detail
//  page (a "Buildings" section). The Bid Generator tab is the
//  bid-creation tool (it includes the AR scanner as a step in
//  the new-bid flow; the Scanner is no longer a top-level tab).
//  The Communications tab tracks the bid lifecycle (Ready to
//  send / Sent / Accepted / Lost). The Profile tab is restored
//  as Tab 4 (was demoted to a "Settings" sheet on the Pipeline
//  tab during the 2026-08-27 pivot; restored after the user
//  observed the demotion hid access to the operator's own
//  account — sign out + org context shouldn't be a sheet).
//
//  The strategic wedge: the app is the prospect-facing "wow"
//  tool. Cold-call → open app → add prospect → scan their space
//  → generate a bid → show on the phone. The web app is the
//  back-office for the bid pipeline (drafts, sent, accepted,
//  declined). For the MVP, "sending to the web" is automatic —
//  the bid is saved to the same backend the web reads from.
//
//  The role is derived from `AuthManager.role` (which itself comes
//  from /api/orgs/active → members.memberType + members.role — see
//  Models.swift:Org.iOSRole).
//
//  Per-app-version: 8 (Tidy Go Profile-as-Tab-4 + bid funnel
//  restore, 2026-08-27).
//

import SwiftUI

struct ContentView: View {
    @EnvironmentObject var auth: AuthManager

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
            if auth.role == .crew {
                crewTabs
            } else {
                officeTabs
            }
        }
        .tint(Color(red: 0.40, green: 0.20, blue: 0.60))
    }

    /// The office / owner tab surface. **4 tabs** (Tidy Go v8,
    /// 2026-08-27):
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
    /// 4. **Profile** — user info + org + sign out. Restored as a
    ///    top-level tab in v8 (was a Settings sheet on the Pipeline
    ///    tab during v7; the operator's sign-out + org context
    ///    belongs on a top-level destination, not behind a
    ///    gearshape).
    private var officeTabs: some View {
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

            ProfileView(role: auth.role ?? .office)
                .tabItem {
                    Label("Profile", systemImage: "person.crop.circle")
                }
        }
    }

    /// The crew tab surface (legacy, kept for the .crew role).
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

        ProfileView(role: .crew)
            .tabItem {
                Label("Profile", systemImage: "person.crop.circle")
            }
    }
}

#Preview {
    ContentView()
        .environmentObject(AuthManager())
}
