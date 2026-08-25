//
//  ProfileView.swift
//  Tidy Crew
//
//  Bottom-nav tab 4. Per M4 spec §3.3:
//
//   - Crew: crew profile + timesheet (recent time entries) +
//     pay info (the crew's pay rate from the members table) +
//     app settings (push preferences, AR device check, app version,
//     sign-out).
//   - Office: office profile + org settings toggle chips
//     (photos_required, gps_required) + role badge.
//   - Owner: office profile + all org settings + billing link +
//     role badge + the "Pending details" count for draft buildings
//     (a future polish).
//
//  Status (2026-08-23): W4 spike was "Hello world". Session 2a
//  rewrites this to show user info + org info + role badge +
//  sign-out. The org settings toggles + pay info are v2 polish.
//
//  Per-app-version: 2a.
//

import SwiftUI

struct ProfileView: View {
    let role: Role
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
                "Sign out of Tidy Crew?",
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
                orgSection
                appSection
                signOutButton
            }
            .padding(.horizontal, 24)
            .padding(.vertical, 16)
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
                appRow(icon: "info.circle", label: "About", value: "Tidy Crew v0.1.0")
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
    ProfileView(role: .owner)
        .environmentObject(AuthManager())
}
