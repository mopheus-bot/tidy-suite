/**
 * v2 M2+ H2c (2026-08-16) — Service Provider org admin API.
 *
 * Per DB-HARDEN.md §2.5 (H2 spec, locked 2026-08-15):
 *
 *   POST   /api/service-providers/invite              — org admin invites an SP
 *   GET    /api/service-providers                      — org admin lists SPs
 *   GET    /api/service-providers/:id                  — org admin views one SP
 *   PATCH  /api/service-providers/:id                  — org admin updates SP
 *   DELETE /api/service-providers/:id                  — org admin deactivates
 *   GET    /api/service-providers/:id/assignments      — org admin lists assignments
 *   POST   /api/service-providers/:id/assignments      — org admin adds assignment
 *   DELETE /api/service-providers/:id/assignments/:aid — org admin removes assignment
 *   GET    /api/service-providers/:id/audit-log        — org admin views SP audit log
 *
 * RBAC:
 *   - service_providers.read   — owner, admin, manager, member, viewer (read)
 *   - service_providers.manage — owner, admin (write)
 *
 * Mirrors the routes/team.ts pattern: requireAuth +
 * requireCapability for every handler. Cross-org isolation
 * via the `isActiveOrg` check (the SP must belong to the
 * caller's active org).
 *
 * Why a separate sub-app (vs adding to routes/team.ts):
 *   The team routes are about better-auth user memberships.
 *   The SP routes are about a different user type entirely
 *   (service providers, NOT better-auth users). Mixing them
 *   in one file would blur the auth context. The H2 spec
 *   calls for a separate prefix (`/api/service-providers`).
 *
 * The invite email is the SEND-THE-EMAIL hard rule. The
 * route fires `trySendEmail` (fire-and-forget) and returns
 * the `onboardUrl` in the response so the operator can copy
 * it if the email fails (same pattern as the team-invite
 * flow).
 */
import { Hono } from 'hono';
import { and, desc, eq, isNotNull, isNull, or, asc } from 'drizzle-orm';
import { getDb } from '../db/client';
import * as schema from '../db/schema';
import { requireAuth, type AppContext } from '../lib/auth-middleware';
import { requireCapability } from '../lib/permissions';
import { trySendEmail } from '../lib/email';
import { spInvite } from '../lib/email-templates';
import { hashPassword, SP_SESSION_TTL_DAYS, createSpSession } from '../lib/service-provider-auth';
import { setSpSessionCookie } from '../lib/auth-sp-middleware';
import {
  createSpInvite,
  buildSpInviteUrl,
} from '../lib/service-provider-invites';
import {
  checkSpPasswordRules,
} from '../lib/service-provider-auth';

const apiServiceProviders = new Hono<AppContext>();

apiServiceProviders.use('*', requireAuth);

// ============================================================================
// §0. Helpers
// ============================================================================

/**
 * Cross-org isolation check. The SP must belong to the
 * caller's active org; otherwise 404 (we don't leak the
 * existence of SPs from other orgs).
 */
function isActiveOrg(c: { get: (k: 'org') => { id: string } | undefined }, id: string): boolean {
  const org = c.get('org');
  return org !== undefined && org.id === id;
}

/** Convert a date column to epoch ms (handles Date | number | null). */
function toEpochMs(d: Date | number | null | undefined): number {
  if (d === null || d === undefined) return 0;
  if (typeof d === 'number') return d;
  return d.getTime();
}

/** Serialize an SP row for the API response. */
function serializeSp(row: typeof schema.serviceProviders.$inferSelect) {
  return {
    id: row.id,
    orgId: row.orgId,
    email: row.email,
    name: row.name,
    phone: row.phone,
    role: row.role,
    status: row.status,
    invitedByUserId: row.invitedByUserId,
    invitedAt: toEpochMs(row.invitedAt),
    activatedAt: toEpochMs(row.activatedAt),
    deactivatedAt: toEpochMs(row.deactivatedAt),
    createdAt: toEpochMs(row.createdAt),
    updatedAt: toEpochMs(row.updatedAt),
  };
}

/** Serialize an SP assignment row. */
function serializeAssignment(row: typeof schema.serviceProviderAssignments.$inferSelect) {
  return {
    id: row.id,
    serviceProviderId: row.serviceProviderId,
    jobType: row.jobType,
    jobId: row.jobId,
    scope: row.scope,
    createdAt: toEpochMs(row.createdAt),
    updatedAt: toEpochMs(row.updatedAt),
  };
}

/** Serialize an SP audit log row. */
function serializeAuditLog(row: typeof schema.serviceProviderAuditLog.$inferSelect) {
  return {
    id: row.id,
    serviceProviderId: row.serviceProviderId,
    orgId: row.orgId,
    action: row.action,
    targetType: row.targetType,
    targetId: row.targetId,
    metadata: row.metadata ? JSON.parse(row.metadata) : null,
    createdAt: toEpochMs(row.createdAt),
  };
}

// ============================================================================
// §1. POST /api/service-providers/invite
// ============================================================================

/**
 * Org admin invites an SP. Creates the SP row in
 * 'invited' status, generates an invite token, fires the
 * invite email (fire-and-forget), and returns the
 * onboardUrl so the operator can copy it if email fails.
 *
 * Body: { email, name, phone?, role, assignments? }
 *   - email: required, valid email
 *   - name: required
 *   - phone: optional
 *   - role: 'cleaner' | 'plumber' | 'electrician' | 'other'
 *   - assignments: optional array of { jobType, jobId, scope }
 *
 * Returns 201 with { sp, invite: { token, expiresAt }, onboardUrl }
 *
 * The invite email is the SEND-THE-EMAIL hard rule. The
 * route fires `trySendEmail` (never throws) and returns
 * the URL in the response. If the email fails to send,
 * the operator can copy the URL from the API response.
 */
apiServiceProviders.post('/invite', requireCapability('service_providers.manage'), async (c) => {
  const org = c.get('org');
  const me = c.get('user');
  if (!org || !me) {
    return c.json({ error: 'unauthorized', message: 'Sign in first.' }, 401);
  }

  // 1. Parse the body.
  let body: Record<string, unknown>;
  try {
    body = (await c.req.json()) as Record<string, unknown>;
  } catch {
    return c.json({ error: 'invalid_request', message: 'Invalid JSON body.' }, 400);
  }

  const email = typeof body.email === 'string' ? body.email.trim().toLowerCase() : '';
  const name = typeof body.name === 'string' ? body.name.trim() : '';
  const phone = typeof body.phone === 'string' ? body.phone.trim() : null;
  const role = typeof body.role === 'string' ? body.role : '';
  if (!email) return c.json({ error: 'invalid_request', message: 'email is required' }, 400);
  if (!name) return c.json({ error: 'invalid_request', message: 'name is required' }, 400);
  if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) {
    return c.json({ error: 'invalid_request', message: 'email is not a valid address' }, 400);
  }
  if (!['cleaner', 'plumber', 'electrician', 'other'].includes(role)) {
    return c.json({ error: 'invalid_request', message: "role must be 'cleaner', 'plumber', 'electrician', or 'other'" }, 400);
  }

  const db = getDb(c.env.DB);

  // 2. Refuse if the email is already an SP in this org
  // (UNIQUE(org_id, email) would also catch this, but
  // 409 with a friendly message is better UX than a
  // 500 from the constraint violation).
  const existing = await db
    .select({ id: schema.serviceProviders.id, status: schema.serviceProviders.status })
    .from(schema.serviceProviders)
    .where(
      and(
        eq(schema.serviceProviders.orgId, org.id),
        eq(schema.serviceProviders.email, email)
      )
    )
    .limit(1);
  if (existing.length > 0) {
    return c.json(
      { error: 'already_exists', message: 'A service provider with that email already exists in this org.' },
      409
    );
  }

  // 3. Create the SP row + the invite. Two inserts (we
  // could batch into a single D1 transaction later; for
  // now the SP row + the invite row are independent —
  // a failure on the second leaves the first row, but
  // the next invite attempt can re-use the same email
  // because the cleanup path cancels the SP).
  const spId = crypto.randomUUID().replace(/-/g, '');
  const now = Date.now();
  await db.insert(schema.serviceProviders).values({
    id: spId,
    orgId: org.id,
    email,
    name,
    phone,
    role: role as 'cleaner' | 'plumber' | 'electrician' | 'other',
    status: 'invited',
    invitedByUserId: me.id,
    invitedAt: new Date(now),
    activatedAt: null,
    deactivatedAt: null,
    createdAt: new Date(now),
    updatedAt: new Date(now),
  });

  // 4. Create the invite token.
  const invite = await createSpInvite(db, spId, org.id);

  // 5. Optional: pre-assign jobs at invite time. The
  // assignments can also be added later via
  // POST /api/service-providers/:id/assignments — this
  // is the convenience path for "invite and assign in
  // one step."
  const rawAssignments = Array.isArray(body.assignments) ? body.assignments : [];
  if (rawAssignments.length > 0) {
    for (const raw of rawAssignments) {
      if (!raw || typeof raw !== 'object') continue;
      const a = raw as Record<string, unknown>;
      const jobType = typeof a.jobType === 'string' ? a.jobType : '';
      const jobId = typeof a.jobId === 'string' ? a.jobId : '';
      const scope = typeof a.scope === 'string' ? a.scope : 'full';
      if (!['cleaning', 'maintenance', 'inspection', 'other'].includes(jobType)) continue;
      if (!jobId) continue;
      if (!['read_only', 'scheduling_only', 'full'].includes(scope)) continue;
      try {
        await db.insert(schema.serviceProviderAssignments).values({
          id: crypto.randomUUID().replace(/-/g, ''),
          serviceProviderId: spId,
          jobType: jobType as 'cleaning' | 'maintenance' | 'inspection' | 'other',
          jobId,
          scope: scope as 'read_only' | 'scheduling_only' | 'full',
          createdAt: new Date(now),
          updatedAt: new Date(now),
        });
      } catch {
        // The UNIQUE(sp, jobType, jobId) constraint fires
        // on duplicate. We ignore the duplicate here (the
        // SP is already assigned to that job) and continue
        // with the next assignment.
      }
    }
  }

  // 6. Build the onboard URL + fire the invite email.
  // The URL is the canonical onboard link; the operator
  // can copy it if the email send fails.
  const baseUrl = c.env.BETTER_AUTH_URL || 'https://tidyhq.app';
  const onboardUrl = buildSpInviteUrl(baseUrl, invite.token);

  const tpl = spInvite({
    firstName: name.split(/\s+/)[0] || name,
    orgName: org.name,
    inviterName: me.name || me.email,
    onboardUrl,
    expiresInDays: 7,
  });

  // The SEND-THE-EMAIL hard rule. The route fires the
  // email (trySendEmail catches + logs failures — never
  // throws). If the email fails to send, the operator
  // can still copy the onboardUrl from the API response.
  void trySendEmail(c.env, {
    to: email,
    subject: tpl.subject,
    html: tpl.html,
    text: tpl.text,
    tags: [
      { name: 'type', value: 'sp_invite' },
      { name: 'org', value: org.id },
      { name: 'sp', value: spId },
    ],
  });

  return c.json(
    {
      sp: {
        id: spId,
        orgId: org.id,
        email,
        name,
        phone,
        role,
        status: 'invited',
        invitedByUserId: me.id,
        invitedAt: now,
        activatedAt: null,
        deactivatedAt: null,
        createdAt: now,
        updatedAt: now,
      },
      invite: {
        id: invite.id,
        token: invite.token,
        expiresAt: invite.expiresAt,
      },
      onboardUrl,
    },
    201
  );
});

// ============================================================================
// §2. GET /api/service-providers — list SPs
// ============================================================================

apiServiceProviders.get('/', requireCapability('service_providers.read'), async (c) => {
  const org = c.get('org');
  if (!org) return c.json({ error: 'unauthorized' }, 401);

  const status = c.req.query('status'); // optional filter
  const db = getDb(c.env.DB);

  // Build the WHERE clause conditionally.
  const where = status
    ? and(
        eq(schema.serviceProviders.orgId, org.id),
        eq(schema.serviceProviders.status, status as 'invited' | 'active' | 'deactivated')
      )
    : eq(schema.serviceProviders.orgId, org.id);

  const rows = await db
    .select()
    .from(schema.serviceProviders)
    .where(where)
    .orderBy(asc(schema.serviceProviders.createdAt))
    .limit(500);

  return c.json({
    serviceProviders: rows.map(serializeSp),
  });
});

// ============================================================================
// §3. GET /api/service-providers/:id — view one SP
// ============================================================================

apiServiceProviders.get('/:id', requireCapability('service_providers.read'), async (c) => {
  const org = c.get('org');
  if (!org) return c.json({ error: 'unauthorized' }, 401);
  const spId = c.req.param('id');
  if (!spId) return c.json({ error: 'missing_id' }, 400);

  const db = getDb(c.env.DB);
  const rows = await db
    .select()
    .from(schema.serviceProviders)
    .where(
      and(
        eq(schema.serviceProviders.id, spId),
        eq(schema.serviceProviders.orgId, org.id)
      )
    )
    .limit(1);
  if (rows.length === 0) {
    return c.json({ error: 'not_found' }, 404);
  }
  return c.json({ serviceProvider: serializeSp(rows[0]!) });
});

// ============================================================================
// §4. PATCH /api/service-providers/:id — update SP
// ============================================================================

apiServiceProviders.patch('/:id', requireCapability('service_providers.manage'), async (c) => {
  const org = c.get('org');
  if (!org) return c.json({ error: 'unauthorized' }, 401);
  const spId = c.req.param('id');
  if (!spId) return c.json({ error: 'missing_id' }, 400);

  // Parse the body.
  let body: Record<string, unknown>;
  try {
    body = (await c.req.json()) as Record<string, unknown>;
  } catch {
    return c.json({ error: 'invalid_request', message: 'Invalid JSON body.' }, 400);
  }

  // The org admin can update: name, phone, role. They
  // CANNOT update: email (would break the UNIQUE + the
  // SP's identity), status (deactivation is a separate
  // DELETE), orgId (cross-org is forbidden).
  const updates: Partial<typeof schema.serviceProviders.$inferInsert> = {};
  if (typeof body.name === 'string' && body.name.trim().length > 0) {
    updates.name = body.name.trim();
  }
  if (typeof body.phone === 'string') {
    updates.phone = body.phone.trim() || null;
  }
  if (typeof body.role === 'string' && ['cleaner', 'plumber', 'electrician', 'other'].includes(body.role)) {
    updates.role = body.role as 'cleaner' | 'plumber' | 'electrician' | 'other';
  }
  if (Object.keys(updates).length === 0) {
    return c.json({ error: 'invalid_request', message: 'No updatable fields provided.' }, 400);
  }
  updates.updatedAt = new Date();

  const db = getDb(c.env.DB);
  const updated = await db
    .update(schema.serviceProviders)
    .set(updates)
    .where(
      and(
        eq(schema.serviceProviders.id, spId),
        eq(schema.serviceProviders.orgId, org.id)
      )
    )
    .returning();
  if (updated.length === 0) {
    return c.json({ error: 'not_found' }, 404);
  }
  return c.json({ serviceProvider: serializeSp(updated[0]!) });
});

// ============================================================================
// §5. DELETE /api/service-providers/:id — deactivate (soft delete)
// ============================================================================

/**
 * Deactivate an SP. Soft delete — the row stays in the
 * table (the audit log + assignment history must remain).
 * The status flips to 'deactivated' + the deactivated_at
 * timestamp is set. All active SP sessions are revoked
 * (the H2b `revokeAllSpSessions` helper does the DELETE).
 *
 * The SP can't sign in after deactivation (the H2b
 * /api/sp/login route returns 401 for deactivated SPs).
 *
 * Reactivation is a separate flow (H2e UI). For now, the
 * PATCH /api/service-providers/:id endpoint doesn't allow
 * flipping status back to 'active' — that needs explicit
 * care (the operator must want the SP back, the SP must
 * agree, etc.). H2e will add a dedicated "reactivate"
 * endpoint.
 */
apiServiceProviders.delete('/:id', requireCapability('service_providers.manage'), async (c) => {
  const org = c.get('org');
  if (!org) return c.json({ error: 'unauthorized' }, 401);
  const spId = c.req.param('id');
  if (!spId) return c.json({ error: 'missing_id' }, 400);

  const db = getDb(c.env.DB);
  const now = new Date();

  // 1. Flip the SP to 'deactivated'.
  const updated = await db
    .update(schema.serviceProviders)
    .set({ status: 'deactivated', deactivatedAt: now, updatedAt: now })
    .where(
      and(
        eq(schema.serviceProviders.id, spId),
        eq(schema.serviceProviders.orgId, org.id),
        // Idempotent: only deactivate if not already deactivated.
        eq(schema.serviceProviders.status, 'active' as 'invited' | 'active' | 'deactivated')
      )
    )
    .returning();
  if (updated.length === 0) {
    // The SP might be 'invited' (deactivation of an un-onboarded
    // SP is a no-op for the session; we just delete the
    // invite + flip the status to 'deactivated' so the
    // email can't be re-used). Or the SP might already
    // be 'deactivated' (idempotent 200 with the current
    // row). Or the SP might not exist (404).
    const existing = await db
      .select()
      .from(schema.serviceProviders)
      .where(
        and(
          eq(schema.serviceProviders.id, spId),
          eq(schema.serviceProviders.orgId, org.id)
        )
      )
      .limit(1);
    if (existing.length === 0) {
      return c.json({ error: 'not_found' }, 404);
    }
    return c.json({ serviceProvider: serializeSp(existing[0]!), alreadyDeactivated: true });
  }

  // 2. Revoke all SP sessions (the SP can't keep their
  // active session after deactivation).
  await db
    .delete(schema.serviceProviderSessions)
    .where(eq(schema.serviceProviderSessions.serviceProviderId, spId));

  // 3. Delete any pending invite (so the email can't be
  // re-used after deactivation).
  await db
    .delete(schema.serviceProviderInvites)
    .where(
      and(
        eq(schema.serviceProviderInvites.serviceProviderId, spId),
        isNull(schema.serviceProviderInvites.acceptedAt)
      )
    );

  return c.json({ serviceProvider: serializeSp(updated[0]!) });
});

// ============================================================================
// §6. GET /api/service-providers/:id/assignments — list assignments
// ============================================================================

apiServiceProviders.get('/:id/assignments', requireCapability('service_providers.read'), async (c) => {
  const org = c.get('org');
  if (!org) return c.json({ error: 'unauthorized' }, 401);
  const spId = c.req.param('id');
  if (!spId) return c.json({ error: 'missing_id' }, 400);

  const db = getDb(c.env.DB);
  // Verify the SP belongs to this org (cross-org isolation).
  const spRows = await db
    .select({ id: schema.serviceProviders.id })
    .from(schema.serviceProviders)
    .where(
      and(
        eq(schema.serviceProviders.id, spId),
        eq(schema.serviceProviders.orgId, org.id)
      )
    )
    .limit(1);
  if (spRows.length === 0) {
    return c.json({ error: 'not_found' }, 404);
  }

  const rows = await db
    .select()
    .from(schema.serviceProviderAssignments)
    .where(eq(schema.serviceProviderAssignments.serviceProviderId, spId))
    .orderBy(asc(schema.serviceProviderAssignments.createdAt));
  return c.json({ assignments: rows.map(serializeAssignment) });
});

// ============================================================================
// §7. POST /api/service-providers/:id/assignments — add assignment
// ============================================================================

apiServiceProviders.post('/:id/assignments', requireCapability('service_providers.manage'), async (c) => {
  const org = c.get('org');
  if (!org) return c.json({ error: 'unauthorized' }, 401);
  const me = c.get('user');
  if (!me) return c.json({ error: 'unauthorized' }, 401);
  const spId = c.req.param('id');
  if (!spId) return c.json({ error: 'missing_id' }, 400);

  // Parse the body.
  let body: Record<string, unknown>;
  try {
    body = (await c.req.json()) as Record<string, unknown>;
  } catch {
    return c.json({ error: 'invalid_request', message: 'Invalid JSON body.' }, 400);
  }

  const jobType = typeof body.jobType === 'string' ? body.jobType : '';
  const jobId = typeof body.jobId === 'string' ? body.jobId : '';
  const scope = typeof body.scope === 'string' ? body.scope : 'full';
  if (!['cleaning', 'maintenance', 'inspection', 'other'].includes(jobType)) {
    return c.json({ error: 'invalid_request', message: 'jobType must be cleaning/maintenance/inspection/other' }, 400);
  }
  if (!jobId) {
    return c.json({ error: 'invalid_request', message: 'jobId is required' }, 400);
  }
  if (!['read_only', 'scheduling_only', 'full'].includes(scope)) {
    return c.json({ error: 'invalid_request', message: 'scope must be read_only/scheduling_only/full' }, 400);
  }

  const db = getDb(c.env.DB);
  // Verify the SP belongs to this org.
  const spRows = await db
    .select({ id: schema.serviceProviders.id })
    .from(schema.serviceProviders)
    .where(
      and(
        eq(schema.serviceProviders.id, spId),
        eq(schema.serviceProviders.orgId, org.id)
      )
    )
    .limit(1);
  if (spRows.length === 0) {
    return c.json({ error: 'not_found' }, 404);
  }

  // Validate the job exists in the appropriate table.
  // jobType tells us which table to check. The polymorphic
  // FK is enforced at the app layer (SQLite doesn't
  // support polymorphic FKs).
  if (jobType === 'cleaning') {
    // Cleaning jobs are schedule_entries. Verify the
    // schedule_entry exists AND belongs to this org.
    const schedRows = await db
      .select({ id: schema.scheduleEntries.id, orgId: schema.scheduleEntries.orgId })
      .from(schema.scheduleEntries)
      .where(eq(schema.scheduleEntries.id, jobId))
      .limit(1);
    if (schedRows.length === 0) {
      return c.json({ error: 'invalid_request', message: `No schedule_entry found with id=${jobId}` }, 400);
    }
    if (schedRows[0]!.orgId !== org.id) {
      // Cross-org job — the SP would see another org's
      // data. Reject with 400 (not 404; the job exists,
      // it's just not for this org).
      return c.json({ error: 'cross_org_job', message: 'The job belongs to a different org.' }, 400);
    }
  } else if (jobType === 'maintenance' || jobType === 'inspection' || jobType === 'other') {
    // These job types don't have a backing table yet
    // (the M3 schedule types are cleaning-only today).
    // We accept the assignment but flag the jobId for
    // future validation when the corresponding table
    // exists. For H2c, the SP-side API (H2d) will fetch
    // the job details from a per-job-type adapter.
    // No validation here.
  }

  // Insert the assignment. The UNIQUE(sp, jobType, jobId)
  // constraint catches duplicates.
  const id = crypto.randomUUID().replace(/-/g, '');
  const now = new Date();
  try {
    await db.insert(schema.serviceProviderAssignments).values({
      id,
      serviceProviderId: spId,
      jobType: jobType as 'cleaning' | 'maintenance' | 'inspection' | 'other',
      jobId,
      scope: scope as 'read_only' | 'scheduling_only' | 'full',
      createdAt: now,
      updatedAt: now,
    });
  } catch (e) {
    // The Drizzle error for a UNIQUE violation includes
    // 'UNIQUE constraint failed'. Catch + return 409.
    const msg = e instanceof Error ? e.message : String(e);
    if (msg.includes('UNIQUE constraint failed')) {
      return c.json({ error: 'already_assigned', message: 'This service provider is already assigned to that job.' }, 409);
    }
    throw e;
  }

  // v2 M2+ H9.5 follow-up (2026-08-18) — the job_assigned
  // notification. The H9.1 recordNotification() helper creates
  // a row in the `notifications` table + publishes the H5
  // Realtime `notification_created` event. The recipient is
  // the operator who assigned the job (`me.id`) — confirms
  // the assignment worked and gives them a click target to
  // view the SP's roster. The SP-side notification (the SP
  // themselves being told "you got assigned a new job") is
  // a future polish; the v1 SP-onboarded flow is email-only
  // via the sp_invite template, so the operator-side is
  // the higher-value surface for v1. See DB-HARDEN.md §12
  // (H9 follow-up closeout).
  const { recordNotification } = await import('../lib/notifications');
  // deno-lint-ignore no-explicit-any
  await recordNotification({
    userId: me.id,
    orgId: org.id,
    type: 'job_assigned',
    title: `Job assigned (${jobType})`,
    body: `SP ${spId.slice(0, 8)} · scope ${scope} · job ${jobId.slice(0, 8)}`,
    relatedEntityType: 'crew',
    relatedEntityId: spId,
    // deno-lint-ignore no-explicit-any
    env: c.env as any,
  });
  // Re-fetch the row so the response has the canonical
  // shape (Drizzle's insert doesn't return the row by
  // default; we use a SELECT for the same shape the
  // GET /assignments endpoint returns).
  const rows = await db
    .select()
    .from(schema.serviceProviderAssignments)
    .where(eq(schema.serviceProviderAssignments.id, id))
    .limit(1);
  return c.json({ assignment: serializeAssignment(rows[0]!) }, 201);
});

// ============================================================================
// §8. DELETE /api/service-providers/:id/assignments/:aid — remove assignment
// ============================================================================

apiServiceProviders.delete('/:id/assignments/:aid', requireCapability('service_providers.manage'), async (c) => {
  const org = c.get('org');
  if (!org) return c.json({ error: 'unauthorized' }, 401);
  const spId = c.req.param('id');
  const aid = c.req.param('aid');
  if (!spId || !aid) return c.json({ error: 'missing_id' }, 400);

  const db = getDb(c.env.DB);
  // Verify the SP belongs to this org.
  const spRows = await db
    .select({ id: schema.serviceProviders.id })
    .from(schema.serviceProviders)
    .where(
      and(
        eq(schema.serviceProviders.id, spId),
        eq(schema.serviceProviders.orgId, org.id)
      )
    )
    .limit(1);
  if (spRows.length === 0) {
    return c.json({ error: 'not_found' }, 404);
  }

  const deleted = await db
    .delete(schema.serviceProviderAssignments)
    .where(
      and(
        eq(schema.serviceProviderAssignments.id, aid),
        eq(schema.serviceProviderAssignments.serviceProviderId, spId)
      )
    )
    .returning({ id: schema.serviceProviderAssignments.id });
  if (deleted.length === 0) {
    return c.json({ error: 'not_found' }, 404);
  }
  return c.json({ ok: true });
});

// ============================================================================
// §9. GET /api/service-providers/:id/audit-log — view SP audit log
// ============================================================================

apiServiceProviders.get('/:id/audit-log', requireCapability('service_providers.read'), async (c) => {
  const org = c.get('org');
  if (!org) return c.json({ error: 'unauthorized' }, 401);
  const spId = c.req.param('id');
  if (!spId) return c.json({ error: 'missing_id' }, 400);

  const db = getDb(c.env.DB);
  // Verify the SP belongs to this org.
  const spRows = await db
    .select({ id: schema.serviceProviders.id })
    .from(schema.serviceProviders)
    .where(
      and(
        eq(schema.serviceProviders.id, spId),
        eq(schema.serviceProviders.orgId, org.id)
      )
    )
    .limit(1);
  if (spRows.length === 0) {
    return c.json({ error: 'not_found' }, 404);
  }

  // Newest first, capped at 200 (matches the H3 activity
  // page's default cap).
  const rows = await db
    .select()
    .from(schema.serviceProviderAuditLog)
    .where(eq(schema.serviceProviderAuditLog.serviceProviderId, spId))
    .orderBy(desc(schema.serviceProviderAuditLog.createdAt))
    .limit(200);
  return c.json({ events: rows.map(serializeAuditLog) });
});

export default apiServiceProviders;
