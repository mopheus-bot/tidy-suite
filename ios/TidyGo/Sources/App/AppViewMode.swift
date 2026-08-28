//
//  AppViewMode.swift
//  Tidy Go
//
//  The iOS app's "view mode" — which set of 4 tabs to render.
//  Independent of the user's role in the org (the role is set
//  server-side via the better-auth response; this is a local
//  toggle that only the .owner role can flip).
//
//  Why is this separate from `auth.role`?
//    - `auth.role` is the user's org-level role (set server-side
//      from members.type + members.role). It determines the
//      DEFAULT view: .crew → Crew View, .office → Leads View,
//      .owner → Leads View.
//    - `AppViewMode` is a per-device toggle. The .owner can
//      temporarily flip into the Crew View to "see what the
//      crew sees" (a QA / empathy feature). The flip is local
//      (UserDefaults), not server-side. It doesn't change
//      `auth.role`.
//    - **Future (per user):** the org owner will be able to
//      assign each user a custom role template (Tidy system
//      templates — what we think the roles should be). When
//      that ships, `auth.role` becomes per-user and
//      `AppViewMode` becomes the per-device override only.
//
//  Two views in the iOS app (2026-08-27):
//    - **Leads View** (4 tabs: Pipeline / Bid Generator /
//      Communications / Profile) — branded name, captures what
//      the operator DOES (generate leads via cold-call +
//      bid-creation + comms tracking). Replaces the v8
//      "Office View" label. The user explicitly chose this
//      over "Operator View" 2026-08-27 ("no, not Operator — it
//      should be called the Leads View. we're going for a
//      branded voice here"). The action (lead-gen) is the
//      brand, not the role.
//    - **Crew View** (4 tabs: Today / Schedule / Scanner /
//      Profile) — the field workers (cleaners) doing the
//      actual cleaning. Today = clock-in + assigned jobs,
//      Schedule = upcoming jobs, Scanner = AR scan + photos.
//
//  **MVP (2026-08-27):** the role-based view is locked. Only
//  the .owner role can swap views. Other roles see their
//  default view. The swap is a per-device toggle; it doesn't
//  sync to the server.
//

import Foundation

/// The view-mode toggle. See file header.
enum AppViewMode: String, CaseIterable, Identifiable {
    case leads
    case crew

    var id: String { rawValue }

    var displayName: String {
        switch self {
        case .leads: return "Leads View"
        case .crew: return "Crew View"
        }
    }
}

/// UserDefaults-backed store for the view-mode choice. Per-device,
/// not per-user. (Future: the role templates will move this to
/// a per-user field on the better-auth response, with the
/// device override only as a QA / "see what the crew sees"
/// affordance.)
enum AppViewModeStore {
    private static let key = "tidyGo.viewMode"

    /// Loads the saved view mode. Defaults to `.leads` if
    /// nothing is stored yet (the .owner role's default).
    static func load() -> AppViewMode {
        guard let raw = UserDefaults.standard.string(forKey: key),
              let mode = AppViewMode(rawValue: raw)
        else { return .leads }
        return mode
    }

    /// Persists the view mode. Called when the user flips the
    /// picker in the Profile tab.
    static func save(_ mode: AppViewMode) {
        UserDefaults.standard.set(mode.rawValue, forKey: key)
    }
}
