/**
 * The only code that writes to the ledger. Every money movement becomes one journal with two or more
 * entries whose debits equal its credits. The database re-checks that at COMMIT (deferred trigger)
 * and refuses negative wallet balances (CHECK), so a bug here fails loudly instead of losing money.
 */
import type pg from 'pg';
import type { Db } from '../db/pool.js';
import { AppError } from './errors.js';
import { moneyMovements } from './metrics.js';

export type Direction = 'debit' | 'credit';
export interface Posting {
  accountId: string;
  direction: Direction;
  amountMinor: number;
}
export type JournalType = 'transfer' | 'topup' | 'refund' | 'reversal' | 'settlement' | 'adjustment';
export type SystemKind = 'provider_clearing' | 'settlement_bank' | 'fee_revenue' | 'suspense';

export interface AccountRow {
  id: string;
  account_number: string;
  owner_id: string | null;
  kind: string;
  type: string;
  currency: string;
  name: string;
  status: 'active' | 'frozen' | 'closed';
  balance_minor: number;
  created_at: Date;
}

/**
 * Locks accounts in a fixed order (by id). Two transfers between the same pair of wallets in opposite
 * directions therefore lock in the same order and cannot deadlock.
 */
export async function lockAccounts(db: pg.PoolClient, ids: string[]): Promise<Map<string, AccountRow>> {
  const unique = [...new Set(ids)].sort();
  const { rows } = await db.query<AccountRow>('SELECT * FROM ledger_accounts WHERE id = ANY($1::uuid[]) ORDER BY id FOR UPDATE', [unique]);
  return new Map(rows.map((r) => [r.id, r]));
}

export async function activeHoldsMinor(db: Db, accountId: string): Promise<number> {
  const { rows } = await db.query<{ total: string }>(
    `SELECT coalesce(sum(amount_minor), 0) AS total FROM holds WHERE account_id = $1 AND status = 'active'`,
    [accountId],
  );
  return Number(rows[0]!.total);
}

/** Balance minus active holds. Call after lockAccounts so the answer cannot change before posting. */
export async function availableMinor(db: Db, account: AccountRow): Promise<number> {
  return account.balance_minor - (await activeHoldsMinor(db, account.id));
}

export async function systemAccount(db: Db, kind: SystemKind, currency: string): Promise<AccountRow> {
  const { rows } = await db.query<AccountRow>('SELECT * FROM ledger_accounts WHERE kind = $1 AND currency = $2 AND owner_id IS NULL', [
    kind,
    currency,
  ]);
  if (!rows[0]) throw new AppError(500, 'LEDGER_MISCONFIGURED', `System account ${kind} ${currency} is missing.`);
  return rows[0];
}

export function assertBalanced(postings: Posting[]) {
  if (postings.length < 2) throw new AppError(500, 'LEDGER_UNBALANCED', 'A journal needs at least two entries.');
  let debits = 0;
  let credits = 0;
  for (const p of postings) {
    if (!Number.isSafeInteger(p.amountMinor) || p.amountMinor <= 0)
      throw new AppError(500, 'LEDGER_UNBALANCED', 'Entry amounts must be positive whole minor units.');
    if (p.direction === 'debit') debits += p.amountMinor;
    else credits += p.amountMinor;
  }
  if (debits !== credits) {
    moneyMovements.inc({ type: 'any', outcome: 'unbalanced_rejected' });
    throw new AppError(500, 'LEDGER_UNBALANCED', `Debits (${debits}) and credits (${credits}) differ.`);
  }
}

/** Writes one balanced journal. Must run inside a transaction that already holds the account locks. */
export async function postJournal(
  db: pg.PoolClient,
  journal: {
    type: JournalType;
    description: string;
    currency: string;
    postings: Posting[];
    reversesId?: string;
    createdBy?: string | null;
    requestId?: string;
  },
): Promise<string> {
  const postings = journal.postings.filter((p) => p.amountMinor !== 0); // zero fees produce no entry
  assertBalanced(postings);
  const { rows } = await db.query<{ id: string }>(
    `INSERT INTO journal_transactions (type, description, reverses_id, created_by, request_id) VALUES ($1, $2, $3, $4, $5) RETURNING id`,
    [journal.type, journal.description.slice(0, 200), journal.reversesId ?? null, journal.createdBy ?? null, journal.requestId ?? null],
  );
  const journalId = rows[0]!.id;
  await db.query(
    `INSERT INTO ledger_entries (journal_id, account_id, direction, amount_minor, currency)
     SELECT $1, a, d, m, $5 FROM unnest($2::uuid[], $3::text[], $4::bigint[]) AS t(a, d, m)`,
    [journalId, postings.map((p) => p.accountId), postings.map((p) => p.direction), postings.map((p) => p.amountMinor), journal.currency],
  );
  moneyMovements.inc({ type: journal.type, outcome: 'posted' });
  return journalId;
}

/** The mirror image of a journal: every debit becomes a credit and vice versa. */
export async function reversePostings(db: Db, journalId: string): Promise<Posting[]> {
  const { rows } = await db.query<{ account_id: string; direction: Direction; amount_minor: number }>(
    'SELECT account_id, direction, amount_minor FROM ledger_entries WHERE journal_id = $1 ORDER BY id',
    [journalId],
  );
  return rows.map((r) => ({
    accountId: r.account_id,
    direction: r.direction === 'debit' ? 'credit' : 'debit',
    amountMinor: r.amount_minor,
  }));
}

/**
 * Ledger health: total debits must equal total credits per currency, and every cached balance must
 * equal the sum of its entries. Used by the trial balance endpoint, the tests and the capstone demo.
 */
export async function ledgerInvariants(db: Db) {
  const totals = await db.query<{ currency: string; debits: string; credits: string }>(
    `SELECT currency, sum(amount_minor) FILTER (WHERE direction = 'debit') AS debits,
            sum(amount_minor) FILTER (WHERE direction = 'credit') AS credits
       FROM ledger_entries GROUP BY currency ORDER BY currency`,
  );
  const drift = await db.query<{ account_number: string; cached: number; computed: string }>(
    `SELECT a.account_number, a.balance_minor AS cached,
            coalesce(sum(CASE WHEN (a.type IN ('asset','expense')) = (e.direction = 'debit') THEN e.amount_minor ELSE -e.amount_minor END), 0) AS computed
       FROM ledger_accounts a LEFT JOIN ledger_entries e ON e.account_id = a.id
      GROUP BY a.id HAVING a.balance_minor <> coalesce(sum(CASE WHEN (a.type IN ('asset','expense')) = (e.direction = 'debit') THEN e.amount_minor ELSE -e.amount_minor END), 0)`,
  );
  const negative = await db.query<{ n: number }>(
    `SELECT count(*)::int AS n FROM ledger_accounts WHERE kind = 'customer_wallet' AND balance_minor < 0`,
  );
  const byCurrency = totals.rows.map((r) => ({
    currency: r.currency,
    debitsMinor: Number(r.debits ?? 0),
    creditsMinor: Number(r.credits ?? 0),
  }));
  return {
    balanced: byCurrency.every((c) => c.debitsMinor === c.creditsMinor),
    byCurrency,
    balanceDrift: drift.rows.map((r) => ({ account: r.account_number, cachedMinor: r.cached, computedMinor: Number(r.computed) })),
    negativeWallets: negative.rows[0]!.n,
    ok: byCurrency.every((c) => c.debitsMinor === c.creditsMinor) && drift.rows.length === 0 && negative.rows[0]!.n === 0,
  };
}
