//
//  BidEditView.swift
//  Tidy Go
//
//  The new-bid form. The heart of the Tidy Go MVP.
//
//  Flow:
//   1. Operator picks a customer (from /api/customers).
//   2. Operator picks a building (filtered by the customer; from
//      /api/buildings). Picking a building pre-fills the area
//      list with that building's saved areas.
//   3. Operator edits the bid title + optional subtitle.
//   4. Operator picks a price profile (default pre-selected; from
//      /api/profiles) + visits per month.
//   5. Operator edits the area list (add/remove rows; each row is
//      a name + sqft + optional task).
//   6. The form re-calls POST /api/bids/calculate whenever the
//      operator changes a meaningful field (profile, building,
//      areas, visits). The "Preview" section shows the live total
//      + per-area breakdown.
//   7. Operator taps Save → POST /api/bids → on success, dismiss
//      the sheet + refresh the parent Bids list.
//
//  Errors are surfaced inline (the relevant field's section
//  shows the error message) so the operator can fix the issue
//  without losing their work.
//
//  Per-app-version: 5 (Tidy Go MVP, 2026-08-27).
//

import SwiftUI

struct BidEditView: View {
    @Environment(\.dismiss) private var dismiss
    let customers: [Customer]
    /// When non-nil, the form is in EDIT mode: every field is
    /// pre-filled from this bid (title, subtitle, customer,
    /// building, profile, visits, areas), the title reads
    /// "Edit Bid", and Save calls PATCH /api/bids/:id instead of
    /// POST /api/bids. When nil, the form is in CREATE mode:
    /// empty fields + POST. The optional prefill* parameters
    /// are still honored in create mode (they support the
    /// "create from building" and "create from scan" flows
    /// that open this sheet with a pre-populated context).
    let editing: BidFull?
    let prefillCustomerId: String?
    let prefillBuildingId: String?
    let prefillAreas: [BidAreaPayload]
    /// v2 M5 (2026-08-28) — the scan that triggered this form
    /// (if any). The form renders a read-only banner at the top
    /// of the Areas section showing what the scan actually
    /// captured (sqft + room/surface/wall/door/window counts),
    /// and seeds a single "Total" area row from `totalSqft` when
    /// no surfaces came through — so a walls-only scan no longer
    /// leaves the form completely empty.
    let prefillFromScan: ScanResult?
    /// v2 M4 iOS M5.2b (2026-09-04) — the post-scan review state
    /// from the wizard. When non-nil, the Areas section shows a
    /// "Manage scanned items" button that re-opens the review
    /// screen as a sheet (toggles made in the sheet update this
    /// same state in real time). The prefill is already filtered
    /// by `includedIds` in BidGeneratorTabView; this view doesn't
    /// re-filter — it just shows the button + sheet.
    let prefillFromReview: ScanReviewState?
    let onSaved: (BidFull) -> Void

    // Form state
    @State private var title: String = ""
    @State private var coverSubtitle: String = ""
    @State private var customerId: String? = nil
    @State private var buildingId: String? = nil
    @State private var profileId: String? = nil  // set when profiles load (or editing bid)
    @State private var visitsPerMonth: Int = 1
    @State private var areas: [AreaRowState] = [AreaRowState()]
    @State private var hasPreFilled = false

    // Loaded state
    @State private var buildings: [BuildingFull] = []
    @State private var profiles: [PriceProfile] = []
    @State private var calculation: BidCalculation?
    @State private var calcError: String?

    // UI state
    @State private var isLoadingBuilding = false
    @State private var isCalculating = false
    @State private var isSaving = false
    @State private var saveError: String?
    /// v2 M4 iOS M5.2b (2026-09-04) — toggles the "Manage
    /// scanned items" sheet (the post-scan review screen,
    /// re-opened as a sheet from inside the bid form). The
    /// state is the SAME `ScanReviewState` instance passed in
    /// from the wizard, so toggles update the same data the
    /// bid form reads.
    @State private var showReviewSheet = false

    private var isEditing: Bool { editing != nil }

    var body: some View {
        NavigationStack {
            Form {
                titleSection
                customerSection
                buildingSection
                profileSection
                areasSection
                previewSection
                if let error = saveError {
                    Section {
                        Text(error)
                            .foregroundColor(.red)
                            .font(.callout)
                    }
                }
            }
            .navigationTitle(isEditing ? "Edit Bid" : "New Bid")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .navigationBarLeading) {
                    Button("Cancel") { dismiss() }
                        .disabled(isSaving)
                }
                ToolbarItem(placement: .navigationBarTrailing) {
                    Button("Save") {
                        Task { await save() }
                    }
                    .disabled(!isFormValid || isSaving)
                }
            }
            .task {
                await loadInitial()
            }
            // v2 M4 iOS M5.2b (2026-09-04) — the "Manage scanned
            // items" sheet. Re-opens the post-scan review screen
            // so the operator can toggle items in/out from inside
            // the bid form. Shares state with the post-scan
            // review (same ScanReviewState instance).
            .sheet(isPresented: $showReviewSheet) {
                if let review = prefillFromReview {
                    ScanReviewView(state: review, onContinue: {
                        showReviewSheet = false
                    }, presentedAsSheet: true)
                }
            }
            .onChange(of: profileId) { _, _ in Task { await calculate() } }
            .onChange(of: buildingId) { _, _ in
                Task {
                    // Don't reload building areas in edit mode — the
                    // operator's edits to the area list would be
                    // clobbered by the building's saved areas.
                    if !isEditing {
                        await loadBuildingAreas()
                    }
                    await calculate()
                }
            }
            .onChange(of: visitsPerMonth) { _, _ in Task { await calculate() } }
            .onChange(of: areas) { _, _ in Task { await calculate() } }
        }
    }

    // MARK: - Sections

    private var titleSection: some View {
        Section("Title") {
            TextField("Bid title (required)", text: $title)
                .textInputAutocapitalization(.words)
            TextField("Subtitle (optional)", text: $coverSubtitle)
        }
    }

    private var customerSection: some View {
        Section("Customer") {
            Picker("Customer", selection: $customerId) {
                Text("None").tag(String?.none)
                ForEach(customers) { c in
                    Text(c.name).tag(String?.some(c.id))
                }
            }
            .onChange(of: customerId) { _, newId in
                // Reset the building picker when the customer changes.
                buildingId = nil
                buildings = []
                Task { await loadBuildings(customerId: newId) }
            }
        }
    }

    private var buildingSection: some View {
        Section("Building") {
            if customerId == nil {
                Text("Pick a customer first")
                    .foregroundColor(.secondary)
                    .italic()
            } else if isLoadingBuilding {
                ProgressView()
            } else {
                Picker("Building", selection: $buildingId) {
                    Text("None").tag(String?.none)
                    ForEach(buildings) { b in
                        Text(b.name).tag(String?.some(b.id))
                    }
                }
            }
        }
    }

    private var profileSection: some View {
        Section("Pricing") {
            Picker("Profile", selection: $profileId) {
                ForEach(profiles) { p in
                    Text(p.isDefault ? "\(p.name) (default)" : p.name)
                        .tag(String?.some(p.id))
                }
            }
            Stepper("Visits per month: \(visitsPerMonth)", value: $visitsPerMonth, in: 1...30)
        }
    }

    private var areasSection: some View {
        Section("Areas") {
            // v2 M5 (2026-08-28) — scan-summary banner. Shows what
            // the AR scan actually captured so the operator always
            // knows where the prefilled areas came from (and can
            // see the non-floor counts even when the form has no
            // per-surface rows to prefill).
            if let scan = prefillFromScan {
                scanSummaryBanner(scan: scan)
            }
            // v2 M4 iOS M5.2b (2026-09-04) — "Manage scanned
            // items" button. Re-opens the post-scan review as a
            // sheet so the operator can toggle items in/out of
            // the prefill from inside the bid form. The sheet
            // shares state with the original post-scan review.
            if let review = prefillFromReview {
                if !review.excludedIds.isEmpty {
                    excludedItemsPrompt(review: review)
                }
                manageScannedItemsButton
            }
            ForEach($areas) { $area in
                AreaEditorRow(area: $area)
            }
            .onDelete { indices in
                areas.remove(atOffsets: indices)
            }
            Button {
                areas.append(AreaRowState())
            } label: {
                Label("Add area", systemImage: "plus.circle")
            }
        }
    }

    /// v2 M4 iOS M5.2b (2026-09-04) — the "Manage scanned
    /// items" button. Shows the current included/excluded
    /// counts in the subtitle so the operator knows what
    /// they'll be editing. Tap to re-open the review sheet.
    @ViewBuilder
    private var manageScannedItemsButton: some View {
        if let review = prefillFromReview {
            Button {
                showReviewSheet = true
            } label: {
                HStack(spacing: 8) {
                    Image(systemName: "list.bullet.rectangle")
                        .foregroundStyle(Color(red: 0.40, green: 0.20, blue: 0.60))
                    VStack(alignment: .leading, spacing: 2) {
                        Text("Manage scanned items")
                            .font(.subheadline.weight(.medium))
                            .foregroundStyle(.primary)
                        Text("\(review.includedIds.count) included · \(review.excludedIds.count) excluded")
                            .font(.caption)
                            .foregroundStyle(.secondary)
                    }
                    Spacer()
                    Image(systemName: "chevron.right")
                        .font(.caption)
                        .foregroundStyle(.tertiary)
                }
            }
        }
    }

    /// v2 M4 iOS M5.2c (2026-09-05) — the "X items excluded"
    /// prompt. Count-based version of the design doc §6 audit
    /// prompt (the $ value requires M5.3's per-attribute
    /// pricing — deferred). Appears in the Areas section when
    /// the operator has excluded at least one item from the
    /// review. Tapping "Review excluded" re-opens the review
    /// sheet so the operator can re-include items.
    @ViewBuilder
    private func excludedItemsPrompt(review: ScanReviewState) -> some View {
        let count = review.excludedIds.count
        VStack(alignment: .leading, spacing: 6) {
            HStack(spacing: 8) {
                Image(systemName: "minus.circle.fill")
                    .foregroundStyle(.orange)
                VStack(alignment: .leading, spacing: 2) {
                    Text("\(count) item\(count == 1 ? "" : "s") excluded from this bid")
                        .font(.subheadline.weight(.medium))
                    Text("Tap \"Review excluded\" below to re-include items if needed.")
                        .font(.caption)
                        .foregroundStyle(.secondary)
                }
            }
        }
        .padding(10)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(
            RoundedRectangle(cornerRadius: 10)
                .fill(Color.orange.opacity(0.08))
        )
    }

    /// Read-only summary of what the AR scan captured. Rendered
    /// at the top of the Areas section when this form was opened
    /// from a scan. The headline number is `totalSqft`; the
    /// sub-line lists per-category counts so a walls-only scan
    /// (where totalSqft is 0) still shows the operator that the
    /// scan happened.
    private func scanSummaryBanner(scan: ScanResult) -> some View {
        VStack(alignment: .leading, spacing: 6) {
            HStack(spacing: 8) {
                Image(systemName: "viewfinder")
                    .foregroundStyle(Color(red: 0.40, green: 0.20, blue: 0.60))
                Text("Scanned")
                    .font(.subheadline.weight(.semibold))
                Spacer()
                Text("\(Int(scan.totalSqft)) sqft")
                    .font(.subheadline.weight(.semibold).monospacedDigit())
                    .foregroundStyle(Color(red: 0.40, green: 0.20, blue: 0.60))
            }
            Text(scanSummaryLine(scan: scan))
                .font(.caption)
                .foregroundColor(.secondary)
        }
        .padding(.vertical, 4)
    }

    /// "1 room · 2 surfaces · 4 walls · 1 door · 0 windows"
    /// — only includes categories with a non-zero count so the
    /// line isn't noisy on partial scans.
    ///
    /// v2 M4 iOS M5.1a (2026-09-03) — also surfaces the "capture everything"
    /// data (per-category object counts, section labels, open-doors).
    /// The banner now reads:
    ///   "2 rooms · 3 surfaces · 8 walls · 2 doors · 3 windows"
    ///   "Objects: 2 tables · 4 chairs · 1 sofa · 1 sink · 1 toilet · 1 refrigerator · 1 stove · 1 TV · 3 storage"
    ///   "Sections: Kitchen · Open office · Conference room"
    ///   "1 door open"
    ///
    /// v2 M4 iOS M5.1b (2026-09-04) — also surfaces polygon-accurate
    /// sqft (when the scan captured polygon corners — the wedge
    /// v2: L-shaped offices, atriums, rotundas), curved surfaces
    /// (atrium-style walls), and per-door state.
    private func scanSummaryLine(scan: ScanResult) -> String {
        // ---- Pre-M5.1a line: surfaces, walls, doors, etc. ----
        var parts: [String] = []
        if !scan.rooms.isEmpty { parts.append("\(scan.rooms.count) \(scan.rooms.count == 1 ? "room" : "rooms")") }
        if !scan.surfaces.isEmpty { parts.append("\(scan.surfaces.count) \(scan.surfaces.count == 1 ? "surface" : "surfaces")") }
        if scan.wallCount > 0 { parts.append("\(scan.wallCount) \(scan.wallCount == 1 ? "wall" : "walls")") }
        if scan.doorCount > 0 { parts.append("\(scan.doorCount) \(scan.doorCount == 1 ? "door" : "doors")") }
        if scan.windowCount > 0 { parts.append("\(scan.windowCount) \(scan.windowCount == 1 ? "window" : "windows")") }
        if scan.openingCount > 0 { parts.append("\(scan.openingCount) openings") }

        let topLine = parts.isEmpty
            ? "Empty scan — no rooms, surfaces, walls, doors, or windows detected"
            : parts.joined(separator: " · ")

        // ---- M5.1a: per-category object counts ----
        // Group by category, count, then format as "N category · N category".
        // Pluralizes correctly. Skipped entirely when there are no
        // objects (pre-M5.1a scans, manual entry, skip path).
        var lines: [String] = [topLine]
        if !scan.capturedObjects.isEmpty {
            lines.append("Objects: " + objectSummary(scan.capturedObjects))
        }
        // ---- M5.1a: section labels (kitchen, bedroom, etc.) ----
        if !scan.sections.isEmpty {
            let labels = scan.sections.map { humanReadableSection($0.label) }
            lines.append("Sections: " + labels.joined(separator: " · "))
        }
        // ---- M5.1a: open-doors signal ----
        if let open = scan.doorIsOpenCount, open > 0 {
            lines.append("\(open) \(open == 1 ? "door" : "doors") open")
        }
        // ---- M5.1b: polygon-accurate sqft (the wedge v2) ----
        if let polygon = scan.polygonAccurateSqft, polygon > 0,
           abs(polygon - scan.totalSqft) > 1 {
            // Only show if the polygon-accurate value differs
            // meaningfully from the bounding-box approximation.
            // When it does, the room is non-rectangular (L-shape,
            // atrium, rotunda) and the operator gets a clearer
            // picture of the true billable area.
            lines.append("Polygon-accurate: \(Int(polygon)) sqft (vs \(Int(scan.totalSqft)) sqft bounding-box)")
        }
        // ---- M5.1b: curved surfaces ----
        let curveCount = scan.capturedSurfaces.filter { $0.curve != nil }.count
        if curveCount > 0 {
            lines.append("\(curveCount) curved \(curveCount == 1 ? "surface" : "surfaces")")
        }
        // ---- M5.1b: per-door state (which doors are open) ----
        let openDoors = scan.doorStates.filter { $0.isOpen }
        if !openDoors.isEmpty && openDoors.count < scan.doorStates.count {
            // Only show if SOME are open AND some are closed (a
            // door that's all-open or all-closed is already
            // covered by the doorIsOpenCount line above).
            lines.append("\(openDoors.count) of \(scan.doorStates.count) doors open")
        }
        return lines.joined(separator: "\n")
    }

    /// M5.1a — group CapturedObject[] by category, count, format
    /// as "2 tables · 4 chairs · 1 sofa". Categories appear in the
    /// order they were first detected (preserves the scan's
    /// narrative). The attribute sub-types are shown in parentheses
    /// for the highest-count object in each category — e.g.
    /// "4 chairs (dining)" tells the operator the chair sub-type
    /// without cluttering the line.
    private func objectSummary(_ objects: [CapturedObject]) -> String {
        // Group by category, preserving first-seen order.
        var order: [String] = []
        var counts: [String: Int] = [:]
        var dominantAttribute: [String: String] = [:]
        for object in objects {
            if counts[object.category] == nil {
                order.append(object.category)
                // Find the first attribute that's a sub-type (not just
                // the parent category repeated). For "chair.dining",
                // we want "dining".
                if let firstAttribute = object.attributes.first,
                   let dotIdx = firstAttribute.firstIndex(of: ".") {
                    dominantAttribute[object.category] = String(
                        firstAttribute[firstAttribute.index(after: dotIdx)...]
                    )
                }
            }
            counts[object.category, default: 0] += 1
        }
        return order.map { category in
            let count = counts[category] ?? 0
            let label = pluralizeCategory(category, count: count)
            let dominant = dominantAttribute[category]
            if let dominant = dominant, !dominant.isEmpty {
                return "\(count) \(label) (\(dominant))"
            }
            return "\(count) \(label)"
        }.joined(separator: " · ")
    }

    /// M5.1a — pluralize a RoomPlan object category. "chair" → "chairs",
    /// "sink" → "sinks", "tv" stays "TVs". The category strings are
    /// already plural-friendly; we add the trailing "s" unless the
    /// word ends in "s" or the count is 1 (handled by the caller via
    /// the singular form).
    private func pluralizeCategory(_ category: String, count: Int) -> String {
        if count == 1 { return category }
        // Categories ending in "s" don't double-suffix ("stairs" stays).
        if category.hasSuffix("s") { return category }
        return category + "s"
    }

    /// M5.1a — map a Section.label enum to a human-readable form.
    /// "livingRoom" → "Living room", "diningRoom" → "Conference room"
    /// (because in Tidy's domain, the conference room is where people
    /// sit around a table — same shape as a dining room).
    private func humanReadableSection(_ label: String) -> String {
        switch label {
        case "livingRoom": return "Living room"
        case "bedroom": return "Bedroom"
        case "bathroom": return "Bathroom"
        case "kitchen": return "Kitchen"
        case "diningRoom": return "Dining room"
        case "unidentified": return "Other area"
        default: return label.capitalized
        }
    }

    @ViewBuilder
    private var previewSection: some View {
        Section("Preview") {
            if isCalculating && calculation == nil {
                HStack {
                    ProgressView()
                    Text("Calculating…")
                        .foregroundColor(.secondary)
                }
            } else if let error = calcError {
                Text(error)
                    .foregroundColor(.orange)
                    .font(.callout)
            } else if let calc = calculation {
                HStack {
                    Text("Total")
                    Spacer()
                    Text(formatCurrency(cents: calc.subtotals.perVisitCents))
                        .font(.headline.monospacedDigit())
                }
                if calc.visitsPerMonth ?? 1 > 1 {
                    let monthly = calc.subtotals.perVisitCents * (calc.visitsPerMonth ?? 1)
                    HStack {
                        Text("Monthly (\(calc.visitsPerMonth ?? 1) ×)")
                            .foregroundColor(.secondary)
                        Spacer()
                        Text(formatCurrency(cents: monthly))
                            .foregroundColor(.secondary)
                    }
                }
                DisclosureGroup("Per-area breakdown") {
                    ForEach(calc.perArea ?? [], id: \.areaName) { item in
                        HStack {
                            Text(item.areaName)
                            Spacer()
                            Text("\(String(format: "%.1f", item.hours)) hrs · \(formatCurrency(cents: item.totalCents))")
                                .font(.subheadline.monospacedDigit())
                                .foregroundColor(.secondary)
                        }
                    }
                }
            } else {
                Text("Add at least one area to see a preview")
                    .foregroundColor(.secondary)
                    .italic()
            }
        }
    }

    // MARK: - Computed

    private var isFormValid: Bool {
        !title.trimmingCharacters(in: .whitespaces).isEmpty
            && profileId != nil
            && areas.contains(where: { !$0.name.trimmingCharacters(in: .whitespaces).isEmpty })
    }

    // MARK: - Loading

    private func loadInitial() async {
        // Prefill from the editing bid (if any) on first load. The
        // hasPreFilled guard prevents the onAppear-driven prefill
        // from clobbering in-progress operator edits on a re-render.
        if !hasPreFilled {
            if let b = editing {
                // Edit mode: prefill every field from the bid.
                title = b.title
                coverSubtitle = b.coverSubtitle ?? ""
                customerId = b.customerId
                buildingId = b.buildingId
                profileId = b.priceProfileId
                visitsPerMonth = b.visitsPerMonth ?? 1
                if let lineItems = b.lineItems, !lineItems.isEmpty {
                    areas = lineItems.map { li in
                        AreaRowState(
                            name: li.description,
                            sqft: Double(li.sqft ?? 0),
                            task: li.task
                        )
                    }
                }
            } else {
                // Create mode: apply any explicit prefills (for the
                // "create from building" / "create from scan" flows).
                if let cid = prefillCustomerId { customerId = cid }
                if let bid = prefillBuildingId { buildingId = bid }
                if !prefillAreas.isEmpty {
                    areas = prefillAreas.map { AreaRowState(name: $0.name, sqft: $0.sqft, task: $0.task) }
                } else if let scan = prefillFromScan, scan.totalSqft > 0 {
                    // v2 M5 (2026-08-28) — the scan captured a total
                    // floor area but no per-surface breakdown (e.g.
                    // operator scanned walls + doors only, so
                    // `surfaces` was empty). Seed a single "Total"
                    // row so the form isn't completely empty after
                    // a partial scan. The operator can split it into
                    // real rooms later.
                    areas = [
                        AreaRowState(name: "Total", sqft: scan.totalSqft, task: nil)
                    ]
                }
            }
            hasPreFilled = true
        }
        // Load the org's price profiles (needed for the picker).
        do {
            let profilesResponse = try await TidyAPIClient.shared.send(
                .priceProfiles, as: ProfilesResponse.self
            )
            self.profiles = profilesResponse.profiles
            // If the editing bid's profile isn't in the org's list
            // anymore (the profile was deleted), fall back to the
            // default so the picker has something selected.
            if profileId == nil || !profilesResponse.profiles.contains(where: { $0.id == profileId }) {
                if let def = profilesResponse.profiles.first(where: { $0.isDefault }) {
                    profileId = def.id
                } else {
                    profileId = profilesResponse.profiles.first?.id
                }
            }
        } catch {
            calcError = "Couldn't load price profiles: \(error.localizedDescription)"
        }
        // If the customer was pre-filled, load their buildings.
        if let cid = customerId {
            await loadBuildings(customerId: cid)
        }
        // Only fetch building areas in CREATE mode (edit mode
        // already pre-filled the area list from the bid's line
        // items, and a building-areas fetch would clobber that).
        if buildingId != nil && !isEditing {
            await loadBuildingAreas()
        }
        // Initial calculation.
        await calculate()
    }

    private func loadBuildings(customerId: String?) async {
        isLoadingBuilding = true
        defer { isLoadingBuilding = false }
        do {
            let response = try await TidyAPIClient.shared.send(
                .buildings(customerId: customerId, prospectId: nil),
                as: BuildingsResponse.self
            )
            // Map lite → full by fetching each. (See BuildingListView's
            // note about the N+1; revisit when the backend grows a
            // /api/buildings?full=true flag.)
            var full: [BuildingFull] = []
            for lite in response.buildings {
                if let (b, _) = try? await TidyAPIClient.shared.building(id: lite.id) {
                    full.append(b)
                }
            }
            self.buildings = full
        } catch {
            calcError = "Couldn't load buildings: \(error.localizedDescription)"
        }
    }

    private func loadBuildingAreas() async {
        guard let bid = buildingId else { return }
        do {
            let (_, buildingAreas) = try await TidyAPIClient.shared.building(id: bid)
            if !buildingAreas.isEmpty {
                // Pre-fill the areas list with the building's saved
                // areas. Skip if the user has already started editing.
                self.areas = buildingAreas.compactMap { a in
                    guard let sqft = a.sqft, sqft > 0 else { return nil }
                    return AreaRowState(name: a.name, sqft: Double(sqft), task: a.task)
                }
                if self.areas.isEmpty {
                    self.areas = [AreaRowState()]
                }
            }
        } catch {
            print("Failed to load building areas: \(error)")
        }
    }

    // MARK: - Calculate

    private func calculate() async {
        // Skip calculation if the form is incomplete.
        guard profileId != nil else {
            calculation = nil
            return
        }
        let validAreas = areas.compactMap { row -> BidAreaPayload? in
            let name = row.name.trimmingCharacters(in: .whitespaces)
            guard !name.isEmpty, row.sqft > 0 else { return nil }
            return BidAreaPayload(name: name, sqft: row.sqft, task: row.task)
        }
        guard !validAreas.isEmpty || buildingId != nil else {
            calculation = nil
            return
        }
        isCalculating = true
        defer { isCalculating = false }
        calcError = nil
        let payload = CalculateBidPayload(
            profileId: profileId,
            buildingId: buildingId,
            areas: buildingId == nil ? validAreas : nil,  // buildingId wins per backend
            visitsPerMonth: visitsPerMonth,
            defaultTask: nil,
            minHoursPerVisit: nil
        )
        do {
            calculation = try await TidyAPIClient.shared.calculateBid(payload)
        } catch {
            calcError = (error as? APIError)?.message ?? error.localizedDescription
        }
    }

    // MARK: - Save

    private func save() async {
        isSaving = true
        defer { isSaving = false }
        saveError = nil
        let validAreas = areas.compactMap { row -> BidAreaPayload? in
            let name = row.name.trimmingCharacters(in: .whitespaces)
            guard !name.isEmpty, row.sqft > 0 else { return nil }
            return BidAreaPayload(name: name, sqft: row.sqft, task: row.task)
        }
        do {
            if let existing = editing {
                // Edit mode: PATCH the existing bid. The backend's
                // UpdateBidPayload accepts the same field set as
                // the create payload (sans title-required, since
                // PATCH allows partials).
                let payload = UpdateBidPayload(
                    title: title.trimmingCharacters(in: .whitespaces),
                    customerId: customerId,
                    prospectId: nil,
                    buildingId: buildingId,
                    priceProfileId: profileId,
                    coverSubtitle: coverSubtitle.isEmpty ? nil : coverSubtitle,
                    visitsPerMonth: visitsPerMonth,
                    taxRateBps: nil,  // keep existing per-bid tax override
                    areas: validAreas
                )
                let updated = try await TidyAPIClient.shared.updateBid(
                    id: existing.id,
                    payload: payload
                )
                onSaved(updated)
            } else {
                // Create mode: POST a new bid. v2 M4 iOS M5.2c
                // (2026-09-05) — include the scan review sidecar
                // when a scan was involved. The sidecar carries
                // the operator's include/exclude decisions +
                // edited dimensions + low-confidence count for
                // the M5.3 audit trail.
                let sidecar = prefillFromReview?.makeSidecar()
                let payload = CreateBidPayload(
                    title: title.trimmingCharacters(in: .whitespaces),
                    profileId: profileId ?? "",
                    visitsPerMonth: visitsPerMonth,
                    areas: buildingId == nil ? validAreas : validAreas,
                    customerId: customerId,
                    prospectId: nil,
                    coverSubtitle: coverSubtitle.isEmpty ? nil : coverSubtitle,
                    scanReviewSidecar: sidecar
                )
                let (bid, _) = try await TidyAPIClient.shared.createBid(payload)
                onSaved(bid)
            }
            dismiss()
        } catch {
            saveError = (error as? APIError)?.message ?? error.localizedDescription
        }
    }
}

// MARK: - Area editor row

/// A single row in the areas editor. Each row is a name + sqft
/// (the task is optional and hidden behind a disclosure).
struct AreaRowState: Identifiable, Equatable {
    let id = UUID()
    var name: String = ""
    var sqft: Double = 0
    var task: String? = nil
}

struct AreaEditorRow: View {
    @Binding var area: AreaRowState

    var body: some View {
        VStack(alignment: .leading, spacing: 8) {
            HStack {
                TextField("Name (e.g. Office, Restroom)", text: $area.name)
                    .textInputAutocapitalization(.words)
                Spacer()
                TextField("sqft", value: $area.sqft, format: .number)
                    .keyboardType(.numberPad)
                    .multilineTextAlignment(.trailing)
                    .frame(width: 80)
            }
            TextField("Task (optional, e.g. office, restroom, general)", text: Binding(
                get: { area.task ?? "" },
                set: { area.task = $0.isEmpty ? nil : $0 }
            ))
            .textInputAutocapitalization(.never)
            .autocorrectionDisabled()
            .font(.caption)
            .foregroundColor(.secondary)
        }
        .padding(.vertical, 4)
    }
}

#Preview {
    BidEditView(
        customers: [],
        editing: nil,
        prefillCustomerId: nil,
        prefillBuildingId: nil,
        prefillAreas: [],
        prefillFromScan: nil,
        prefillFromReview: nil
    ) { _ in }
}
