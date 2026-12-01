import { describe, expect, it } from 'vitest';
import { api, balanceOf, bearer, expectLedgerHealthy, FINANCE, freshCustomer, key, reauth, SUPPORT } from '../helpers.js';

async function completedTransfer() {
  const c = await freshCustomer(200_000);
  const t = await api()
    .post('/api/v1/transfers')
    .set(await bearer(c.email))
    .set('Idempotency-Key', key())
    .send({ fromWalletId: c.wallet.id, beneficiaryId: c.beneficiaryId, amount: '500.00' });
  expect(t.status).toBe(201);
  return { c, transferId: t.body.data.id as string };
}

describe('disputes', () => {
  it('open -> review -> resolved for the customer reverses the transfer in the same transaction', async () => {
    const { c, transferId } = await completedTransfer();
    const h = await bearer(c.email);
    const opened = await api()
      .post('/api/v1/disputes')
      .set(h)
      .send({ transferId, reason: 'unauthorized', description: 'I did not make this payment.' });
    expect(opened.status).toBe(201);
    const dup = await api()
      .post('/api/v1/disputes')
      .set(h)
      .send({ transferId, reason: 'unauthorized', description: 'Opening it a second time.' });
    expect(dup.body.error.code).toBe('DISPUTE_ALREADY_OPEN');
    expect((await api().post(`/api/v1/disputes/${opened.body.data.id}/review`).set(h).send({ version: 1 })).status).toBe(403);

    const review = await api()
      .post(`/api/v1/disputes/${opened.body.data.id}/review`)
      .set(await bearer(SUPPORT))
      .send({ version: 1 });
    expect(review.body.data).toMatchObject({ status: 'under_review', version: 2, assignedTo: { name: 'Sam Support' } });
    const stale = await api()
      .post(`/api/v1/disputes/${opened.body.data.id}/review`)
      .set(await bearer(SUPPORT))
      .send({ version: 1 });
    expect(stale.body.error.code).toBe('VERSION_CONFLICT');

    expect(
      (
        await api()
          .post(`/api/v1/disputes/${opened.body.data.id}/resolve`)
          .set(await bearer(SUPPORT))
          .send({ version: 2, outcome: 'customer', note: 'agree' })
      ).status,
    ).toBe(403);
    await reauth(FINANCE);
    const resolved = await api()
      .post(`/api/v1/disputes/${opened.body.data.id}/resolve`)
      .set(await bearer(FINANCE))
      .send({ version: 2, outcome: 'customer', note: 'Card holder confirmed fraud.' });
    expect(resolved.body.data.status).toBe('resolved_customer');
    expect(await balanceOf(c.wallet.id)).toBe(200_000);
    const t = await api().get(`/api/v1/transfers/${transferId}`).set(h);
    expect(t.body.data.status).toBe('reversed');
    const again = await api()
      .post(`/api/v1/disputes/${opened.body.data.id}/resolve`)
      .set(await bearer(FINANCE))
      .send({ version: 3, outcome: 'rejected', note: 'Changed my mind' });
    expect(again.body.error.code).toBe('INVALID_STATE');
    await expectLedgerHealthy();
  });

  it('a rejected dispute moves no money; customers see only their own disputes', async () => {
    const { c, transferId } = await completedTransfer();
    const before = await balanceOf(c.wallet.id);
    const opened = await api()
      .post('/api/v1/disputes')
      .set(await bearer(c.email))
      .send({ transferId, reason: 'wrong_amount', description: 'Amount looks wrong to me.' });
    await api()
      .post(`/api/v1/disputes/${opened.body.data.id}/review`)
      .set(await bearer(SUPPORT))
      .send({ version: 1 });
    await reauth(FINANCE);
    const res = await api()
      .post(`/api/v1/disputes/${opened.body.data.id}/resolve`)
      .set(await bearer(FINANCE))
      .send({ version: 2, outcome: 'rejected', note: 'Amount matches the request.' });
    expect(res.body.data.status).toBe('resolved_rejected');
    expect(await balanceOf(c.wallet.id)).toBe(before);
    const other = await freshCustomer(0);
    expect(
      (
        await api()
          .get(`/api/v1/disputes/${opened.body.data.id}`)
          .set(await bearer(other.email))
      ).status,
    ).toBe(404);
    const mine = await api()
      .get('/api/v1/disputes')
      .set(await bearer(other.email));
    expect(mine.body.data).toEqual([]);
  });

  it('validates the request', async () => {
    const c = await freshCustomer(0);
    const res = await api()
      .post('/api/v1/disputes')
      .set(await bearer(c.email))
      .send({ reason: 'bogus', description: 'short' });
    expect(res.status).toBe(400);
    expect(Object.keys(res.body.error.fields)).toEqual(expect.arrayContaining(['reason', 'description']));
  });
});
