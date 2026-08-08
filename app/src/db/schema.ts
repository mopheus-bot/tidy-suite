/**
 * Drizzle schema for Tidy v1.
 *
 * Sections:
 *   §A better-auth tables (user, session, account, verification)
 *   §B Tidy org + membership
 *   §C Bidding engine
 *   §D CRM
 *   §E Buildings / Areas
 *   §F Bids
 *   §G Invoicing
 *   §H Email + Audit log
 *
 * The better-auth tables (§A) are hand-written to match better-auth 1.x
 * Drizzle SQLite expectations exactly. See https://better-auth.com/docs/concepts/database
 *
 * Conventions:
 * - IDs are text (ULID-style). better-auth generates its own IDs for §A.
 * - All money is stored in cents (integer).
 * - All timestamps are unix epoch ms (D1 SQLite doesn't have native datetime).
 * - Soft-deletes are NOT in v1 (clean deletes; we have CSV export for backup).
 */

import { sqliteTable, text, integer, index, uniqueIndex } from 'drizzle-orm/sqlite-core';
import { sql } from 'drizzle-orm';

// ============================================================================
// §A. better-auth core tables
// ============================================================================

export const user = sqliteTable('user', {
  id: text('id').primaryKey(),
  name: text('name').notNull(),
  email: text('email').notNull().unique(),
  emailVerified: integer('email_verified', { mode: 'boolean' }).notNull().default(false),
  image: text('image'),
  createdAt: integer('created_at', { mode: 'timestamp_ms' })
    .notNull()
    .default(sql`(unixepoch() * 1000)`),
  updatedAt: integer('updated_at', { mode: 'timestamp_ms' })
    .notNull()
    .default(sql`(unixepoch() * 1000)`),
});

export const session = sqliteTable(
  'session',
  {
    id: text('id').primaryKey(),
    expiresAt: integer('expires_at', { mode: 'timestamp_ms' }).notNull(),
    token: text('token').notNull().unique(),
    createdAt: integer('created_at', { mode: 'timestamp_ms' })
      .notNull()
      .default(sql`(unixepoch() * 1000)`),
    updatedAt: integer('updated_at', { mode: 'timestamp_ms' })
      .notNull()
      .default(sql`(unixepoch() * 1000)`),
    ipAddress: text('ip_address'),
    userAgent: text('user_agent'),
    userId: text('user_id')
      .notNull()
      .references(() => user.id, { onDelete: 'cascade' }),
  },
  (t) => ({
    userIdx: index('session_user_idx').on(t.userId),
  })
);

export const account = sqliteTable(
  'account',
  {
    id: text('id').primaryKey(),
    accountId: text('account_id').notNull(),
    providerId: text('provider_id').notNull(),
    userId: text('user_id')
      .notNull()
      .references(() => user.id, { onDelete: 'cascade' }),
    accessToken: text('access_token'),
    refreshToken: text('refresh_token'),
    idToken: text('id_token'),
    accessTokenExpiresAt: integer('access_token_expires_at', { mode: 'timestamp_ms' }),
    refreshTokenExpiresAt: integer('refresh_token_expires_at', { mode: 'timestamp_ms' }),
    scope: text('scope'),
    password: text('password'),
    createdAt: integer('created_at', { mode: 'timestamp_ms' })
      .notNull()
      .default(sql`(unixepoch() * 1000)`),
    updatedAt: integer('updated_at', { mode: 'timestamp_ms' })
      .notNull()
      .default(sql`(unixepoch() * 1000)`),
  },
  (t) => ({
    userIdx: index('account_user_idx').on(t.userId),
    providerIdx: index('account_provider_idx').on(t.providerId, t.accountId),
  })
);

export const verification = sqliteTable(
  'verification',
  {
    id: text('id').primaryKey(),
    identifier: text('identifier').notNull(),
    value: text('value').notNull(),
    expiresAt: integer('expires_at', { mode: 'timestamp_ms' }).notNull(),
    createdAt: integer('created_at', { mode: 'timestamp_ms' })
      .notNull()
      .default(sql`(unixepoch() * 1000)`),
    updatedAt: integer('updated_at', { mode: 'timestamp_ms' })
      .notNull()
      .default(sql`(unixepoch() * 1000)`),
  },
  (t) => ({
    identifierIdx: index('verification_identifier_idx').on(t.identifier),
  })
);

// ============================================================================
// §B. Organizations + memberships
// ============================================================================

export const organizations = sqliteTable('organizations', {
  id: text('id').primaryKey(),
  name: text('name').notNull(),
  // The user who created the org (always the first owner).
  createdBy: text('created_by')
    .notNull()
    .references(() => user.id, { onDelete: 'restrict' }),
  // Stripe customer id, set on first successful checkout.
  stripeCustomerId: text('stripe_customer_id'),
  // Free-form settings JSON (currency, default price profile, etc.).
  settings: text('settings', { mode: 'json' }).$type<Record<string, unknown>>(),
  createdAt: integer('created_at', { mode: 'timestamp_ms' }).notNull().default(sql`(unixepoch() * 1000)`),
  updatedAt: integer('updated_at', { mode: 'timestamp_ms' }).notNull().default(sql`(unixepoch() * 1000)`),
});

/**
 * A user can be a member of multiple orgs. Each membership has a role.
 * v0.1: most users will be in one org. The schema supports many.
 */
export const members = sqliteTable(
  'members',
  {
    id: text('id').primaryKey(),
    orgId: text('org_id')
      .notNull()
      .references(() => organizations.id, { onDelete: 'cascade' }),
    userId: text('user_id')
      .notNull()
      .references(() => user.id, { onDelete: 'cascade' }),
    role: text('role', { enum: ['owner', 'admin', 'member'] }).notNull().default('owner'),
    invitedBy: text('invited_by').references(() => user.id, { onDelete: 'set null' }),
    invitedAt: integer('invited_at', { mode: 'timestamp_ms' }),
    acceptedAt: integer('accepted_at', { mode: 'timestamp_ms' }),
    createdAt: integer('created_at', { mode: 'timestamp_ms' })
      .notNull()
      .default(sql`(unixepoch() * 1000)`),
    updatedAt: integer('updated_at', { mode: 'timestamp_ms' })
      .notNull()
      .default(sql`(unixepoch() * 1000)`),
  },
  (t) => ({
    userOrgIdx: index('members_user_org_idx').on(t.userId, t.orgId),
    orgIdx: index('members_org_idx').on(t.orgId),
  })
);

// ============================================================================
// §C. Bidding engine
// ============================================================================

/**
 * A price profile is an operator's tuned calculator: their wages, overhead, profit, productivity rates, etc.
 * Each org can have multiple profiles (e.g. "Daytime commercial", "Nightly commercial", "Residential").
 * The what-if comparison feature lets an operator switch profiles mid-bid.
 */
export const priceProfiles = sqliteTable(
  'price_profiles',
  {
    id: text('id').primaryKey(),
    orgId: text('org_id')
      .notNull()
      .references(() => organizations.id, { onDelete: 'cascade' }),
    name: text('name').notNull(),
    isDefault: integer('is_default', { mode: 'boolean' }).notNull().default(false),
    // Wage in cents per hour.
    wagePerHourCents: integer('wage_per_hour_cents').notNull(),
    // Overhead % (0–100). Applied to total labor cost.
    overheadPct: integer('overhead_pct').notNull(),
    // Profit % (0–100). Applied to (labor + overhead + consumables).
    profitPct: integer('profit_pct').notNull(),
    // JSON: { "office": 2500, "restroom": 800, "lobby": 3000, ... } (sq ft per hour per task type)
    productivity: text('productivity', { mode: 'json' }).$type<Record<string, number>>().notNull(),
    // Cents per square foot for consumables.
    consumablesPerSqftCents: integer('consumables_per_sqft_cents').notNull().default(0),
    // Region (e.g., "US-CA-BayArea"). For future regional adjustments.
    region: text('region'),
    createdAt: integer('created_at', { mode: 'timestamp_ms' }).notNull().default(sql`(unixepoch() * 1000)`),
    updatedAt: integer('updated_at', { mode: 'timestamp_ms' }).notNull().default(sql`(unixepoch() * 1000)`),
  },
  (t) => ({
    orgIdx: index('price_profiles_org_idx').on(t.orgId),
  })
);

// ============================================================================
// §D. CRM
// ============================================================================

export const customers = sqliteTable(
  'customers',
  {
    id: text('id').primaryKey(),
    orgId: text('org_id')
      .notNull()
      .references(() => organizations.id, { onDelete: 'cascade' }),
    name: text('name').notNull(),
    address: text('address'),
    contactName: text('contact_name'),
    contactEmail: text('contact_email'),
    contactPhone: text('contact_phone'),
    notes: text('notes'),
    createdAt: integer('created_at', { mode: 'timestamp_ms' }).notNull().default(sql`(unixepoch() * 1000)`),
    updatedAt: integer('updated_at', { mode: 'timestamp_ms' }).notNull().default(sql`(unixepoch() * 1000)`),
  },
  (t) => ({
    orgIdx: index('customers_org_idx').on(t.orgId),
  })
);

export const prospects = sqliteTable(
  'prospects',
  {
    id: text('id').primaryKey(),
    orgId: text('org_id')
      .notNull()
      .references(() => organizations.id, { onDelete: 'cascade' }),
    source: text('source', { enum: ['web_form', 'referral', 'manual', 'import'] }).notNull().default('manual'),
    name: text('name').notNull(),
    contactName: text('contact_name'),
    contactEmail: text('contact_email'),
    contactPhone: text('contact_phone'),
    status: text('status', { enum: ['new', 'contacted', 'quoted', 'won', 'lost'] })
      .notNull()
      .default('new'),
    notes: text('notes'),
    createdAt: integer('created_at', { mode: 'timestamp_ms' }).notNull().default(sql`(unixepoch() * 1000)`),
    updatedAt: integer('updated_at', { mode: 'timestamp_ms' }).notNull().default(sql`(unixepoch() * 1000)`),
  },
  (t) => ({
    orgIdx: index('prospects_org_idx').on(t.orgId),
    statusIdx: index('prospects_status_idx').on(t.orgId, t.status),
  })
);

// ============================================================================
// §E. Buildings / Areas
// ============================================================================

export const buildings = sqliteTable(
  'buildings',
  {
    id: text('id').primaryKey(),
    orgId: text('org_id')
      .notNull()
      .references(() => organizations.id, { onDelete: 'cascade' }),
    customerId: text('customer_id').references(() => customers.id, { onDelete: 'cascade' }),
    prospectId: text('prospect_id').references(() => prospects.id, { onDelete: 'cascade' }),
    name: text('name').notNull(),
    address: text('address'),
    sqft: integer('sqft'),
    numRooms: integer('num_rooms'),
    // Segment discriminator — 'commercial' or 'residential'.
    // Drives which task taxonomy the bid builder uses.
    segment: text('segment', { enum: ['commercial', 'residential'] })
      .notNull()
      .default('commercial'),
    notes: text('notes'),
    createdAt: integer('created_at', { mode: 'timestamp_ms' }).notNull().default(sql`(unixepoch() * 1000)`),
    updatedAt: integer('updated_at', { mode: 'timestamp_ms' }).notNull().default(sql`(unixepoch() * 1000)`),
  },
  (t) => ({
    orgIdx: index('buildings_org_idx').on(t.orgId),
    customerIdx: index('buildings_customer_idx').on(t.customerId),
    prospectIdx: index('buildings_prospect_idx').on(t.prospectId),
  })
);

export const areas = sqliteTable(
  'areas',
  {
    id: text('id').primaryKey(),
    buildingId: text('building_id')
      .notNull()
      .references(() => buildings.id, { onDelete: 'cascade' }),
    name: text('name').notNull(),
    sqft: integer('sqft'),
    surface: text('surface'),
    // Task to perform (e.g. "vacuum", "mop", "sanitize", "dust").
    // v1 task catalog is hardcoded; v2 lets operators define their own.
    task: text('task'),
    notes: text('notes'),
  },
  (t) => ({
    buildingIdx: index('areas_building_idx').on(t.buildingId),
  })
);

// ============================================================================
// §F. Bids
// ============================================================================

export const bids = sqliteTable(
  'bids',
  {
    id: text('id').primaryKey(),
    orgId: text('org_id')
      .notNull()
      .references(() => organizations.id, { onDelete: 'cascade' }),
    customerId: text('customer_id').references(() => customers.id, { onDelete: 'set null' }),
    prospectId: text('prospect_id').references(() => prospects.id, { onDelete: 'set null' }),
    buildingId: text('building_id').references(() => buildings.id, { onDelete: 'set null' }),
    priceProfileId: text('price_profile_id').references(() => priceProfiles.id, { onDelete: 'set null' }),
    title: text('title').notNull(),
    status: text('status', { enum: ['draft', 'sent', 'viewed', 'won', 'lost'] })
      .notNull()
      .default('draft'),
    totalCents: integer('total_cents').notNull().default(0),
    /**
     * Visits per month (1 = one-time, 22 = nightly M–F, etc.).
     * Stored on the bid so the PDF's "monthly total" matches what the operator
     * saved. Defaults to 1 (one-time deep clean, etc.).
     */
    visitsPerMonth: integer('visits_per_month').notNull().default(1),
    /**
     * Optional subtitle rendered on the PDF cover page (e.g. "Q3 2026
     * refresh" or "Punch-list after May 12 walk-through"). Max 200 chars.
     * Persisted on the bid so the operator doesn't have to re-enter it
     * every time they regenerate the PDF.
     */
    coverSubtitle: text('cover_subtitle'),
    // Tracking
    sentAt: integer('sent_at', { mode: 'timestamp_ms' }),
    viewedAt: integer('viewed_at', { mode: 'timestamp_ms' }),
    decidedAt: integer('decided_at', { mode: 'timestamp_ms' }),
    followUpCount: integer('follow_up_count').notNull().default(0),
    // PDF
    pdfR2Key: text('pdf_r2_key'),
    createdAt: integer('created_at', { mode: 'timestamp_ms' }).notNull().default(sql`(unixepoch() * 1000)`),
    updatedAt: integer('updated_at', { mode: 'timestamp_ms' }).notNull().default(sql`(unixepoch() * 1000)`),
  },
  (t) => ({
    orgStatusIdx: index('bids_org_status_idx').on(t.orgId, t.status),
    orgCreatedIdx: index('bids_org_created_idx').on(t.orgId, t.createdAt),
  })
);

export const bidLineItems = sqliteTable(
  'bid_line_items',
  {
    id: text('id').primaryKey(),
    bidId: text('bid_id')
      .notNull()
      .references(() => bids.id, { onDelete: 'cascade' }),
    areaId: text('area_id').references(() => areas.id, { onDelete: 'set null' }),
    description: text('description').notNull(),
    task: text('task'),
    // Denormalized snapshot fields (cached so a price-profile change doesn't rewrite history).
    // hours stored as int * 100 to avoid floats (e.g. 2.4 hours = 240).
    sqft: integer('sqft').notNull().default(0),
    hoursX100: integer('hours_x100').notNull().default(0),
    rateCentsPerHour: integer('rate_cents_per_hour').notNull().default(0),
    totalCents: integer('total_cents').notNull(),
    sortOrder: integer('sort_order').notNull().default(0),
  },
  (t) => ({
    bidIdx: index('bid_line_items_bid_idx').on(t.bidId),
  })
);

export const bidAttachments = sqliteTable(
  'bid_attachments',
  {
    id: text('id').primaryKey(),
    bidId: text('bid_id')
      .notNull()
      .references(() => bids.id, { onDelete: 'cascade' }),
    r2Key: text('r2_key').notNull(),
    filename: text('filename').notNull(),
    contentType: text('content_type').notNull(),
    sizeBytes: integer('size_bytes').notNull(),
    createdAt: integer('created_at', { mode: 'timestamp_ms' }).notNull().default(sql`(unixepoch() * 1000)`),
  },
  (t) => ({
    bidIdx: index('bid_attachments_bid_idx').on(t.bidId),
  })
);

export const bidTemplates = sqliteTable(
  'bid_templates',
  {
    id: text('id').primaryKey(),
    orgId: text('org_id')
      .notNull()
      .references(() => organizations.id, { onDelete: 'cascade' }),
    name: text('name').notNull(),
    // JSON: array of { description, task, hoursX100, rateCentsPerHour, totalCents }
    lineItems: text('line_items', { mode: 'json' })
      .$type<Array<Record<string, unknown>>>()
      .notNull(),
    createdAt: integer('created_at', { mode: 'timestamp_ms' }).notNull().default(sql`(unixepoch() * 1000)`),
    updatedAt: integer('updated_at', { mode: 'timestamp_ms' }).notNull().default(sql`(unixepoch() * 1000)`),
  },
  (t) => ({
    orgIdx: index('bid_templates_org_idx').on(t.orgId),
  })
);

// ============================================================================
// §G. Invoicing
// ============================================================================

export const invoices = sqliteTable(
  'invoices',
  {
    id: text('id').primaryKey(),
    orgId: text('org_id')
      .notNull()
      .references(() => organizations.id, { onDelete: 'cascade' }),
    customerId: text('customer_id')
      .notNull()
      .references(() => customers.id, { onDelete: 'restrict' }),
    bidId: text('bid_id').references(() => bids.id, { onDelete: 'set null' }),
    invoiceNumber: text('invoice_number').notNull(),
    status: text('status', { enum: ['draft', 'sent', 'paid', 'overdue', 'void'] })
      .notNull()
      .default('draft'),
    subtotalCents: integer('subtotal_cents').notNull(),
    taxCents: integer('tax_cents').notNull().default(0),
    totalCents: integer('total_cents').notNull(),
    dueDate: integer('due_date', { mode: 'timestamp_ms' }),
    paidAt: integer('paid_at', { mode: 'timestamp_ms' }),
    createdAt: integer('created_at', { mode: 'timestamp_ms' }).notNull().default(sql`(unixepoch() * 1000)`),
    updatedAt: integer('updated_at', { mode: 'timestamp_ms' }).notNull().default(sql`(unixepoch() * 1000)`),
  },
  (t) => ({
    orgStatusIdx: index('invoices_org_status_idx').on(t.orgId, t.status),
    orgDueIdx: index('invoices_org_due_idx').on(t.orgId, t.dueDate),
    numberIdx: uniqueIndex('invoices_number_idx').on(t.orgId, t.invoiceNumber),
  })
);

export const invoiceLineItems = sqliteTable(
  'invoice_line_items',
  {
    id: text('id').primaryKey(),
    invoiceId: text('invoice_id')
      .notNull()
      .references(() => invoices.id, { onDelete: 'cascade' }),
    description: text('description').notNull(),
    qtyX100: integer('qty_x100').notNull(),
    rateCents: integer('rate_cents').notNull(),
    totalCents: integer('total_cents').notNull(),
    sortOrder: integer('sort_order').notNull().default(0),
  },
  (t) => ({
    invoiceIdx: index('invoice_line_items_invoice_idx').on(t.invoiceId),
  })
);

export const payments = sqliteTable(
  'payments',
  {
    id: text('id').primaryKey(),
    invoiceId: text('invoice_id')
      .notNull()
      .references(() => invoices.id, { onDelete: 'cascade' }),
    stripePaymentId: text('stripe_payment_id'),
    amountCents: integer('amount_cents').notNull(),
    status: text('status', { enum: ['pending', 'succeeded', 'failed', 'refunded'] })
      .notNull()
      .default('pending'),
    method: text('method', { enum: ['card', 'ach', 'wire', 'cash', 'check', 'other'] }),
    paidAt: integer('paid_at', { mode: 'timestamp_ms' }),
    createdAt: integer('created_at', { mode: 'timestamp_ms' }).notNull().default(sql`(unixepoch() * 1000)`),
  },
  (t) => ({
    invoiceIdx: index('payments_invoice_idx').on(t.invoiceId),
  })
);

// ============================================================================
// §H. Email + Audit log
// ============================================================================

export const emailLog = sqliteTable(
  'email_log',
  {
    id: text('id').primaryKey(),
    orgId: text('org_id')
      .notNull()
      .references(() => organizations.id, { onDelete: 'cascade' }),
    customerId: text('customer_id').references(() => customers.id, { onDelete: 'set null' }),
    prospectId: text('prospect_id').references(() => prospects.id, { onDelete: 'set null' }),
    bidId: text('bid_id').references(() => bids.id, { onDelete: 'set null' }),
    type: text('type', {
      enum: ['bid_sent', 'bid_followup', 'invoice_sent', 'invoice_reminder', 'welcome', 'beta_application'],
    }).notNull(),
    subject: text('subject').notNull(),
    resendMessageId: text('resend_message_id'),
    openedAt: integer('opened_at', { mode: 'timestamp_ms' }),
    clickedAt: integer('clicked_at', { mode: 'timestamp_ms' }),
    sentAt: integer('sent_at', { mode: 'timestamp_ms' })
      .notNull()
      .default(sql`(unixepoch() * 1000)`),
  },
  (t) => ({
    orgSentIdx: index('email_log_org_sent_idx').on(t.orgId, t.sentAt),
  })
);

export const bidShareTokens = sqliteTable(
  'bid_share_tokens',
  {
    id: text('id').primaryKey(),
    bidId: text('bid_id')
      .notNull()
      .references(() => bids.id, { onDelete: 'cascade' }),
    orgId: text('org_id')
      .notNull()
      .references(() => organizations.id, { onDelete: 'cascade' }),
    /** The unguessable token. Public; the only thing the URL needs. */
    token: text('token').notNull().unique(),
    /** ISO epoch ms. */
    expiresAt: integer('expires_at').notNull(),
    /** ISO epoch ms; bumped on every GET /share/:token. */
    lastViewedAt: integer('last_viewed_at'),
    viewCount: integer('view_count').notNull().default(0),
    /** Optional label the operator can give the link (e.g. "sent to Sarah"). */
    label: text('label'),
    /** Set by the org member that created the token. */
    createdBy: text('created_by').references(() => user.id, { onDelete: 'set null' }),
    createdAt: integer('created_at', { mode: 'timestamp_ms' })
      .notNull()
      .default(sql`(unixepoch() * 1000)`),
    revokedAt: integer('revoked_at'),
  },
  (t) => ({
    bidIdx: index('bid_share_tokens_bid_idx').on(t.bidId),
    orgIdx: index('bid_share_tokens_org_idx').on(t.orgId),
  })
);

export const auditLog = sqliteTable(
  'audit_log',
  {
    id: text('id').primaryKey(),
    orgId: text('org_id')
      .notNull()
      .references(() => organizations.id, { onDelete: 'cascade' }),
    actorId: text('actor_id').references(() => user.id, { onDelete: 'set null' }),
    action: text('action').notNull(),
    targetType: text('target_type'),
    targetId: text('target_id'),
    metadata: text('metadata', { mode: 'json' }).$type<Record<string, unknown>>(),
    createdAt: integer('created_at', { mode: 'timestamp_ms' }).notNull().default(sql`(unixepoch() * 1000)`),
  },
  (t) => ({
    orgCreatedIdx: index('audit_log_org_created_idx').on(t.orgId, t.createdAt),
  })
);
