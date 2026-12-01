/**
 * JOB_BACKEND=inline (no Redis): the deployment mode for single-instance free hosting. Loads a fresh
 * copy of the app with that configuration, serves it on a real port (so the simulated provider can
 * deliver its signed webhook over HTTP), and checks the full top-up flow, notifications, readiness and
 * in-memory rate limiting.
 */
import type { AddressInfo } from 'node:net';
import type { Server } from 'node:http';
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

let server: Server;
let base = '';
let stopRunner: () => Promise<void>;
const saved = { ...process.env };

async function call(method: string, path: string, body?: unknown, headers: Record<string, string> = {}) {
  const res = await fetch(`${base}${path}`, {
    method,
    headers: { 'Content-Type': 'application/json', ...headers },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  return { status: res.status, body: (await res.json().catch(() => ({}))) as { data?: any; error?: any } }; // eslint-disable-line @typescript-eslint/no-explicit-any
}

beforeAll(async () => {
  vi.resetModules();
  const port = 40_000 + Math.floor(Math.random() * 10_000);
  Object.assign(process.env, {
    JOB_BACKEND: 'inline',
    RUN_JOBS_IN_API: 'true',
    REDIS_URL: '',
    LOGIN_RATE_LIMIT: '3',
    SIM_WEBHOOK_URL: `http://127.0.0.1:${port}/api/v1/webhooks/provider`,
  });
  delete process.env.REDIS_URL;
  const { createApp } = await import('../../src/app.js');
  const { startJobRunner } = await import('../../src/jobs/runner.js');
  server = createApp().listen(port);
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  stopRunner = (await startJobRunner()).stop;
});

afterAll(async () => {
  await stopRunner?.();
  await new Promise((r) => server?.close(r));
  // the shared setup closes the (re-imported) pool after this file
  process.env = saved;
});

describe('inline job mode (no Redis)', () => {
  it('reports Redis as disabled but stays ready', async () => {
    const ready = await call('GET', '/ready');
    expect(ready.status).toBe(200);
    expect(ready.body).toMatchObject({ status: 'ready', checks: { database: 'ok', redis: 'disabled' } });
  });

  it('runs the whole top-up: simulated provider -> signed webhook -> credit -> notification sent', async () => {
    const login = await call('POST', '/api/v1/auth/login', { email: 'meera@fincore.test', password: 'Password123!' });
    const auth = { Authorization: `Bearer ${login.body.data.accessToken}` };
    const wallet = (await call('GET', '/api/v1/wallets', undefined, auth)).body.data[0];
    const pi = await call(
      'POST',
      '/api/v1/payment-intents',
      { walletId: wallet.id, amount: '12.34' },
      { ...auth, 'Idempotency-Key': `inline-${randomUUID()}` },
    );
    await call('POST', `/api/v1/payment-intents/${pi.body.data.id}/confirm`, { testCard: '4242424242424242' }, auth);
    let status = '';
    for (let i = 0; i < 40 && status !== 'succeeded'; i++) {
      await new Promise((r) => setTimeout(r, 150));
      status = (await call('GET', `/api/v1/payment-intents/${pi.body.data.id}`, undefined, auth)).body.data.status;
    }
    expect(status).toBe('succeeded');
    const after = (await call('GET', `/api/v1/wallets/${wallet.id}`, undefined, auth)).body.data.balance.amountMinor;
    expect(after).toBe(wallet.balance.amountMinor + 1234);
    let sent = false;
    for (let i = 0; i < 40 && !sent; i++) {
      await new Promise((r) => setTimeout(r, 150));
      const notes = (await call('GET', '/api/v1/me/notifications', undefined, auth)).body.data;
      sent = notes.some((n: { template: string; status: string }) => n.template === 'topup.succeeded' && n.status === 'sent');
    }
    expect(sent).toBe(true);
  });

  it('rate-limits sign-in in memory', async () => {
    const statuses: number[] = [];
    for (let i = 0; i < 5; i++)
      statuses.push((await call('POST', '/api/v1/auth/login', { email: 'nobody-inline@fincore.test', password: 'x' })).status);
    expect(statuses.slice(0, 3)).toEqual([401, 401, 401]);
    expect(statuses.at(-1)).toBe(429);
  });
});
