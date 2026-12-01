import { describe, expect, it } from 'vitest';
import { pool } from '../../src/db/pool.js';
import { ADMIN, ANALYST, api, ASHA, bearer, FINANCE, freshCustomer, key, reauth, RAVI, SUPPORT, walletOf } from '../helpers.js';

const today = new Date();
const iso = (d: Date) => d.toISOString().slice(0, 10);
const tomorrow = iso(new Date(today.getTime() + 86_400_000));
const monthAgo = iso(new Date(today.getTime() - 30 * 86_400_000));

describe('wallets and statements', () => {
  it('lists only the customer’s own wallets, clearly labelled as simulated', async () => {
    const res = await api()
      .get('/api/v1/wallets')
      .set(await bearer(ASHA));
    expect(res.body.data.map((w: { currency: string }) => w.currency).sort()).toEqual(['INR', 'USD']);
    expect(res.body.data[0]).toMatchObject({ simulated: true });
    const ravi = await walletOf(RAVI);
    expect(
      (
        await api()
          .get(`/api/v1/wallets/${ravi.id}`)
          .set(await bearer(ASHA))
      ).status,
    ).toBe(404);
    expect(
      (
        await api()
          .get(`/api/v1/wallets/${ravi.id}`)
          .set(await bearer(SUPPORT))
      ).status,
    ).toBe(200);
  });

  it('opens wallets up to the limit', async () => {
    const c = await freshCustomer(0);
    const h = await bearer(c.email);
    for (let i = 0; i < 3; i++)
      expect(
        (
          await api()
            .post('/api/v1/wallets')
            .set(h)
            .send({ currency: 'USD', name: `W${i}` })
        ).status,
      ).toBe(201);
    const over = await api().post('/api/v1/wallets').set(h).send({ currency: 'USD', name: 'One too many' });
    expect(over.body.error.code).toBe('WALLET_LIMIT');
    expect((await api().post('/api/v1/wallets').set(h).send({ currency: 'EUR' })).status).toBe(400);
  });

  it('statement: opening + credits - debits = closing, with CSV export', async () => {
    const c = await freshCustomer(100_000);
    const h = await bearer(c.email);
    await api()
      .post('/api/v1/transfers')
      .set(h)
      .set('Idempotency-Key', key())
      .send({ fromWalletId: c.wallet.id, beneficiaryId: c.beneficiaryId, amount: '250.00', note: '=HYPERLINK("x")' });
    const s = await api().get(`/api/v1/wallets/${c.wallet.id}/statement?from=${monthAgo}&to=${tomorrow}`).set(h);
    expect(s.body.data).toMatchObject({ opening: '0.00', credits: '1000.00', debits: '250.00', closing: '750.00', balanced: true });
    expect(s.body.data.lines.at(-1).runningBalance).toBe('750.00');
    const csv = await api().get(`/api/v1/wallets/${c.wallet.id}/statement?from=${monthAgo}&to=${tomorrow}&format=csv`).set(h);
    expect(csv.headers['content-type']).toContain('text/csv');
    expect(csv.text).toContain('SIMULATED FUNDS');
    expect(csv.text).toContain('"750.00"');
    const bad = await api().get(`/api/v1/wallets/${c.wallet.id}/statement?from=${tomorrow}&to=${monthAgo}`).set(h);
    expect(bad.status).toBe(400);
  });

  it('transaction history is paginated with a stable cursor', async () => {
    const asha = await walletOf(ASHA);
    const h = await bearer(ASHA);
    const p1 = await api().get(`/api/v1/wallets/${asha.id}/transactions?limit=1`).set(h);
    expect(p1.body.data).toHaveLength(1);
    expect(p1.body.page.nextCursor).toBeTruthy();
    const p2 = await api().get(`/api/v1/wallets/${asha.id}/transactions?limit=1&cursor=${p1.body.page.nextCursor}`).set(h);
    expect(p2.body.data[0].id).not.toBe(p1.body.data[0].id);
  });

  it('notifications outbox masks one-time codes', async () => {
    const res = await api()
      .get('/api/v1/me/notifications')
      .set(await bearer(SUPPORT));
    const sms = res.body.data.find((n: { channel: string }) => n.channel === 'sms');
    expect(sms.body).toContain('******');
    expect(sms.body).not.toMatch(/\b\d{6}\b/);
  });
});

describe('operations back office', () => {
  it('enforces the role matrix on operations endpoints', async () => {
    const matrix: [string, string, string, number][] = [
      [ASHA, 'get', '/api/v1/ops/customers', 403],
      [SUPPORT, 'get', '/api/v1/ops/customers', 200],
      [SUPPORT, 'get', '/api/v1/ops/ledger/trial-balance', 403],
      [ANALYST, 'get', '/api/v1/ops/ledger/trial-balance', 200],
      [SUPPORT, 'get', '/api/v1/ops/audit', 403],
      [FINANCE, 'get', '/api/v1/ops/audit', 200],
      [ANALYST, 'get', '/api/v1/ops/users', 403],
      [ADMIN, 'get', '/api/v1/ops/users', 200],
      [FINANCE, 'get', '/api/v1/ops/failed-jobs', 403],
      [ADMIN, 'get', '/api/v1/ops/failed-jobs', 200],
      [SUPPORT, 'post', '/api/v1/ops/risk/scan', 403],
    ];
    for (const [who, method, url, status] of matrix) {
      const res = await (api() as unknown as Record<string, (u: string) => import('supertest').Test>)[method]!(url)
        .set(await bearer(who))
        .send({});
      expect({ who, url, status: res.status }).toEqual({ who, url, status });
    }
  });

  it('trial balance shows a balanced ledger', async () => {
    const res = await api()
      .get('/api/v1/ops/ledger/trial-balance')
      .set(await bearer(ANALYST));
    expect(res.body.data.invariants).toMatchObject({ ok: true, balanced: true, balanceDrift: [], negativeWallets: 0 });
  });

  it('customer detail masks the phone number', async () => {
    const list = await api()
      .get('/api/v1/ops/customers?q=asha')
      .set(await bearer(SUPPORT));
    const detail = await api()
      .get(`/api/v1/ops/customers/${list.body.data[0].id}`)
      .set(await bearer(SUPPORT));
    expect(detail.body.data.phone).toBe('+91******01');
    expect(detail.body.data.wallets.length).toBe(2);
  });

  it('risk scan calls the finance engine and stores deduplicated alerts with a disclaimer', async () => {
    const c = await freshCustomer(5_000_000);
    const h = await bearer(c.email);
    for (let i = 0; i < 3; i++)
      await api()
        .post('/api/v1/transfers')
        .set(h)
        .set('Idempotency-Key', key())
        .send({ fromWalletId: c.wallet.id, beneficiaryId: c.beneficiaryId, amount: '9500.00' });
    const scan = await api()
      .post('/api/v1/ops/risk/scan')
      .set(await bearer(ANALYST))
      .send({ hours: 1 });
    expect(scan.status).toBe(200);
    expect(
      scan.body.data.results.find((r: { userId: string }) => r.userId === c.userId).flags.map((f: { rule: string }) => f.rule),
    ).toContain('structuring');
    const again = await api()
      .post('/api/v1/ops/risk/scan')
      .set(await bearer(ANALYST))
      .send({ hours: 1 });
    expect(again.body.data.alertsCreated).toBe(0);
    const alerts = await api()
      .get('/api/v1/ops/risk/alerts?status=open')
      .set(await bearer(ANALYST));
    expect(alerts.body.data.disclaimer).toContain('not proof of fraud');
    const mine = alerts.body.data.alerts.find((a: { user_id: string; rule: string }) => a.user_id === c.userId && a.rule === 'structuring');
    const reviewed = await api()
      .patch(`/api/v1/ops/risk/alerts/${mine.id}`)
      .set(await bearer(ANALYST))
      .send({ status: 'escalated', note: 'Pattern matches structuring; escalate.' });
    expect(reviewed.body.data.status).toBe('escalated');
  });

  it('freezing a wallet needs reauth and is audited', async () => {
    const c = await freshCustomer(0);
    await reauth(FINANCE);
    const res = await api()
      .post(`/api/v1/ops/wallets/${c.wallet.id}/freeze`)
      .set(await bearer(FINANCE))
      .send({ reason: 'suspicious activity' });
    expect(res.body.data.status).toBe('frozen');
    const audit = await api()
      .get(`/api/v1/ops/audit?entityType=wallet&entityId=${c.wallet.id}`)
      .set(await bearer(FINANCE));
    expect(audit.body.data[0]).toMatchObject({ action: 'wallet.freeze', actor_role: 'finance_admin' });
  });

  it('operations report includes engine analytics and ledger health', async () => {
    const res = await api()
      .get('/api/v1/ops/reports/summary')
      .set(await bearer(FINANCE));
    expect(res.body.data.ledger.ok).toBe(true);
    expect(res.body.data.last24h.total).toBeGreaterThan(0);
    expect(res.body.data.simulated).toBe(true);
  });

  it('failed jobs can be listed and retried by the platform admin', async () => {
    const { rows } = await pool.query(
      `INSERT INTO failed_jobs (queue, job_id, job_name, data, error, attempts) VALUES ('notifications', 'notify-test', 'send', '{"notificationId":"00000000-0000-4000-8000-000000000000"}', 'smtp down', 5) RETURNING id`,
    );
    const h = await bearer(ADMIN);
    const list = await api().get('/api/v1/ops/failed-jobs').set(h);
    expect(list.body.data.some((j: { id: string }) => j.id === rows[0].id)).toBe(true);
    const retry = await api().post(`/api/v1/ops/failed-jobs/${rows[0].id}/retry`).set(h);
    expect(retry.body.data.queue).toBe('notifications');
  });
});

describe('regression: pagination with identical timestamps', () => {
  it('walks every entry of a wallet whose entries share one timestamp, with no gaps or repeats', async () => {
    // All seed entries were written in one transaction, so they share created_at to the microsecond.
    const asha = await walletOf(ASHA);
    const h = await bearer(ASHA);
    const all = await pool.query('SELECT id FROM ledger_entries WHERE account_id = $1', [asha.id]);
    const seen: string[] = [];
    let cursor: string | null = null;
    do {
      const res: import('supertest').Response = await api()
        .get(`/api/v1/wallets/${asha.id}/transactions?limit=1${cursor ? `&cursor=${cursor}` : ''}`)
        .set(h);
      seen.push(...res.body.data.map((e: { id: string }) => e.id));
      cursor = res.body.page.nextCursor;
    } while (cursor);
    expect(new Set(seen).size).toBe(seen.length);
    expect(seen.length).toBe(all.rowCount);
  });
});
