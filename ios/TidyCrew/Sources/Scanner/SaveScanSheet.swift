//
//  SaveScanSheet.swift
//  Tidy Crew
//
//  The sheet shown when the Scanner flow is in [resultReady].
//  Displays the scan result + a notes field + a placeholder
//  photo button (Session 2c wires the camera) + the Save +
//  Discard actions.
//
//  Save flow: POST /api/buildings/:id/measurements via the
//  ScannerFlowState.saveMeasurement() method. On success the
//  flow transitions to [saved] (success toast). On failure the
//  flow stays on [resultReady] with the error inline.
//
//  Per-app-version: 2b.
//

import SwiftUI

struct SaveScanSheet: View {
    @ObservedObject var flow: ScannerFlowState
    @Environment(\.dismiss) private var dismiss

    /// Local copy of the notes so the user can edit before save.
    /// Synced back to the flow's pendingScan.notes on Save tap.
    @State private var notes: String = ""
    @State private var didLoadInitialNotes: Bool = false

    var body: some View {
        NavigationStack {
            ScrollView {
                VStack(spacing: 24) {
                    if let pendingScan = flow.pendingScan {
                        resultCard(pendingScan: pendingScan)
                    }

                    notesSection

                    photosSection

                    if let error = flow.saveError {
                        errorBanner(message: error)
                    }

                    actionButtons
                }
                .padding(.horizontal, 24)
                .padding(.vertical, 16)
            }
            .navigationTitle("Save scan")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button("Discard") {
                        flow.discard()
                        dismiss()
                    }
                }
            }
            .onAppear {
                // Sync the initial notes from the pending scan.
                if !didLoadInitialNotes, let pendingScan = flow.pendingScan {
                    notes = pendingScan.notes
                    didLoadInitialNotes = true
                }
            }
        }
    }

    // MARK: - Result card

    private func resultCard(pendingScan: PendingScan) -> some View {
        VStack(alignment: .leading, spacing: 16) {
            // Building context header.
            if let buildingContext = flow.buildingContext {
                VStack(alignment: .leading, spacing: 2) {
                    Text("Scanning")
                        .font(.caption)
                        .foregroundStyle(.secondary)
                        .textCase(.uppercase)
                    Text(buildingContext.displayName)
                        .font(.title3.weight(.semibold))
                }
            }

            Divider()

            // The big sqft number — the "wow" headline of the scan.
            VStack(alignment: .leading, spacing: 4) {
                Text("\(Int(pendingScan.scanResult.totalSqft))")
                    .font(.system(size: 56, weight: .bold, design: .rounded))
                    .foregroundStyle(Color(red: 0.40, green: 0.20, blue: 0.60))
                Text("square feet")
                    .font(.subheadline)
                    .foregroundStyle(.secondary)
            }

            // Surface breakdown.
            if !pendingScan.scanResult.surfaces.isEmpty {
                VStack(alignment: .leading, spacing: 8) {
                    Text("Surfaces")
                        .font(.caption.weight(.semibold))
                        .foregroundStyle(.secondary)
                        .textCase(.uppercase)
                    ForEach(pendingScan.scanResult.surfaces, id: \.category) { surface in
                        HStack {
                            Text(surface.category.capitalized)
                                .font(.subheadline)
                            Spacer()
                            Text("\(Int(surface.sqft)) sqft")
                                .font(.subheadline)
                                .foregroundStyle(.secondary)
                        }
                    }
                }
            }
        }
        .padding(20)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(Color(red: 0.40, green: 0.20, blue: 0.60).opacity(0.08))
        .clipShape(RoundedRectangle(cornerRadius: 16))
    }

    // MARK: - Notes section

    private var notesSection: some View {
        VStack(alignment: .leading, spacing: 8) {
            Text("Notes")
                .font(.caption.weight(.semibold))
                .foregroundStyle(.secondary)
                .textCase(.uppercase)
            TextField("Add notes for the office (optional)", text: $notes, axis: .vertical)
                .lineLimit(3...8)
                .padding(12)
                .background(Color(white: 0.96))
                .clipShape(RoundedRectangle(cornerRadius: 10))
        }
    }

    // MARK: - Photos section

    @State private var showingCamera: Bool = false

    private var photosSection: some View {
        VStack(alignment: .leading, spacing: 8) {
            HStack {
                Text("Photos")
                    .font(.caption.weight(.semibold))
                    .foregroundStyle(.secondary)
                    .textCase(.uppercase)
                Spacer()
                Text("\(flow.pendingPhotos.count)/5")
                    .font(.caption2)
                    .foregroundStyle(.tertiary)
            }

            // Thumbnail grid (1 photo per row for now; future polish
            // can do a 2- or 3-column grid). Each thumbnail has a
            // delete button overlay.
            if !flow.pendingPhotos.isEmpty {
                ScrollView(.horizontal, showsIndicators: false) {
                    HStack(spacing: 8) {
                        ForEach(flow.pendingPhotos, id: \.localId) { photo in
                            PhotoThumbnail(
                                photo: photo,
                                onDelete: {
                                    flow.removePhoto(localId: photo.localId)
                                }
                            )
                        }
                    }
                    .padding(.vertical, 4)
                }
            }

            Button {
                showingCamera = true
            } label: {
                HStack {
                    Image(systemName: "camera")
                    Text(flow.pendingPhotos.isEmpty ? "Add photo" : "Add another photo")
                    Spacer()
                    Image(systemName: "chevron.right")
                        .font(.system(size: 12))
                        .foregroundStyle(.tertiary)
                }
                .padding(16)
                .frame(maxWidth: .infinity)
                .background(Color(white: 0.96))
                .clipShape(RoundedRectangle(cornerRadius: 10))
            }
            .disabled(flow.pendingPhotos.count >= 5)

            if flow.pendingPhotos.count >= 5 {
                Text("Maximum 5 photos per scan.")
                    .font(.caption2)
                    .foregroundStyle(.tertiary)
            }
        }
        .sheet(isPresented: $showingCamera) {
            CameraCaptureSheet { result in
                switch result {
                case .captured(let photo):
                    let pending = PendingScan.PendingPhoto(
                        localId: UUID().uuidString,
                        capturedAt: photo.capturedAt,
                        lat: photo.lat,
                        lng: photo.lng,
                        jpegData: photo.jpegData,
                        width: photo.width,
                        height: photo.height
                    )
                    flow.addPhoto(pending)
                case .cancelled:
                    break  // user backed out, nothing to do
                case .failed(let error):
                    flow.saveError = error.localizedDescription
                }
            }
        }
    }

    // MARK: - Action buttons

    private var actionButtons: some View {
        VStack(spacing: 12) {
            Button {
                // Sync the local notes back to the flow's notes field
                // + kick off the save. The ScannerFlowState will read
                // `flow.notes` when building the measurement payload.
                flow.notes = notes
                Task {
                    await flow.saveMeasurement()
                    // After save, dismiss the sheet (the flow is
                    // either in [saved] — toast shown — or back in
                    // [resultReady] with an inline error).
                    if flow.phase == .saved {
                        dismiss()
                    }
                }
            } label: {
                if flow.phase == .saving {
                    HStack {
                        ProgressView()
                            .tint(.white)
                        Text("Saving…")
                    }
                    .frame(maxWidth: .infinity, minHeight: 56)
                } else {
                    Text("Save scan")
                        .font(.headline)
                        .frame(maxWidth: .infinity, minHeight: 56)
                }
            }
            .buttonStyle(.borderedProminent)
            .tint(Color(red: 0.40, green: 0.20, blue: 0.60))
            .disabled(flow.phase == .saving || flow.pendingScan == nil)

            Button("Discard") {
                flow.discard()
                dismiss()
            }
            .foregroundStyle(.red)
            .disabled(flow.phase == .saving)
        }
        .padding(.top, 8)
    }

    // MARK: - Error banner

    private func errorBanner(message: String) -> some View {
        HStack(alignment: .top, spacing: 12) {
            Image(systemName: "exclamationmark.triangle.fill")
                .foregroundStyle(.orange)
            Text(message)
                .font(.callout)
                .foregroundStyle(.primary)
            Spacer()
        }
        .padding(12)
        .background(Color.orange.opacity(0.12))
        .clipShape(RoundedRectangle(cornerRadius: 10))
    }
}

// MARK: - PhotoThumbnail

/// A single photo thumbnail in the SaveScanSheet's photo strip.
/// Renders the JPEG as a thumbnail + a delete button overlay.
/// Session 2c — part of the Add Photo flow.
struct PhotoThumbnail: View {
    let photo: PendingScan.PendingPhoto
    let onDelete: () -> Void

    var body: some View {
        ZStack(alignment: .topTrailing) {
            // The thumbnail image. UIImage(data:) decodes the JPEG
            // for display. 80×80pt is the iOS standard "grid
            // thumbnail" size.
            if let uiImage = UIImage(data: photo.jpegData) {
                Image(uiImage: uiImage)
                    .resizable()
                    .scaledToFill()
                    .frame(width: 80, height: 80)
                    .clipShape(RoundedRectangle(cornerRadius: 8))
            } else {
                // Fallback if the JPEG fails to decode (corrupted
                // bytes, etc.). Should never happen in practice.
                RoundedRectangle(cornerRadius: 8)
                    .fill(Color.secondary.opacity(0.2))
                    .frame(width: 80, height: 80)
                    .overlay(
                        Image(systemName: "exclamationmark.triangle")
                            .foregroundStyle(.orange)
                    )
            }

            // Delete button (small × in the top-right corner).
            Button(action: onDelete) {
                Image(systemName: "xmark.circle.fill")
                    .font(.system(size: 18))
                    .foregroundStyle(.white)
                    .background(Color.black.opacity(0.5))
                    .clipShape(Circle())
            }
            .padding(4)
        }
    }
}
