/** Assessment 03: the database itself enforces the ledger rules, even against buggy application code. */
import { describe, expect, it } from 'vitest';
import { pool } from '../../src/db/pool.js';
import { withTransaction } from '../../src/db/tx.js';
import { postJournal, systemAccount } from '../../src/lib/ledger.js';
import { expectLedgerHealthy, freshCustomer } from '../helpers.js';

async function rawJournal(entries: [string, 'debit' | 'credit', number, string?][]) {
  return withTransaction(async (db) => {
    const j = await db.query<{ id: string }>(
      `INSERT INTO journal_transactions (type, description) VALUES ('adjustment', 'test') RETURNING id`,
    );
    for (const [account, direction, amount, currency] of entries)
      await db.query('INSERT INTO ledger_entries (journal_id, account_id, direction, amount_minor, currency) VALUES ($1, $2, $3, $4, $5)', [
        j.rows[0]!.id,
        account,
        direction,
        amount,
        currency ?? 'INR',
      ]);
  });
}

describe('ledger database constraints', () => {
  it('rejects an unbalanced journal at COMMIT, leaving nothing behind', async () => {
    const c = await freshCustomer(10_000);
    const suspense = await systemAccount(pool, 'suspense', 'INR');
    const before = await pool.query('SELECT count(*)::int AS n FROM journal_transactions');
    await expect(
      rawJournal([
        [c.wallet.id, 'credit', 500],
        [suspense.id, 'debit', 499],
      ]),
    ).rejects.toThrow(/unbalanced/);
    await expect(rawJournal([[c.wallet.id, 'credit', 500]])).rejects.toThrow(/unbalanced/);
    expect((await pool.query('SELECT count(*)::int AS n FROM journal_transactions')).rows[0].n).toBe(before.rows[0].n);
    await expectLedgerHealthy();
  });

  it('refuses to drive a wallet negative', async () => {
    const c = await freshCustomer(100);
    const suspense = await systemAccount(pool, 'suspense', 'INR');
    await expect(
      rawJournal([
        [c.wallet.id, 'debit', 101],
        [suspense.id, 'credit', 101],
      ]),
    ).rejects.toMatchObject({ constraint: 'wallet_not_negative' });
  });

  it('refuses entries in the wrong currency, zero or negative amounts', async () => {
    const c = await freshCustomer(1000);
    const usd = await systemAccount(pool, 'suspense', 'USD');
    await expect(
      rawJournal([
        [c.wallet.id, 'credit', 5],
        [usd.id, 'debit', 5, 'INR'],
      ]),
    ).rejects.toThrow(/does not match account currency/);
    await expect(
      rawJournal([
        [c.wallet.id, 'credit', 5],
        [usd.id, 'debit', 5, 'USD'],
      ]),
    ).rejects.toThrow(/unbalanced.*currencies 2/);
    await expect(
      rawJournal([
        [c.wallet.id, 'credit', 0],
        [usd.id, 'debit', 0],
      ]),
    ).rejects.toThrow(/check constraint/);
  });

  it('ledger entries, journals and audit events are immutable', async () => {
    await expect(pool.query('UPDATE ledger_entries SET amount_minor = 1 WHERE id = (SELECT min(id) FROM ledger_entries)')).rejects.toThrow(
      /append-only/,
    );
    await expect(pool.query('DELETE FROM ledger_entries WHERE id = (SELECT min(id) FROM ledger_entries)')).rejects.toThrow(/append-only/);
    await expect(
      pool.query(`UPDATE journal_transactions SET description = 'x' WHERE id = (SELECT id FROM journal_transactions LIMIT 1)`),
    ).rejects.toThrow(/append-only/);
    await pool.query(`INSERT INTO audit_events (action, entity_type) VALUES ('test.event', 'test')`);
    await expect(pool.query('DELETE FROM audit_events')).rejects.toThrow(/append-only/);
    await expect(pool.query('UPDATE audit_events SET action = $1', ['x'])).rejects.toThrow(/append-only/);
    await expect(pool.query('TRUNCATE audit_events')).rejects.toThrow(/append-only/);
    await expect(pool.query('TRUNCATE ledger_entries CASCADE')).rejects.toThrow(/append-only/);
  });

  it('a journal can be reversed only once', async () => {
    const c = await freshCustomer(10_000);
    const suspense = await systemAccount(pool, 'suspense', 'INR');
    const original = await withTransaction((db) =>
      postJournal(db, {
        type: 'adjustment',
        currency: 'INR',
        description: 'adj',
        postings: [
          { accountId: suspense.id, direction: 'debit', amountMinor: 50 },
          { accountId: c.wallet.id, direction: 'credit', amountMinor: 50 },
        ],
      }),
    );
    const reverse = () =>
      withTransaction((db) =>
        postJournal(db, {
          type: 'reversal',
          reversesId: original,
          currency: 'INR',
          description: 'rev',
          postings: [
            { accountId: suspense.id, direction: 'credit', amountMinor: 50 },
            { accountId: c.wallet.id, direction: 'debit', amountMinor: 50 },
          ],
        }),
      );
    await reverse();
    await expect(reverse()).rejects.toMatchObject({ code: '23505' });
    await expectLedgerHealthy();
  });

  it('cached balances always equal the sum of entries (trigger-maintained)', async () => {
    const inv = await expectLedgerHealthy();
    expect(inv.balanceDrift).toEqual([]);
    expect(inv.byCurrency.find((c) => c.currency === 'INR')!.debitsMinor).toBeGreaterThan(0);
  });
});
