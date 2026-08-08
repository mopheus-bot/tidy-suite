/**
 * Tests for the Stripe webhook signature verifier (v0.8, week 9).
 *
 * We don't hit the Stripe API; the wrapper around `createCheckoutSession`
 * is tested via integration in dev. Here we lock in the HMAC scheme
 * so a future refactor can't silently break the webhook.
 *
 * The signed payload is `t.rawBody`, where t is the unix timestamp from
 * the header and rawBody is the literal request body. The HMAC is
 * HMAC-SHA256(secret, signedPayload), hex-encoded.
 */
import { describe, it, expect } from 'vitest';
import { verifyWebhookSignature, formatCents } from '../stripe';
import type { Env } from '../env';

const WEBHOOK_SECRET = 'whsec_test_abc123';

function makeEnv(secret = WEBHOOK_SECRET): Env {
  return {
    STRIPE_WEBHOOK_SECRET: secret,
  } as unknown as Env;
}

async function makeSignature(rawBody: string, secret: string, t?: number): Promise<{ header: string; t: number }> {
  const ts = t ?? Math.floor(Date.now() / 1000);
  const enc = new TextEncoder();
  const key = await crypto.subtle.importKey(
    'raw', enc.encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']
  );
  const sig = await crypto.subtle.sign('HMAC', key, enc.encode(`${ts}.${rawBody}`));
  const hex = Array.from(new Uint8Array(sig), (b) => b.toString(16).padStart(2, '0')).join('');
  return { header: `t=${ts},v1=${hex}`, t: ts };
}

describe('verifyWebhookSignature', () => {
  it('accepts a well-formed signed payload', async () => {
    const body = JSON.stringify({ id: 'evt_1', type: 'checkout.session.completed', data: { object: {} }, created: 0 });
    const { header } = await makeSignature(body, WEBHOOK_SECRET);
    const result = await verifyWebhookSignature(makeEnv(), body, header);
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.event.id).toBe('evt_1');
      expect(result.event.type).toBe('checkout.session.completed');
    }
  });

  it('rejects when the body has been tampered with', async () => {
    const original = JSON.stringify({ id: 'evt_1', type: 'x', data: { object: {} }, created: 0 });
    const { header } = await makeSignature(original, WEBHOOK_SECRET);
    const tampered = original.replace('"evt_1"', '"evt_evil"');
    const result = await verifyWebhookSignature(makeEnv(), tampered, header);
    expect(result.ok).toBe(false);
  });

  it('rejects when the secret is wrong', async () => {
    const body = JSON.stringify({ id: 'evt_1', type: 'x', data: { object: {} }, created: 0 });
    const { header } = await makeSignature(body, 'whsec_other');
    const result = await verifyWebhookSignature(makeEnv(), body, header);
    expect(result.ok).toBe(false);
  });

  it('rejects when the header is missing', async () => {
    const body = JSON.stringify({ id: 'evt_1', type: 'x', data: { object: {} }, created: 0 });
    const result = await verifyWebhookSignature(makeEnv(), body, null);
    expect(result.ok).toBe(false);
  });

  it('rejects when the header is malformed', async () => {
    const body = JSON.stringify({ id: 'evt_1', type: 'x', data: { object: {} }, created: 0 });
    const result = await verifyWebhookSignature(makeEnv(), body, 'not-a-stripe-signature-header');
    expect(result.ok).toBe(false);
  });

  it('accepts any one of multiple v1 entries (key-rotation case)', async () => {
    const body = JSON.stringify({ id: 'evt_1', type: 'x', data: { object: {} }, created: 0 });
    const { header: goodHeader, t } = await makeSignature(body, WEBHOOK_SECRET);
    // Mix a bogus v1 with the real one.
    const mixed = `t=${t},v1=deadbeefdeadbeefdeadbeefdeadbeefdeadbeefdeadbeefdeadbeefdeadbeef,v1=${goodHeader.split('v1=')[1]}`;
    const result = await verifyWebhookSignature(makeEnv(), body, mixed);
    expect(result.ok).toBe(true);
  });

  it('rejects when STRIPE_WEBHOOK_SECRET is unset', async () => {
    const body = '{}';
    const { header } = await makeSignature(body, WEBHOOK_SECRET);
    const env = {} as Env;
    const result = await verifyWebhookSignature(env, body, header);
    expect(result.ok).toBe(false);
  });
});

describe('formatCents', () => {
  it('formats whole dollars', () => {
    expect(formatCents(100)).toBe('$1.00');
    expect(formatCents(1000)).toBe('$10.00');
    expect(formatCents(1234567)).toBe('$12,345.67');
  });
  it('handles zero and negative', () => {
    expect(formatCents(0)).toBe('$0.00');
    expect(formatCents(-250)).toBe('-$2.50');
  });
});
