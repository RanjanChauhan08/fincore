import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { loadEnv } from '../../src/config/env.js';
import { assertBalanced } from '../../src/lib/ledger.js';
import { amountField, divRoundHalfEven, formatMinor, parseAmount, transferFee } from '../../src/lib/money.js';
import { can } from '../../src/lib/permissions.js';
import { signPayload, verifySignature } from '../../src/providers/signature.js';
import { canTransition } from '../../src/modules/transfers/state.js';
import { DISPUTE_TRANSITIONS } from '../../src/modules/disputes/routes.js';
import { TEST_ENV } from '../env.js';

const vectors = JSON.parse(readFileSync(path.resolve(import.meta.dirname, '../../../../fixtures/fee-vectors.json'), 'utf8')) as {
  vectors: { amount: string; fee: string }[];
};

describe('money', () => {
  it.each(vectors.vectors)('fee for $amount is $fee (shared vectors with the Python engine)', ({ amount, fee }) => {
    expect(formatMinor(transferFee(parseAmount(amount)))).toBe(fee);
  });

  it('parses and formats without floating point', () => {
    expect(parseAmount('1250.5')).toBe(125050);
    expect(parseAmount('0.10') + parseAmount('0.20')).toBe(parseAmount('0.30'));
    expect(formatMinor(5)).toBe('0.05');
    expect(formatMinor(-1999)).toBe('-19.99');
  });

  it('rounds half to even', () => {
    expect(divRoundHalfEven(5, 10)).toBe(0);
    expect(divRoundHalfEven(15, 10)).toBe(2);
    expect(divRoundHalfEven(25, 10)).toBe(2);
    expect(divRoundHalfEven(26, 10)).toBe(3);
  });

  it.each(['', 'abc', '1.234', '-5', '0', '00.5', '1e3', ' ', '9999999999999'])('rejects invalid amount %j', (bad) => {
    expect(amountField.safeParse(bad).success).toBe(false);
  });

  it('rejects numbers sent as JSON numbers', () => {
    expect(amountField.safeParse(10.5).success).toBe(false);
  });
});

describe('ledger guard', () => {
  it('refuses unbalanced or one-sided journals before they reach the database', () => {
    expect(() => assertBalanced([{ accountId: 'a', direction: 'debit', amountMinor: 100 }])).toThrow(/two entries/);
    expect(() =>
      assertBalanced([
        { accountId: 'a', direction: 'debit', amountMinor: 100 },
        { accountId: 'b', direction: 'credit', amountMinor: 99 },
      ]),
    ).toThrow(/differ/);
    expect(() =>
      assertBalanced([
        { accountId: 'a', direction: 'debit', amountMinor: 1.5 },
        { accountId: 'b', direction: 'credit', amountMinor: 1.5 },
      ]),
    ).toThrow(/whole/);
    expect(() =>
      assertBalanced([
        { accountId: 'a', direction: 'debit', amountMinor: 100 },
        { accountId: 'b', direction: 'credit', amountMinor: 100 },
      ]),
    ).not.toThrow();
  });
});

describe('webhook signatures', () => {
  const secret = 'whsec-test-123456';
  it('accepts a correct signature and rejects tampering, staleness and garbage', () => {
    const body = '{"id":"evt_1"}';
    const header = signPayload(secret, body, 1_000_000);
    expect(verifySignature(secret, body, header, 1_000_010)).toEqual({ ok: true });
    expect(verifySignature(secret, body.replace('1', '2'), header, 1_000_010)).toEqual({ ok: false, reason: 'mismatch' });
    expect(verifySignature('other-secret-12345', body, header, 1_000_010)).toEqual({ ok: false, reason: 'mismatch' });
    expect(verifySignature(secret, body, header, 1_000_000 + 301)).toEqual({ ok: false, reason: 'stale' });
    expect(verifySignature(secret, body, undefined)).toEqual({ ok: false, reason: 'missing' });
    expect(verifySignature(secret, body, 't=abc,v1=zz')).toEqual({ ok: false, reason: 'malformed' });
  });
});

describe('state machines and roles', () => {
  it('only allows documented transfer transitions', () => {
    expect(canTransition('pending_confirmation', 'completed')).toBe(true);
    expect(canTransition('completed', 'reversed')).toBe(true);
    expect(canTransition('reversed', 'completed')).toBe(false);
    expect(canTransition('failed', 'completed')).toBe(false);
    expect(canTransition('cancelled', 'completed')).toBe(false);
    expect(DISPUTE_TRANSITIONS.open).toEqual(['under_review']);
    expect(DISPUTE_TRANSITIONS.resolved_customer).toEqual([]);
  });

  it('separates duties between roles', () => {
    expect(can('finance_admin', 'money:reverse')).toBe(true);
    expect(can('support_agent', 'money:reverse')).toBe(false);
    expect(can('operations_analyst', 'money:refund')).toBe(false);
    expect(can('platform_admin', 'money:reverse')).toBe(false); // admins manage users, not money
    expect(can('customer', 'customers:read')).toBe(false);
  });
});

describe('configuration', () => {
  it('fails fast on weak secrets and refuses live payment keys', () => {
    expect(() => loadEnv({ ...TEST_ENV, JWT_ACCESS_SECRET: 'short' })).toThrow(/JWT_ACCESS_SECRET/);
    expect(() => loadEnv({ ...TEST_ENV, PAYMENT_PROVIDER: 'stripe', STRIPE_SECRET_KEY: 'sk_live_abc' })).toThrow(/test-mode/);
    expect(() => loadEnv({ ...TEST_ENV, PAYMENT_PROVIDER: 'stripe' })).toThrow(/STRIPE_SECRET_KEY/);
    expect(loadEnv({ ...TEST_ENV, FINANCE_ENGINE_URL: 'engine:8000' }).FINANCE_ENGINE_URL).toBe('http://engine:8000');
  });
});

describe('secret injection', () => {
  it('reads NAME_FILE secrets so secrets need not live in environment variables', async () => {
    const { writeFileSync, mkdtempSync } = await import('node:fs');
    const { tmpdir } = await import('node:os');
    const file = path.join(mkdtempSync(path.join(tmpdir(), 'fc-')), 'jwt');
    writeFileSync(file, 'file-secret-that-is-definitely-32-characters-long\n');
    const { JWT_ACCESS_SECRET: _drop, ...rest } = TEST_ENV;
    expect(loadEnv({ ...rest, JWT_ACCESS_SECRET_FILE: file }).JWT_ACCESS_SECRET).toBe('file-secret-that-is-definitely-32-characters-long');
  });
});

describe('job backend configuration', () => {
  it('inline mode needs no Redis but must run jobs in the API', () => {
    const { REDIS_URL: _r, ...rest } = TEST_ENV;
    const inline = loadEnv({ ...rest, JOB_BACKEND: 'inline', RUN_JOBS_IN_API: 'true' });
    expect(inline.REDIS_URL).toBeUndefined();
    expect(() => loadEnv({ ...rest, JOB_BACKEND: 'inline', RUN_JOBS_IN_API: 'false' })).toThrow(/RUN_JOBS_IN_API/);
    expect(loadEnv({ ...rest }).REDIS_URL).toBe('redis://localhost:6379');
  });
});

describe('shared PostgreSQL server', () => {
  it('builds a separate FinCore database URL from SHARED_PG_* without anyone copying the password', () => {
    const { DATABASE_URL: _d, ...rest } = TEST_ENV;
    const e = loadEnv({
      ...rest,
      SHARED_PG_HOST: 'dpg-123',
      SHARED_PG_PORT: '5432',
      SHARED_PG_USER: 'ws',
      SHARED_PG_PASSWORD: 'p@ss/w:rd',
      SHARED_PG_DATABASE: 'worksphere',
    });
    expect(e.DATABASE_URL).toBe('postgres://ws:p%40ss%2Fw%3Ard@dpg-123:5432/fincore');
    expect(e.DATABASE_ADMIN_URL).toBe('postgres://ws:p%40ss%2Fw%3Ard@dpg-123:5432/worksphere');
    expect(() =>
      loadEnv({
        ...rest,
        SHARED_PG_HOST: 'h',
        SHARED_PG_USER: 'u',
        SHARED_PG_PASSWORD: 'p',
        SHARED_PG_DATABASE: 'd',
        DATABASE_NAME: 'bad;name',
      }),
    ).toThrow(/DATABASE_NAME/);
    expect(loadEnv({ ...TEST_ENV }).DATABASE_ADMIN_URL).toBeUndefined();
  });

  it('creates the application database once, then does nothing', async () => {
    const { ensureDatabase } = await import('../../src/db/ensure-database.js');
    const admin = TEST_ENV.DATABASE_URL;
    const name = `fincore_ensure_${Date.now().toString(36)}`;
    const target = admin.replace(/\/[^/]+$/, `/${name}`);
    expect(await ensureDatabase(target, admin)).toBe(true);
    expect(await ensureDatabase(target, admin)).toBe(false);
    const pg = (await import('pg')).default;
    const c = new pg.Client({ connectionString: admin });
    await c.connect();
    await c.query(`DROP DATABASE "${name}"`);
    await c.end();
  });
});
