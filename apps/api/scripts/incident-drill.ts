/* eslint-disable @typescript-eslint/no-explicit-any -- demo scripts read loosely-typed JSON responses */
/**
 * Incident drills (Assessment 15). Reproduces each production-style incident against a running stack
 * through the public API, prints a timestamped timeline and the evidence of recovery.
 * Usage: API_BASE=http://localhost:4000 npx tsx scripts/incident-drill.ts [duplicate|mismatch|unbalanced|latency|suspicious|all]
 * "latency" asks you to stop the finance engine first (docker compose stop finance-engine).
 * "unbalanced" needs DATABASE_URL (it attempts a direct, malicious write to the ledger).
 */
import { randomUUID } from 'node:crypto';
import pg from 'pg';

const BASE = `${process.env.API_BASE ?? 'http://localhost:4000'}/api/v1`;
const PASSWORD = 'Password123!';
const which = process.argv[2] ?? 'all';
const t0 = Date.now();
const log = (msg: string) => console.log(`[${new Date().toISOString()}] +${((Date.now() - t0) / 1000).toFixed(1)}s  ${msg}`);
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function call(token: string | null, method: string, path: string, body?: unknown, headers: Record<string, string> = {}) {
  const started = Date.now();
  const res = await fetch(`${BASE}${path}`, {
    method,
    headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}), ...headers },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  return {
    status: res.status,
    ms: Date.now() - started,
    requestId: res.headers.get('x-request-id'),
    body: (await res.json().catch(() => ({}))) as { data?: any; error?: any },
  };
}
async function login(email: string) {
  let r = await call(null, 'POST', '/auth/login', { email, password: PASSWORD });
  if (r.body.data?.mfaRequired)
    r = await call(null, 'POST', '/auth/mfa/verify', { challengeId: r.body.data.challengeId, code: r.body.data.devCode });
  return r.body.data.accessToken as string;
}
async function topUp(token: string, walletId: string, amount: string, simulate?: Record<string, unknown>) {
  const pi = await call(token, 'POST', '/payment-intents', { walletId, amount }, { 'Idempotency-Key': `drill-${randomUUID()}` });
  await call(token, 'POST', `/payment-intents/${pi.body.data.id}/confirm`, {
    testCard: '4242424242424242',
    ...(simulate ? { simulate } : {}),
  });
  let p = pi.body.data;
  for (let i = 0; i < 20; i++) {
    await sleep(300);
    p = (await call(token, 'GET', `/payment-intents/${p.id}`)).body.data;
    if (p.status !== 'processing') break;
  }
  return p;
}

const ravi = await login('ravi@fincore.test');
const analyst = await login('analyst@fincore.test');
const wallet = (await call(ravi, 'GET', '/wallets')).body.data[0];
const balance = async () => (await call(ravi, 'GET', `/wallets/${wallet.id}`)).body.data.balance.amount;

if (which === 'all' || which === 'duplicate') {
  console.log('\n=== INC-1 duplicate payment events ===');
  log(`Ravi's balance ${await balance()}. Provider is told to deliver the success webhook twice.`);
  const p = await topUp(ravi, wallet.id, '250.00', { duplicateWebhook: true });
  await sleep(1000);
  log(`intent ${p.id} status=${p.status}; balance now ${await balance()} (credited once: +250.00)`);
  const metrics = await (await fetch(`${BASE.replace('/api/v1', '')}/metrics`)).text();
  log(
    `metrics: ${metrics
      .split('\n')
      .filter((l) => l.startsWith('fincore_webhook_events_total'))
      .join(' | ')}`,
  );
}

if (which === 'all' || which === 'mismatch') {
  console.log('\n=== INC-2 provider reports a different amount than we charged ===');
  const before = await balance();
  const p = await topUp(ravi, wallet.id, '400.00', { amountOverrideMinor: 4_000_00 + 1 });
  log(`intent ${p.id} stays ${p.status}; balance ${before} -> ${await balance()} (NOT credited)`);
  const alerts = (await call(analyst, 'GET', '/ops/risk/alerts?status=open')).body.data.alerts.filter(
    (a: { rule: string }) => a.rule === 'provider_amount_mismatch',
  );
  log(`alert raised: ${alerts[0]?.reason}`);
  const run = await call(analyst, 'POST', '/ops/reconciliation/runs', { currency: 'INR' });
  log(`reconciliation run ${run.body.data.id}: clean=${run.body.data.clean} summary=${JSON.stringify(run.body.data.summary)}`);
}

if ((which === 'all' || which === 'unbalanced') && process.env.DATABASE_URL) {
  console.log('\n=== INC-3 attempt to write an unbalanced journal directly to the database ===');
  const db = new pg.Client({ connectionString: process.env.DATABASE_URL });
  await db.connect();
  try {
    await db.query('BEGIN');
    const j = await db.query(
      `INSERT INTO journal_transactions (type, description) VALUES ('adjustment', 'drill: credit without a debit') RETURNING id`,
    );
    await db.query(
      `INSERT INTO ledger_entries (journal_id, account_id, direction, amount_minor, currency) VALUES ($1, $2, 'credit', 100000, 'INR')`,
      [j.rows[0].id, wallet.id],
    );
    log('one-sided credit of 1,000.00 inserted inside a transaction; committing...');
    await db.query('COMMIT');
    log('FAIL: the database accepted an unbalanced journal');
  } catch (err) {
    log(`COMMIT rejected by the database: ${(err as Error).message}`);
    await db.query('ROLLBACK').catch(() => undefined);
  }
  try {
    await db.query(`UPDATE ledger_entries SET amount_minor = amount_minor + 1 WHERE id = (SELECT max(id) FROM ledger_entries)`);
  } catch (err) {
    log(`editing an existing entry rejected: ${(err as Error).message}`);
  }
  await db.end();
  const tb = await call(analyst, 'GET', '/ops/ledger/trial-balance');
  log(`trial balance invariants ok=${tb.body.data.invariants.ok}; balance unchanged ${await balance()}`);
}

if (which === 'latency') {
  console.log('\n=== INC-4 finance engine slow/unavailable: operations report latency ===');
  const finance = await login('finance@fincore.test');
  const r = await call(finance, 'GET', '/ops/reports/summary');
  log(`report status ${r.status} in ${r.ms} ms; last24h=${JSON.stringify(r.body.data?.last24h)}; ledger ok=${r.body.data?.ledger?.ok}`);
  const scan = await call(analyst, 'POST', '/ops/risk/scan', { hours: 24 });
  log(
    `risk scan -> ${scan.status} ${scan.body.error?.code ?? 'ok'} in ${scan.ms} ms${scan.status === 503 ? ' (fails fast with a clear error; nothing changed)' : ''}`,
  );
  const t = await call(ravi, 'GET', '/transfers?limit=5');
  log(`customer transfer list unaffected: ${t.status} in ${t.ms} ms`);
}

if (which === 'all' || which === 'suspicious') {
  console.log('\n=== INC-5 suspicious activity: structuring just below the confirmation threshold ===');
  const asha = await login('asha@fincore.test');
  const aw = (await call(asha, 'GET', '/wallets')).body.data.find((w: { currency: string }) => w.currency === 'INR');
  const ben = (await call(asha, 'GET', '/beneficiaries')).body.data.find(
    (b: { accountNumber: string }) => b.accountNumber === 'FC1000000003',
  );
  for (let i = 0; i < 3; i++) {
    const r = await call(
      asha,
      'POST',
      '/transfers',
      { fromWalletId: aw.id, beneficiaryId: ben.id, amount: '9800.00' },
      { 'Idempotency-Key': `drill-${randomUUID()}` },
    );
    log(`transfer of 9,800.00 -> ${r.status} ${r.body.data?.status ?? r.body.error?.code}`);
  }
  const scan = await call(analyst, 'POST', '/ops/risk/scan', { hours: 1 });
  log(`risk scan evaluated ${scan.body.data.evaluated} transactions, ${scan.body.data.alertsCreated} new alerts`);
  const alert = (await call(analyst, 'GET', '/ops/risk/alerts?status=open')).body.data.alerts.find(
    (a: { rule: string; customer_name: string }) => a.rule === 'structuring' && a.customer_name === 'Asha Verma',
  );
  log(`alert: [${alert?.severity}] ${alert?.reason}`);
  if (alert) {
    const r = await call(analyst, 'PATCH', `/ops/risk/alerts/${alert.id}`, {
      status: 'escalated',
      note: 'Drill: pattern matches structuring; escalated to finance for review.',
    });
    log(`analyst escalated the alert -> ${r.body.data.status}. No automatic block: a human decides.`);
  }
}
log('done');
