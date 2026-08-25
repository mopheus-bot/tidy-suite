/**
 * v2 M2+ H5.1 (2026-08-17) — tests for the publish helper.
 *
 * Per DB-HARDEN.md §5.10 (H5.1 spec — Core realtime
 * infrastructure): the publish helper is the API that
 * mutation routes call to broadcast a RealtimeEvent to
 * the OrgRealtimeDO. These tests cover the helper's
 * "never throws" contract + the right URL/headers/body
 * dispatch to the DO.
 *
 * The tests use a mock DurableObjectNamespace (no
 * real DO + no real workerd). The point of the tests
 * is to assert the helper's behavior — what the DO
 * does with the event is covered by the integration
 * / live-verify checks.
 */
import { describe, it, expect, vi } from 'vitest';
import { publishRealtimeEvent, type RealtimeEventType } from '../realtime';

type FetchCall = { url: string; init?: RequestInit };

/**
 * Build a mock Env with a mock ORG_REALTIME binding
 * that records every fetch call. The mock DO returns
 * a `{ sent, failed }` JSON response.
 */
function makeEnv(sent: number = 1, failed: number = 0) {
  const calls: FetchCall[] = [];
  const stub = {
    fetch: vi.fn(async (url: string, init?: RequestInit) => {
      calls.push({ url, init });
      return new Response(JSON.stringify({ sent, failed }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      });
    }),
  };
  const namespace = {
    idFromName: vi.fn((name: string) => ({ toString: () => name, name })),
    get: vi.fn(() => stub),
  };
  const env = {
    ORG_REALTIME: namespace as unknown as DurableObjectNamespace<never>,
  };
  return { env, calls, stub };
}

describe('publishRealtimeEvent', () => {
  it('POSTs to the DO /publish endpoint with the event body', async () => {
    const { env, calls } = makeEnv();
    await publishRealtimeEvent(env as never, 'org-1', {
      type: 'bid_created',
      payload: { bidId: 'b-1', bidName: '123 Main St' },
    });
    expect(calls).toHaveLength(1);
    expect(calls[0]!.url).toBe('https://do/publish');
    expect(calls[0]!.init?.method).toBe('POST');
    const body = JSON.parse(calls[0]!.init?.body as string);
    expect(body).toMatchObject({
      type: 'bid_created',
      orgId: 'org-1',
      payload: { bidId: 'b-1', bidName: '123 Main St' },
    });
  });

  it('resolves the DO via idFromName("org-{orgId}")', async () => {
    const { env } = makeEnv();
    const idFromNameSpy = vi.spyOn(env.ORG_REALTIME, 'idFromName');
    await publishRealtimeEvent(env as never, 'org-abc', {
      type: 'prospect_created',
      payload: { prospectId: 'p-1', prospectName: 'Acme' },
    });
    expect(idFromNameSpy).toHaveBeenCalledWith('org-org-abc');
  });

  it('returns the { sent, failed } count from the DO', async () => {
    const { env } = makeEnv(3, 1);
    const result = await publishRealtimeEvent(env as never, 'org-1', {
      type: 'bid_status_changed',
      payload: { bidId: 'b-1', bidName: 'X', oldStatus: 'draft', newStatus: 'sent' },
    });
    expect(result).toEqual({ sent: 3, failed: 1 });
  });

  it('returns null when the DO returns a non-2xx (logs + degrades)', async () => {
    const stub = {
      fetch: vi.fn(async () => new Response('bad', { status: 500 })),
    };
    const namespace = {
      idFromName: vi.fn(() => 'x'),
      get: vi.fn(() => stub),
    };
    const env = { ORG_REALTIME: namespace as never };
    const consoleWarn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const result = await publishRealtimeEvent(env as never, 'org-1', {
      type: 'bid_created',
      payload: { bidId: 'b-1', bidName: 'X' },
    });
    expect(result).toBeNull();
    expect(consoleWarn).toHaveBeenCalled();
    consoleWarn.mockRestore();
  });

  it('returns null when the DO throws (logs + degrades)', async () => {
    const stub = {
      fetch: vi.fn(async () => {
        throw new Error('DO unreachable');
      }),
    };
    const namespace = {
      idFromName: vi.fn(() => 'x'),
      get: vi.fn(() => stub),
    };
    const env = { ORG_REALTIME: namespace as never };
    const consoleWarn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const result = await publishRealtimeEvent(env as never, 'org-1', {
      type: 'bid_created',
      payload: { bidId: 'b-1', bidName: 'X' },
    });
    expect(result).toBeNull();
    expect(consoleWarn).toHaveBeenCalled();
    consoleWarn.mockRestore();
  });

  it('does not include the timestamp in the body (the DO stamps it server-side)', async () => {
    const { env, calls } = makeEnv();
    await publishRealtimeEvent(env as never, 'org-1', {
      type: 'bid_created',
      payload: { bidId: 'b-1', bidName: 'X' },
    });
    const body = JSON.parse(calls[0]!.init?.body as string);
    expect(body).not.toHaveProperty('timestamp');
  });

  it('uses content-type: application/json on the POST', async () => {
    const { env, calls } = makeEnv();
    await publishRealtimeEvent(env as never, 'org-1', {
      type: 'crew_member_added',
      payload: { crewId: 'c-1', crewName: 'Crew A', userId: 'u-1', userName: 'Sam' },
    });
    const headers = calls[0]!.init?.headers as Record<string, string> | undefined;
    expect(headers?.['content-type']).toBe('application/json');
  });

  it('accepts all RealtimeEventType values (no type filter)', async () => {
    const types: RealtimeEventType[] = [
      'crew_clock_in',
      'crew_clock_out',
      'bid_created',
      'bid_status_changed',
      'prospect_created',
      'prospect_updated',
      'contract_created',
      'contract_renewed',
      'crew_member_added',
      'crew_member_removed',
      // v2 M2+ H9.1 (2026-08-18) — notification bell icon.
      'notification_created',
      // v2 M3.5 (2026-08-19) — dispatch board live update.
      'schedule_entry_updated',
      // v2 M3.5 Task #6 (2026-08-20) — before/after photos.
      'schedule_entry_photo_added',
      'schedule_entry_photo_removed',
      // v2 M3.5 Task #9.5 (2026-08-20) — Team Settings updates.
      'org_features_updated',
      // v2 M4 iOS Scanner Session 1 (2026-08-23) — building scans.
      'building_measurement_added',
      'building_measurement_removed',
    ];
    for (const type of types) {
      const { env, calls } = makeEnv();
      // Pick a minimal valid payload per type — the type
      // system enforces the right shape; we just need
      // SOMETHING that satisfies the type.
      const payload = {
        crew_clock_in: { timeEntryId: 't', userId: 'u', userName: 'n', buildingId: 'b', buildingName: 'B', geofencePass: 1, clockInAt: 1 },
        crew_clock_out: { timeEntryId: 't', userId: 'u', userName: 'n', clockOutAt: 1 },
        bid_created: { bidId: 'b', bidName: 'n' },
        bid_status_changed: { bidId: 'b', bidName: 'n', oldStatus: 'a', newStatus: 'b' },
        prospect_created: { prospectId: 'p', prospectName: 'n' },
        prospect_updated: { prospectId: 'p', prospectName: 'n' },
        contract_created: { contractId: 'c', customerId: 'cu', customerName: 'n' },
        contract_renewed: { contractId: 'c', customerId: 'cu', customerName: 'n' },
        crew_member_added: { crewId: 'c', crewName: 'n', userId: 'u', userName: 'n' },
        crew_member_removed: { crewId: 'c', crewName: 'n', userId: 'u', userName: 'n' },
        notification_created: { notificationId: 'n', userId: 'u', notificationType: 'email_sent' },
        schedule_entry_updated: { entryId: 'e', crewUserId: 'u', startAt: 1, endAt: 2, crewId: null },
        schedule_entry_photo_added: { entryId: 'e', photoId: 'p', kind: 'before' },
        schedule_entry_photo_removed: { entryId: 'e', photoId: 'p', kind: 'before' },
        org_features_updated: { orgId: 'o', keys: ['photos_required'] },
        // v2 M4 iOS Scanner Session 1 (2026-08-23) — building scans.
        building_measurement_added: { measurementId: 'm', buildingId: 'b', totalSqft: 1500, capturedAt: 1, capturedByUserId: 'u' },
        building_measurement_removed: { measurementId: 'm', buildingId: 'b' },
      }[type] as never;
      await publishRealtimeEvent(env as never, 'org-1', { type, payload });
      expect(calls).toHaveLength(1);
      const body = JSON.parse(calls[0]!.init?.body as string);
      expect(body.type).toBe(type);
    }
  });
});
