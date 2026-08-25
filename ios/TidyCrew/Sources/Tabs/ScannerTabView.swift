//
//  ScannerTabView.swift
//  Tidy Crew
//
//  Bottom-nav tab 3. THE WEDGE. The AR room scanner that captures
//  dimensions + square footage + the .usdz file using ARKit +
//  RoomPlan + LiDAR.
//
//  Session 2b rewires the W4 spike to:
//   - Use the ScannerFlowState state machine (vs. scattered
//     @State booleans)
//   - Present the BuildingPickerSheet when the user taps
//     "Start Scan" (so they pick a building context first)
//   - Call POST /api/buildings/:id/measurements to save the
//     scan via the ScannerFlowState.saveMeasurement() method
//   - Display the recent scans list for the selected building
//   - Show the office view (lite per spec §3.3) for non-crew roles
//
//  Per-app-version: 2b (Session 2 of 3 for the M4 iOS Scanner
//  buildout, 2026-08-23).
//

import SwiftUI

struct ScannerTabView: View {
    let role: Role
    @EnvironmentObject var auth: AuthManager
    /// Session 2d — the offline-cache integration singleton.
    @EnvironmentObject var offlineCache: OfflineCacheIntegration

    /// The Scanner flow state. Shared across the Scanner tab +
    /// the various sheets that present the building picker +
    /// the save sheet. Created here as an @StateObject so the
    /// state persists across body re-renders.
    @StateObject private var flow = ScannerFlowState()

    var body: some View {
        NavigationStack {
            ZStack(alignment: .top) {
                RoleBasedView(role: role,
                    crew: { scannerContent },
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
            // The AR scanner full-screen overlay — shown when
            // phase == .scanning. The W4 spike's ARScannerView
            // already handles the full RoomCaptureViewController
            // lifecycle. The Session 2c onCapturedRoom callback
            // passes the raw CapturedRoom through to the flow
            // state so it can be exported + uploaded as .usdz.
            .fullScreenCover(isPresented: Binding(
                get: { flow.phase == .scanning },
                set: { newValue in if !newValue { /* ignore — handled by ARScannerView's onComplete */ } }
            )) {
                ARScannerView(
                    onComplete: { scanResult in
                        // ARScannerView already called onCapturedRoom
                        // synchronously before this closure runs (per
                        // the ARScannerView's completeWithResult logic).
                        // The flow state was updated in the
                        // onCapturedRoom closure below — we just need
                        // to transition the phase to [resultReady].
                        flow.didFinishScan(scanResult)
                    },
                    onCapturedRoom: { room in
                        // Stash the room so the post-save flow can
                        // export + upload the .usdz file (Session 2c).
                        // The room is stored as a separate @Published
                        // var (lastCapturedRoom) so it's available
                        // when saveMeasurement runs.
                        flow.lastCapturedRoom = room
                    }
                )
            }
            // The building picker sheet — shown when phase ==
            // .pickingBuilding.
            .sheet(isPresented: Binding(
                get: { flow.phase == .pickingBuilding },
                set: { newValue in if !newValue { flow.discard() } }
            )) {
                BuildingPickerSheet(flow: flow)
            }
            // The save sheet — shown when phase == .resultReady
            // or .saving.
            .sheet(isPresented: Binding(
                get: { flow.phase == .resultReady || flow.phase == .saving },
                set: { newValue in if !newValue { flow.discard() } }
            )) {
                SaveScanSheet(flow: flow)
            }
            // Sign-out cleanup.
            .onChange(of: auth.isSignedIn) { _, isSignedIn in
                if !isSignedIn {
                    flow.resetForSignOut()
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

    // MARK: - Crew content

    private var scannerContent: some View {
        ScrollView {
            VStack(spacing: 24) {
                statusHeader
                startScanButton
                if flow.buildingContext != nil {
                    buildingContextBadge
                    RecentScansList(flow: flow)
                }
            }
            .padding(.bottom, 32)
        }
    }

    /// Shows what building is selected + the loading state.
    private var statusHeader: some View {
        VStack(spacing: 8) {
            Image(systemName: "viewfinder")
                .font(.system(size: 56))
                .foregroundStyle(Color(red: 0.40, green: 0.20, blue: 0.60))

            if let buildingContext = flow.buildingContext {
                Text("Scanning")
                    .font(.headline)
                    .foregroundStyle(.secondary)
                Text(buildingContext.displayName)
                    .font(.title2.weight(.semibold))
                    .multilineTextAlignment(.center)
            } else {
                Text("AR Room Scanner")
                    .font(.title2.weight(.semibold))
                Text("Scan a room to capture dimensions and square footage. The measurement attaches to the building you pick.")
                    .font(.subheadline)
                    .foregroundStyle(.secondary)
                    .multilineTextAlignment(.center)
                    .padding(.horizontal, 32)
            }
        }
        .padding(.top, 16)
    }

    /// The "Start Scan" button. Always visible (per Session 2b
    /// plan §11 question 2 — matches the W4 spike's UX where the
    /// user can tap start without picking first; the picker is
    /// presented as a sheet).
    private var startScanButton: some View {
        Button {
            flow.startScan()
        } label: {
            Label(
                flow.buildingContext == nil ? "Start Scan" : "Scan this building",
                systemImage: "viewfinder"
            )
            .font(.headline)
            .frame(maxWidth: .infinity, minHeight: 56)
        }
        .buttonStyle(.borderedProminent)
        .tint(Color(red: 0.40, green: 0.20, blue: 0.60))
        .padding(.horizontal, 24)
        .disabled(flow.phase == .scanning || flow.phase == .saving)
    }

    /// Small badge that appears below the Start Scan button when
    /// a building is selected. Lets the user swap the building
    /// (re-opens the picker).
    private var buildingContextBadge: some View {
        HStack(spacing: 8) {
            Image(systemName: "building.2.fill")
                .foregroundStyle(Color(red: 0.40, green: 0.20, blue: 0.60))
            Text("Building: \(flow.buildingContext!.displayName)")
                .font(.subheadline)
                .lineLimit(1)
            Spacer()
            Button("Change") {
                flow.startScan()  // re-opens the picker
            }
            .font(.caption.weight(.semibold))
        }
        .padding(.horizontal, 16)
        .padding(.vertical, 12)
        .background(Color(white: 0.98))
        .clipShape(RoundedRectangle(cornerRadius: 10))
        .padding(.horizontal, 24)
    }

    // MARK: - Office view

    // v2 M4 Session 3 (2026-08-23) — office users CAN scan (not
    // "use the web" anymore). They pick a draft bid first (via
    // BidContextSheet), then run the scan as normal. The bid's
    // buildingId becomes the measurement's buildingId.
    private var officeView: some View {
        // The office view shows the same scannerContent as the
        // crew view, but it routes through BidContextSheet
        // instead of BuildingPickerSheet. We handle the sheet
        // presentation here so the office user sees the bid
        // picker on their first "Start Scan" tap.
        ZStack {
            scannerContent
                .sheet(isPresented: Binding(
                    get: { flow.phase == .pickingBuilding },
                    set: { newValue in if !newValue { /* handled by sheet */ } }
                )) {
                    // Office users get the BidContextSheet; crew
                    // users get the BuildingPickerSheet. We
                    // dispatch on the role here.
                    if role == .crew {
                        BuildingPickerSheet(flow: flow)
                    } else {
                        BidContextSheet(flow: flow)
                    }
                }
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
    ScannerTabView(role: .crew)
        .environmentObject(AuthManager())
}
