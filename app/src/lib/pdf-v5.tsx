/**
 * Tidy PDF v5 — master redesign using @react-pdf/renderer.
 *
 * Replaces the v4 pdf-lib implementation (which had 5+ Y-coordinate bugs
 * in v0.1). React-PDF gives us declarative layout: `<Page>`, `<View>`,
 * `<Text>`, `<Image>` with CSS-like `StyleSheet`. Multi-page splits and
 * edge cases are handled automatically:
 *
 *   - Long content auto-paginates to the next page.
 *   - `wrap={true}` on a View lets a block split mid-row; `wrap={false}`
 *     keeps the block atomic.
 *   - Text wraps within its column; no manual width calculations.
 *   - Totals callout grows with content; no fixed height.
 *   - 22 variants share one template; per-variant differences are
 *     controlled by props.
 *
 * v5 is a separate file from `pdf.ts` (which still has the v3 renderer
 * in production). Once the master is approved, the call sites
 * (`bid-pdf-preview.ts`, `invoices.ts`, `bids.ts`) swap to v5.
 */

import React from 'react';
import {
  Document,
  Page,
  View,
  Text,
  StyleSheet,
  Font,
} from '@react-pdf/renderer';

// =============================================================================
// Brand palette
// =============================================================================

const INK = '#241538';
const INK_SOFT = '#4d4258';
const PAPER = '#FDFBF6';
const PAPER_DEEP = '#efe7d9';
const PRIMARY = '#663399';
const PRIMARY_DEEP = '#4a2280';
const HAIRLINE = '#c7beb1';
const MUTED = '#807366';
const SUCCESS = '#2e8050';
const DANGER = '#c74534';

// =============================================================================
// StyleSheet (CSS-like, declarative)
// =============================================================================

const styles = StyleSheet.create({
  page: {
    backgroundColor: PAPER,
    paddingTop: 56,
    paddingBottom: 64,
    paddingHorizontal: 56,
    fontFamily: 'Helvetica',
    color: INK,
  },

  // Header row: wordmark (left) + date (right).
  headerRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    marginBottom: 6,
  },
  wordmarkRow: {
    flexDirection: 'row',
    alignItems: 'center',
  },
  wordmarkMonogram: {
    width: 24,
    height: 24,
    backgroundColor: PRIMARY,
    borderRadius: 4,
    justifyContent: 'center',
    alignItems: 'center',
  },
  wordmarkMonogramText: {
    color: PAPER,
    fontFamily: 'Helvetica-Bold',
    fontSize: 14,
    lineHeight: 1,
  },
  wordmarkText: {
    fontFamily: 'Times-BoldItalic',
    fontSize: 22,
    color: INK,
    marginLeft: 8,
  },
  dateText: {
    fontSize: 9,
    color: MUTED,
  },

  // Big title below the wordmark row.
  title: {
    fontFamily: 'Times-BoldItalic',
    fontSize: 32,
    color: INK,
    marginBottom: 4,
  },

  // Heavy purple rule under the title.
  titleRule: {
    borderBottomWidth: 1.2,
    borderBottomColor: PRIMARY,
    marginBottom: 10,
  },

  // Sub-header (customer / site).
  customerName: {
    fontFamily: 'Helvetica-Bold',
    fontSize: 16,
    color: INK,
    marginBottom: 2,
  },
  siteAddress: {
    fontSize: 10,
    color: INK_SOFT,
    marginBottom: 6,
  },

  // Two-column row (used in invoice header for BILL TO + meta).
  twoColRow: {
    flexDirection: 'row',
    marginBottom: 14,
  },
  colLeft: {
    flex: 1,
    paddingRight: 16,
  },
  colRight: {
    width: 200,
  },

  // Meta rows (right column of the invoice header).
  metaKey: {
    fontSize: 7,
    fontFamily: 'Helvetica-Bold',
    color: MUTED,
    textTransform: 'uppercase',
    marginBottom: 2,
    letterSpacing: 0.5,
  },
  metaValue: {
    fontSize: 10,
    color: INK,
    textAlign: 'right',
    marginBottom: 6,
  },

  // Status pill.
  statusPill: {
    alignSelf: 'flex-end',
    paddingHorizontal: 10,
    paddingVertical: 4,
    borderRadius: 12,
    marginBottom: 10,
  },
  statusPillText: {
    fontSize: 8,
    fontFamily: 'Helvetica-Bold',
    color: PAPER,
    letterSpacing: 0.5,
  },

  // Section chip (eyebrow).
  chipRow: {
    marginTop: 14,
    marginBottom: 8,
  },
  chip: {
    alignSelf: 'flex-start',
    paddingHorizontal: 8,
    paddingVertical: 4,
    backgroundColor: PRIMARY_DEEP,
    borderRadius: 2,
  },
  chipText: {
    fontSize: 8,
    fontFamily: 'Helvetica-Bold',
    color: PAPER,
    letterSpacing: 0.8,
    textTransform: 'uppercase',
  },

  // Line item table.
  lineItemTableRuleTop: {
    borderTopWidth: 0.8,
    borderTopColor: INK,
  },
  lineItem: {
    paddingVertical: 6,
    borderBottomWidth: 0.3,
    borderBottomColor: HAIRLINE,
  },
  lineItemMain: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'baseline',
  },
  lineItemDescription: {
    fontSize: 11,
    fontFamily: 'Helvetica-Bold',
    color: INK,
    flex: 1,
  },
  lineItemFreq: {
    fontSize: 9,
    color: MUTED,
    marginRight: 12,
  },
  lineItemPrice: {
    fontSize: 11,
    fontFamily: 'Helvetica-Bold',
    color: INK,
    minWidth: 60,
    textAlign: 'right',
  },
  lineItemSub: {
    fontSize: 8,
    color: MUTED,
    marginTop: 2,
    marginLeft: 4,
  },

  // Bullet list (scope of work / payment terms).
  bulletItem: {
    flexDirection: 'row',
    marginBottom: 4,
  },
  bulletGlyph: {
    fontSize: 10,
    color: PRIMARY,
    width: 16,
  },
  bulletText: {
    fontSize: 10,
    color: INK_SOFT,
    flex: 1,
    lineHeight: 1.4,
  },

  // Totals callout.
  totalsWrap: {
    flexDirection: 'row',
    justifyContent: 'flex-end',
    marginTop: 14,
    marginBottom: 14,
  },
  totalsCallout: {
    width: 220,
    backgroundColor: PAPER_DEEP,
    borderColor: PRIMARY,
    borderWidth: 0.8,
    borderRadius: 4,
    padding: 12,
  },
  totalsSubRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    marginBottom: 4,
  },
  totalsSubLabel: {
    fontSize: 10,
    color: INK_SOFT,
  },
  totalsSubValue: {
    fontSize: 10,
    color: INK,
  },
  totalsTotalRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'baseline',
    marginTop: 4,
  },
  totalsTotalLabel: {
    fontSize: 12,
    fontFamily: 'Helvetica-Bold',
    color: INK,
  },
  totalsTotalValue: {
    fontFamily: 'Times-BoldItalic',
    fontSize: 22,
    color: PRIMARY,
  },

  // Signature block.
  sigRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    marginTop: 28,
    marginBottom: 18,
  },
  sigCol: {
    width: '40%',
  },
  sigLabel: {
    fontSize: 8,
    fontFamily: 'Helvetica-Bold',
    color: MUTED,
    textTransform: 'uppercase',
    letterSpacing: 0.5,
    marginBottom: 22,
  },
  sigLine: {
    borderBottomWidth: 0.6,
    borderBottomColor: INK_SOFT,
    marginBottom: 4,
  },

  // Dual signature block (contract).
  dualSigRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    marginTop: 28,
    marginBottom: 8,
  },
  partyName: {
    fontSize: 11,
    fontFamily: 'Helvetica-Bold',
    color: INK,
    marginBottom: 18,
  },
  sigSubLabel: {
    fontSize: 7,
    fontFamily: 'Helvetica-Bold',
    color: MUTED,
    textTransform: 'uppercase',
    letterSpacing: 0.4,
    marginTop: 6,
    marginBottom: 4,
  },
  dateLine: {
    borderBottomWidth: 0.6,
    borderBottomColor: INK_SOFT,
    marginBottom: 4,
  },

  // Contract-specific.
  partiesRow: {
    flexDirection: 'row',
    marginTop: 10,
    marginBottom: 14,
  },
  partyBlock: {
    flex: 1,
    paddingRight: 16,
  },
  partyHeader: {
    fontSize: 7,
    fontFamily: 'Helvetica-Bold',
    color: MUTED,
    textTransform: 'uppercase',
    letterSpacing: 0.5,
    marginBottom: 4,
  },
  partyNameLarge: {
    fontSize: 13,
    fontFamily: 'Helvetica-Bold',
    color: INK,
    marginBottom: 2,
  },
  partyDetail: {
    fontSize: 9,
    color: INK_SOFT,
    marginBottom: 1,
  },
  metaTable: {
    flexDirection: 'row',
    marginTop: 10,
    marginBottom: 14,
    paddingTop: 10,
    borderTopWidth: 0.3,
    borderTopColor: HAIRLINE,
  },
  metaTableCol: {
    flex: 1,
  },
  fromRule: {
    borderTopWidth: 0.3,
    borderTopColor: HAIRLINE,
    marginBottom: 8,
  },
  fromCompany: {
    fontSize: 10,
    fontFamily: 'Times-Italic',
    color: INK,
    textAlign: 'right',
  },
  fromContact: {
    fontSize: 9,
    color: MUTED,
    textAlign: 'right',
    marginTop: 2,
  },

  // Footer.
  footerRule: {
    borderTopWidth: 0.5,
    borderTopColor: HAIRLINE,
    paddingTop: 8,
    flexDirection: 'row',
    justifyContent: 'space-between',
  },
  footerBrand: {
    fontSize: 8,
    fontFamily: 'Helvetica-Bold',
    color: PRIMARY,
  },
  footerPage: {
    fontSize: 8,
    color: MUTED,
  },
});

// =============================================================================
// Helpers
// =============================================================================

function formatCents(cents: number): string {
  const sign = cents < 0 ? '-' : '';
  const abs = Math.abs(cents);
  const d = Math.floor(abs / 100);
  const c = abs - d * 100;
  return `${sign}$${d.toLocaleString('en-US')}.${(c < 10 ? '0' : '') + c}`;
}

function formatHoursX100(hoursX100: number): string {
  return `${(hoursX100 / 100).toFixed(2)}h`;
}

function formatDate(iso: string): string {
  const d = new Date(iso);
  if (isNaN(d.getTime())) return iso;
  return d.toLocaleDateString('en-US', { year: 'numeric', month: 'long', day: 'numeric' });
}

// =============================================================================
// Brand wordmark + footer (shared between proposal and invoice)
// =============================================================================

const Wordmark: React.FC = () => (
  <View style={styles.wordmarkRow}>
    <View style={styles.wordmarkMonogram}>
      <Text style={styles.wordmarkMonogramText}>T</Text>
    </View>
    <Text style={styles.wordmarkText}>TidySuite</Text>
  </View>
);

const Footer: React.FC<{ pageNumber: number; totalPages: number }> = ({
  pageNumber,
  totalPages,
}) => (
  <View style={styles.footerRule} fixed>
    <Text style={styles.footerBrand}>TidySuite</Text>
    <Text style={styles.footerPage}>Page {pageNumber} of {totalPages}</Text>
  </View>
);

// =============================================================================
// Status pill (invoice)
// =============================================================================

const StatusPill: React.FC<{ status: string }> = ({ status }) => {
  const fillMap: Record<string, string> = {
    draft: MUTED,
    sent: PRIMARY,
    paid: SUCCESS,
    overdue: DANGER,
    void: MUTED,
  };
  return (
    <View
      style={[
        styles.statusPill,
        { backgroundColor: fillMap[status.toLowerCase()] ?? MUTED },
      ]}
    >
      <Text style={styles.statusPillText}>{status.toUpperCase()}</Text>
    </View>
  );
};

// =============================================================================
// Section chip
// =============================================================================

const Chip: React.FC<{ label: string }> = ({ label }) => (
  <View style={styles.chipRow} wrap={false}>
    <View style={styles.chip}>
      <Text style={styles.chipText}>{label}</Text>
    </View>
  </View>
);

// =============================================================================
// Line item row
// =============================================================================

interface LineItem {
  description: string;
  task?: string;
  sqft: number;
  hoursX100: number;
  rateCentsPerHour: number;
  totalCents: number;
  count?: number;
  freq?: string;
}

const LineItemRow: React.FC<{ item: LineItem }> = ({ item }) => {
  const count = item.count ?? 1;
  const sub = `x${count} · ${item.sqft.toLocaleString('en-US')} sqft · ${formatHoursX100(item.hoursX100)} · ${formatCents(item.rateCentsPerHour)}/hr`;
  return (
    <View style={styles.lineItem} wrap={false}>
      <View style={styles.lineItemMain}>
        <Text style={styles.lineItemDescription}>{item.description}</Text>
        {item.freq ? (
          <Text style={styles.lineItemFreq}>{item.freq}</Text>
        ) : null}
        <Text style={styles.lineItemPrice}>{formatCents(item.totalCents)}</Text>
      </View>
      <Text style={styles.lineItemSub}>{sub}</Text>
    </View>
  );
};

// =============================================================================
// Bullet list
// =============================================================================

const BulletList: React.FC<{ items: string[] }> = ({ items }) => (
  <View>
    {items.map((item, i) => (
      <View key={i} style={styles.bulletItem} wrap={false}>
        <Text style={styles.bulletGlyph}>—</Text>
        <Text style={styles.bulletText}>{item}</Text>
      </View>
    ))}
  </View>
);

// =============================================================================
// Totals callout
// =============================================================================

const TotalsCallout: React.FC<{
  totalLabel: string;
  totalCents: number;
  subtotalCents?: number;
}> = ({ totalLabel, totalCents, subtotalCents }) => (
  <View style={styles.totalsWrap} wrap={false}>
    <View style={styles.totalsCallout}>
      {subtotalCents !== undefined ? (
        <View style={styles.totalsSubRow}>
          <Text style={styles.totalsSubLabel}>Subtotal</Text>
          <Text style={styles.totalsSubValue}>{formatCents(subtotalCents)}</Text>
        </View>
      ) : null}
      <View style={styles.totalsTotalRow}>
        <Text style={styles.totalsTotalLabel}>{totalLabel}</Text>
        <Text style={styles.totalsTotalValue}>{formatCents(totalCents)}</Text>
      </View>
    </View>
  </View>
);

// =============================================================================
// Signature block
// =============================================================================

const SignatureBlock: React.FC<{
  from: { name: string; contactEmail?: string; contactPhone?: string };
}> = ({ from }) => {
  const contactParts: string[] = [];
  if (from.contactEmail) contactParts.push(from.contactEmail);
  if (from.contactPhone) contactParts.push(from.contactPhone);
  return (
    <View wrap={false}>
      <View style={styles.sigRow}>
        <View style={styles.sigCol}>
          <Text style={styles.sigLabel}>ACCEPTED BY</Text>
          <View style={styles.sigLine} />
        </View>
        <View style={styles.sigCol}>
          <Text style={styles.sigLabel}>DATE</Text>
          <View style={styles.sigLine} />
        </View>
      </View>
      <View style={styles.fromRule} />
      <Text style={styles.fromCompany}>From {from.name}</Text>
      {contactParts.length > 0 ? (
        <Text style={styles.fromContact}>{contactParts.join(' · ')}</Text>
      ) : null}
    </View>
  );
};

// =============================================================================
// Dual signature block (contract — operator + customer)
// =============================================================================

const SigColumn: React.FC<{ role: string; name: string }> = ({ role, name }) => (
  <View style={styles.sigCol}>
    <Text style={styles.sigLabel}>{role}</Text>
    <Text style={styles.partyName}>{name}</Text>
    <View style={styles.sigLine} />
    <Text style={styles.sigSubLabel}>SIGNATURE</Text>
    <View style={styles.dateLine} />
    <Text style={styles.sigSubLabel}>DATE</Text>
  </View>
);

const DualSignatureBlock: React.FC<{
  operator: { name: string };
  customer: { name: string };
}> = ({ operator, customer }) => (
  <View wrap={false}>
    <View style={styles.dualSigRow}>
      <SigColumn role="OPERATOR" name={operator.name} />
      <SigColumn role="CUSTOMER" name={customer.name} />
    </View>
  </View>
);

// =============================================================================
// Proposal document
// =============================================================================

const DEFAULT_SCOPE_LINES = [
  'Janitorial service Mon / Wed / Fri evenings, 6:00 PM — 10:00 PM',
  'All labor, supplies, and equipment included',
  'Site walkthrough every 90 days with building contact',
  'Pricing valid for 30 days from proposal date',
  '30-day cancellation notice required',
  'Net 30 invoicing; ACH preferred',
];

export interface ProposalInputV5 {
  title?: string;
  proposalDate: string;
  preparedBy: { name: string; contactEmail?: string; contactPhone?: string };
  customer?: { name: string; address?: string };
  building?: { name: string; address?: string; sqft?: number };
  lineItems: LineItem[];
  scopeLines?: string[];
  totalCents: number;
  subtotalCents?: number;
}

export const ProposalDocument: React.FC<{ input: ProposalInputV5 }> = ({ input }) => (
  <Document
    title={`Cleaning Proposal — ${input.customer?.name ?? 'Bid'}`}
    author={input.preparedBy.name}
  >
    <Page size="LETTER" style={styles.page}>
      {/* Header (fixed = repeats on every page) */}
      <View style={styles.headerRow} fixed>
        <Wordmark />
        <Text style={styles.dateText}>{formatDate(input.proposalDate)}</Text>
      </View>
      <Text style={styles.title} fixed>
        {input.title ?? 'Cleaning Proposal'}
      </Text>
      <View style={styles.titleRule} fixed />

      {/* Sub-header */}
      {input.customer?.name ? (
        <Text style={styles.customerName}>{input.customer.name}</Text>
      ) : null}
      {(input.building?.address ?? input.customer?.address) ? (
        <Text style={styles.siteAddress}>
          {input.building?.address ?? input.customer?.address}
        </Text>
      ) : null}

      {/* Line items */}
      <View style={styles.lineItemTableRuleTop}>
        <Chip label="LINE ITEMS" />
        {input.lineItems.map((item, i) => (
          <LineItemRow key={i} item={item} />
        ))}
      </View>

      {/* Scope of work */}
      <Chip label="SCOPE OF WORK" />
      <BulletList items={input.scopeLines ?? DEFAULT_SCOPE_LINES} />

      {/* Totals */}
      <TotalsCallout
        totalLabel="Monthly Total"
        totalCents={input.totalCents}
        subtotalCents={input.subtotalCents}
      />

      {/* Signature block */}
      <SignatureBlock from={input.preparedBy} />

      {/* Footer (fixed = repeats on every page) */}
      <Footer pageNumber={1} totalPages={1} />
    </Page>
  </Document>
);

// =============================================================================
// Invoice document
// =============================================================================

const DEFAULT_INVOICE_TERMS = [
  'Payment is due by the due date above.',
  'A 1.5% per-month late fee applies to overdue balances.',
  'Please reference the invoice number on your payment.',
];

export interface InvoiceInputV5 {
  invoiceNumber: string;
  invoiceDate: string;
  dueDate: string;
  status: string;
  preparedBy: { name: string; contactEmail?: string; contactPhone?: string };
  customer?: {
    name: string;
    contactName?: string;
    address?: string;
    contactEmail?: string;
    contactPhone?: string;
  };
  lineItems: LineItem[];
  subtotalCents: number;
  totalCents: number;
}

export const InvoiceDocument: React.FC<{ input: InvoiceInputV5 }> = ({ input }) => (
  <Document
    title={`Invoice ${input.invoiceNumber}`}
    author={input.preparedBy.name}
  >
    <Page size="LETTER" style={styles.page}>
      {/* Header (fixed = repeats on every page) */}
      <View style={styles.headerRow} fixed>
        <Wordmark />
        <Text style={styles.dateText}>{formatDate(input.invoiceDate)}</Text>
      </View>
      <Text style={styles.title} fixed>Invoice</Text>
      <View style={styles.titleRule} fixed />

      {/* Two-column: BILL TO (left) + meta (right) */}
      <View style={styles.twoColRow}>
        <View style={styles.colLeft}>
          <Text style={styles.metaKey}>BILL TO</Text>
          {input.customer?.name ? (
            <Text style={styles.customerName}>{input.customer.name}</Text>
          ) : null}
          {input.customer?.contactName ? (
            <Text style={styles.siteAddress}>{input.customer.contactName}</Text>
          ) : null}
          {input.customer?.address ? (
            <Text style={styles.siteAddress}>{input.customer.address}</Text>
          ) : null}
          {input.customer?.contactEmail ? (
            <Text style={styles.siteAddress}>{input.customer.contactEmail}</Text>
          ) : null}
          {input.customer?.contactPhone ? (
            <Text style={styles.siteAddress}>{input.customer.contactPhone}</Text>
          ) : null}
        </View>
        <View style={styles.colRight}>
          <StatusPill status={input.status} />
          <Text style={styles.metaKey}>INVOICE #</Text>
          <Text style={styles.metaValue}>{input.invoiceNumber}</Text>
          <Text style={styles.metaKey}>ISSUED</Text>
          <Text style={styles.metaValue}>{formatDate(input.invoiceDate)}</Text>
          <Text style={styles.metaKey}>DUE</Text>
          <Text style={styles.metaValue}>{formatDate(input.dueDate)}</Text>
        </View>
      </View>

      {/* Line items */}
      <View style={styles.lineItemTableRuleTop}>
        <Chip label="LINE ITEMS" />
        {input.lineItems.map((item, i) => (
          <LineItemRow key={i} item={item} />
        ))}
      </View>

      {/* Payment terms */}
      <Chip label="PAYMENT TERMS" />
      <BulletList items={DEFAULT_INVOICE_TERMS} />

      {/* Totals */}
      <TotalsCallout
        totalLabel="Total Due"
        totalCents={input.totalCents}
        subtotalCents={input.subtotalCents}
      />

      {/* Footer */}
      <Footer pageNumber={1} totalPages={1} />
    </Page>
  </Document>
);

// =============================================================================
// Contract document
// =============================================================================

const DEFAULT_CONTRACT_TERMS = [
  'This agreement is effective from the start date above and continues for the term specified.',
  'Either party may cancel with 30 days written notice.',
  'Pricing is subject to change with 30 days written notice.',
  'Either party may request changes to scope; changes are reflected in a revised agreement.',
  'All work performed under this agreement is subject to the scope of services and pricing listed above.',
];

export interface ContractInputV5 {
  contractNumber: string;
  effectiveDate: string;
  endDate: string;
  termLength: string; // e.g. "12 months"
  preparedBy: { name: string; contactEmail?: string; contactPhone?: string; address?: string };
  customer: { name: string; contactName?: string; address?: string; contactEmail?: string; contactPhone?: string };
  scopeLines?: string[];
  totalCents: number;
  terms?: string[];
}

export const ContractDocument: React.FC<{ input: ContractInputV5 }> = ({ input }) => (
  <Document
    title={`Service Agreement — ${input.customer.name}`}
    author={input.preparedBy.name}
  >
    <Page size="LETTER" style={styles.page}>
      {/* Header (fixed = repeats on every page) */}
      <View style={styles.headerRow} fixed>
        <Wordmark />
        <Text style={styles.dateText}>{formatDate(input.effectiveDate)}</Text>
      </View>
      <Text style={styles.title} fixed>Service Agreement</Text>
      <View style={styles.titleRule} fixed />

      {/* Sub-header: contract # + term */}
      <Text style={styles.siteAddress}>
        Contract #{input.contractNumber} · {input.termLength}
      </Text>

      {/* Parties block */}
      <View style={styles.partiesRow}>
        <View style={styles.partyBlock}>
          <Text style={styles.partyHeader}>OPERATOR</Text>
          <Text style={styles.partyNameLarge}>{input.preparedBy.name}</Text>
          {input.preparedBy.address ? (
            <Text style={styles.partyDetail}>{input.preparedBy.address}</Text>
          ) : null}
          {input.preparedBy.contactEmail ? (
            <Text style={styles.partyDetail}>{input.preparedBy.contactEmail}</Text>
          ) : null}
          {input.preparedBy.contactPhone ? (
            <Text style={styles.partyDetail}>{input.preparedBy.contactPhone}</Text>
          ) : null}
        </View>
        <View style={styles.partyBlock}>
          <Text style={styles.partyHeader}>CUSTOMER</Text>
          <Text style={styles.partyNameLarge}>{input.customer.name}</Text>
          {input.customer.contactName ? (
            <Text style={styles.partyDetail}>{input.customer.contactName}</Text>
          ) : null}
          {input.customer.address ? (
            <Text style={styles.partyDetail}>{input.customer.address}</Text>
          ) : null}
          {input.customer.contactEmail ? (
            <Text style={styles.partyDetail}>{input.customer.contactEmail}</Text>
          ) : null}
          {input.customer.contactPhone ? (
            <Text style={styles.partyDetail}>{input.customer.contactPhone}</Text>
          ) : null}
        </View>
      </View>

      {/* Term meta */}
      <View style={styles.metaTable}>
        <View style={styles.metaTableCol}>
          <Text style={styles.partyHeader}>EFFECTIVE DATE</Text>
          <Text style={styles.partyNameLarge}>{formatDate(input.effectiveDate)}</Text>
        </View>
        <View style={styles.metaTableCol}>
          <Text style={styles.partyHeader}>END DATE</Text>
          <Text style={styles.partyNameLarge}>{formatDate(input.endDate)}</Text>
        </View>
        <View style={styles.metaTableCol}>
          <Text style={styles.partyHeader}>MONTHLY TOTAL</Text>
          <Text style={styles.partyNameLarge}>{formatCents(input.totalCents)}</Text>
        </View>
      </View>

      {/* Scope of services */}
      <Chip label="SCOPE OF SERVICES" />
      <BulletList items={input.scopeLines ?? DEFAULT_SCOPE_LINES} />

      {/* Terms */}
      <Chip label="TERMS & CONDITIONS" />
      <BulletList items={input.terms ?? DEFAULT_CONTRACT_TERMS} />

      {/* Dual signature block */}
      <DualSignatureBlock
        operator={{ name: input.preparedBy.name }}
        customer={{ name: input.customer.name }}
      />

      {/* Footer */}
      <Footer pageNumber={1} totalPages={1} />
    </Page>
  </Document>
);

// =============================================================================
// v3-compatible wrappers (drop-in for `renderBidProposal` / `renderInvoice`
// from `pdf.ts`). Accept the v3 input shape, convert to the v5 input shape,
// and render via @react-pdf/renderer. Return Uint8Array so the existing
// call sites in `bid-pdf-preview.ts`, `bids.ts`, `invoices.ts` work without
// any other changes.
// =============================================================================

export interface V3LineItem {
  description: string;
  task?: string;
  sqft: number;
  hoursX100: number;
  rateCentsPerHour: number;
  totalCents: number;
  count?: number;
  freq?: string;
}

// V3 input shape (drop-in compatible with the v3 `BidProposalInput` from
// `pdf.ts`). Unused fields are kept for backward compatibility.
export interface BidProposalV5Input {
  title?: string;
  coverSubtitle?: string | null;
  proposalDate: string;
  preparedBy: { name: string; contactEmail?: string; contactPhone?: string };
  customer?: {
    name: string;
    contactName?: string;
    address?: string;
    contactEmail?: string;
    contactPhone?: string;
  };
  building?: {
    name?: string;
    address?: string;
    sqft?: number;
    numRooms?: number;
    segment?: 'commercial' | 'residential';
  };
  profile?: {
    name: string;
    wagePerHourCents: number;
    overheadPct: number;
    profitPct: number;
    consumablesPerSqftCents: number;
  };
  lineItems: V3LineItem[];
  visitsPerMonth?: number;
  scopeLines?: string[];
  subtotals?: {
    laborCents: number;
    consumablesCents: number;
    overheadCents: number;
    profitCents: number;
    perVisitCents: number;
    monthlyCents: number;
  };
  taxCents?: number;
  taxRateBps?: number;
  totalCents?: number;  // optional; derived from subtotals or line items if absent
}

export async function renderBidProposalV5(input: BidProposalV5Input): Promise<Uint8Array> {
  const { pdf } = await import('@react-pdf/renderer');
  // Derive totalCents + subtotalCents from the v3 input if not explicit.
  const monthlyCents = input.totalCents
    ?? input.subtotals?.monthlyCents
    ?? input.lineItems.reduce((s, li) => s + li.totalCents, 0);
  const subtotalCents = (input.taxCents && input.taxCents > 0)
    ? monthlyCents - input.taxCents
    : monthlyCents;
  const stream = await pdf(
    // @ts-expect-error - React-PDF's React types vs @types/react conflict on the Document root.
    React.createElement(ProposalDocument, {
      input: {
        title: input.title ?? 'Cleaning Proposal',
        proposalDate: input.proposalDate,
        preparedBy: input.preparedBy,
        customer: input.customer,
        building: input.building
          ? { name: input.building.name ?? '', address: input.building.address, sqft: input.building.sqft }
          : undefined,
        lineItems: input.lineItems,
        scopeLines: input.scopeLines,
        totalCents: monthlyCents,
        subtotalCents: subtotalCents !== monthlyCents ? subtotalCents : undefined,
      },
    })
  ).toBuffer();
  return await streamToBytes(stream);
}

export async function renderInvoiceV5(input: {
  invoiceNumber: string;
  invoiceDate: string;
  dueDate: string | null;
  status: string;
  preparedBy: { name: string; contactEmail?: string; contactPhone?: string };
  customer?: {
    name: string;
    contactName?: string;
    address?: string;
    contactEmail?: string;
    contactPhone?: string;
  };
  // v3 invoice line items use qtyX100/rateCents; v5 uses sqft/hoursX100/rateCentsPerHour.
  // Wrapper normalizes the v3 fields to the v5 shape.
  lineItems: Array<{
    description: string;
    qtyX100?: number;
    rateCents?: number;
    totalCents: number;
    sortOrder?: number;
    // v5-native fields (preferred when present):
    sqft?: number;
    hoursX100?: number;
    rateCentsPerHour?: number;
    count?: number;
    freq?: string;
    task?: string;
  }>;
  subtotalCents: number;
  totalCents: number;
  taxCents?: number;
  notes?: string | null;
}): Promise<Uint8Array> {
  const { pdf } = await import('@react-pdf/renderer');
  // Normalize v3 line items to the v5 shape. Invoices typically use a
  // simpler line model (unit price × qty = total) so we map the
  // qtyX100/rateCents pair to hoursX100/rateCentsPerHour.
  const v5LineItems = input.lineItems.map((li) => ({
    description: li.description,
    task: li.task,
    sqft: li.sqft ?? 0,
    hoursX100: li.hoursX100 ?? li.qtyX100 ?? 0,
    rateCentsPerHour: li.rateCentsPerHour ?? li.rateCents ?? 0,
    totalCents: li.totalCents,
    count: li.count ?? 1,
    freq: li.freq,
  }));
  const stream = await pdf(
    // @ts-expect-error - React-PDF's React types vs @types/react conflict on the Document root.
    React.createElement(InvoiceDocument, {
      input: {
        invoiceNumber: input.invoiceNumber,
        invoiceDate: input.invoiceDate,
        // v5 expects a string dueDate; fall back to issue date + 30 days if absent.
        dueDate: input.dueDate ?? new Date(new Date(input.invoiceDate).getTime() + 30 * 24 * 60 * 60 * 1000).toISOString(),
        status: input.status,
        preparedBy: input.preparedBy,
        customer: input.customer,
        lineItems: v5LineItems,
        subtotalCents: input.subtotalCents,
        totalCents: input.totalCents,
      },
    })
  ).toBuffer();
  return await streamToBytes(stream);
}

// Collect a Node ReadableStream (or any async-iterable of Uint8Array) into
// a single Uint8Array. Works in both Node and Cloudflare Workers.
async function streamToBytes(stream: NodeJS.ReadableStream | AsyncIterable<Uint8Array>): Promise<Uint8Array> {
  const chunks: Uint8Array[] = [];
  if ('getReader' in stream && typeof (stream as any).getReader === 'function') {
    const reader = (stream as any).getReader();
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (value) chunks.push(value);
    }
  } else {
    for await (const chunk of stream as AsyncIterable<Uint8Array>) {
      chunks.push(chunk);
    }
  }
  let total = 0;
  for (const c of chunks) total += c.length;
  const out = new Uint8Array(total);
  let offset = 0;
  for (const c of chunks) {
    out.set(c, offset);
    offset += c.length;
  }
  return out;
}
