//
//  CustomerListView.swift
//  Tidy Go
//
//  **v8 (2026-08-27): the list-view portion of this file was
//  removed.** The customers list now lives in `PipelineTabView.swift`
//  (as `CustomersListSection`), where it's a child of the
//  parent NavigationStack. The list view, the per-row
//  `CustomerRow`, and the shared `EmptyStateView` /
//  `ErrorStateView` were relocated:
//    - The list → `PipelineTabView.swift` (CustomersListSection +
//      CustomerRow).
//    - Empty/error views → `Sources/Components/EmptyStateView.swift`.
//
//  This file now contains `CustomerEditView` (the add/edit sheet,
//  opened by the customer detail page) and `CustomerDetailView`
//  (the form-style detail page that links from the Pipeline
//  tab's Customers list). Both are unchanged from v7.
//
//  **Future file rename (deferred):** the file name
//  `CustomerListView.swift` is now misleading — it no longer
//  contains a list view. Rename to `CustomerDetailView.swift`
//  + `CustomerEditView.swift` in a future polish. Out of scope
//  for v8.
//

import SwiftUI

// MARK: - Add / Edit sheet

struct CustomerEditView: View {
    @Environment(\.dismiss) private var dismiss
    /// When non-nil, the form is in EDIT mode: all fields are
    /// pre-filled from this customer, the title reads "Edit
    /// Customer", and Save calls PATCH instead of POST. When nil,
    /// the form is in CREATE mode: empty fields + POST.
    let editing: Customer?
    let onSaved: (Customer) -> Void

    @State private var name = ""
    @State private var address = ""
    @State private var contactName = ""
    @State private var contactEmail = ""
    @State private var contactPhone = ""
    @State private var notes = ""
    @State private var taxExempt = false
    @State private var isSaving = false
    @State private var saveError: String?

    private var isEditing: Bool { editing != nil }

    var body: some View {
        NavigationStack {
            Form {
                Section("Customer") {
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
                Section {
                    Toggle("Tax-exempt", isOn: $taxExempt)
                } footer: {
                    Text("Tax-exempt customers have their bids forced to a 0% tax rate.")
                }
                if let error = saveError {
                    Section {
                        Text(error)
                            .foregroundColor(.red)
                            .font(.callout)
                    }
                }
            }
            .navigationTitle(isEditing ? "Edit Customer" : "New Customer")
            .navigationBarTitleDisplayMode(.inline)
            .onAppear {
                // Pre-fill the form once when the sheet opens. Using
                // onAppear (not the State initializer) so a re-render
                // doesn't blow away the operator's in-progress edits.
                guard let c = editing, name.isEmpty else { return }
                name = c.name
                address = c.address ?? ""
                contactName = c.contactName ?? ""
                contactEmail = c.contactEmail ?? ""
                contactPhone = c.contactPhone ?? ""
                notes = c.notes ?? ""
                taxExempt = c.taxExempt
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
                // Edit mode: PATCH only the fields the operator
                // touched. nil = "leave unchanged"; "" = "clear
                // (we coerce nil for empty strings so the backend
                // doesn't overwrite a value with empty)."
                let payload = UpdateCustomerPayload(
                    name: trimmedName,
                    address: address.isEmpty ? nil : address,
                    contactName: contactName.isEmpty ? nil : contactName,
                    contactEmail: contactEmail.isEmpty ? nil : contactEmail,
                    contactPhone: contactPhone.isEmpty ? nil : contactPhone,
                    notes: notes.isEmpty ? nil : notes,
                    taxExempt: taxExempt
                )
                _ = try await TidyAPIClient.shared.updateCustomer(id: existing.id, payload: payload)
                // Re-fetch so the parent list sees the updated
                // timestamps + any backend-side normalization.
                let refreshed = try await TidyAPIClient.shared.customer(id: existing.id)
                onSaved(refreshed)
            } else {
                // Create mode: POST.
                let payload = CreateCustomerPayload(
                    name: trimmedName,
                    address: address.isEmpty ? nil : address,
                    contactName: contactName.isEmpty ? nil : contactName,
                    contactEmail: contactEmail.isEmpty ? nil : contactEmail,
                    contactPhone: contactPhone.isEmpty ? nil : contactPhone,
                    notes: notes.isEmpty ? nil : notes,
                    taxExempt: taxExempt
                )
                let customer = try await TidyAPIClient.shared.createCustomer(payload)
                onSaved(customer)
            }
            dismiss()
        } catch {
            saveError = (error as? APIError)?.message ?? error.localizedDescription
        }
    }
}

// MARK: - Detail

struct CustomerDetailView: View {
    @Environment(\.dismiss) private var dismiss
    let customer: Customer
    let onChange: () -> Void

    @State private var showEdit = false
    @State private var showDeleteConfirm = false
    @State private var isDeleting = false

    var body: some View {
        Form {
            Section {
                LabeledContent("Name", value: customer.name)
                if let address = customer.address, !address.isEmpty {
                    LabeledContent("Address", value: address)
                }
            }
            Section("Contact") {
                if let contactName = customer.contactName, !contactName.isEmpty {
                    LabeledContent("Name", value: contactName)
                }
                if let contactEmail = customer.contactEmail, !contactEmail.isEmpty {
                    LabeledContent("Email", value: contactEmail)
                }
                if let contactPhone = customer.contactPhone, !contactPhone.isEmpty {
                    LabeledContent("Phone", value: contactPhone)
                }
                if customer.contactName == nil && customer.contactEmail == nil && customer.contactPhone == nil {
                    Text("No contact info on file")
                        .foregroundColor(.secondary)
                        .italic()
                }
            }
            if let notes = customer.notes, !notes.isEmpty {
                Section("Notes") {
                    Text(notes)
                }
            }
            Section("Tax") {
                LabeledContent("Tax-exempt") {
                    Image(systemName: customer.taxExempt ? "checkmark.circle.fill" : "circle")
                        .foregroundColor(customer.taxExempt ? .green : .secondary)
                }
            }
            Section {
                Button("Edit") { showEdit = true }
                Button("Delete", role: .destructive) { showDeleteConfirm = true }
            }
        }
        .navigationTitle(customer.name)
        .navigationBarTitleDisplayMode(.inline)
        .toolbar {
            ToolbarItem(placement: .navigationBarTrailing) {
                Button("Edit") { showEdit = true }
            }
        }
        .sheet(isPresented: $showEdit) {
            CustomerEditView(editing: customer) { _ in onChange() }
        }
        .alert("Delete \(customer.name)?", isPresented: $showDeleteConfirm) {
            Button("Delete", role: .destructive) {
                Task { await deleteCustomer() }
            }
            Button("Cancel", role: .cancel) { }
        } message: {
            Text("This can't be undone. The customer can only be deleted if it has no bids or invoices.")
        }
        .overlay {
            if isDeleting {
                ProgressView()
                    .padding()
                    .background(.regularMaterial)
                    .cornerRadius(8)
            }
        }
    }

    private func deleteCustomer() async {
        isDeleting = true
        defer { isDeleting = false }
        do {
            try await TidyAPIClient.shared.deleteCustomer(id: customer.id)
            onChange()
            dismiss()
        } catch {
            // Surface as a brief alert. For the MVP, just print to console.
            print("Failed to delete customer: \(error)")
        }
    }
}
