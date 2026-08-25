//
//  RoleBasedView.swift
//  Tidy Crew
//
//  Per M4 spec §3.3 + §8.8 risk mitigation: the iOS app renders
//  different content per role. The same 4 tabs (Today / Schedule
//  / Scanner / Profile) render one of 3 view variants:
//
//   - Crew: full feature set (jobs, clock in/out, photos, scanner,
//     timesheet, pay)
//   - Office: lite version (scanner + schedule view + profile,
//     no crew-only surfaces)
//   - Owner: office view + a few extras (revenue summary, billing
//     link, all org settings)
//
//  Pattern: each tab's main view is wrapped in a `RoleBasedView`
//  modifier that takes `crew: some View, office: some View,
//  owner: some View` closures and renders based on the active role.
//
//  Owner view fallback (per spec §8.8): in v1, the owner view can
//  fall back to the office view for most surfaces. The owner-only
//  extras (revenue summary, billing) appear in the Profile tab
//  only. Future sessions can add owner-specific variants to Today
//  + Schedule if the data shapes justify it.
//
//  See docs/M4-IOS-AR-MOBILE.md §3.3 for the role-aware design.
//
//  Per-app-version: 2a (Session 2 of 3 for the M4 iOS Scanner
//  buildout, 2026-08-23).
//

import SwiftUI

/// Renders one of three view variants based on the active role.
/// Each closure returns a different view — the role switch picks
/// which one to render.
///
/// Usage:
///
/// ```swift
/// var body: some View {
///     NavigationStack {
///         RoleBasedView(role: role,
///             crew: { crewView },
///             office: { officeView },
///             owner: { ownerView }
///         )
///         .navigationTitle("Today")
///     }
/// }
///
/// private var crewView: some View { ... }
/// private var officeView: some View { ... }
/// private var ownerView: some View { officeView }  // owner uses
///                                                   // the office view in v1
/// ```
///
/// Why closures: SwiftUI's @ViewBuilder closure-based API means
/// the unrendered variants aren't constructed at all. If we used
/// stored properties (`let crewView: CrewView`), both would be
/// initialized eagerly — wasteful for views that only render in
/// one role. Closures are lazy.
struct RoleBasedView<Crew: View, Office: View, Owner: View>: View {
    let role: Role
    let crew: () -> Crew
    let office: () -> Office
    let owner: () -> Owner

    var body: some View {
        switch role {
        case .crew:
            crew()
        case .office:
            office()
        case .owner:
            owner()
        }
    }
}

// MARK: - Convenience modifier

extension View {
    /// Shorthand: `someView.roleBased(role: role, crew: { ... }, office: { ... })`
    /// when the owner view falls back to the office view. This is
    /// the common case in 2a (per spec §8.8).
    func roleBased<Crew: View, Office: View>(
        role: Role,
        crew: @escaping () -> Crew,
        office: @escaping () -> Office
    ) -> some View {
        RoleBasedView(role: role, crew: crew, office: office, owner: office)
    }
}
