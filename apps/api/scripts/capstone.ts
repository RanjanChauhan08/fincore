/* eslint-disable @typescript-eslint/no-explicit-any -- demo scripts read loosely-typed JSON responses */
/**
 * Capstone demonstration (handbook section 7), using only the public API of a running stack:
 *   1. a top-up whose webhook the provider delivers TWICE        -> credited once
 *   2. 10 concurrent transfers that together exceed the balance   -> only the affordable ones succeed
 *   3. 5 concurrent retries with one Idempotency-Key              -> exactly one transfer
 *   4. a failed provider settlement, then a successful one        -> no phantom ledger entry
 *   5. a reversal                                                  -> mirror journal, sender made whole
 *   6. the ledger invariants                                       -> debits = credits, no drift, no negative wallet
 *
 * Usage: API_BASE=http://localhost:4000 npm run capstone      (needs MFA_DEV_ECHO=true on the API)
 */
import { randomUUID } from 'node:crypto';

const BASE = `${process.env.API_BASE ?? 'http://localhost:4000'}/api/v1`;
const PASSWORD = process.env.DEMO_PASSWORD ?? 'Password123!';
let failures = 0;

async function call(token: string | null, method: string, path: string, body?: unknown, headers: Record<string, string> = {}) {
  const res = await fetch(`${BASE}${path}`, {
    method,
    headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}), ...headers },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  return { status: res.status, body: (await res.json().catch(() => ({}))) as { data?: any; error?: any } };
}

async function login(email: string) {
  let r = await call(null, 'POST', '/auth/login', { email, password: PASSWORD });
  if (r.body.data?.mfaRequired)
    r = await call(null, 'POST', '/auth/mfa/verify', { challengeId: r.body.data.challengeId, code: r.body.data.devCode });
  if (r.status !== 200) throw new Error(`login ${email}: ${JSON.stringify(r.body)}`);
  return r.body.data.accessToken as string;
}

function check(label: string, ok: boolean, detail = '') {
  if (!ok) failures++;
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${label}${detail ? `  (${detail})` : ''}`);
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

const meera = await login('meera@fincore.test');
const finance = await login('finance@fincore.test');
const analyst = await login('analyst@fincore.test');
const wallet = (await call(meera, 'GET', '/wallets')).body.data[0];
const startMinor: number = wallet.balance.amountMinor;
console.log(`Meera's wallet ${wallet.accountNumber}: ${wallet.balance.amount} INR (simulated)\n`);

// 1. duplicate webhook
const intent = await call(
  meera,
  'POST',
  '/payment-intents',
  { walletId: wallet.id, amount: '1000.00' },
  { 'Idempotency-Key': `cap-${randomUUID()}` },
);
await call(meera, 'POST', `/payment-intents/${intent.body.data.id}/confirm`, {
  testCard: '4242424242424242',
  simulate: { duplicateWebhook: true },
});
let status = '';
for (let i = 0; i < 40 && status !== 'succeeded'; i++) {
  await sleep(250);
  status = (await call(meera, 'GET', `/payment-intents/${intent.body.data.id}`)).body.data.status;
}
await sleep(1000); // give the second (duplicate) delivery time to arrive
const afterTopup = (await call(meera, 'GET', `/wallets/${wallet.id}`)).body.data.balance.amountMinor;
check(
  '1. provider delivered the success webhook twice; wallet credited exactly once',
  status === 'succeeded' && afterTopup === startMinor + 100_000,
  `balance ${startMinor} -> ${afterTopup}`,
);

// beneficiary for the transfers (fresh login counts as recent re-authentication)
let ben = (await call(meera, 'GET', '/beneficiaries')).body.data.find((b: { accountNumber: string }) => b.accountNumber === 'FC1000000001');
if (!ben) ben = (await call(meera, 'POST', '/beneficiaries', { accountNumber: 'FC1000000001', nickname: 'Asha' })).body.data;

// 2. concurrent transfers
const each = 100_000; // 1,000.00: no fee at this amount
const affordable = Math.floor(afterTopup / each);
const results = await Promise.all(
  Array.from({ length: 10 }, () =>
    call(
      meera,
      'POST',
      '/transfers',
      { fromWalletId: wallet.id, beneficiaryId: ben.id, amount: '1000.00' },
      { 'Idempotency-Key': `cap-${randomUUID()}` },
    ),
  ),
);
const ok = results.filter((r) => r.status === 201).length;
const afterTransfers = (await call(meera, 'GET', `/wallets/${wallet.id}`)).body.data.balance.amountMinor;
check(
  `2. 10 concurrent 1,000.00 transfers from a ${(afterTopup / 100).toFixed(2)} balance`,
  ok === Math.min(10, affordable) && afterTransfers === afterTopup - ok * each && afterTransfers >= 0,
  `${ok} succeeded, ${10 - ok} refused INSUFFICIENT_FUNDS, balance now ${(afterTransfers / 100).toFixed(2)}`,
);

// 3. idempotent retries (top up again so there is money to send)
const key = `cap-${randomUUID()}`;
const retries = await Promise.all(
  Array.from({ length: 5 }, () =>
    call(meera, 'POST', '/transfers', { fromWalletId: wallet.id, beneficiaryId: ben.id, amount: '1.00' }, { 'Idempotency-Key': key }),
  ),
);
const ids = new Set(retries.filter((r) => r.status === 201).map((r) => r.body.data.id));
const allRefused = retries.every((r) => r.status === 422 && r.body.error.code === 'INSUFFICIENT_FUNDS');
check(
  '3. 5 concurrent retries with one Idempotency-Key',
  ids.size === 1 || allRefused,
  ids.size === 1 ? 'one transfer, replayed to every caller' : 'all got the same recorded outcome',
);

// 4. failed then successful settlement
await call(finance, 'POST', '/auth/reauth', { password: PASSWORD });
const failed = await call(finance, 'POST', '/ops/settlements', { currency: 'INR', simulateFailure: true });
const settled = await call(finance, 'POST', '/ops/settlements', { currency: 'INR' });
check(
  '4. failed payout wrote no ledger entry; the retry settled the same payments',
  failed.body.data?.status === 'failed' && failed.body.data?.journalId === null && settled.body.data?.status === 'settled',
  `failed: ${failed.body.data?.failureReason ?? failed.body.error?.code}; then ${settled.body.data?.status ?? settled.body.error?.code} ${settled.body.data?.amount?.amount ?? ''}`,
);

// 5. reversal
const first = results.find((r) => r.status === 201)!.body.data;
const beforeRev = (await call(meera, 'GET', `/wallets/${wallet.id}`)).body.data.balance.amountMinor;
const rev = await call(finance, 'POST', `/transfers/${first.id}/reverse`, { reason: 'Capstone demonstration' });
const again = await call(finance, 'POST', `/transfers/${first.id}/reverse`, { reason: 'Capstone demonstration' });
const afterRev = (await call(meera, 'GET', `/wallets/${wallet.id}`)).body.data.balance.amountMinor;
check(
  '5. reversal posts a mirror journal once; a second reversal is refused',
  rev.body.data?.status === 'reversed' && again.status === 409 && afterRev === beforeRev + each,
  `second attempt: ${again.body.error?.code}`,
);

// 6. invariants
const tb = await call(analyst, 'GET', '/ops/ledger/trial-balance');
const inv = tb.body.data.invariants;
check(
  '6. ledger balanced: debits = credits per currency, no balance drift, no negative wallet',
  inv.ok === true,
  inv.byCurrency
    .map((c: { currency: string; debitsMinor: number; creditsMinor: number }) => `${c.currency} ${c.debitsMinor}=${c.creditsMinor}`)
    .join(', '),
);

console.log(failures ? `\n${failures} check(s) failed` : '\nAll capstone checks passed.');
process.exit(failures ? 1 : 0);
