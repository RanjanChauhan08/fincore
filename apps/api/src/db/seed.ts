/**
 * Synthetic demo data. Every name, email, phone number and amount is invented; no real person or
 * account is represented. Balances are created through the same ledger code as production money
 * movement (top-ups and transfers), so the seeded ledger balances exactly.
 * Safe to run more than once: it does nothing if the demo admin already exists.
 */
import bcrypt from 'bcryptjs';
import { pathToFileURL } from 'node:url';
import { pool } from './pool.js';
import { withTransaction } from './tx.js';
import { postJournal, systemAccount } from '../lib/ledger.js';
import { transferFee } from '../lib/money.js';

export const DEMO_PASSWORD = 'Password123!';

export const DEMO_USERS = [
  { email: 'asha@fincore.test', name: 'Asha Verma', role: 'customer', phone: '+919800000001', city: 'Pune' },
  { email: 'ravi@fincore.test', name: 'Ravi Kumar', role: 'customer', phone: '+919800000002', city: 'Jaipur' },
  { email: 'meera@fincore.test', name: 'Meera Iyer', role: 'customer', phone: '+919800000003', city: 'Chennai' },
  { email: 'support@fincore.test', name: 'Sam Support', role: 'support_agent', phone: '+919800000010' },
  { email: 'analyst@fincore.test', name: 'Ana Analyst', role: 'operations_analyst', phone: '+919800000011' },
  { email: 'finance@fincore.test', name: 'Farah Finance', role: 'finance_admin', phone: '+919800000012' },
  { email: 'admin@fincore.test', name: 'Priya Platform', role: 'platform_admin', phone: '+919800000013' },
] as const;

const SYSTEM = [
  ['provider_clearing', 'asset', 'Provider clearing'],
  ['settlement_bank', 'asset', 'Settlement bank (simulated)'],
  ['fee_revenue', 'revenue', 'Transfer fee revenue'],
  ['suspense', 'liability', 'Suspense'],
] as const;

export async function seed() {
  const exists = await pool.query("SELECT 1 FROM users WHERE email = 'admin@fincore.test'");
  if (exists.rowCount) return;
  const hash = await bcrypt.hash(DEMO_PASSWORD, 10);

  await withTransaction(async (db) => {
    const ids: Record<string, string> = {};
    for (const u of DEMO_USERS) {
      const { rows } = await db.query<{ id: string }>(
        `INSERT INTO users (email, full_name, phone, password_hash, role, mfa_enabled) VALUES ($1, $2, $3, $4, $5, $6) RETURNING id`,
        [u.email, u.name, u.phone, hash, u.role, u.role !== 'customer'],
      );
      ids[u.email] = rows[0]!.id;
      if (u.role === 'customer')
        await db.query('INSERT INTO customer_profiles (user_id, city) VALUES ($1, $2)', [rows[0]!.id, 'city' in u ? u.city : null]);
    }
    for (const currency of ['INR', 'USD']) {
      for (const [kind, type, name] of SYSTEM)
        await db.query(`INSERT INTO ledger_accounts (account_number, kind, type, currency, name) VALUES ($1, $2, $3, $4, $5)`, [
          `SYS-${kind.toUpperCase()}-${currency}`,
          kind,
          type,
          currency,
          name,
        ]);
    }
    const wallet = async (email: string, currency: string, name: string) => {
      const { rows } = await db.query<{ id: string; account_number: string }>(
        `INSERT INTO ledger_accounts (account_number, owner_id, kind, type, currency, name)
         VALUES ('FC' || lpad(nextval('wallet_number_seq')::text, 10, '0'), $1, 'customer_wallet', 'liability', $2, $3) RETURNING id, account_number`,
        [ids[email], currency, name],
      );
      return rows[0]!;
    };
    const asha = await wallet('asha@fincore.test', 'INR', 'Everyday');
    const ashaUsd = await wallet('asha@fincore.test', 'USD', 'Travel');
    const ravi = await wallet('ravi@fincore.test', 'INR', 'Main wallet');
    const meera = await wallet('meera@fincore.test', 'INR', 'Main wallet');

    // Opening balances arrive as completed card top-ups, recorded on both "sides" so reconciliation is clean.
    let n = 0;
    const topup = async (email: string, w: { id: string }, minor: number, currency: string) => {
      const clearing = await systemAccount(db, 'provider_clearing', currency);
      const providerId = `sim_pi_seed_${++n}`;
      await db.query(
        `INSERT INTO sim_provider_objects (id, type, amount_minor, currency, status) VALUES ($1, 'payment_intent', $2, $3, 'succeeded')`,
        [providerId, minor, currency],
      );
      const journalId = await postJournal(db, {
        type: 'topup',
        currency,
        description: `Card top-up ${providerId}`,
        postings: [
          { accountId: clearing.id, direction: 'debit', amountMinor: minor },
          { accountId: w.id, direction: 'credit', amountMinor: minor },
        ],
      });
      await db.query(
        `INSERT INTO payment_intents (owner_id, account_id, amount_minor, currency, status, provider, provider_intent_id, idempotency_key, request_hash, journal_id)
         VALUES ($1, $2, $3, $4, 'succeeded', 'simulated', $5, $6, 'seed', $7)`,
        [ids[email], w.id, minor, currency, providerId, `seed-topup-${n}`, journalId],
      );
    };
    await topup('asha@fincore.test', asha, 5_000_000, 'INR');
    await topup('asha@fincore.test', ashaUsd, 50_000, 'USD');
    await topup('ravi@fincore.test', ravi, 2_000_000, 'INR');
    await topup('meera@fincore.test', meera, 500_000, 'INR');

    const ben = async (owner: string, account: string, nickname: string) => {
      const { rows } = await db.query<{ id: string }>(
        `INSERT INTO beneficiaries (owner_id, account_id, nickname, created_at) VALUES ($1, $2, $3, now() - interval '30 days') RETURNING id`,
        [ids[owner], account, nickname],
      );
      return rows[0]!.id;
    };
    const ashaToRavi = await ben('asha@fincore.test', ravi.id, 'Ravi (rent share)');
    await ben('asha@fincore.test', meera.id, 'Meera');
    await ben('ravi@fincore.test', asha.id, 'Asha');

    // One historical transfer so statements and dashboards are not empty.
    const fee = await systemAccount(db, 'fee_revenue', 'INR');
    const amount = 150_000;
    const feeMinor = transferFee(amount);
    const journalId = await postJournal(db, {
      type: 'transfer',
      currency: 'INR',
      description: `Transfer to ${ravi.account_number}`,
      createdBy: ids['asha@fincore.test'],
      postings: [
        { accountId: asha.id, direction: 'debit', amountMinor: amount + feeMinor },
        { accountId: ravi.id, direction: 'credit', amountMinor: amount },
        { accountId: fee.id, direction: 'credit', amountMinor: feeMinor },
      ],
    });
    await db.query(
      `INSERT INTO transfers (owner_id, from_account_id, to_account_id, beneficiary_id, amount_minor, fee_minor, currency, note, status, idempotency_key, request_hash, journal_id, completed_at)
       VALUES ($1, $2, $3, $4, $5, $6, 'INR', 'November rent share', 'completed', 'seed-transfer-0001', 'seed', $7, now())`,
      [ids['asha@fincore.test'], asha.id, ravi.id, ashaToRavi, amount, feeMinor, journalId],
    );
  });
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  await seed();
  console.log('demo data seeded (synthetic)');
  await pool.end();
}
