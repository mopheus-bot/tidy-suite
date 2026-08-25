/**
 * v2 M2+ H5.1 (2026-08-17) — Realtime publish helper.
 *
 * Per DB-HARDEN.md §5.10 (H5.1 spec — Core realtime
 * infrastructure): the publish helper is the API that
 * mutation routes call to broadcast a RealtimeEvent to
 * the OrgRealtimeDO. The DO then fans out to all SSE
 * connections of the same orgId.
 *
 * The helper is:
 *   1. Best-effort (logs + returns on failure; never
 *      breaks the calling route).
 *   2. Type-safe (the event type is one of a fixed
 *      union, the payload is generic).
 *   3. Idempotent on no-op (publishing an event with
 *      no matching connections is a 200 with
 *      `{ sent: 0, failed: 0 }`).
 *
 * Usage in a mutation route:
 *
 *   await db.insert(schema.bids).values({...});
 *   await publishRealtimeEvent(env, orgId, {
 *     type: 'bid_created',
 *     payload: { bidId: 'abc', name: '123 Main St' },
 *   });
 *
 * The publish is fire-and-forget — the calling route
 * doesn't await the publish's HTTP roundtrip to the
 * DO. We use `ctx.waitUntil` so the publish survives
 * the route returning, but the route handler itself
 * doesn't block on the broadcast.
 */
import type { Context } from 'hono';
import type { Env } from './env';

// -----------------------------------------------------------------------------
// The event type
// -----------------------------------------------------------------------------

/**
 * The union of event types the publish helper supports.
 * Adding a new type means:
 *   1. Add the literal to the union below.
 *   2. Add the type to the EventPayloadMap so the
 *      payload is typed correctly.
 *   3. Subscribe to it on the client side via
 *      `useRealtime('your_event_type', handler)`.
 *
 * Keep this list short + explicit. Wildcard events
 * (e.g. `*`) would make refactors risky (subscribers
 * would receive unrelated events).
 */
export type RealtimeEventType =
  // H5.2 — dispatch board
  | 'crew_clock_in'
  | 'crew_clock_out'
  // H5.3 — bid pipeline
  | 'bid_created'
  | 'bid_status_changed'
  // H5.4 — prospect list
  | 'prospect_created'
  | 'prospect_updated'
  // H5.5 — customer detail popup
  | 'contract_created'
  | 'contract_renewed'
  // H5.6 — crews page
  | 'crew_member_added'
  | 'crew_member_removed'
  // v2 M2+ H9.1 (2026-08-18) — notification center + bell icon.
  // The H9.1 recordNotification() helper publishes this event
  // after the notifications table INSERT. The H9.3 bell icon
  // subscribes to it + updates the unread count live.
  // The payload is the minimum the bell icon needs to update
  // the count + prepend the new notification to the dropdown.
  | 'notification_created'
  // v2 M3.5 (2026-08-19) — dispatch board updates.
  // The M3.5 dispatch drag-and-drop PATCH publishes this event
  // when a schedule entry's crew, time, or crewId changes. The
  // dispatch page subscribes + updates the affected card in
  // place (the page reload is a fallback; the live update is the
  // primary path for the OTHER dispatch viewers in the same org).
  | 'schedule_entry_updated'
  // v2 M3.5 Task #6 (2026-08-20) — before/after photos. The
  // upload, commit, and delete routes publish these to refresh
  // the dispatch board's photo-count badge + the entry popup's
  // thumbnail grid in real time. The payload carries the entryId
  // (so the dispatch page can find the right card) + photoId +
  // kind (so the entry popup can append/remove the right tile).
  | 'schedule_entry_photo_added'
  | 'schedule_entry_photo_removed'
  // v2 M3.5 Task #7 (2026-08-20) — clock-in/out realtime events.
  // The /api/crew/clock-in + /clock-out routes publish these so
  // the dispatch board can show a green/yellow/red GPS badge
  // + the crew app can refresh the "Clocked in since" status.
  // The payload carries timeEntryId (for the entry popup link)
  // + buildingId + geofencePass (1=pass, 0=soft-fail, null=denied).
  | 'crew_clock_in'
  | 'crew_clock_out'
  // v2 M3.5 Task #9.5 (2026-08-20) — Team Settings updates.
  // PATCH /api/team/settings publishes this when the operator
  // flips a strict-policy toggle. Other open tabs on
  // /app/team/settings subscribe + refetch the page state; any
  // popup that depends on orgFeatures (the entry popup's
  // photos_required badge, the clock-in form's GPS badge)
  // refetches its slice on this event. The payload is just the
  // orgId + the changed keys (small) so the broadcast stays
  // cheap.
  | 'org_features_updated'
  // v2 M4 iOS Scanner Session 1 (2026-08-23) — building scans.
  // POST /api/buildings/:id/measurements publishes this when a
  // scan is created (crew attaches a scan to the current
  // building). DELETE publishes the removed variant. The web
  // app's building detail page subscribes + appends/prepends the
  // scan to its measurements list without a reload. The
  // payload carries measurementId + buildingId + totalSqft +
  // capturedAt + capturedByUserId so the UI can show a toast
  // + the sqft badge update without fetching the full row.
  | 'building_measurement_added'
  | 'building_measurement_removed';

/**
 * The payload shape per event type. Adding a new event
 * type without a payload entry falls back to
 * `Record<string, unknown>` (which is permissive but
 * untyped — better to add the entry).
 */
export interface EventPayloadMap {
  // v2 M3.5 Task #7 (2026-08-20) — clock-in/out payloads. The
  // timeEntryId is for the dispatch page's per-card GPS badge +
  // the crew app's "Clocked in since" refresh. buildingId is the
  // building the clock-in was attempted against (NULL = no
  // building — office work). userId is the crew member (so
  // OTHER crew members in the same org see the status change on
  // their own timesheet). The M3.5 §1.5 §1.5 spec calls for
  // buildingId (the geofence target) NOT jobId — `jobId` was
  // the v0.x SP-system shape that was repurposed.
  crew_clock_in: {
    timeEntryId: string;
    userId: string;
    userName: string;
    buildingId: string | null;
    buildingName: string | null;
    geofencePass: number | null;
    clockInAt: number;
  };
  crew_clock_out: {
    timeEntryId: string;
    userId: string;
    userName: string;
    clockOutAt: number;
  };
  bid_created: { bidId: string; bidName: string };
  bid_status_changed: { bidId: string; bidName: string; oldStatus: string; newStatus: string };
  prospect_created: { prospectId: string; prospectName: string };
  prospect_updated: { prospectId: string; prospectName: string };
  contract_created: { contractId: string; customerId: string; customerName: string };
  contract_renewed: { contractId: string; customerId: string; customerName: string };
  crew_member_added: { crewId: string; crewName: string; userId: string; userName: string };
  crew_member_removed: { crewId: string; crewName: string; userId: string; userName: string };
  // v2 M2+ H9.1 (2026-08-18) — notification bell icon live update.
  // The payload is the minimum the H9.3 bell icon needs:
  //   - notificationId: to fetch the full row (via GET /api/notifications/:id)
  //   - userId: to filter the event to the recipient only (the DO
  //     broadcasts to all org members; the client filters by userId)
  //   - notificationType: to render the right icon (the H9.1
  //     NOTIFICATION_ICONS map is the source of truth — the client
  //     uses the same map to render the icon)
  notification_created: { notificationId: string; userId: string; notificationType: string };
  // v2 M3.5 (2026-08-19) — dispatch board live update payload.
  // The dispatch page subscribes via dispatchRealtimeScript and
  // uses entryId to find the matching card, then re-PATCHes the
  // card's data-* attrs (crewUserId, startAt, endAt, crewId) so
  // the column + the time position reflect the new state on
  // other viewers' screens. crewId is null for the "Unassigned"
  // swimlane drop.
  schedule_entry_updated: { entryId: string; crewUserId: string; startAt: number; endAt: number; crewId: string | null };
  // v2 M3.5 Task #6 (2026-08-20) — before/after photos. Payload
  // shape: entryId (the dispatch page finds the matching card) +
  // photoId (the popup finds the matching tile). `kind` is the
  // photo kind ('before' | 'after' | 'other') for the popup to
  // append to the right section. `status` (on the added event)
  // tells the popup whether to render the tile (uploaded) or the
  // upload-progress indicator (pending).
  schedule_entry_photo_added: { entryId: string; photoId: string; kind: string; status?: string };
  schedule_entry_photo_removed: { entryId: string; photoId: string; kind: string };
  // (Task #7 clock-in/out payloads are defined ABOVE in the
  // same EventPayloadMap, with the v0.x → v2 M3.5 spec update
  // replacing the old `jobId`-based shape with `timeEntryId +
  // buildingId + geofencePass`. See the comment block earlier
  // in this interface.)
  // v2 M3.5 Task #9.5 (2026-08-20) — Team Settings updates.
  // Payload: the orgId (so a single DO broadcast can target
  // the right org) + the list of keys that changed (so the
  // client can decide which slices to refetch without
  // re-reading the whole org features blob).
  org_features_updated: { orgId: string; keys: string[] };
  // v2 M4 iOS Scanner Session 1 (2026-08-23) — building scan
  // payloads. The added payload mirrors the route response
  // shape (minus the building-side joins, which the client can
  // fetch via GET /api/buildings/:id/measurements/:id if it
  // needs the full row). The removed payload is the minimum
  // for the building detail page to remove the row from its
  // measurements list.
  building_measurement_added: {
    measurementId: string;
    buildingId: string;
    totalSqft: number;
    capturedAt: number;
    capturedByUserId: string;
  };
  building_measurement_removed: {
    measurementId: string;
    buildingId: string;
  };
}

/**
 * The full event shape (what the DO + the client see).
 * `orgId` + `timestamp` are stamped by the publish
 * helper; the caller doesn't provide them.
 */
export type RealtimeEvent<T extends RealtimeEventType = RealtimeEventType> = {
  type: T;
  orgId: string;
  payload: EventPayloadMap[T];
  timestamp: number;
};

// -----------------------------------------------------------------------------
// The publish helper
// -----------------------------------------------------------------------------

/**
 * Publish a realtime event to the OrgRealtimeDO. The
 * helper:
 *   1. Resolves the DO via `idFromName('org-{orgId}')`.
 *   2. POSTs the event to the DO's `/publish` endpoint.
 *   3. Returns the `{ sent, failed }` count from the DO.
 *
 * Errors are caught + logged. The function never throws.
 * The calling route should NOT block on the publish —
 * use `ctx.executionCtx.waitUntil(publishRealtimeEvent(...))`
 * so the publish can complete after the response is sent.
 *
 * @param env - the Worker env (for the ORG_REALTIME binding)
 * @param orgId - the org to broadcast to (the DO is keyed by this)
 * @param event - the event (without orgId + timestamp — the helper stamps those)
 * @param ctx - optional Hono context. If provided, the publish is wrapped
 *              in `ctx.executionCtx.waitUntil` so it survives the
 *              response being sent. If omitted, the function awaits
 *              the publish directly.
 */
export async function publishRealtimeEvent<T extends RealtimeEventType>(
  env: Env,
  orgId: string,
  event: { type: T; payload: EventPayloadMap[T] },
  ctx?: Context
): Promise<{ sent: number; failed: number } | null> {
  if (!env.ORG_REALTIME) {
    // The DO binding is not configured (e.g. local dev
    // without wrangler). Log + return null so the caller
    // can detect "publish unavailable" and degrade
    // gracefully. The route should still work — the
    // publish is best-effort, not required.
    console.warn('[realtime] ORG_REALTIME binding not configured; publish skipped');
    return null;
  }
  const doPromise = (async () => {
    try {
      const doId = env.ORG_REALTIME.idFromName(`org-${orgId}`);
      const stub = env.ORG_REALTIME.get(doId);
      const body: Omit<RealtimeEvent<T>, 'timestamp'> = {
        type: event.type,
        orgId,
        payload: event.payload,
      };
      const res = await stub.fetch('https://do/publish', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(body),
      });
      if (!res.ok) {
        console.warn(
          `[realtime] publish to org ${orgId} returned ${res.status}: ${await res.text()}`
        );
        return null;
      }
      const result = (await res.json()) as { sent: number; failed: number };
      return result;
    } catch (err) {
      console.warn(
        `[realtime] publish to org ${orgId} threw:`,
        err instanceof Error ? err.message : err
      );
      return null;
    }
  })();
  if (ctx) {
    // Hono's Context exposes `executionCtx.waitUntil` (a
    // Workers `ExecutionContext` method). Wrap the publish
    // so it survives the response being sent. The calling
    // route doesn't need to await the publish.
    ctx.executionCtx.waitUntil(doPromise);
    return null;
  }
  return doPromise;
}
