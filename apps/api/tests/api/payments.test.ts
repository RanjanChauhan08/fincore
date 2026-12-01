/** Assessment 08 / 12: provider integration, signed webhooks, deduplication, refunds, settlement, reconciliation. */
import { describe, expect, it } from 'vitest';
import { pool } from '../../src/db/pool.js';
import {
  ANALYST,
  api,
  balanceOf,
  bearer,
  expectLedgerHealthy,
  FINANCE,
  freshCustomer,
  key,
  postWebhook,
  providerEvent,
  reauth,
  signedWebhook,
  SUPPORT,
} from '../helpers.js';

const SUCCESS = '4242424242424242';
const DECLINE = '4000000000000002';

async function topUp(email: string, walletId: string, amount: string, card = SUCCESS) {
  const h = await bearer(email);
  const created = await api().post('/api/v1/payment-intents').set(h).set('Idempotency-Key', key()).send({ walletId, amount });
  expect(created.status).toBe(201);
  const confirmed = await api().post(`/api/v1/payment-intents/${created.body.data.id}/confirm`).set(h).send({ testCard: card });
  expect(confirmed.body.data.status).toBe('processing');
  const p = created.body.data;
  return {
    intent: p,
    event: (type = 'payment_intent.succeeded', amountMinor = p.amount.amountMinor) =>
      providerEvent(type, {
        id: p.providerIntentId,
        amount: amountMinor,
        currency: 'INR',
        status: type.endsWith('succeeded') ? 'succeeded' : 'failed',
        ...(type.endsWith('failed') ? { failure_reason: 'card_declined' } : {}),
      }),
  };
}

describe('payments and webhooks', () => {
  it('credits the wallet only when the signed webhook arrives, exactly once for duplicate deliveries', async () => {
    const c = await freshCustomer(0);
    const { intent, event } = await topUp(c.email, c.wallet.id, '750.00');
    expect(await balanceOf(c.wallet.id)).toBe(0); // the browser saying "paid" is not enough
    const evt = event();
    const w = signedWebhook(evt);
    const results = await Promise.all([postWebhook(w), postWebhook(w), postWebhook(w)]);
    expect(results.every((r) => r.status === 200)).toBe(true);
    expect(results.filter((r) => r.body.data.duplicate === true)).toHaveLength(2);
    expect(await balanceOf(c.wallet.id)).toBe(75_000);
    // A different event id for the same payment is also harmless (provider retried with a new id).
    const again = await postWebhook(signedWebhook(event()));
    expect(again.body.data).toMatchObject({ duplicate: false, outcome: 'ignored' });
    expect(await balanceOf(c.wallet.id)).toBe(75_000);
    const got = await api()
      .get(`/api/v1/payment-intents/${intent.id}`)
      .set(await bearer(c.email));
    expect(got.body.data.status).toBe('succeeded');
    await expectLedgerHealthy();
  });

  it('rejects unsigned, wrongly signed, stale and malformed webhooks', async () => {
    const evt = providerEvent('payment_intent.succeeded', { id: 'sim_pi_x', amount: 100, currency: 'INR', status: 'succeeded' });
    const good = signedWebhook(evt);
    expect((await api().post('/api/v1/webhooks/provider').set('Content-Type', 'application/json').send(good.body)).body.error.code).toBe(
      'INVALID_SIGNATURE',
    );
    expect((await postWebhook(signedWebhook(evt, { secret: 'attacker-secret-123' }))).status).toBe(400);
    expect((await postWebhook(signedWebhook(evt, { timestamp: Math.floor(Date.now() / 1000) - 3600 }))).status).toBe(400);
    expect((await postWebhook({ body: good.body.replace('100', '999999'), signature: good.signature })).status).toBe(400);
    const junk = signedWebhook({ hello: 'world' } as never);
    expect((await postWebhook(junk)).body.error.code).toBe('VALIDATION_ERROR');
    const { rows } = await pool.query(`SELECT count(*)::int AS n FROM provider_events WHERE object_id = 'sim_pi_x'`);
    expect(rows[0].n).toBe(0);
  });

  it('flags a provider amount mismatch instead of crediting it', async () => {
    const c = await freshCustomer(0);
    const { event, intent } = await topUp(c.email, c.wallet.id, '300.00');
    const res = await postWebhook(signedWebhook(event('payment_intent.succeeded', 30_001)));
    expect(res.body.data.outcome).toBe('flagged');
    expect(await balanceOf(c.wallet.id)).toBe(0);
    const alert = await pool.query(`SELECT rule, severity FROM risk_alerts WHERE dedupe_key = $1`, [`mismatch:${intent.id}`]);
    expect(alert.rows[0]).toEqual({ rule: 'provider_amount_mismatch', severity: 'high' });
  });

  it('handles declined cards and refuses non-test cards', async () => {
    const c = await freshCustomer(0);
    const { event, intent } = await topUp(c.email, c.wallet.id, '50.00', DECLINE);
    await postWebhook(signedWebhook(event('payment_intent.payment_failed')));
    const got = await api()
      .get(`/api/v1/payment-intents/${intent.id}`)
      .set(await bearer(c.email));
    expect(got.body.data).toMatchObject({ status: 'failed', failureReason: 'card_declined' });
    const h = await bearer(c.email);
    const created = await api()
      .post('/api/v1/payment-intents')
      .set(h)
      .set('Idempotency-Key', key())
      .send({ walletId: c.wallet.id, amount: '5.00' });
    const real = await api().post(`/api/v1/payment-intents/${created.body.data.id}/confirm`).set(h).send({ testCard: '4111111111111111' });
    expect(real.body.error.code).toBe('CARD_NOT_TEST_CARD');
  });

  it('payment intent creation is idempotent', async () => {
    const c = await freshCustomer(0);
    const h = await bearer(c.email);
    const k = key();
    const a = await api().post('/api/v1/payment-intents').set(h).set('Idempotency-Key', k).send({ walletId: c.wallet.id, amount: '20.00' });
    const b = await api().post('/api/v1/payment-intents').set(h).set('Idempotency-Key', k).send({ walletId: c.wallet.id, amount: '20.00' });
    expect(b.body.data.id).toBe(a.body.data.id);
    expect(b.headers['idempotent-replayed']).toBe('true');
    expect((await api().post('/api/v1/payment-intents').set(h).send({ walletId: c.wallet.id, amount: '20.00' })).status).toBe(400);
  });

  it('refunds: finance only, never more than was paid, and refund webhooks do not double-post', async () => {
    const c = await freshCustomer(0);
    const { event, intent } = await topUp(c.email, c.wallet.id, '1000.00');
    await postWebhook(signedWebhook(event()));
    const url = `/api/v1/payment-intents/${intent.id}/refunds`;
    expect(
      (
        await api()
          .post(url)
          .set(await bearer(SUPPORT))
          .set('Idempotency-Key', key())
          .send({ amount: '10.00', reason: 'test' })
      ).status,
    ).toBe(403);
    await reauth(FINANCE);
    const h = await bearer(FINANCE);
    const r1 = await api().post(url).set(h).set('Idempotency-Key', key()).send({ amount: '400.00', reason: 'partial refund' });
    expect(r1.status).toBe(201);
    expect(r1.body.data.status).toBe('succeeded');
    expect(await balanceOf(c.wallet.id)).toBe(60_000);
    const over = await api().post(url).set(h).set('Idempotency-Key', key()).send({ amount: '600.01', reason: 'too much' });
    expect(over.body.error.code).toBe('REFUND_EXCEEDS_PAYMENT');
    const refundEvent = providerEvent('refund.succeeded', {
      id: r1.body.data.providerRefundId,
      amount: 40_000,
      currency: 'INR',
      status: 'succeeded',
    });
    expect((await postWebhook(signedWebhook(refundEvent))).body.data.outcome).toBe('ignored');
    expect(await balanceOf(c.wallet.id)).toBe(60_000);
    await expectLedgerHealthy();
  });

  it('settlement: a failed payout writes no ledger entry and releases payments; the next run settles them', async () => {
    await reauth(FINANCE);
    const h = await bearer(FINANCE);
    const failed = await api().post('/api/v1/ops/settlements').set(h).send({ currency: 'INR', simulateFailure: true });
    expect(failed.status).toBe(201);
    expect(failed.body.data).toMatchObject({ status: 'failed', journalId: null });
    expect(failed.body.data.failureReason).toContain('simulated');
    const unsettled = await pool.query(
      `SELECT count(*)::int AS n FROM payment_intents WHERE status = 'succeeded' AND settlement_id IS NULL AND currency = 'INR'`,
    );
    expect(unsettled.rows[0].n).toBeGreaterThan(0);
    const ok = await api().post('/api/v1/ops/settlements').set(h).send({ currency: 'INR' });
    expect(ok.body.data.status).toBe('settled');
    expect(ok.body.data.amount.amountMinor).toBe(failed.body.data.amount.amountMinor);
    const nothing = await api().post('/api/v1/ops/settlements').set(h).send({ currency: 'INR' });
    expect(nothing.body.error.code).toBe('NOTHING_TO_SETTLE');
    expect(
      (
        await api()
          .post('/api/v1/ops/settlements')
          .set(await bearer(ANALYST))
          .send({})
      ).status,
    ).toBe(403);
    await expectLedgerHealthy();
  });

  it('reconciliation (via the Python engine) finds provider records missing from the ledger', async () => {
    const h = await bearer(ANALYST);
    await pool.query(
      `INSERT INTO sim_provider_objects (id, type, amount_minor, currency, status) VALUES ('sim_pi_orphan_test', 'payment_intent', 1234, 'INR', 'succeeded')`,
    );
    const run = await api().post('/api/v1/ops/reconciliation/runs').set(h).send({ currency: 'INR' });
    expect(run.status).toBe(201);
    expect(run.body.data.clean).toBe(false);
    const orphan = run.body.data.items.find((i: { ref: string }) => i.ref === 'sim_pi_orphan_test');
    expect(orphan.kind).toBe('missing_in_ledger');
    expect(run.body.data.summary.matched).toBeGreaterThan(0);
    await pool.query(`DELETE FROM sim_provider_objects WHERE id = 'sim_pi_orphan_test'`);
  });
});
