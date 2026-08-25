//
//  TwoFactorChallengeView.swift
//  Tidy Crew
//
//  The 2FA challenge screen. Shown by SignInView when
//  `auth.pendingTwoFactor != nil` (i.e. signIn returned
//  `{ twoFactorRedirect: true, twoFactorMethods: ["totp"] }`).
//
//  The user enters the 6-digit TOTP code from their authenticator
//  app. On submit, we POST to /app/2fa-challenge/verify (the
//  server-side wrapper that forwards Origin for non-browser clients
//  like iOS URLSession — the direct /api/auth/two-factor/verify-totp
//  endpoint 403s on missing Origin). On success, AuthManager
//  clears the pending state + sets isSignedIn = true.
//
//  Added 2026-08-25 (H1c.hotfix4 follow-on). Before this, the iOS
//  app had no 2FA flow at all — corporate-tier users couldn't
//  sign in at all (the signIn would land on /api/me → 401 with
//  no way to recover).
//
//  Per-app-version: 2d (H1c.hotfix4 follow-on, 2026-08-25).
//

import SwiftUI

struct TwoFactorChallengeView: View {
    @EnvironmentObject var auth: AuthManager

    /// The 6-digit TOTP code. Bound to the text field.
    @State private var code: String = ""

    /// Per-keystroke validation state. Set to true after the
    /// first submit attempt (so we only show validation on the
    /// second+ attempt — the first attempt is a free try).
    @State private var hasAttempted: Bool = false

    private var isCodeValid: Bool {
        isCodeSixDigits(code)
    }

    var body: some View {
        VStack(spacing: 24) {
            headerSection
            codeForm
            errorSection
            actionsSection
        }
        .padding(24)
    }

    // MARK: - Header

    private var headerSection: some View {
        VStack(spacing: 12) {
            // SF Symbol — the shield with a checkmark says
            // "2FA required" without being alarming.
            Image(systemName: "lock.shield.fill")
                .font(.system(size: 56, weight: .semibold))
                .foregroundStyle(.white)

            Text("Two-factor authentication")
                .font(.system(size: 24, weight: .bold, design: .rounded))
                .foregroundStyle(.white)
                .multilineTextAlignment(.center)

            Text("Open your authenticator app and enter the 6-digit code for **TidySuite**.")
                .font(.callout)
                .foregroundStyle(.white.opacity(0.85))
                .multilineTextAlignment(.center)
        }
    }

    // MARK: - Code form

    private var codeForm: some View {
        VStack(alignment: .leading, spacing: 6) {
            Text("6-digit code")
                .font(.caption.weight(.medium))
                .foregroundStyle(.secondary)

            TextField("123456", text: $code)
                .textContentType(.oneTimeCode)
                .keyboardType(.numberPad)
                .autocorrectionDisabled(true)
                .textInputAutocapitalization(.never)
                .padding(12)
                .background(Color(white: 0.96))
                .clipShape(RoundedRectangle(cornerRadius: 10))
                .onChange(of: code) { _, newValue in
                    // Clamp to 6 digits + digits-only. The
                    // numberPad keyboard on iOS shows the digit
                    // pad but the user can still paste non-digit
                    // characters from the clipboard.
                    let filtered = newValue.filter { $0.isNumber }
                    if filtered != newValue {
                        code = String(filtered.prefix(6))
                    } else if newValue.count > 6 {
                        code = String(newValue.prefix(6))
                    }
                }

            if hasAttempted && !isCodeValid {
                Text("Enter the 6-digit code from your authenticator.")
                    .font(.caption)
                    .foregroundStyle(.red)
            }
        }
    }

    // MARK: - Error

    @ViewBuilder
    private var errorSection: some View {
        if let error = auth.lastError {
            Text(error)
                .font(.callout)
                .foregroundStyle(.red)
                .multilineTextAlignment(.center)
                .frame(maxWidth: .infinity)
        }
    }

    // MARK: - Actions

    private var actionsSection: some View {
        VStack(spacing: 12) {
            Button {
                Task {
                    hasAttempted = true
                    guard isCodeValid else { return }
                    do {
                        try await auth.verifyTwoFactor(code: code)
                    } catch {
                        // lastError renders above. The user can
                        // retry with a corrected code.
                        code = ""
                    }
                }
            } label: {
                ZStack {
                    if auth.isLoading {
                        ProgressView()
                            .tint(.white)
                    } else {
                        Text("Verify")
                            .font(.headline)
                    }
                }
                .frame(maxWidth: .infinity, minHeight: 56)
                .background(Color(red: 0.40, green: 0.20, blue: 0.60))
                .foregroundStyle(.white)
                .clipShape(RoundedRectangle(cornerRadius: 12))
            }
            .disabled(!isCodeValid || auth.isLoading)
            .opacity(isCodeValid && !auth.isLoading ? 1.0 : 0.5)

            Button("Use a different account") {
                auth.cancelTwoFactor()
            }
            .font(.callout)
            .foregroundStyle(.white)
        }
    }
}

// MARK: - Validation helper

/// Returns true if the string is exactly 6 digits. NSCharacterSet
/// + a length check — the same approach the web form's JS uses
/// (`/^[0-9]{6}$/.test(code)`) so the two clients agree.
private func isCodeSixDigits(_ s: String) -> Bool {
    s.count == 6 && s.allSatisfy { $0.isNumber }
}

#Preview {
    TwoFactorChallengeView()
        .environmentObject(AuthManager())
}
