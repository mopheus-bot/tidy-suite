/**
 * v2 M2+ H5.1 (2026-08-17) — OrgRealtimeDO Durable Object.
 *
 * Per DB-HARDEN.md §5.10 (H5.1 spec — Core realtime infrastructure):
 *   One DO instance per org, keyed `org-{orgId}` via
 *   `idFromName`. The DO holds the SSE connections for the
 *   org + broadcasts published events to all connected
 *   clients.
 *
 *   The DO is invoked via `stub.fetch()` only (no RPC
 *   methods — `WritableStream` instances aren't serializable
 *   across RPC, so the SSE connection + the publish path
 *   both go through `fetch`):
 *
 *     GET  /stream?orgId=...&userId=...   — register an SSE
 *                                          connection, return
 *                                          text/event-stream
 *     POST /publish                       — broadcast a
 *                                          RealtimeEvent to all
 *                                          connections of the
 *                                          same orgId
 *
 *   The Worker forwards both routes to the DO after the
 *   `requireAuth` + active-org middleware has run. The DO
 *   trusts the orgId + userId in the URL because the only
 *   path to the DO is via the Worker (which has done the
 *   auth check).
 *
 *   The DO is in-memory only (no SQLite storage). When the
 *   DO is evicted (e.g. after 30s of no connections), the
 *   connections are lost — the client-side EventSource
 *   auto-reconnects, and the next page reload fetches the
 *   current state from the regular REST endpoints. This is
 *   the §5 Q5.3 "just the latest state" trade-off — no
 *   missed-event delivery, but the code is ~1/3 the size.
 *
 *   Heartbeat: a `:keepalive` SSE comment is sent every
 *   HEARTBEAT_INTERVAL_MS via the DO's durable alarm
 *   (`ctx.storage.setAlarm`). The alarm survives DO
 *   eviction — when the DO is rehydrated, the next alarm
 *   fires, sends the heartbeat, and the SSE connections
 *   resume. New connections schedule the alarm if it's not
 *   already set (idempotent — `ctx.storage.setAlarm`
 *   replaces any existing alarm).
 *
 *   Backpressure: when a client's connection is slow, the
 *   `writer.write()` promise stalls. We add a WRITE_TIMEOUT_MS
 *   timeout to `writer.write()` and disconnect slow clients
 *   to prevent one bad connection from stalling the
 *   broadcast to everyone else. The disconnected client
 *   reconnects via EventSource's auto-reconnect.
 */

import { DurableObject } from 'cloudflare:workers';
import type { Env } from '../lib/env';

// -----------------------------------------------------------------------------
// Constants
// -----------------------------------------------------------------------------

/** SSE heartbeat cadence (per the §5.5 spec). */
const HEARTBEAT_INTERVAL_MS = 30_000;

/**
 * Per-write timeout. If a client is slow to drain the
 * SSE buffer, we disconnect them after this many ms.
 * Prevents one bad client from stalling the broadcast.
 */
const WRITE_TIMEOUT_MS = 5_000;

/**
 * Max concurrent connections per DO. ~50 humans per org
 * (the §8.3 CF Access free tier) + a few extra for
 * multi-tab sessions + dev tools. Past this, new
 * connections are rejected with 503.
 */
const MAX_CONNECTIONS = 200;

// -----------------------------------------------------------------------------
// Connection registry (in-memory)
// -----------------------------------------------------------------------------

type Connection = {
  writer: WritableStreamDefaultWriter<Uint8Array>;
  orgId: string;
  userId: string;
  /** Set when the connection is closed (any reason). */
  closed: boolean;
  /** Last time we successfully wrote to this connection. */
  lastWriteAt: number;
};

// -----------------------------------------------------------------------------
// OrgRealtimeDO class
// -----------------------------------------------------------------------------

export class OrgRealtimeDO extends DurableObject<Env> {
  private connections = new Map<WritableStreamDefaultWriter<Uint8Array>, Connection>();

  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    // No SQLite tables needed (in-memory only). The
    // blockConcurrencyWhile is a no-op but matches the
    // standard DO init pattern (for future persistent
    // state if H5 ever needs the missed-event delivery
    // feature deferred per §5 Q5.3).
    ctx.blockConcurrencyWhile(async () => {
      // no-op
    });
  }

  // ---------------------------------------------------------------------------
  // The fetch handler — 2 routes (GET /stream + POST /publish)
  // ---------------------------------------------------------------------------

  override async fetch(request: Request): Promise<Response> {
    const url = new URL(request.url);

    if (url.pathname === '/stream' && request.method === 'GET') {
      return this.handleStream(url);
    }
    if (url.pathname === '/publish' && request.method === 'POST') {
      return this.handlePublish(request);
    }
    return new Response('not found', { status: 404 });
  }

  // ---------------------------------------------------------------------------
  // GET /stream — register a new SSE connection
  // ---------------------------------------------------------------------------

  private handleStream(url: URL): Response {
    const orgId = url.searchParams.get('orgId');
    const userId = url.searchParams.get('userId');
    if (!orgId || !userId) {
      return new Response('missing orgId or userId', { status: 400 });
    }

    // Reject if we're at the cap.
    if (this.connections.size >= MAX_CONNECTIONS) {
      return new Response('too many connections', { status: 503 });
    }

    // Create a TransformStream so the DO controls the
    // response body. The Worker will see this Response
    // and forward it to the client. The writable side
    // stays inside the DO so the publish path + the
    // alarm can write to it.
    const { readable, writable } = new TransformStream<Uint8Array, Uint8Array>();
    const writer = writable.getWriter();
    const encoder = new TextEncoder();

    const conn: Connection = {
      writer,
      orgId,
      userId,
      closed: false,
      lastWriteAt: Date.now(),
    };
    this.connections.set(writer, conn);

    // Detect client disconnect via `writer.closed`. When
    // the client (browser EventSource) closes the
    // connection, the Worker cancels the Response,
    // which propagates to the `readable` side, which
    // causes the writer's `closed` promise to resolve
    // (or reject). We don't pipe to a sink here —
    // that would consume the `readable` and break the
    // Response body contract. The writer's `closed`
    // promise is the right way to detect disconnects
    // without consuming the stream.
    writer.closed
      .catch(() => {
        // Expected when the client disconnects — the
        // writer rejects with a "stream closed" error.
        // The .catch() is the disconnect signal.
        this.removeConnection(writer);
      });

    // Send the initial `:connected` SSE comment. This is
    // a no-op for the EventSource API (SSE comments
    // start with `:`) but it tells the client "the
    // stream is alive" within ~10ms of the response
    // returning. The 30s heartbeat (sent by the alarm)
    // keeps the connection alive past idle proxies.
    void this.writeToConnection(conn, ':connected\n\n', encoder);

    // Schedule the heartbeat alarm (idempotent — if
    // already set, this is a no-op so the cadence
    // doesn't reset on every new connection).
    void this.scheduleHeartbeatIfNeeded();

    return new Response(readable, {
      status: 200,
      headers: {
        'content-type': 'text/event-stream',
        'cache-control': 'no-cache, no-transform',
        'connection': 'keep-alive',
        // Disable nginx-style buffering if the Worker is
        // ever fronted by one. (Today it's not — the
        // Worker is the edge — but it's a cheap
        // belt-and-suspenders.)
        'x-accel-buffering': 'no',
      },
    });
  }

  // ---------------------------------------------------------------------------
  // POST /publish — broadcast an event to all connections of the same orgId
  // ---------------------------------------------------------------------------

  private async handlePublish(request: Request): Promise<Response> {
    let event: {
      type: string;
      orgId: string;
      payload: unknown;
      timestamp?: number;
    };
    try {
      event = (await request.json()) as typeof event;
    } catch {
      return new Response('invalid json', { status: 400 });
    }
    if (!event || typeof event.orgId !== 'string' || typeof event.type !== 'string') {
      return new Response('missing type or orgId', { status: 400 });
    }

    // Stamp the timestamp server-side (the caller may
    // not have access to Date.now() in all paths, and
    // this is the canonical clock).
    const stamped = { ...event, timestamp: event.timestamp ?? Date.now() };
    const data = `data: ${JSON.stringify(stamped)}\n\n`;
    const encoder = new TextEncoder();
    const encoded = encoder.encode(data);

    // Broadcast to all connections of the same orgId.
    // We iterate a snapshot of the keys so concurrent
    // removeConnection() calls don't mutate the map
    // mid-iteration.
    const writers = Array.from(this.connections.keys());
    let sent = 0;
    let failed = 0;
    for (const writer of writers) {
      const conn = this.connections.get(writer);
      if (!conn || conn.closed) continue;
      if (conn.orgId !== event.orgId) continue;
      try {
        await this.writeWithTimeout(writer, encoded, WRITE_TIMEOUT_MS);
        conn.lastWriteAt = Date.now();
        sent += 1;
      } catch {
        this.removeConnection(writer);
        failed += 1;
      }
    }

    return new Response(JSON.stringify({ sent, failed }), {
      status: 200,
      headers: { 'content-type': 'application/json' },
    });
  }

  // ---------------------------------------------------------------------------
  // Connection management
  // ---------------------------------------------------------------------------

  private removeConnection(writer: WritableStreamDefaultWriter<Uint8Array>): void {
    const conn = this.connections.get(writer);
    if (!conn) return;
    if (conn.closed) return;
    conn.closed = true;
    this.connections.delete(writer);
    try {
      void writer.close();
    } catch {
      // Already closed — fine.
    }
    // If the DO has no more connections, cancel the
    // alarm (saves the cost of an idle alarm firing).
    if (this.connections.size === 0) {
      void this.ctx.storage.deleteAlarm();
    }
  }

  private async writeToConnection(
    conn: Connection,
    data: string,
    encoder: TextEncoder
  ): Promise<void> {
    try {
      await this.writeWithTimeout(conn.writer, encoder.encode(data), WRITE_TIMEOUT_MS);
      conn.lastWriteAt = Date.now();
    } catch {
      this.removeConnection(conn.writer);
    }
  }

  /**
   * Write a chunk to a writer with a timeout. If the
   * write doesn't complete within the timeout, the
   * connection is considered slow + the returned promise
   * rejects (the caller is responsible for removing the
   * connection).
   */
  private writeWithTimeout(
    writer: WritableStreamDefaultWriter<Uint8Array>,
    chunk: Uint8Array,
    timeoutMs: number
  ): Promise<void> {
    return new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => {
        reject(new Error('write timeout'));
      }, timeoutMs);
      writer
        .write(chunk)
        .then(() => {
          clearTimeout(timer);
          resolve();
        })
        .catch((err: unknown) => {
          clearTimeout(timer);
          reject(err);
        });
    });
  }

  // ---------------------------------------------------------------------------
  // Heartbeat (durable alarm)
  // ---------------------------------------------------------------------------

  /**
   * Schedule the heartbeat alarm. Idempotent — if an
   * alarm is already set within HEARTBEAT_INTERVAL_MS,
   * we don't replace it (so the cadence doesn't reset
   * on every new connection). Per the §5.5 spec, the
   * cadence is 30s.
   */
  private async scheduleHeartbeatIfNeeded(): Promise<void> {
    const existing = await this.ctx.storage.getAlarm();
    const now = Date.now();
    if (existing !== null && existing > now) {
      // Already scheduled in the future. Don't reset.
      return;
    }
    await this.ctx.storage.setAlarm(now + HEARTBEAT_INTERVAL_MS);
  }

  /**
   * The alarm handler. Fires every HEARTBEAT_INTERVAL_MS
   * (per `ctx.storage.setAlarm`). Sends a `:keepalive`
   * comment to every connection + reschedules (unless
   * there are no connections, in which case the alarm
   * is cancelled — see removeConnection()).
   */
  override async alarm(): Promise<void> {
    const encoder = new TextEncoder();
    const data = encoder.encode(':keepalive\n\n');
    const writers = Array.from(this.connections.keys());
    for (const writer of writers) {
      const conn = this.connections.get(writer);
      if (!conn || conn.closed) continue;
      try {
        await this.writeWithTimeout(writer, data, WRITE_TIMEOUT_MS);
        conn.lastWriteAt = Date.now();
      } catch {
        this.removeConnection(writer);
      }
    }
    if (this.connections.size > 0) {
      await this.ctx.storage.setAlarm(Date.now() + HEARTBEAT_INTERVAL_MS);
    }
    // If no connections, removeConnection() already
    // cancelled the alarm.
  }
}
