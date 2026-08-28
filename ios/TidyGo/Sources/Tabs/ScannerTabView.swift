//
//  ScannerTabView.swift
//  Tidy Go
//
//  Bottom-nav tab 3. The AR room scanner that captures
//  dimensions + square footage + the .usdz file using ARKit +
//  RoomPlan + LiDAR.
//
//  v2 M4 iOS Session 4 (2026-08-25) — REWRITE for the
//  scan-first, no-building-picker ordering. The flow:
//   1. Tap "Start Scan" → AR opens IMMEDIATELY (no building picker)
//   2. AR session runs
//   3. Post-processing view (3D model) shows
//   4. Dismiss → SaveDecisionSheet with 2 options:
//      a) Attach to existing draft bid
//      b) Create new bid from scan
//   5. Save → toast
//
//  The crew view (left as-is) has its own before/after photos flow.
//
//  Per-app-version: 4 (Session 4 — flow rework, 2026-08-25).
//

import SwiftUI

struct ScannerTabView: View {
    let role: Role
    @EnvironmentObject var auth: AuthManager
    /// Session 2d — the offline-cache integration singleton.
    @EnvironmentObject var offlineCache: OfflineCacheIntegration

    /// The Scanner flow state. Shared across the Scanner tab +
    /// the various sheets that present the save-decision
    /// options + the bid picker + the new-bid form. Created
    /// here as an @StateObject so the state persists across
    /// body re-renders.
    @StateObject private var flow = ScannerFlowState()

    /// Tracks whether the SaveDecisionSheet was actually presented
    /// (its `onAppear` fired) at least once. The `.sheet`'s
    /// setter is called with `false` both when the user explicitly
    /// dismisses the sheet AND when SwiftUI cancels the sheet
    /// presentation mid-flight (e.g. while the `fullScreenCover`
    /// is dismissing). Without this guard, the spurious
    /// mid-flight cancel would call `flow.discard()` and reset
    /// the phase to `.idle` — stranding the user on the Scanner
    /// home with no SaveDecisionSheet and no scan.
    @State private var saveSheetWasPresented = false

    var body: some View {
        NavigationStack {
            ZStack(alignment: .top) {
                RoleBasedView(role: role,
                    crew: { crewView },
                    office: { officeView },
                    owner: { officeView }
                )
                // Session 2d: offline banner overlay.
                ConnectivityBanner(integration: offlineCache)
            }
            .navigationTitle("Scanner")
            .toolbarBackground(Color(red: 0.40, green: 0.20, blue: 0.60), for: .navigationBar)
            .toolbarBackground(.visible, for: .navigationBar)
            .toolbarColorScheme(.dark, for: .navigationBar)
            // AR scanner full-screen overlay — shown when
            // phase == .scanning.
            .fullScreenCover(isPresented: Binding(
                get: { flow.phase == .scanning },
                set: { newValue in if !newValue { /* ignore — handled by ARScannerView's onComplete */ } }
            )) {
                ARScannerView(
                    onComplete: { scanResult in
                        // v2 M4 iOS Session 4 (2026-08-25) — handle
                        // the nil result. The simulator can't run AR
                        // (no LiDAR), so it always passes nil. We
                        // discard the scan and return to idle so the
                        // fullScreenCover dismisses cleanly. On a
                        // real device, the result is always non-nil
                        // (RoomPlan delivers a CapturedRoom before
                        // the post-processing view is shown).
                        //
                        // v2 M5 (2026-08-27) — defer the state
                        // change to the next runloop tick so the
                        // fullScreenCover's dismissal settles before
                        // the .sheet tries to present. Without the
                        // defer, SwiftUI cancels the .sheet mid-
                        // flight during the fullScreenCover's
                        // dismissal, which would trigger the
                        // `.sheet`'s setter with `false` and reset
                        // the phase to .idle (stranding the user on
                        // the Scanner home).
                        DispatchQueue.main.async {
                            if let scanResult = scanResult {
                                flow.didFinishScan(scanResult)
                            } else {
                                flow.discard()
                            }
                        }
                    },
                    onCapturedRoom: { room in
                        flow.lastCapturedRoom = room
                    },
                    onTakePhoto: { photo in
                        // v2 M5 iOS Scanner (2026-08-27) — the user
                        // tapped the "Take Photo" button during the
                        // AR scan. Add the screenshot to the
                        // pending photos list; it'll be uploaded
                        // with the measurement when the user taps
                        // Save in the SaveDecisionSheet.
                        flow.addPhoto(photo)
                    }
                )
            }
            // The save-decision sheet — shown when phase ==
            // .savingDecision or .creatingBid or .saving.
            //
            // v2 M5 (2026-08-27) — the setter is guarded by
            // `saveSheetWasPresented`. The `.sheet`'s setter is
            // called with `false` both when the user explicitly
            // dismisses the sheet (swipe down / Discard button /
            // Save success) AND when SwiftUI cancels the sheet
            // mid-flight during the fullScreenCover's dismissal.
            // Without the guard, the spurious cancel would call
            // `flow.discard()` and reset the phase to .idle.
            // `saveSheetWasPresented` flips to `true` on
            // `onAppear` and back to `false` on `onDisappear` —
            // so the setter only discards when the sheet was
            // actually on screen.
            .sheet(isPresented: Binding(
                get: {
                    flow.phase == .savingDecision
                        || flow.phase == .creatingBid
                        || flow.phase == .saving
                },
                set: { newValue in
                    if !newValue && saveSheetWasPresented {
                        // Sheet was on screen, user dismissed it.
                        // Discard the pending scan.
                        flow.discard()
                    }
                }
            )) {
                SaveDecisionSheet(flow: flow)
                    .onAppear { saveSheetWasPresented = true }
                    .onDisappear { saveSheetWasPresented = false }
            }
            // Sign-out cleanup.
            .onChange(of: auth.isSignedIn) { _, isSignedIn in
                if !isSignedIn {
                    flow.resetForSignOut()
                }
            }
            // Load recent measurements on first appearance + on
            // sign-in (so the office/owner view has a list to show).
            .task {
                if flow.recentMeasurements.isEmpty {
                    await flow.loadRecentMeasurements()
                }
            }
            // Success toast — appears briefly when phase == .saved.
            .overlay(alignment: .top) {
                if flow.phase == .saved {
                    successToast
                        .transition(.move(edge: .top).combined(with: .opacity))
                        .padding(.top, 8)
                }
            }
            .animation(.easeInOut(duration: 0.25), value: flow.phase)
        }
    }

    // MARK: - Office/owner view (the scan-first flow)

    /// The office/owner Scanner tab. Single big "Start Scan"
    /// button + recent scans list below. No building picker.
    /// This is the demo "wow" surface — the camera is one tap
    /// away.
    private var officeView: some View {
        ScrollView {
            VStack(spacing: 28) {
                statusHeader
                startScanButton
                RecentScansList(flow: flow)
            }
            .padding(.bottom, 32)
        }
    }

    /// Hero header for the office/owner view. No building
    /// chip, no "current building" state.
    private var statusHeader: some View {
        VStack(spacing: 12) {
            Image(systemName: "viewfinder")
                .font(.system(size: 64, weight: .semibold))
                .foregroundStyle(Color(red: 0.40, green: 0.20, blue: 0.60))

            Text("AR Room Scanner")
                .font(.system(size: 28, weight: .bold, design: .rounded))

            Text("Scan a room to capture dimensions and square footage, then attach it to a draft bid — or spin up a new one.")
                .font(.subheadline)
                .foregroundStyle(.secondary)
                .multilineTextAlignment(.center)
                .padding(.horizontal, 32)
        }
        .padding(.top, 16)
    }

    /// The "Start Scan" button. Always visible (per Session 4
    /// plan — the button IS the action; no intermediate sheet).
    /// Disabled only while a scan is in flight or being saved.
    private var startScanButton: some View {
        Button {
            flow.startScan()
        } label: {
            HStack(spacing: 12) {
                Image(systemName: "viewfinder")
                    .font(.system(size: 22, weight: .semibold))
                Text("Start Scan")
                    .font(.title3.weight(.semibold))
            }
            .frame(maxWidth: .infinity, minHeight: 64)
            .foregroundStyle(.white)
            .background(Color(red: 0.40, green: 0.20, blue: 0.60))
            .clipShape(RoundedRectangle(cornerRadius: 16))
            .shadow(color: Color(red: 0.40, green: 0.20, blue: 0.60).opacity(0.3), radius: 12, x: 0, y: 4)
        }
        .disabled(flow.phase == .scanning || flow.phase == .saving)
        .padding(.horizontal, 24)
    }

    // MARK: - Crew view (unchanged from Session 2b)

    /// Crew users have a different flow (before/after photos, no
    /// AR room scan). This view is the Session 2b crew UI, kept
    /// intact for the rework. The scan-first flow only applies
    /// to the office/owner view.
    private var crewView: some View {
        ScrollView {
            VStack(spacing: 24) {
                Image(systemName: "viewfinder")
                    .font(.system(size: 56))
                    .foregroundStyle(Color(red: 0.40, green: 0.20, blue: 0.60))
                Text("AR Room Scanner")
                    .font(.title2.weight(.semibold))
                Text("Scan a room to capture dimensions and square footage. The measurement attaches to the building you pick.")
                    .font(.subheadline)
                    .foregroundStyle(.secondary)
                    .multilineTextAlignment(.center)
                    .padding(.horizontal, 32)

                Button {
                    flow.startScan()
                } label: {
                    Label("Start Scan", systemImage: "viewfinder")
                        .font(.headline)
                        .frame(maxWidth: .infinity, minHeight: 56)
                }
                .buttonStyle(.borderedProminent)
                .tint(Color(red: 0.40, green: 0.20, blue: 0.60))
                .padding(.horizontal, 24)
                .disabled(flow.phase == .scanning || flow.phase == .saving)
            }
            .padding(.bottom, 32)
        }
    }

    // MARK: - Success toast

    private var successToast: some View {
        HStack(spacing: 12) {
            Image(systemName: "checkmark.circle.fill")
                .foregroundStyle(.green)
            Text("Scan saved")
                .font(.subheadline.weight(.semibold))
        }
        .padding(.horizontal, 20)
        .padding(.vertical, 12)
        .background(.thinMaterial)
        .clipShape(Capsule())
        .shadow(color: Color.black.opacity(0.15), radius: 8, x: 0, y: 4)
    }
}

#Preview {
    ScannerTabView(role: .owner)
        .environmentObject(AuthManager())
}
