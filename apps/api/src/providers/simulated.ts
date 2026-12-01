/**
 * Simulated payment provider ("SimPay"). Behaves like a card processor in test mode: it keeps its own
 * records (sim_provider_objects, standing in for the provider's remote database), takes test cards
 * and reports outcomes through signed webhooks, which are delivered asynchronously by the job runner.
 * No real money, card data or network calls are involved.
 *
 * Test cards: 4242424242424242 succeeds; 4000000000000002 is declined.
 */
import { randomBytes } from 'node:crypto';
import { pool } from '../db/pool.js';
import { AppError } from '../lib/errors.js';
import type { ConfirmOptions, PaymentProvider, ProviderEvent } from './types.js';

export const TEST_CARDS = { success: '4242424242424242', decline: '4000000000000002' } as const;
const rid = (prefix: string) => `${prefix}_${randomBytes(9).toString('hex')}`;

function event(type: string, object: ProviderEvent['data']['object']): ProviderEvent {
  return { id: rid('evt'), type, created: Math.floor(Date.now() / 1000), data: { object } };
}

export const simulatedProvider: PaymentProvider = {
  name: 'simulated',

  async createIntent({ amountMinor, currency, idempotencyKey }) {
    // The provider honours idempotency keys: the same key returns the same intent.
    const { rows } = await pool.query<{ id: string; status: 'requires_confirmation' }>(
      `INSERT INTO sim_provider_objects (id, type, amount_minor, currency, status, metadata)
       VALUES ($1, 'payment_intent', $2, $3, 'requires_confirmation', jsonb_build_object('idempotencyKey', $4::text))
       ON CONFLICT (id) DO UPDATE SET updated_at = now() RETURNING id, status`,
      [`sim_pi_${idempotencyKey.slice(0, 60)}`, amountMinor, currency, idempotencyKey],
    );
    return rows[0]!;
  },

  async confirmIntent(id: string, options: ConfirmOptions) {
    const { rows } = await pool.query<{ amount_minor: number; currency: string; status: string }>(
      'SELECT amount_minor, currency, status FROM sim_provider_objects WHERE id = $1 FOR UPDATE',
      [id],
    );
    const obj = rows[0];
    if (!obj) throw new AppError(502, 'PROVIDER_ERROR', 'The payment provider does not know this payment.');
    if (![TEST_CARDS.success, TEST_CARDS.decline].includes(options.testCard as never))
      throw new AppError(422, 'CARD_NOT_TEST_CARD', 'Only the documented test cards are accepted in test mode.');
    const ok = options.testCard === TEST_CARDS.success;
    const status = ok ? 'succeeded' : 'failed';
    await pool.query('UPDATE sim_provider_objects SET status = $2, updated_at = now() WHERE id = $1', [id, status]);
    const reported = options.simulate?.amountOverrideMinor ?? obj.amount_minor;
    const evt = event(ok ? 'payment_intent.succeeded' : 'payment_intent.payment_failed', {
      id,
      amount: reported,
      currency: obj.currency,
      status,
      failure_reason: ok ? null : 'card_declined',
    });
    return { status: 'processing', events: options.simulate?.duplicateWebhook ? [evt, evt] : [evt] };
  },

  async refund({ providerIntentId, amountMinor, currency, idempotencyKey }) {
    const id = `sim_re_${idempotencyKey.slice(0, 60)}`;
    await pool.query(
      `INSERT INTO sim_provider_objects (id, type, amount_minor, currency, status, metadata)
       VALUES ($1, 'refund', $2, $3, 'succeeded', jsonb_build_object('paymentIntent', $4::text)) ON CONFLICT (id) DO NOTHING`,
      [id, amountMinor, currency, providerIntentId],
    );
    await pool.query(
      `UPDATE sim_provider_objects SET metadata = metadata || jsonb_build_object('refundedMinor', coalesce((metadata->>'refundedMinor')::bigint, 0) + $2) WHERE id = $1`,
      [providerIntentId, amountMinor],
    );
    return {
      id,
      status: 'succeeded',
      events: [event('refund.succeeded', { id, amount: amountMinor, currency, status: 'succeeded', payment_intent: providerIntentId })],
    };
  },

  async payout({ amountMinor, currency, idempotencyKey, simulateFailure }) {
    const id = `sim_po_${idempotencyKey.slice(0, 60)}`;
    const status = simulateFailure ? 'failed' : 'paid';
    await pool.query(
      `INSERT INTO sim_provider_objects (id, type, amount_minor, currency, status) VALUES ($1, 'payout', $2, $3, $4) ON CONFLICT (id) DO NOTHING`,
      [id, amountMinor, currency, status],
    );
    return simulateFailure ? { id, status: 'failed', failureReason: 'bank_account_restricted (simulated)' } : { id, status: 'paid' };
  },

  async intentRecords(currency) {
    const { rows } = await pool.query<{ id: string; amount_minor: number; status: string }>(
      `SELECT id, amount_minor, status FROM sim_provider_objects WHERE type = 'payment_intent' AND currency = $1`,
      [currency],
    );
    return rows.map((r) => ({
      ref: r.id,
      amountMinor: r.amount_minor,
      status: r.status === 'requires_confirmation' ? 'pending' : r.status,
    }));
  },
};

export { rid as simulatedId };
