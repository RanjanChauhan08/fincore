/** Assessment 07 / 12 / capstone: concurrent requests must never double-spend or unbalance the ledger. */
import { describe, expect, it } from 'vitest';
import { pool } from '../../src/db/pool.js';
import { api, balanceOf, bearer, expectLedgerHealthy, freshCustomer, key } from '../helpers.js';

describe('concurrency', () => {
  it('20 simultaneous transfers from a wallet that can afford 5: exactly 5 succeed, balance never negative', async () => {
    const c = await freshCustomer(50_000); // 500.00
    const headers = await bearer(c.email);
    const results = await Promise.all(
      Array.from({ length: 20 }, () =>
        api()
          .post('/api/v1/transfers')
          .set(headers)
          .set('Idempotency-Key', key())
          .send({ fromWalletId: c.wallet.id, beneficiaryId: c.beneficiaryId, amount: '100.00' }),
      ),
    );
    const statuses = results.map((r) => r.status);
    expect(statuses.filter((s) => s === 201)).toHaveLength(5);
    expect(statuses.filter((s) => s === 422)).toHaveLength(15);
    expect(results.filter((r) => r.status === 422).every((r) => r.body.error.code === 'INSUFFICIENT_FUNDS')).toBe(true);
    expect(await balanceOf(c.wallet.id)).toBe(0);
    await expectLedgerHealthy();
  });

  it('10 simultaneous retries with the same Idempotency-Key create exactly one transfer', async () => {
    const c = await freshCustomer(100_000);
    const headers = await bearer(c.email);
    const k = key();
    const results = await Promise.all(
      Array.from({ length: 10 }, () =>
        api()
          .post('/api/v1/transfers')
          .set(headers)
          .set('Idempotency-Key', k)
          .send({ fromWalletId: c.wallet.id, beneficiaryId: c.beneficiaryId, amount: '10.00' }),
      ),
    );
    expect(results.every((r) => r.status === 201)).toBe(true);
    expect(new Set(results.map((r) => r.body.data.id)).size).toBe(1);
    const { rows } = await pool.query('SELECT count(*)::int AS n FROM transfers WHERE owner_id = $1', [c.userId]);
    expect(rows[0].n).toBe(1);
    expect(await balanceOf(c.wallet.id)).toBe(99_000);
    await expectLedgerHealthy();
  });

  it('transfers in opposite directions between the same two wallets do not deadlock', async () => {
    const a = await freshCustomer(100_000);
    const b = await freshCustomer(100_000, { beneficiaryFor: a.email });
    // give a a beneficiary pointing at b
    const ben = await pool.query<{ id: string }>(
      `INSERT INTO beneficiaries (owner_id, account_id, nickname) VALUES ($1, $2, 'B') RETURNING id`,
      [a.userId, b.wallet.id],
    );
    const [ha, hb] = [await bearer(a.email), await bearer(b.email)];
    const calls = Array.from({ length: 10 }, (_, i) =>
      i % 2
        ? api()
            .post('/api/v1/transfers')
            .set(ha)
            .set('Idempotency-Key', key())
            .send({ fromWalletId: a.wallet.id, beneficiaryId: ben.rows[0]!.id, amount: '10.00' })
        : api()
            .post('/api/v1/transfers')
            .set(hb)
            .set('Idempotency-Key', key())
            .send({ fromWalletId: b.wallet.id, beneficiaryId: b.beneficiaryId, amount: '10.00' }),
    );
    const results = await Promise.all(calls);
    expect(results.every((r) => r.status === 201)).toBe(true);
    expect(await balanceOf(a.wallet.id)).toBe(100_000);
    expect(await balanceOf(b.wallet.id)).toBe(100_000);
    await expectLedgerHealthy();
  });
});
