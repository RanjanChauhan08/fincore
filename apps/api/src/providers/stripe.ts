/**
 * Stripe adapter, TEST MODE ONLY. Enabled with PAYMENT_PROVIDER=stripe and an sk_test_ key; live keys
 * are refused at startup (config/env.ts). Every POST carries an Idempotency-Key, which is what makes
 * the bounded retries in fetchWithRetry safe. Webhooks use Stripe's own signature scheme, which is
 * the same scheme providers/signature.ts verifies.
 *
 * Status: implemented against Stripe's documented REST API but not exercised in CI (no network or key
 * there); the simulated provider is the one the tests and demo use. See docs/payments.md.
 */
import { env } from '../config/env.js';
import { AppError } from '../lib/errors.js';
import { fetchWithRetry } from '../lib/http-client.js';
import type { PaymentProvider } from './types.js';

const API = 'https://api.stripe.com/v1';

async function call<T>(path: string, params: Record<string, string>, idempotencyKey?: string, method = 'POST'): Promise<T> {
  const body = new URLSearchParams(params).toString();
  try {
    const res = await fetchWithRetry(
      method === 'GET' ? `${API}${path}?${body}` : `${API}${path}`,
      {
        method,
        headers: {
          Authorization: `Bearer ${env.STRIPE_SECRET_KEY}`,
          'Content-Type': 'application/x-www-form-urlencoded',
          ...(idempotencyKey ? { 'Idempotency-Key': idempotencyKey } : {}),
        },
        ...(method === 'GET' ? {} : { body }),
      },
      { timeoutMs: 8_000, retries: idempotencyKey || method === 'GET' ? 2 : 0 },
    );
    return (await res.json()) as T;
  } catch {
    throw new AppError(502, 'PROVIDER_UNAVAILABLE', 'The payment provider is not responding. Nothing was charged; try again.');
  }
}

const statusMap = (s: string) =>
  s === 'succeeded'
    ? 'succeeded'
    : s === 'processing'
      ? 'processing'
      : s === 'requires_payment_method'
        ? 'failed'
        : 'requires_confirmation';

export const stripeProvider: PaymentProvider = {
  name: 'stripe',
  async createIntent({ amountMinor, currency, idempotencyKey }) {
    const pi = await call<{ id: string; status: string }>(
      '/payment_intents',
      { amount: String(amountMinor), currency: currency.toLowerCase(), 'payment_method_types[]': 'card' },
      idempotencyKey,
    );
    return { id: pi.id, status: 'requires_confirmation' };
  },
  async confirmIntent(id, { testCard }) {
    const pm = testCard === '4000000000000002' ? 'pm_card_chargeDeclined' : 'pm_card_visa';
    const pi = await call<{ status: string }>(`/payment_intents/${id}/confirm`, { payment_method: pm }, `confirm-${id}`);
    return { status: statusMap(pi.status) === 'requires_confirmation' ? 'processing' : 'processing', events: [] };
  },
  async refund({ providerIntentId, amountMinor, idempotencyKey }) {
    const re = await call<{ id: string; status: string }>(
      '/refunds',
      { payment_intent: providerIntentId, amount: String(amountMinor) },
      idempotencyKey,
    );
    return { id: re.id, status: re.status === 'succeeded' ? 'succeeded' : re.status === 'failed' ? 'failed' : 'pending', events: [] };
  },
  async payout() {
    throw new AppError(501, 'NOT_SUPPORTED', 'Payouts are not available in Stripe test mode for this project; use the simulated provider.');
  },
  async intentRecords(currency) {
    const list = await call<{ data: { id: string; amount: number; currency: string; status: string }[] }>(
      '/payment_intents',
      { limit: '100' },
      undefined,
      'GET',
    );
    return list.data
      .filter((p) => p.currency === currency.toLowerCase())
      .map((p) => ({
        ref: p.id,
        amountMinor: p.amount,
        status: statusMap(p.status) === 'requires_confirmation' ? 'pending' : statusMap(p.status),
      }));
  },
};
