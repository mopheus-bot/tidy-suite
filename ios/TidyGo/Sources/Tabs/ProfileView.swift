//
//  ProfileView.swift
//  Tidy Go
//
//  Bottom-nav tab 4 on both the Leads View and the Crew View.
//  Per M4 spec §3.3:
//
//   - Crew: crew profile + timesheet (recent time entries) +
//     pay info (the crew's pay rate from the members table) +
//     app settings (push preferences, AR device check, app version,
//     sign-out).
//   - Office: office profile + org settings toggle chips
//     (photos_required, gps_required) + role badge.
//   - Owner: office profile + all org settings + billing link +
//     role badge + the "Pending details" count for draft buildings
//     (a future polish) + **the view-mode picker** (v8.2).
//
//  **v8.2 (2026-08-27):** the .owner role sees a "View" section
//  with a Leads / Crew picker. The picker flips the per-device
//  viewMode toggle (UserDefaults-backed) so the .owner can
//  preview the Crew View — a "see what the crew sees" QA /
//  empathy feature. Other roles don't see the picker (their
//  default view is role-based; they can't swap). The picker is
//  a `.segmented` Picker; the toggle persists via
//  `AppViewModeStore.save(_:)` on every change.
//
//  Status (2026-08-23): W4 spike was "Hello world". Session 2a
//  rewrites this to show user info + org info + role badge +
//  sign-out. The org settings toggles + pay info are v2 polish.
//

import SwiftUI

struct ProfileView: View {
    let role: Role
    /// The current view-mode toggle. Bound from the parent
    /// (ContentView) so changes from the picker propagate to the
    /// tab set. `canSwapView == false` makes the binding a
    /// no-op (the picker isn't shown).
    @Binding var viewMode: AppViewMode
    /// Whether the view-mode picker is rendered. Only the
    /// `.owner` role can swap views; for other roles, the
    /// binding is read-only and the section is hidden.
    let canSwapView: Bool

    @EnvironmentObject var auth: AuthManager

    @State private var showSignOutConfirm: Bool = false
    @State private var isSigningOut: Bool = false

    var body: some View {
        NavigationStack {
            RoleBasedView(role: role,
                crew: { profileContent },
                office: { profileContent },
                owner: { profileContent }
            )
            .navigationTitle("Profile")
            .toolbarBackground(Color(red: 0.40, green: 0.20, blue: 0.60), for: .navigationBar)
            .toolbarBackground(.visible, for: .navigationBar)
            .toolbarColorScheme(.dark, for: .navigationBar)
            .confirmationDialog(
                "Sign out of Tidy Go?",
                isPresented: $showSignOutConfirm,
                titleVisibility: .visible
            ) {
                Button("Sign out", role: .destructive) {
                    Task {
                        isSigningOut = true
                        await auth.signOut()
                        isSigningOut = false
                    }
                }
                Button("Cancel", role: .cancel) {}
            } message: {
                Text("You'll need to sign in again to use the app.")
            }
        }
    }

    private var profileContent: some View {
        ScrollView {
            VStack(spacing: 24) {
                profileHeader
                if canSwapView {
                    // Owner-only: the Leads / Crew view-mode picker.
                    // v8.2 (2026-08-27) — see file header.
                    viewModeSection
                }
                orgSection
                appSection
                signOutButton
            }
            .padding(.horizontal, 24)
            .padding(.vertical, 16)
        }
    }

    // MARK: - View mode section (owner-only)

    /// The view-mode picker. Only rendered for the .owner role
    /// (controlled by `canSwapView` from the parent). Lets the
    /// .owner flip between Leads and Crew views to preview what
    /// the crew sees. The choice persists in UserDefaults via
    /// `AppViewModeStore.save` on every change.
    private var viewModeSection: some View {
        VStack(alignment: .leading, spacing: 12) {
            Text("View")
                .font(.headline)

            Picker("View", selection: $viewMode) {
                ForEach(AppViewMode.allCases) { mode in
                    Text(mode.displayName).tag(mode)
                }
            }
            .pickerStyle(.segmented)
            .onChange(of: viewMode) { newValue in
                // Persist the choice. ContentView re-renders the
                // tab set on the next pass; the picker is the
                // single source of truth for the toggle.
                AppViewModeStore.save(newValue)
            }

            // Helper text so the owner knows what the toggle does.
            Text("Switch between the operator's tab set and the field worker's tab set. Only the org owner sees this option; other roles use their role's default view.")
                .font(.caption)
                .foregroundStyle(.secondary)
                .fixedSize(horizontal: false, vertical: true)
        }
    }

    // MARK: - Header

    private var profileHeader: some View {
        VStack(spacing: 12) {
            // Avatar — SF Symbol since we don't have user images
            // on the iOS side (the web app shows initials).
            ZStack {
                Circle()
                    .fill(Color(red: 0.40, green: 0.20, blue: 0.60).opacity(0.15))
                    .frame(width: 96, height: 96)
                Text(initials)
                    .font(.system(size: 36, weight: .semibold, design: .rounded))
                    .foregroundStyle(Color(red: 0.40, green: 0.20, blue: 0.60))
            }

            if let user = auth.user {
                Text(user.name)
                    .font(.title2.weight(.semibold))

                Text(user.email)
                    .font(.subheadline)
                    .foregroundStyle(.secondary)
            }

            roleBadge
        }
        .frame(maxWidth: .infinity)
        .padding(.vertical, 16)
    }

    private var roleBadge: some View {
        HStack(spacing: 6) {
            Image(systemName: role.symbolName)
                .font(.caption)
            Text(role.displayName)
                .font(.caption.weight(.semibold))
        }
        .foregroundStyle(roleColor)
        .padding(.horizontal, 12)
        .padding(.vertical, 6)
        .background(roleColor.opacity(0.12))
        .clipShape(Capsule())
    }

    private var roleColor: Color {
        switch role {
        case .crew: return Color(red: 0.40, green: 0.20, blue: 0.60)
        case .office: return Color(red: 0.17, green: 0.33, blue: 0.49)  // blue
        case .owner: return Color(red: 0.55, green: 0.35, blue: 0.0)   // amber
        }
    }

    private var initials: String {
        guard let name = auth.user?.name, !name.isEmpty else { return "?" }
        let parts = name.split(separator: " ")
        let firstInitial = parts.first?.first.map(String.init) ?? ""
        let lastInitial = parts.count > 1 ? (parts.last?.first.map(String.init) ?? "") : ""
        return (firstInitial + lastInitial).uppercased()
    }

    // MARK: - Org section

    private var orgSection: some View {
        VStack(alignment: .leading, spacing: 12) {
            Text("Organization")
                .font(.headline)

            if let org = auth.org {
                HStack {
                    VStack(alignment: .leading, spacing: 4) {
                        Text(org.name)
                            .font(.subheadline.weight(.medium))
                        if let tier = org.tier {
                            Text("\(tier.capitalized) plan")
                                .font(.caption)
                                .foregroundStyle(.secondary)
                        }
                    }
                    Spacer()
                    Image(systemName: "chevron.right")
                        .font(.system(size: 14))
                        .foregroundStyle(.secondary)
                }
                .padding(16)
                .background(Color(white: 0.98))
                .clipShape(RoundedRectangle(cornerRadius: 12))
            }
        }
    }

    // MARK: - App section

    private var appSection: some View {
        VStack(alignment: .leading, spacing: 12) {
            Text("App")
                .font(.headline)

            VStack(spacing: 0) {
                appRow(icon: "info.circle", label: "About", value: "Tidy Go v0.1.0")
                Divider()
                appRow(icon: "iphone.gen3.radiowaves.left.and.right", label: "AR support", value: "Requires LiDAR")
                Divider()
                appRow(icon: "lock.shield", label: "Privacy", value: "")
            }
            .background(Color(white: 0.98))
            .clipShape(RoundedRectangle(cornerRadius: 12))
        }
    }

    private func appRow(icon: String, label: String, value: String) -> some View {
        HStack {
            Image(systemName: icon)
                .frame(width: 24)
                .foregroundStyle(Color(red: 0.40, green: 0.20, blue: 0.60))
            Text(label)
                .font(.subheadline)
            Spacer()
            if !value.isEmpty {
                Text(value)
                    .font(.subheadline)
                    .foregroundStyle(.secondary)
            }
        }
        .padding(16)
    }

    // MARK: - Sign out

    private var signOutButton: some View {
        Button(role: .destructive) {
            showSignOutConfirm = true
        } label: {
            HStack {
                if isSigningOut {
                    ProgressView()
                        .tint(.red)
                } else {
                    Image(systemName: "rectangle.portrait.and.arrow.right")
                }
                Text(isSigningOut ? "Signing out…" : "Sign out")
                    .font(.body.weight(.medium))
            }
            .frame(maxWidth: .infinity, minHeight: 50)
        }
        .disabled(isSigningOut)
    }
}

#Preview {
    ProfileView(
        role: .owner,
        viewMode: .constant(.leads),
        canSwapView: true
    )
        .environmentObject(AuthManager())
}
