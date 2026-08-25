//
//  SignInView.swift
//  Tidy Crew
//
//  The pre-auth landing surface. Shown by ContentView when
//  AuthManager.isSignedIn == false. Two tabs (segmented control):
//
//   1. **Sign in with email** — email + password + sign-in button.
//      The button calls /api/auth/sign-in/email, then /api/me.
//      Errors surface inline ("Email or password incorrect").
//
//   2. **Sign in with magic link** — email field + "Send me a link"
//      button. Calls /api/crew/magic-link/request. On success,
//      shows a "Check your email" screen. The deep-link callback
//      (via `tidycrew://magic-link?token=...`) auto-signs the user
//      in via the AuthManager.handleMagicLinkCallback handler.
//
//  Below the password form: a "Create account" link that opens the
//  sign-up sheet (email + password + name). Sign-up creates an
//  orphan account — the user MUST be invited to an org by their
//  office before they can use the iOS app. We surface a warning
//  about this in the sign-up form (per Session 2a §10 question 3).
//
//  Per-app-version: 2a (Session 2 of 3 for the M4 iOS Scanner
//  buildout, 2026-08-23).
//

import SwiftUI

struct SignInView: View {
    @EnvironmentObject var auth: AuthManager

    /// The active tab. 0 = password, 1 = magic link.
    @State private var selectedTab: Int = 0

    /// Password tab state
    @State private var passwordEmail: String = ""
    @State private var password: String = ""

    /// Magic-link tab state
    @State private var magicLinkEmail: String = ""

    /// Sign-up sheet state
    @State private var showingSignUp: Bool = false
    @State private var signUpEmail: String = ""
    @State private var signUpPassword: String = ""
    @State private var signUpName: String = ""

    /// Magic-link "sent" confirmation state
    @State private var magicLinkSent: Bool = false

    var body: some View {
        ZStack {
            // Tidy primary purple background — gives the whole
            // sign-in surface a "premium product" feel (per the
            // user direction: modern, sleek, simple, premium).
            Color(red: 0.40, green: 0.20, blue: 0.60)
                .ignoresSafeArea()

            ScrollView {
                VStack(spacing: 32) {
                    // 2FA branch (2026-08-25): when signIn returns
                    // { twoFactorRedirect: true, ... }, swap the
                    // card body to the challenge view. The user
                    // submits the 6-digit TOTP code; on success,
                    // AuthManager sets isSignedIn = true and the
                    // root view (ContentView) swaps to the main
                    // tab navigation.
                    if auth.pendingTwoFactor != nil {
                        twoFactorSection
                    } else {
                        headerSection
                        cardSection
                    }
                }
                .padding(.horizontal, 24)
                .padding(.vertical, 48)
            }
        }
        .sheet(isPresented: $showingSignUp) {
            signUpSheet
        }
    }

    // 2FA challenge card — wraps TwoFactorChallengeView in the
    // same card chrome (white bg, 20px radius, shadow) as the
    // main sign-in card for visual consistency.
    private var twoFactorSection: some View {
        VStack(spacing: 0) {
            TwoFactorChallengeView()
        }
        .padding(24)
        .background(Color.white)
        .clipShape(RoundedRectangle(cornerRadius: 20))
        .shadow(color: Color.black.opacity(0.15), radius: 20, x: 0, y: 8)
    }

    // MARK: - Header

    private var headerSection: some View {
        VStack(spacing: 12) {
            // SF Symbol — the W4 spike uses viewfinder. The sign-in
            // header uses a different symbol to differentiate the
            // "welcome" surface from the "in-product" surface.
            Image(systemName: "sparkles")
                .font(.system(size: 56, weight: .semibold))
                .foregroundStyle(.white)

            Text("Tidy Crew")
                .font(.system(size: 36, weight: .bold, design: .rounded))
                .foregroundStyle(.white)

            Text("Bid, scan, and run cleaning jobs.")
                .font(.system(size: 17))
                .foregroundStyle(.white.opacity(0.85))
                .multilineTextAlignment(.center)
        }
    }

    // MARK: - Card

    private var cardSection: some View {
        VStack(spacing: 24) {
            // Tab picker — Picker with .segmented style is the
            // iOS-native way to offer 2 mutually-exclusive options
            // in a small space.
            Picker("Sign-in method", selection: $selectedTab) {
                Text("Email").tag(0)
                Text("Magic Link").tag(1)
            }
            .pickerStyle(.segmented)
            .colorScheme(.light)  // force light mode inside the white card

            // Body — switches based on the selected tab.
            if selectedTab == 0 {
                passwordForm
            } else {
                magicLinkForm
            }

            // Error message — shown above the create-account link.
            if let error = auth.lastError {
                Text(error)
                    .font(.callout)
                    .foregroundStyle(.red)
                    .multilineTextAlignment(.center)
                    .frame(maxWidth: .infinity)
            }

            // Sign-up link — only on the password tab (magic link
            // sign-up is the office's responsibility).
            if selectedTab == 0 {
                signUpLink
            }
        }
        .padding(24)
        .background(Color.white)
        .clipShape(RoundedRectangle(cornerRadius: 20))
        .shadow(color: Color.black.opacity(0.15), radius: 20, x: 0, y: 8)
    }

    // MARK: - Password form

    private var passwordForm: some View {
        VStack(spacing: 16) {
            textField(
                label: "Email",
                placeholder: "you@example.com",
                text: $passwordEmail,
                contentType: .emailAddress,
                keyboardType: .emailAddress,
                autoCapitalization: false
            )
            secureField(
                label: "Password",
                placeholder: "••••••••",
                text: $password
            )
            signInButton(
                title: auth.isLoading ? "Signing in…" : "Sign in",
                isLoading: auth.isLoading,
                isEnabled: !passwordEmail.isEmpty && !password.isEmpty
            ) {
                Task {
                    do {
                        try await auth.signIn(email: passwordEmail, password: password)
                    } catch {
                        // AuthManager already set lastError. The view
                        // renders it below the form.
                    }
                }
            }
        }
    }

    // MARK: - Magic-link form

    private var magicLinkForm: some View {
        VStack(spacing: 16) {
            if magicLinkSent {
                // Confirmation screen after the email is sent.
                VStack(spacing: 16) {
                    Image(systemName: "envelope.badge.fill")
                        .font(.system(size: 48))
                        .foregroundStyle(Color(red: 0.40, green: 0.20, blue: 0.60))

                    Text("Check your email")
                        .font(.title2.weight(.semibold))

                    Text("We sent a sign-in link to **\(magicLinkEmail)**. Tap it on this device to sign in.")
                        .font(.callout)
                        .foregroundStyle(.secondary)
                        .multilineTextAlignment(.center)

                    Button("Use a different email") {
                        magicLinkSent = false
                        magicLinkEmail = ""
                    }
                    .font(.callout)
                }
                .frame(maxWidth: .infinity)
                .padding(.vertical, 16)
            } else {
                textField(
                    label: "Email",
                    placeholder: "you@example.com",
                    text: $magicLinkEmail,
                    contentType: .emailAddress,
                    keyboardType: .emailAddress,
                    autoCapitalization: false
                )
                signInButton(
                    title: auth.isLoading ? "Sending…" : "Send me a sign-in link",
                    isLoading: auth.isLoading,
                    isEnabled: !magicLinkEmail.isEmpty
                ) {
                    Task {
                        do {
                            try await auth.requestMagicLink(email: magicLinkEmail)
                            magicLinkSent = true
                        } catch {
                            // lastError renders below.
                        }
                    }
                }
            }
        }
    }

    // MARK: - Sign-up

    private var signUpLink: some View {
        HStack(spacing: 4) {
            Text("Don't have an account?")
                .foregroundStyle(.secondary)
            Button("Create one") {
                showingSignUp = true
            }
            .fontWeight(.semibold)
        }
        .font(.callout)
    }

    private var signUpSheet: some View {
        NavigationStack {
            Form {
                Section {
                    textField(
                        label: "Name",
                        placeholder: "Your name",
                        text: $signUpName,
                        contentType: .name,
                        keyboardType: .default,
                        autoCapitalization: true
                    )
                    textField(
                        label: "Email",
                        placeholder: "you@example.com",
                        text: $signUpEmail,
                        contentType: .emailAddress,
                        keyboardType: .emailAddress,
                        autoCapitalization: false
                    )
                    secureField(
                        label: "Password",
                        placeholder: "At least 8 characters",
                        text: $signUpPassword
                    )
                } header: {
                    Text("Create your account")
                } footer: {
                    Text("Note: you'll need to ask your office to invite you to their Tidy organization before you can use the app. Account creation just sets up your sign-in.")
                        .font(.caption)
                }

                Section {
                    Button {
                        Task {
                            do {
                                try await auth.signUp(email: signUpEmail, password: signUpPassword, name: signUpName)
                                showingSignUp = false
                            } catch {
                                // lastError renders.
                            }
                        }
                    } label: {
                        if auth.isLoading {
                            ProgressView()
                        } else {
                            Text("Create account").frame(maxWidth: .infinity)
                        }
                    }
                    .disabled(signUpEmail.isEmpty || signUpPassword.count < 8 || signUpName.isEmpty || auth.isLoading)
                }
            }
            .navigationTitle("Sign up")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button("Cancel") {
                        showingSignUp = false
                    }
                }
            }
        }
    }

    // MARK: - Reusable form widgets

    private func textField(
        label: String,
        placeholder: String,
        text: Binding<String>,
        contentType: UITextContentType,
        keyboardType: UIKeyboardType,
        autoCapitalization: Bool
    ) -> some View {
        VStack(alignment: .leading, spacing: 6) {
            Text(label)
                .font(.caption.weight(.medium))
                .foregroundStyle(.secondary)
            TextField(placeholder, text: text)
                .textContentType(contentType)
                .keyboardType(keyboardType)
                .autocorrectionDisabled(true)
                .textInputAutocapitalization(autoCapitalization ? .sentences : .never)
                .padding(12)
                .background(Color(white: 0.96))
                .clipShape(RoundedRectangle(cornerRadius: 10))
        }
    }

    private func secureField(
        label: String,
        placeholder: String,
        text: Binding<String>
    ) -> some View {
        VStack(alignment: .leading, spacing: 6) {
            Text(label)
                .font(.caption.weight(.medium))
                .foregroundStyle(.secondary)
            SecureField(placeholder, text: text)
                .textContentType(.password)
                .padding(12)
                .background(Color(white: 0.96))
                .clipShape(RoundedRectangle(cornerRadius: 10))
        }
    }

    private func signInButton(
        title: String,
        isLoading: Bool,
        isEnabled: Bool,
        action: @escaping () -> Void
    ) -> some View {
        Button(action: action) {
            ZStack {
                if isLoading {
                    ProgressView()
                        .tint(.white)
                } else {
                    Text(title)
                        .font(.headline)
                }
            }
            .frame(maxWidth: .infinity, minHeight: 56)
            .background(Color(red: 0.40, green: 0.20, blue: 0.60))
            .foregroundStyle(.white)
            .clipShape(RoundedRectangle(cornerRadius: 12))
        }
        .disabled(!isEnabled || isLoading)
        .opacity(isEnabled ? 1.0 : 0.5)
    }
}

#Preview {
    SignInView()
        .environmentObject(AuthManager())
}
