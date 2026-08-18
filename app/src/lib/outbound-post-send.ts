/**
 * v2 M2+ H8.3.x polish (2026-08-17) — the post-send hook registry.
 *
 * Per DB-HARDEN.md §7.10 (H8.3.x polish — metadata column + post-send
 * hooks):
 *   The H8.3 v1 had a known limitation: the downstream effects of
 *   a call site (bid status flip, audit log, usage event) fired
 *   BEFORE the 302. If the operator cancelled on the preview page,
 *   the bid was marked 'sent' but no email went out.
 *
 *   The H8.3.x polish fixes this by deferring the downstream effects
 *   to the preview page's send handler via a post-send hook system.
 *   The flow:
 *
 *   1. The call site composes a draft with `metadata.__postSend`
 *      set to a hook spec (e.g.,
 *      `{ type: 'flipBidStatus', bidId }`).
 *   2. The preview page's POST handler calls `sendOutbound()`
 *      (the generic action).
 *   3. On success, the preview page's POST handler reads the
 *      draft's `metadata.__postSend` + dispatches to the matching
 *      registered hook.
 *   4. The hook does the post-send work (flip the bid status,
 *      write the email_log, etc.).
 *
 *   If the operator cancels on the preview, the hook never fires
 *   (the email was never sent). The downstream effects are
 *   correctly skipped.
 *
 * Why a registry (not a switch statement):
 *   - The hook list grows as more call sites use the preview
 *     flow. New call sites just register their hook.
 *   - The hook is registered at module load time (the call site
 *     imports this file + calls `registerPostSendHook`). No
 *     stringly-typed switch statement in the orchestrator.
 *   - The hook signature is uniform: `(ctx, hook) => Promise<void>`.
 *     Each hook does its own DB writes + side effects.
 *
 * Why not in the shared outbound-actions.ts:
 *   - The post-send hooks are specific to the call sites (bid,
 *     lost-bids, team, etc.). They live with the call sites.
 *   - The shared lib is generic (the sendOutbound helper
 *     doesn't know about bids). The hook registry is the
 *     glue between the generic send + the per-call-site
 *     downstream effects.
 *
 * Hook shape:
 *   - The hook receives an `ActionContext` (db, env, orgId,
 *     userId) + a `hook` value (the `metadata.__postSend`
 *     object — typed as `unknown` since the registry is generic).
 *   - The hook is responsible for validating the hook shape +
 *     doing the work. The orchestrator just dispatches.
 *
 * Future polish (H8.3.x.x):
 *   - Add `onError` hooks (for the send-failed case).
 *   - Add a `delay` field to the hook spec (for the scheduled-send
 *     stub per H8.4).
 */

import type { ActionContext } from './outbound-actions';

export type PostSendHookFn = (ctx: ActionContext, hook: unknown) => Promise<void>;

const POST_SEND_HOOKS = new Map<string, PostSendHookFn>();

/**
 * Register a post-send hook. Called at module load time by the
 * call sites that need post-send effects.
 *
 * If two call sites register a hook for the same type, the
 * LATER registration wins. This is intentional — it lets the
 * call sites override the default behavior if needed.
 */
export function registerPostSendHook(
  type: string,
  fn: PostSendHookFn,
): void {
  POST_SEND_HOOKS.set(type, fn);
}

/**
 * Fire the post-send hook (if any) for the given metadata.
 * Returns silently if no hook is registered for the type.
 *
 * The orchestrator (the preview page's POST handler) calls
 * this AFTER `sendOutbound()` succeeds. The hook does its work
 * (e.g., flip the bid status, write the email_log).
 *
 * If the hook throws, the error is logged but NOT re-thrown
 * — the email was sent successfully, and the post-send effect
 * is a "best effort" follow-up. A failed post-send hook
 * shouldn't break the user-facing success state.
 */
export async function firePostSendHook(
  ctx: ActionContext,
  metadata: Record<string, unknown> | null | undefined,
): Promise<void> {
  if (!metadata) return;
  const hookSpec = metadata.__postSend;
  if (!hookSpec || typeof hookSpec !== 'object') return;
  const type = (hookSpec as { type?: unknown }).type;
  if (typeof type !== 'string') return;

  const fn = POST_SEND_HOOKS.get(type);
  if (!fn) return;

  try {
    await fn(ctx, hookSpec);
  } catch (err) {
    const errMsg = err instanceof Error ? err.message : String(err);
    console.error('outbound-post-send: hook failed', {
      type,
      err: errMsg,
    });
  }
}

/**
 * Read the post-send hook type from the metadata. Returns
 * `null` if no hook is registered. Used by the preview page
 * to know if a post-send hook will fire (for telemetry /
 * observability).
 */
export function getPostSendHookType(
  metadata: Record<string, unknown> | null | undefined,
): string | null {
  if (!metadata) return null;
  const hookSpec = metadata.__postSend;
  if (!hookSpec || typeof hookSpec !== 'object') return null;
  const type = (hookSpec as { type?: unknown }).type;
  return typeof type === 'string' ? type : null;
}
