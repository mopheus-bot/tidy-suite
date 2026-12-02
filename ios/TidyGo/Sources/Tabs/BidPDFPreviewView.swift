//
//  BidPDFPreviewView.swift
//  Tidy Go
//
//  The bid PDF preview surface. The backend serves a self-contained
//  HTML page at /api/bids/pdf/preview (per the v0.11.14 hotfix —
//  @react-pdf/renderer would 500 in Workers because of the WASM
//  runtime trap, so the production renderer is HTML + the browser's
//  print-to-PDF flow). This view loads that HTML into a WKWebView
//  and gives the user a "Print" button to invoke
//  UIPrintInteractionController (iOS's built-in print dialog that
//  produces a real PDF via AirPrint or the share sheet's "Save to
//  Files" path).
//
//  Why HTML + WKWebView (not a native PDFView with a binary):
//   - The backend's renderer is HTML (one source of truth across
//     web + iOS). Same visual design, same chip markers, same
//     bordered totals callout — all from the v5 design preserved
//     in app/src/lib/pdf-html.ts.
//   - The HTML includes a "Print to PDF" button that calls
//     window.print(). The iOS WKWebView intercepts that and the
//     iOS share sheet opens the print dialog (UIPrintInteractionController).
//   - No WASM, no Cloudflare Workers runtime trap, no separate
//     native PDF rendering path to maintain. See docs/CONTRIBUTING.md rule #13.
//
//  Per-app-version: 5 (Tidy Go MVP, 2026-08-27).
//

import SwiftUI
import WebKit

struct BidPDFPreviewView: View {
    @Environment(\.dismiss) private var dismiss
    let bid: BidFull

    @State private var htmlContent: String?
    @State private var loadError: String?
    @State private var isLoading = true

    var body: some View {
        NavigationStack {
            content
                .navigationTitle("PDF Preview")
                .navigationBarTitleDisplayMode(.inline)
                .toolbar {
                    ToolbarItem(placement: .navigationBarLeading) {
                        Button("Done") { dismiss() }
                    }
                    ToolbarItem(placement: .navigationBarTrailing) {
                        if htmlContent != nil {
                            Button {
                                PrintHelper.printHTML(htmlContent!)
                            } label: {
                                Image(systemName: "printer")
                            }
                            .accessibilityLabel("Print PDF")
                        }
                    }
                }
                .task {
                    await loadPreview()
                }
        }
    }

    @ViewBuilder
    private var content: some View {
        if isLoading {
            VStack(spacing: 16) {
                ProgressView()
                Text("Loading PDF preview…")
                    .foregroundColor(.secondary)
            }
            .frame(maxWidth: .infinity, maxHeight: .infinity)
        } else if let error = loadError {
            ErrorStateView(message: error) {
                Task { await loadPreview() }
            }
        } else if let html = htmlContent {
            HTMLWebView(html: html)
        }
    }

    private func loadPreview() async {
        isLoading = true
        defer { isLoading = false }
        loadError = nil
        // The preview endpoint needs a profileId. If the bid has one,
        // use it; otherwise we can't preview. (Drafts always have one;
        // the bid list/detail responses include priceProfileId.)
        guard let profileId = bid.priceProfileId, !profileId.isEmpty else {
            loadError = "This bid has no price profile, so the PDF can't be previewed."
            return
        }
        // Build the payload from the bid's saved state.
        let payload = BidPdfPreviewPayload(
            title: bid.title,
            coverSubtitle: bid.coverSubtitle,
            visitsPerMonth: bid.visitsPerMonth,
            profileId: profileId,
            customerId: bid.customerId,
            buildingId: bid.buildingId,
            areas: (bid.lineItems ?? []).map {
                BidAreaPayload(
                    name: $0.description,
                    sqft: Double($0.sqft ?? 0),
                    task: $0.task
                )
            }
        )
        do {
            htmlContent = try await TidyAPIClient.shared.bidPdfPreview(payload)
        } catch {
            loadError = (error as? APIError)?.message ?? error.localizedDescription
        }
    }
}

// MARK: - WKWebView wrapper

/// Wraps WKWebView for SwiftUI. Loads the HTML string directly
/// (NOT a URL — the preview endpoint is POST-only and returns
/// text/html, not a static asset). The WKWebView's UIPrintInteractionController
/// path is what produces the actual PDF (via the iOS share sheet's
/// "Save to Files" or AirPrint).
struct HTMLWebView: UIViewRepresentable {
    let html: String

    func makeUIView(context: Context) -> WKWebView {
        let config = WKWebViewConfiguration()
        // Allow inline media playback (the v5 design doesn't use
        // media, but this is the safe default).
        config.allowsInlineMediaPlayback = true
        let webView = WKWebView(frame: .zero, configuration: config)
        webView.backgroundColor = .systemBackground
        webView.isOpaque = true
        webView.scrollView.bounces = true
        return webView
    }

    func updateUIView(_ webView: WKWebView, context: Context) {
        webView.loadHTMLString(html, baseURL: URL(string: "https://tidyhq.app"))
    }
}

// MARK: - Print helper

/// Bridges to UIPrintInteractionController so the user can save
/// the HTML to a real PDF via iOS's print dialog. The HTML's
/// "Print to PDF" button (rendered in the page itself) calls
/// window.print(), which WKWebView forwards to the iOS print
/// controller. The toolbar button here is the explicit path.
enum PrintHelper {
    static func printHTML(_ html: String) {
        // For v1, we hand the HTML to UIPrintInteractionController
        // via a hidden WKWebView. The actual print path in iOS is
        // UIPrintInteractionController.present(…) — it shows the
        // system print sheet which includes "Save to Files" as a
        // PDF target. (No additional SDK code required; UIPrintInfo
        // is auto-derived from the document.)
        let info = UIPrintInfo(dictionary: nil)
        info.outputType = .general
        info.jobName = "TidySuite Bid"
        let controller = UIPrintInteractionController.shared
        controller.printInfo = info
        controller.printFormatter = UIMarkupTextPrintFormatter(markupText: html)
        controller.present(animated: true, completionHandler: nil)
    }
}

#Preview {
    BidPDFPreviewView(bid: BidFull(
        id: "preview",
        orgId: "preview",
        customerId: nil,
        prospectId: nil,
        buildingId: nil,
        priceProfileId: "preview",
        title: "Sample Bid",
        coverSubtitle: nil,
        status: "draft",
        subtotalCents: 50000,
        taxCents: nil,
        taxRateBps: nil,
        totalCents: 50000,
        visitsPerMonth: 1,
        sentAt: nil,
        viewedAt: nil,
        decidedAt: nil,
        followUpCount: nil,
        pdfR2Key: nil,
        createdAt: Date(),
        updatedAt: Date(),
        lineItems: nil
    ))
}
