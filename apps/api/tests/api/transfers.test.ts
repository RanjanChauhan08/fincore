import { describe, expect, it } from 'vitest';
import { pool } from '../../src/db/pool.js';
import {
  ASHA,
  api,
  balanceOf,
  bearer,
  beneficiaryId,
  expectLedgerHealthy,
  FINANCE,
  freshCustomer,
  key,
  reauth,
  RAVI,
  SUPPORT,
  walletOf,
} from '../helpers.js';

const send = async (email: string, body: Record<string, unknown>, idem: string | null = key()) => {
  const req = api()
    .post('/api/v1/transfers')
    .set(await bearer(email));
  if (idem) req.set('Idempotency-Key', idem);
  return req.send(body);
};

describe('transfers', () => {
  it('moves money with a fee, balanced double entry and notifications', async () => {
    const c = await freshCustomer(500_000);
    const payeeBefore = await balanceOf(c.payeeWalletId);
    const res = await send(c.email, { fromWalletId: c.wallet.id, beneficiaryId: c.beneficiaryId, amount: '2005.00', note: 'Dinner' });
    expect(res.status).toBe(201);
    expect(res.body.data).toMatchObject({
      status: 'completed',
      amount: { amount: '2005.00' },
      fee: { amount: '10.02' },
      total: { amount: '2015.02' },
      simulated: true,
    });
    expect(await balanceOf(c.wallet.id)).toBe(500_000 - 201_502);
    expect(await balanceOf(c.payeeWalletId)).toBe(payeeBefore + 200_500);
    const entries = await pool.query('SELECT direction, amount_minor FROM ledger_entries WHERE journal_id = $1 ORDER BY id', [
      res.body.data.journalId,
    ]);
    expect(entries.rows).toEqual([
      { direction: 'debit', amount_minor: 201_502 },
      { direction: 'credit', amount_minor: 200_500 },
      { direction: 'credit', amount_minor: 1_002 },
    ]);
    const notes = await pool.query(`SELECT template FROM notifications WHERE dedupe_key LIKE $1`, [`transfer.%:${res.body.data.id}`]);
    expect(notes.rows.map((r) => r.template).sort()).toEqual(['transfer.received', 'transfer.sent']);
    await expectLedgerHealthy();
  });

  it('requires an Idempotency-Key', async () => {
    const c = await freshCustomer(10_000);
    const res = await send(c.email, { fromWalletId: c.wallet.id, beneficiaryId: c.beneficiaryId, amount: '10.00' }, null);
    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe('IDEMPOTENCY_KEY_REQUIRED');
  });

  it('replays a retried request instead of paying twice, and rejects a reused key with a different body', async () => {
    const c = await freshCustomer(100_000);
    const k = key();
    const body = { fromWalletId: c.wallet.id, beneficiaryId: c.beneficiaryId, amount: '100.00' };
    const first = await send(c.email, body, k);
    const second = await send(c.email, body, k);
    expect(second.status).toBe(201);
    expect(second.headers['idempotent-replayed']).toBe('true');
    expect(second.body.data.id).toBe(first.body.data.id);
    expect(await balanceOf(c.wallet.id)).toBe(90_000);
    const different = await send(c.email, { ...body, amount: '200.00' }, k);
    expect(different.status).toBe(422);
    expect(different.body.error.code).toBe('IDEMPOTENCY_KEY_REUSED');
  });

  it('refuses insufficient funds, records the attempt and replays the same failure', async () => {
    const c = await freshCustomer(5_000);
    const k = key();
    const body = { fromWalletId: c.wallet.id, beneficiaryId: c.beneficiaryId, amount: '50.01' };
    const res = await send(c.email, body, k);
    expect(res.status).toBe(422);
    expect(res.body.error.code).toBe('INSUFFICIENT_FUNDS');
    expect(res.body.error.details.transferId).toBeTruthy();
    const again = await send(c.email, body, k);
    expect(again.body.error.code).toBe('INSUFFICIENT_FUNDS');
    expect(await balanceOf(c.wallet.id)).toBe(5_000);
    const { rows } = await pool.query('SELECT status, failure_code FROM transfers WHERE id = $1', [res.body.error.details.transferId]);
    expect(rows[0]).toEqual({ status: 'failed', failure_code: 'INSUFFICIENT_FUNDS' });
  });

  it('counts the fee in the balance check (exact boundary)', async () => {
    const c = await freshCustomer(201_502);
    const ok = await send(c.email, { fromWalletId: c.wallet.id, beneficiaryId: c.beneficiaryId, amount: '2005.00' });
    expect(ok.status).toBe(201);
    expect(await balanceOf(c.wallet.id)).toBe(0);
    const none = await send(c.email, { fromWalletId: c.wallet.id, beneficiaryId: c.beneficiaryId, amount: '0.01' });
    expect(none.body.error.code).toBe('INSUFFICIENT_FUNDS');
  });

  it('validates input and hides other customers’ wallets and beneficiaries', async () => {
    const c = await freshCustomer(10_000);
    const bad = await send(c.email, { fromWalletId: 'nope', beneficiaryId: c.beneficiaryId, amount: 10 });
    expect(bad.status).toBe(400);
    expect(bad.body.error.fields).toHaveProperty('fromWalletId');
    expect(bad.body.error.fields).toHaveProperty('amount');
    const ashaWallet = await walletOf(ASHA);
    const steal = await send(c.email, { fromWalletId: ashaWallet.id, beneficiaryId: c.beneficiaryId, amount: '1.00' });
    expect(steal.status).toBe(404);
    const otherBen = await send(c.email, { fromWalletId: c.wallet.id, beneficiaryId: await beneficiaryId(ASHA, RAVI), amount: '1.00' });
    expect(otherBen.status).toBe(404);
    const tooBig = await send(c.email, { fromWalletId: c.wallet.id, beneficiaryId: c.beneficiaryId, amount: '200000.01' });
    expect(tooBig.body.error.code).toBe('AMOUNT_TOO_LARGE');
  });

  it('staff cannot initiate customer transfers', async () => {
    const res = await send(SUPPORT, {
      fromWalletId: (await walletOf(ASHA)).id,
      beneficiaryId: await beneficiaryId(ASHA, RAVI),
      amount: '1.00',
    });
    expect(res.status).toBe(403);
  });

  it('holds large transfers until the one-time code is confirmed', async () => {
    const c = await freshCustomer(3_000_000);
    const res = await send(c.email, { fromWalletId: c.wallet.id, beneficiaryId: c.beneficiaryId, amount: '15000.00' });
    expect(res.status).toBe(202);
    expect(res.body.data.status).toBe('pending_confirmation');
    expect(res.body.confirmation.devCode).toMatch(/^\d{6}$/);
    const wallet = await api()
      .get(`/api/v1/wallets/${c.wallet.id}`)
      .set(await bearer(c.email));
    expect(wallet.body.data.available.amount).toBe((30_000 - 15_000 - 75).toFixed(2)); // held: amount + fee
    expect(wallet.body.data.balance.amount).toBe('30000.00');

    const wrong = await api()
      .post(`/api/v1/transfers/${res.body.data.id}/confirm`)
      .set(await bearer(c.email))
      .send({ code: res.body.confirmation.devCode === '000000' ? '111111' : '000000' });
    expect(wrong.status).toBe(422);
    expect(wrong.body.error.details.attemptsLeft).toBe(4);
    const ok = await api()
      .post(`/api/v1/transfers/${res.body.data.id}/confirm`)
      .set(await bearer(c.email))
      .send({ code: res.body.confirmation.devCode });
    expect(ok.status).toBe(200);
    expect(ok.body.data.status).toBe('completed');
    expect(await balanceOf(c.wallet.id)).toBe(3_000_000 - 1_507_500);
    const again = await api()
      .post(`/api/v1/transfers/${res.body.data.id}/confirm`)
      .set(await bearer(c.email))
      .send({ code: res.body.confirmation.devCode });
    expect(again.body.data.status).toBe('completed'); // idempotent
    expect(await balanceOf(c.wallet.id)).toBe(3_000_000 - 1_507_500);
    await expectLedgerHealthy();
  });

  it('cancelling a pending transfer releases the hold; expired holds are released by the job', async () => {
    const c = await freshCustomer(3_000_000);
    const a = await send(c.email, { fromWalletId: c.wallet.id, beneficiaryId: c.beneficiaryId, amount: '12000.00' });
    const cancel = await api()
      .post(`/api/v1/transfers/${a.body.data.id}/cancel`)
      .set(await bearer(c.email));
    expect(cancel.body.data.status).toBe('cancelled');
    const b = await send(c.email, { fromWalletId: c.wallet.id, beneficiaryId: c.beneficiaryId, amount: '12000.00' });
    await pool.query(`UPDATE holds SET expires_at = now() - interval '1 minute' WHERE id = (SELECT hold_id FROM transfers WHERE id = $1)`, [
      b.body.data.id,
    ]);
    const { transferService } = await import('../../src/modules/transfers/service.js');
    expect(await transferService.expirePending()).toBeGreaterThanOrEqual(1);
    const w = await api()
      .get(`/api/v1/wallets/${c.wallet.id}`)
      .set(await bearer(c.email));
    expect(w.body.data.available.amount).toBe('30000.00');
    const late = await api()
      .post(`/api/v1/transfers/${b.body.data.id}/confirm`)
      .set(await bearer(c.email))
      .send({ code: '123456' });
    expect(late.status).toBe(409);
  });

  it('frozen wallets cannot send', async () => {
    const c = await freshCustomer(10_000);
    await pool.query(`UPDATE ledger_accounts SET status = 'frozen' WHERE id = $1`, [c.wallet.id]);
    const res = await send(c.email, { fromWalletId: c.wallet.id, beneficiaryId: c.beneficiaryId, amount: '1.00' });
    expect(res.body.error.code).toBe('ACCOUNT_FROZEN');
  });

  it('finance can reverse once, with re-authentication; others cannot', async () => {
    const c = await freshCustomer(300_000);
    const t = await send(c.email, { fromWalletId: c.wallet.id, beneficiaryId: c.beneficiaryId, amount: '1500.00' });
    expect(t.body.data.fee.amount).toBe('7.50');
    const url = `/api/v1/transfers/${t.body.data.id}/reverse`;
    expect(
      (
        await api()
          .post(url)
          .set(await bearer(c.email))
          .send({ reason: 'customer asks' })
      ).status,
    ).toBe(403);
    expect(
      (
        await api()
          .post(url)
          .set(await bearer(SUPPORT))
          .send({ reason: 'support asks' })
      ).status,
    ).toBe(403);
    await bearer(FINANCE);
    await pool.query(`UPDATE sessions SET reauth_at = now() - interval '1 hour' WHERE user_id = (SELECT id FROM users WHERE email = $1)`, [
      FINANCE,
    ]);
    const noReauth = await api()
      .post(url)
      .set(await bearer(FINANCE))
      .send({ reason: 'sent in error' });
    expect(noReauth.body.error.code).toBe('REAUTH_REQUIRED');
    await reauth(FINANCE);
    const [r1, r2] = await Promise.all([
      api()
        .post(url)
        .set(await bearer(FINANCE))
        .send({ reason: 'sent in error' }),
      api()
        .post(url)
        .set(await bearer(FINANCE))
        .send({ reason: 'sent in error' }),
    ]);
    expect([r1.status, r2.status].sort()).toEqual([200, 409]);
    expect(await balanceOf(c.wallet.id)).toBe(300_000); // fee returned too
    const trail = await pool.query(`SELECT action FROM audit_events WHERE entity_id = $1 ORDER BY id`, [t.body.data.id]);
    expect(trail.rows.map((r) => r.action)).toEqual(['transfer.completed', 'transfer.reversed']);
    await expectLedgerHealthy();
  });

  it('refuses a reversal when the receiver already spent the money', async () => {
    const payee = await freshCustomer(0);
    const sender = await freshCustomer(100_000, { beneficiaryFor: payee.email });
    const t = await send(sender.email, { fromWalletId: sender.wallet.id, beneficiaryId: sender.beneficiaryId, amount: '500.00' });
    await send(payee.email, { fromWalletId: payee.wallet.id, beneficiaryId: payee.beneficiaryId, amount: '400.00' });
    await reauth(FINANCE);
    const res = await api()
      .post(`/api/v1/transfers/${t.body.data.id}/reverse`)
      .set(await bearer(FINANCE))
      .send({ reason: 'fraud report' });
    expect(res.body.error.code).toBe('REVERSAL_INSUFFICIENT_FUNDS');
    await expectLedgerHealthy();
  });

  it('quotes fees and lists a customer’s transfers in both directions with pagination', async () => {
    const quote = await api()
      .post('/api/v1/transfers/quote')
      .set(await bearer(ASHA))
      .send({ amount: '10000.00' });
    expect(quote.body.data).toMatchObject({ fee: { amount: '50.00' }, requiresConfirmation: true });
    const page1 = await api()
      .get('/api/v1/transfers?limit=1')
      .set(await bearer(RAVI));
    expect(page1.body.data).toHaveLength(1);
    expect(page1.body.data[0].direction).toBe('incoming');
    const bad = await api()
      .get('/api/v1/transfers?cursor=garbage')
      .set(await bearer(RAVI));
    expect(bad.status).toBe(400);
  });
});
