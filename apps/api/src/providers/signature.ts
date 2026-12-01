/**
 * Webhook signatures, same scheme as Stripe: header `t=<unix seconds>,v1=<hex HMAC-SHA256>` where the
 * HMAC covers `${t}.${rawBody}`. The timestamp limits replay of a captured request to a 5-minute
 * window; within the window, replays are absorbed by provider_events' unique event id.
 */
import { hmacSha256, safeEqual } from '../lib/crypto.js';

export const SIGNATURE_TOLERANCE_SECONDS = 300;

export function signPayload(secret: string, rawBody: string, timestamp = Math.floor(Date.now() / 1000)) {
  return `t=${timestamp},v1=${hmacSha256(secret, `${timestamp}.${rawBody}`)}`;
}

export type SignatureCheck = { ok: true } | { ok: false; reason: 'missing' | 'malformed' | 'stale' | 'mismatch' };

export function verifySignature(
  secret: string,
  rawBody: Buffer | string,
  header: string | undefined,
  now = Math.floor(Date.now() / 1000),
): SignatureCheck {
  if (!header) return { ok: false, reason: 'missing' };
  const parts = Object.fromEntries(header.split(',').map((p) => p.trim().split('=', 2) as [string, string]));
  const t = Number(parts.t);
  if (!Number.isInteger(t) || !parts.v1 || !/^[0-9a-f]{64}$/.test(parts.v1)) return { ok: false, reason: 'malformed' };
  if (Math.abs(now - t) > SIGNATURE_TOLERANCE_SECONDS) return { ok: false, reason: 'stale' };
  const expected = hmacSha256(secret, `${t}.${rawBody.toString()}`);
  return safeEqual(expected, parts.v1) ? { ok: true } : { ok: false, reason: 'mismatch' };
}
