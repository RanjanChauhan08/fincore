import { randomUUID } from 'node:crypto';
import request from 'supertest';
import { createApp } from '../src/app.js';
import { pool } from '../src/db/pool.js';
import { ledgerInvariants } from '../src/lib/ledger.js';
import { signPayload } from '../src/providers/signature.js';
import type { ProviderEvent } from '../src/providers/types.js';
import { TEST_ENV } from './env.js';

export const app = createApp();
export const api = () => request(app);
export const PASSWORD = 'Password123!';

export const ASHA = 'asha@fincore.test';
export const RAVI = 'ravi@fincore.test';
export const MEERA = 'meera@fincore.test';
export const SUPPORT = 'support@fincore.test';
export const ANALYST = 'analyst@fincore.test';
export const FINANCE = 'finance@fincore.test';
export const ADMIN = 'admin@fincore.test';

const tokens = new Map<string, string>();

/** Signs in (completing the simulated MFA step for staff) and caches the access token per file. */
export async function tokenFor(email: string): Promise<string> {
  const cached = tokens.get(email);
  if (cached) return cached;
  const res = await api().post('/api/v1/auth/login').send({ email, password: PASSWORD });
  if (res.status !== 200) throw new Error(`login failed for ${email}: ${res.status} ${JSON.stringify(res.body)}`);
  let data = res.body.data;
  if (data.mfaRequired) {
    const verify = await api().post('/api/v1/auth/mfa/verify').send({ challengeId: data.challengeId, code: data.devCode });
    if (verify.status !== 200) throw new Error(`mfa failed for ${email}: ${JSON.stringify(verify.body)}`);
    data = verify.body.data;
  }
  tokens.set(email, data.accessToken);
  return data.accessToken;
}

export const bearer = async (email: string) => ({ Authorization: `Bearer ${await tokenFor(email)}` });
export const key = () => `test-${randomUUID()}`;

export async function userId(email: string) {
  return (await pool.query<{ id: string }>('SELECT id FROM users WHERE email = $1', [email])).rows[0]!.id;
}

export async function walletOf(email: string, currency = 'INR') {
  const { rows } = await pool.query<{ id: string; account_number: string; balance_minor: number }>(
    `SELECT a.id, a.account_number, a.balance_minor FROM ledger_accounts a JOIN users u ON u.id = a.owner_id
      WHERE u.email = $1 AND a.currency = $2 ORDER BY a.created_at LIMIT 1`,
    [email, currency],
  );
  return rows[0]!;
}

export async function balanceOf(walletId: string) {
  return (await pool.query<{ balance_minor: number }>('SELECT balance_minor FROM ledger_accounts WHERE id = $1', [walletId])).rows[0]!
    .balance_minor;
}

export async function beneficiaryId(ownerEmail: string, targetEmail: string) {
  const { rows } = await pool.query<{ id: string }>(
    `SELECT b.id FROM beneficiaries b JOIN ledger_accounts a ON a.id = b.account_id JOIN users t ON t.id = a.owner_id JOIN users o ON o.id = b.owner_id
      WHERE o.email = $1 AND t.email = $2 AND b.status = 'active' AND a.currency = 'INR' LIMIT 1`,
    [ownerEmail, targetEmail],
  );
  return rows[0]!.id;
}

/** Marks the session's password as freshly re-entered, which sensitive actions require. */
export async function reauth(email: string) {
  const res = await api()
    .post('/api/v1/auth/reauth')
    .set(await bearer(email))
    .send({ password: PASSWORD });
  if (res.status !== 200) throw new Error(`reauth failed: ${JSON.stringify(res.body)}`);
}

/** Creates a brand-new customer with a funded INR wallet, for tests that must not disturb shared balances. */
export async function freshCustomer(balanceMinor: number, opts: { beneficiaryFor?: string } = {}) {
  const email = `c-${randomUUID().slice(0, 8)}@fincore.test`;
  const bcrypt = (await import('bcryptjs')).default;
  const { rows } = await pool.query<{ id: string }>(
    `INSERT INTO users (email, full_name, phone, password_hash, role) VALUES ($1, 'Test Customer', '+919811111111', $2, 'customer') RETURNING id`,
    [email, await bcrypt.hash(PASSWORD, 4)],
  );
  const id = rows[0]!.id;
  const w = await pool.query<{ id: string; account_number: string }>(
    `INSERT INTO ledger_accounts (account_number, owner_id, kind, type, currency, name)
     VALUES ('FC' || lpad(nextval('wallet_number_seq')::text, 10, '0'), $1, 'customer_wallet', 'liability', 'INR', 'Test') RETURNING id, account_number`,
    [id],
  );
  const wallet = w.rows[0]!;
  if (balanceMinor > 0) {
    const { withTransaction } = await import('../src/db/tx.js');
    const { postJournal, systemAccount } = await import('../src/lib/ledger.js');
    await withTransaction(async (db) => {
      const clearing = await systemAccount(db, 'provider_clearing', 'INR');
      await postJournal(db, {
        type: 'topup',
        currency: 'INR',
        description: 'Test funding',
        postings: [
          { accountId: clearing.id, direction: 'debit', amountMinor: balanceMinor },
          { accountId: wallet.id, direction: 'credit', amountMinor: balanceMinor },
        ],
      });
    });
  }
  const target = await walletOf(opts.beneficiaryFor ?? RAVI);
  const b = await pool.query<{ id: string }>(
    `INSERT INTO beneficiaries (owner_id, account_id, nickname) VALUES ($1, $2, 'Payee') RETURNING id`,
    [id, target.id],
  );
  return { email, userId: id, wallet, beneficiaryId: b.rows[0]!.id, payeeWalletId: target.id };
}

export function signedWebhook(event: ProviderEvent, opts: { secret?: string; timestamp?: number } = {}) {
  const body = JSON.stringify(event);
  return { body, signature: signPayload(opts.secret ?? TEST_ENV.PROVIDER_WEBHOOK_SECRET, body, opts.timestamp) };
}

export const postWebhook = (w: { body: string; signature: string }) =>
  api().post('/api/v1/webhooks/provider').set('Content-Type', 'application/json').set('FinCore-Signature', w.signature).send(w.body);

export function providerEvent(type: string, object: ProviderEvent['data']['object'], id = `evt_${randomUUID()}`): ProviderEvent {
  return { id, type, created: Math.floor(Date.now() / 1000), data: { object } };
}

export async function expectLedgerHealthy() {
  const inv = await ledgerInvariants(pool);
  if (!inv.ok) throw new Error(`ledger invariants broken: ${JSON.stringify(inv)}`);
  return inv;
}
