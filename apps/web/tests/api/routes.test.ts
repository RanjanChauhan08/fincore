// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';
import { GET, POST } from '@/app/api/bff/[...path]/route';
import { POST as login } from '@/app/api/auth/login/route';
import { POST as mfa } from '@/app/api/auth/mfa/route';
import { middleware } from '@/middleware';
import { accessToken } from '../tokens';

const ctx = (path: string) => ({ params: Promise.resolve({ path: path.split('/') }) });
const cookieHeader = (c: Record<string, string>) =>
  Object.entries(c)
    .map(([k, v]) => `${k}=${v}`)
    .join('; ');
const bffReq = (method: string, path: string, cookies: Record<string, string>, headers: Record<string, string> = {}) =>
  new NextRequest(`http://localhost:3000/api/bff/${path}`, {
    method,
    headers: { host: 'localhost:3000', cookie: cookieHeader(cookies), ...headers },
    body: method === 'GET' ? undefined : JSON.stringify({ amount: '10.00' }),
  });
const jsonReq = (url: string, body: unknown) =>
  new NextRequest(`http://localhost:3000${url}`, {
    method: 'POST',
    body: JSON.stringify(body),
    headers: { 'content-type': 'application/json' },
  });

beforeEach(() => vi.unstubAllGlobals());

describe('sign-in routes', () => {
  it('customer: sets httpOnly cookies and sends them to /app', async () => {
    const token = await accessToken({ role: 'customer' });
    vi.stubGlobal(
      'fetch',
      vi.fn(
        async () =>
          new Response(JSON.stringify({ data: { accessToken: token, refreshToken: 'r'.repeat(64), expiresIn: 900 } }), { status: 200 }),
      ),
    );
    const res = await login(jsonReq('/api/auth/login', { email: 'asha@fincore.test', password: 'x' }));
    expect((await res.json()).data.redirectTo).toBe('/app');
    const cookies = res.headers.getSetCookie().join('\n');
    expect(cookies).toContain('fc_at=');
    expect(cookies).toContain('HttpOnly');
  });

  it('staff: returns the MFA challenge without setting any cookie, then step 2 signs in', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(
        async () =>
          new Response(
            JSON.stringify({
              data: {
                mfaRequired: true,
                challengeId: '11111111-1111-4111-8111-111111111111',
                channel: 'sms',
                expiresInSeconds: 300,
                devCode: '123456',
              },
            }),
            { status: 200 },
          ),
      ),
    );
    const step1 = await login(jsonReq('/api/auth/login', { email: 'finance@fincore.test', password: 'x' }));
    expect((await step1.json()).data).toMatchObject({ mfaRequired: true, devCode: '123456' });
    expect(step1.headers.getSetCookie()).toEqual([]);

    const token = await accessToken({ role: 'finance_admin' });
    vi.stubGlobal(
      'fetch',
      vi.fn(
        async () =>
          new Response(JSON.stringify({ data: { accessToken: token, refreshToken: 'r'.repeat(64), expiresIn: 900 } }), { status: 200 }),
      ),
    );
    const step2 = await mfa(jsonReq('/api/auth/mfa', { challengeId: '11111111-1111-4111-8111-111111111111', code: '123456' }));
    expect((await step2.json()).data.redirectTo).toBe('/ops');
    expect(step2.headers.getSetCookie().join('\n')).toContain(`fc_at=${token}`);
  });

  it('validates input before calling the API', async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);
    expect((await login(jsonReq('/api/auth/login', { email: 'nope' }))).status).toBe(400);
    expect((await mfa(jsonReq('/api/auth/mfa', { challengeId: 'x', code: '12' }))).status).toBe(400);
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

describe('BFF proxy', () => {
  it('forwards the bearer token and the Idempotency-Key', async () => {
    const token = await accessToken();
    const fetchMock = vi.fn(async () => new Response('{"data":{}}', { status: 201 }));
    vi.stubGlobal('fetch', fetchMock);
    const res = await POST(
      bffReq('POST', 'transfers', { fc_at: token }, { origin: 'http://localhost:3000', 'idempotency-key': 'abcdefgh-123' }),
      ctx('transfers'),
    );
    expect(res.status).toBe(201);
    const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe('http://api.test/api/v1/transfers');
    expect((init.headers as Headers).get('authorization')).toBe(`Bearer ${token}`);
    expect((init.headers as Headers).get('idempotency-key')).toBe('abcdefgh-123');
  });

  it('blocks cross-site writes and unknown API areas', async () => {
    const token = await accessToken();
    const fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);
    expect((await POST(bffReq('POST', 'transfers', { fc_at: token }, { origin: 'https://evil.test' }), ctx('transfers'))).status).toBe(403);
    expect((await GET(bffReq('GET', 'webhooks/provider', { fc_at: token }), ctx('webhooks/provider'))).status).toBe(404);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('returns 401 when there is no session', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => new Response('{}', { status: 401 })),
    );
    expect((await GET(bffReq('GET', 'wallets', {}), ctx('wallets'))).status).toBe(401);
  });
});

describe('middleware', () => {
  const at = async (path: string, role?: string) =>
    middleware(
      new NextRequest(`http://localhost:3000${path}`, { headers: { cookie: role ? `fc_at=${await accessToken({ role })}` : '' } }),
    );
  it('routes by role', async () => {
    expect((await at('/app')).headers.get('location')).toBe('http://localhost:3000/login');
    expect((await at('/ops', 'customer')).headers.get('location')).toBe('http://localhost:3000/forbidden');
    expect((await at('/app', 'support_agent')).headers.get('location')).toBe('http://localhost:3000/forbidden');
    expect((await at('/login', 'finance_admin')).headers.get('location')).toBe('http://localhost:3000/ops');
    expect((await at('/app/transfers', 'customer')).headers.get('location')).toBeNull();
  });
});
