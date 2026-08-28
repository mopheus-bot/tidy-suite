//
//  ProspectListView.swift
//  Tidy Go
//
//  **v8 (2026-08-27): the list-view portion of this file was
//  removed.** The prospects list now lives in `PipelineTabView.swift`
//  (as `ProspectsListSection`), where it's a child of the
//  parent NavigationStack (the v7 layout had each list owning
//  its own NavigationStack inside a `safeAreaInset` segmented
//  control — that occluded the inner nav bar and hid the
//  toolbar). This file now contains ONLY `ProspectEditView`,
//  the add/edit sheet opened by the Pipeline tab's "+ Add
//  Prospect" FAB and by `ProspectDetailView`.
//
//  Kept as a separate file (rather than inlined into
//  PipelineTabView) so the add/edit form's ~120 lines don't
//  bloat the tab view. The form is unchanged from v7 — same
//  fields (name, address, contact name, contact email, contact
//  phone, notes), same create vs. patch semantics, same error
//  surface.
//

import SwiftUI

// MARK: - Add / Edit sheet

struct ProspectEditView: View {
    @Environment(\.dismiss) private var dismiss
    /// When non-nil, the form is in EDIT mode: pre-filled from
    /// this prospect, title reads "Edit Prospect", Save calls PATCH.
    /// When nil, the form is in CREATE mode.
    let editing: Prospect?
    let onSaved: (Prospect) -> Void

    @State private var name = ""
    @State private var address = ""
    @State private var contactName = ""
    @State private var contactEmail = ""
    @State private var contactPhone = ""
    @State private var notes = ""
    @State private var isSaving = false
    @State private var saveError: String?

    private var isEditing: Bool { editing != nil }

    var body: some View {
        NavigationStack {
            Form {
                Section("Prospect") {
                    TextField("Name (required)", text: $name)
                        .textInputAutocapitalization(.words)
                    TextField("Address", text: $address, axis: .vertical)
                        .lineLimit(1...3)
                }
                Section("Contact") {
                    TextField("Contact name", text: $contactName)
                        .textInputAutocapitalization(.words)
                    TextField("Email", text: $contactEmail)
                        .keyboardType(.emailAddress)
                        .textInputAutocapitalization(.never)
                        .autocorrectionDisabled()
                    TextField("Phone", text: $contactPhone)
                        .keyboardType(.phonePad)
                }
                Section("Notes") {
                    TextField("Notes", text: $notes, axis: .vertical)
                        .lineLimit(2...5)
                }
                if let error = saveError {
                    Section {
                        Text(error)
                            .foregroundColor(.red)
                            .font(.callout)
                    }
                }
            }
            .navigationTitle(isEditing ? "Edit Prospect" : "New Prospect")
            .navigationBarTitleDisplayMode(.inline)
            .onAppear {
                // Pre-fill the form once when the sheet opens.
                guard let p = editing, name.isEmpty else { return }
                name = p.name
                address = p.address ?? ""
                contactName = p.contactName ?? ""
                contactEmail = p.contactEmail ?? ""
                contactPhone = p.contactPhone ?? ""
                notes = p.notes ?? ""
            }
            .toolbar {
                ToolbarItem(placement: .navigationBarLeading) {
                    Button("Cancel") { dismiss() }
                        .disabled(isSaving)
                }
                ToolbarItem(placement: .navigationBarTrailing) {
                    Button("Save") {
                        Task { await save() }
                    }
                    .disabled(name.trimmingCharacters(in: .whitespaces).isEmpty || isSaving)
                }
            }
            .overlay {
                if isSaving {
                    ProgressView()
                        .padding()
                        .background(.regularMaterial)
                        .cornerRadius(8)
                }
            }
        }
    }

    private func save() async {
        isSaving = true
        defer { isSaving = false }
        saveError = nil
        let trimmedName = name.trimmingCharacters(in: .whitespaces)
        do {
            if let existing = editing {
                let payload = UpdateProspectPayload(
                    name: trimmedName,
                    address: address.isEmpty ? nil : address,
                    contactName: contactName.isEmpty ? nil : contactName,
                    contactEmail: contactEmail.isEmpty ? nil : contactEmail,
                    contactPhone: contactPhone.isEmpty ? nil : contactPhone,
                    notes: notes.isEmpty ? nil : notes
                )
                _ = try await TidyAPIClient.shared.updateProspect(id: existing.id, payload: payload)
                let refreshed = try await TidyAPIClient.shared.prospect(id: existing.id)
                onSaved(refreshed)
            } else {
                let payload = CreateProspectPayload(
                    name: trimmedName,
                    address: address.isEmpty ? nil : address,
                    contactName: contactName.isEmpty ? nil : contactName,
                    contactEmail: contactEmail.isEmpty ? nil : contactEmail,
                    contactPhone: contactPhone.isEmpty ? nil : contactPhone,
                    notes: notes.isEmpty ? nil : notes
                )
                let prospect = try await TidyAPIClient.shared.createProspect(payload: payload)
                onSaved(prospect)
            }
            dismiss()
        } catch {
            saveError = (error as? APIError)?.message ?? error.localizedDescription
        }
    }
}
