//
//  EmptyStateView.swift
//  Tidy Go
//
//  Shared empty + error state views. Used by the Pipeline tab's
//  Prospects/Customers sections, the Bid Generator's drafts list,
//  the Communications tab, and any other list view that needs
//  graceful "nothing here yet" or "something broke" UI.
//
//  Extracted to `Sources/Components/` in Tidy Go v8 (2026-08-27)
//  from the old `CustomerListView.swift`, where they originally
//  lived (alongside the now-removed CustomerListView).
//

import SwiftUI

/// A centered "nothing here yet" state. Used by lists with zero
/// rows (no data yet) and zero matches (a search query that
/// filters everything out). Pass a systemImage + a title + a
/// message — the view handles layout, padding, and color
/// (secondary foreground for the message).
struct EmptyStateView: View {
    let title: String
    let message: String
    let systemImage: String

    var body: some View {
        VStack(spacing: 16) {
            Image(systemName: systemImage)
                .font(.system(size: 48))
                .foregroundColor(.secondary)
            Text(title)
                .font(.title3.weight(.semibold))
            Text(message)
                .font(.subheadline)
                .foregroundColor(.secondary)
                .multilineTextAlignment(.center)
                .padding(.horizontal, 32)
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity)
    }
}

/// A centered "something broke" state with a retry button. Used
/// when an API load fails AND the list is empty (subsequent
/// refreshes are silent; this only shows on first-load failure).
struct ErrorStateView: View {
    let message: String
    let onRetry: () -> Void

    var body: some View {
        VStack(spacing: 16) {
            Image(systemName: "exclamationmark.triangle.fill")
                .font(.system(size: 40))
                .foregroundColor(.orange)
            Text("Something went wrong")
                .font(.headline)
            Text(message)
                .font(.subheadline)
                .foregroundColor(.secondary)
                .multilineTextAlignment(.center)
                .padding(.horizontal, 32)
            Button("Try again", action: onRetry)
                .buttonStyle(.borderedProminent)
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity)
    }
}
