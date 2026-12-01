import { describe, expect, it } from 'vitest';
import { errorHandler } from '../../src/middleware/error-handler.js';
import { openApiDocument } from '../../src/modules/health/docs.js';
import { api } from '../helpers.js';

type Paths = Record<string, Record<string, unknown>>;
const ZERO = '00000000-0000-4000-8000-000000000000';

describe('platform', () => {
  it('health, readiness and metrics respond', async () => {
    expect((await api().get('/health')).body.status).toBe('ok');
    const ready = await api().get('/ready');
    expect(ready.body.checks).toEqual({ database: 'ok', redis: 'ok' });
    const metrics = await api().get('/metrics');
    expect(metrics.text).toContain('http_request_duration_seconds');
    expect(metrics.text).toContain('fincore_money_movements_total');
  });

  it('echoes a safe request id and uses one error shape', async () => {
    expect((await api().get('/health').set('X-Request-Id', 'abc12345-trace')).headers['x-request-id']).toBe('abc12345-trace');
    const res = await api().get('/api/v1/nope');
    expect(res.body.error).toMatchObject({ code: 'ROUTE_NOT_FOUND' });
    const json = await api().post('/api/v1/auth/login').set('Content-Type', 'application/json').send('{bad');
    expect(json.body.error.code).toBe('INVALID_JSON');
  });

  it('never leaks internals in 500 responses', () => {
    let body: unknown;
    const res = { status: () => res, json: (b: unknown) => (body = b) } as never;
    errorHandler(new Error('password=hunter2 at db.js:10'), { requestId: 'r1' } as never, res, () => undefined);
    expect(JSON.stringify(body)).not.toContain('hunter2');
  });

  it('sets security headers', async () => {
    const res = await api().get('/health');
    expect(res.headers['x-powered-by']).toBeUndefined();
    expect(res.headers['x-content-type-options']).toBe('nosniff');
  });

  it('serves the OpenAPI spec and every documented operation exists (docs match code)', async () => {
    expect((await api().get('/api/v1/openapi.json')).body.openapi).toBe('3.0.3');
    const missing: string[] = [];
    let checked = 0;
    for (const [template, ops] of Object.entries(openApiDocument.paths as Paths)) {
      const url = '/api/v1' + template.replace(/\{[^}]+\}/g, ZERO);
      for (const method of ['get', 'post', 'patch', 'delete'] as const) {
        if (!ops[method]) continue;
        checked++;
        const res = await api()[method](url).send({});
        if (res.body?.error?.code === 'ROUTE_NOT_FOUND') missing.push(`${method.toUpperCase()} ${template}`);
      }
    }
    expect(missing).toEqual([]);
    expect(checked).toBeGreaterThanOrEqual(45);
  });
});
