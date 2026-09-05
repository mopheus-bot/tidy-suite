//
//  NewBidWizardView.swift
//  Tidy Go
//
//  v2 M5 (2026-08-27) — multi-step wizard for the "New Bid" flow
//  in the Bid Generator tab. Per the 2026-08-27 pivot, the
//  scanner is no longer a top-level tab — it's a step INSIDE the
//  bid generation flow. This wizard collects:
//
//    1. (For MVP) skipped — the user picks the prospect/customer
//       in the existing BidEditView's customer picker. The wizard
//       focuses on the measurement source.
//    2. How the operator wants to capture measurements:
//       • Scan (open the AR scanner — the "wow" surface, requires
//         LiDAR on a real device; on simulator the user picks
//         Manual or Skip)
//       • Manual entry (type total sqft + optional surface
//         breakdown; for prospects whose space isn't on-site or
//         isn't LiDAR-scannable)
//       • Skip (no measurements — the bid shell is created with
//         empty areas; the operator will fill in the numbers
//         later, or pull them from the building's saved areas)
//    3. Hand off the result to the existing BidEditView (which
//       pre-fills the areas from the measurement) and let the
//       operator finish the bid.
//
//  The wizard is a sheet on top of the BidGeneratorTabView. When
//  it finishes, the parent dismisses the sheet + opens
//  BidEditView with the measurement's areas prefilled. The
//  prospect/customer association happens in BidEditView (the
//  existing customer picker) — the cold-call → bid → prospect
//  flow lands the bid on a prospect via the BidEditView's
//  customer picker (treating the prospect as the customer for
//  the bid's customerId; a follow-up adds explicit prospect
//  prefill).
//
//  Per-app-version: 7 (Tidy Go end-to-end bid generation, 2026-08-27).
//

import SwiftUI

struct NewBidWizardView: View {
    @Environment(\.dismiss) private var dismiss
    /// Called with the measurement + (for scan) the review
    /// state on completion. The parent (BidGeneratorTabView)
    /// dismisses this sheet + opens BidEditView with the
    /// prefilled areas. `scanResult = nil` = the operator
    /// cancelled (or the sheet was dismissed without choosing a
    /// source).
    ///
    /// v2 M4 iOS M5.2b (2026-09-04) — the second tuple element
    /// is the `ScanReviewState` from the post-scan review screen.
    /// nil for the manual and skip paths (no scan to review).
    /// The BidEdit's "Manage scanned items" sheet uses this
    /// state to re-open the review UI.
    let onComplete: (ScanResult?, ScanReviewState?) -> Void

    @State private var step: WizardStep = .chooseSource
    @State private var showScanner = false
    @State private var showManualEntry = false
    /// The scan result returned from AR. When non-nil, the review
    /// screen is shown next (fullScreenCover). When the review
    /// screen is dismissed with Continue, the review state is
    /// built and onComplete is called.
    @State private var scanResultForReview: ScanResult?
    /// The review state from the post-scan review. Used to
    /// bridge between the AR scan and the BidEdit's
    /// "Manage scanned items" sheet.
    @State private var reviewState: ScanReviewState?
    /// v2 M4 iOS M5.2c (2026-09-05) — the live bottom sheet
    /// model (per design doc §3.2). Shared between the AR
    /// scanner view (which pushes updates from RoomPlan
    /// delegates) and the LiveARSheet overlay. Created when the
    /// scanner is presented; cleared when the scan ends.
    @State private var liveSheetModel: LiveARSheetModel?

    enum WizardStep {
        /// The first (and for the MVP, only) step. The operator
        /// picks how to capture measurements.
        case chooseSource
    }

    var body: some View {
        NavigationStack {
            VStack(spacing: 24) {
                header
                sourceButtons
                Spacer()
                cancelButton
            }
            .padding(.horizontal, 24)
            .padding(.vertical, 16)
            .navigationTitle("New Bid")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .navigationBarLeading) {
                    Button("Cancel") {
                        onComplete(nil, nil)
                    }
                }
            }
        }
        // The AR scanner is presented as a fullScreenCover on top
        // of the wizard sheet. When it returns, we route to the
        // post-scan review screen (also fullScreenCover) so the
        // operator can check/uncheck what the scanner measured
        // before BidEdit opens. M5.2b (2026-09-04).
        .fullScreenCover(isPresented: $showScanner) {
            // v2 M4 iOS M5.2c — wrap the AR in a ZStack with the
            // live bottom sheet (per design doc §3.2). The model
            // is created here and shared with both the AR view
            // (which pushes updates) and the LiveARSheet overlay
            // (which renders them).
            let model = liveSheetModel ?? LiveARSheetModel()
            let _ = { liveSheetModel = model }()
            ARScannerSheetWrapper(model: model) { result in
                showScanner = false
                if let result = result {
                    DispatchQueue.main.async {
                        scanResultForReview = result
                    }
                } else {
                    DispatchQueue.main.async {
                        onComplete(nil, nil)
                    }
                }
            }
        }
        // v2 M4 iOS M5.2b (2026-09-04) — the post-scan review
        // screen. Routes AR → review → onComplete(scan, state).
        // Only shown for actual scans (manual + skip skip this).
        .fullScreenCover(item: $scanResultForReview) { result in
            // Build the review state once per scan; the same
            // instance is reused if the operator later opens
            // "Manage scanned items" from inside BidEdit.
            let state = reviewState ?? ScanReviewState(scanResult: result)
            // Cache the state in @State so a re-render doesn't
            // rebuild it (and lose the operator's toggles).
            let _ = { reviewState = state }()
            ScanReviewView(state: state, onContinue: {
                // Continue — pass the scan + the state to the
                // parent and dismiss the wizard.
                onComplete(result, state)
            }, presentedAsSheet: false)
        }
        // Manual entry is a sheet on top of the wizard sheet
        // (nested sheets are supported in iOS 14+). The sheet
        // calls back with the measurement on Save, or nil on
        // Cancel.
        .sheet(isPresented: $showManualEntry) {
            BidManualMeasurementView(onComplete: { result in
                showManualEntry = false
                DispatchQueue.main.async {
                    if let result = result {
                        // No review state for manual entry — the
                        // operator typed the values directly.
                        onComplete(result, nil)
                    }
                    // If result is nil (cancelled), the user stays
                    // on this wizard step. They can pick again or
                    // tap Cancel.
                }
            })
        }
    }

    // MARK: - Subviews

    private var header: some View {
        VStack(spacing: 8) {
            Image(systemName: "ruler")
                .font(.system(size: 48, weight: .semibold))
                .foregroundStyle(Color(red: 0.40, green: 0.20, blue: 0.60))
            Text("Capture measurements")
                .font(.title2.weight(.bold))
            Text("How do you want to measure the space for this bid?")
                .font(.subheadline)
                .foregroundStyle(.secondary)
                .multilineTextAlignment(.center)
        }
        .padding(.top, 16)
    }

    private var sourceButtons: some View {
        VStack(spacing: 12) {
            Button {
                showScanner = true
            } label: {
                sourceRow(
                    icon: "viewfinder",
                    title: "Scan with AR",
                    subtitle: "Walk around the space with the iPhone. Best on a Pro device with LiDAR.",
                    accent: true
                )
            }
            .buttonStyle(.plain)

            Button {
                showManualEntry = true
            } label: {
                sourceRow(
                    icon: "keyboard",
                    title: "Manual entry",
                    subtitle: "Type the total sqft + optional surface breakdown. Use when the space isn't on-site or isn't LiDAR-scannable.",
                    accent: false
                )
            }
            .buttonStyle(.plain)

            Button {
                // Skip — synthesize an empty ScanResult. The bid
                // form opens with empty areas; the operator will
                // fill in the numbers later or pull them from the
                // building's saved areas. No review state for the
                // skip path (nothing to review).
                let empty = ScanResult(
                    totalSqft: 0,
                    rooms: [],
                    surfaces: [],
                    wallCount: 0,
                    doorCount: 0,
                    windowCount: 0,
                    openingCount: 0,
                    capturedAt: Date(),
                    r2Key: nil
                )
                onComplete(empty, nil)
            } label: {
                sourceRow(
                    icon: "forward.fill",
                    title: "Skip for now",
                    subtitle: "Spin up a draft bid without measurements. Fill in the numbers later.",
                    accent: false
                )
            }
            .buttonStyle(.plain)
        }
    }

    private func sourceRow(
        icon: String,
        title: String,
        subtitle: String,
        accent: Bool
    ) -> some View {
        HStack(alignment: .top, spacing: 16) {
            Image(systemName: icon)
                .font(.system(size: 22))
                .frame(width: 44, height: 44)
                .foregroundStyle(accent ? .white : Color(red: 0.40, green: 0.20, blue: 0.60))
                .background(
                    accent
                        ? Color(red: 0.40, green: 0.20, blue: 0.60)
                        : Color(red: 0.40, green: 0.20, blue: 0.60).opacity(0.12)
                )
                .clipShape(RoundedRectangle(cornerRadius: 10))
            VStack(alignment: .leading, spacing: 4) {
                Text(title)
                    .font(.headline)
                    .foregroundStyle(accent ? .white : .primary)
                Text(subtitle)
                    .font(.caption)
                    .foregroundStyle(accent ? .white.opacity(0.85) : .secondary)
                    .fixedSize(horizontal: false, vertical: true)
            }
            Spacer()
        }
        .padding(16)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(
            RoundedRectangle(cornerRadius: 12)
                .fill(accent ? Color(red: 0.40, green: 0.20, blue: 0.60) : Color.clear)
        )
        .overlay(
            RoundedRectangle(cornerRadius: 12)
                .stroke(
                    accent
                        ? Color.clear
                        : Color(red: 0.40, green: 0.20, blue: 0.60).opacity(0.3),
                    lineWidth: accent ? 0 : 1.5
                )
        )
    }

    private var cancelButton: some View {
        Button("Cancel") {
            onComplete(nil, nil)
        }
        .font(.subheadline)
        .foregroundStyle(.secondary)
    }
}

// MARK: - ARScannerSheetWrapper

/// v2 M4 iOS M5.2c (2026-09-05) — hosts the AR scanner view +
/// the live bottom sheet overlay in a ZStack. The AR pushes
/// updates to the shared `LiveARSheetModel`; the overlay
/// renders them. The sheet is collapsed by default and
/// expandable by the operator (drag handle + tap on the
/// header). Sits at the bottom of the screen above the AR
/// view's safe area.
struct ARScannerSheetWrapper: View {
    @ObservedObject var model: LiveARSheetModel
    let onComplete: (ScanResult?) -> Void
    @State private var isSheetExpanded = false

    var body: some View {
        ZStack(alignment: .bottom) {
            // The AR scanner fills the full screen. The live
            // model is passed in so RoomPlan delegates push
            // updates directly to it.
            ARScannerView(onComplete: onComplete, liveSheetModel: model)
                .ignoresSafeArea()
            // The live bottom sheet — sits at the bottom, above
            // the AR's safe area. The AR's custom Done button
            // is at the top; the sheet doesn't occlude it.
            LiveARSheet(model: model, isExpanded: $isSheetExpanded)
                .padding(.bottom, 24)
        }
    }
}

#Preview {
    NewBidWizardView { _, _ in }
}
