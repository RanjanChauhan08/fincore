import { pool, type Db } from '../../db/pool.js';
import { withTransaction } from '../../db/tx.js';
import { recordAudit } from '../../lib/audit.js';
import type { Actor } from '../../lib/context.js';
import { AppError, notFound } from '../../lib/errors.js';
import { activeHoldsMinor, type AccountRow } from '../../lib/ledger.js';
import { formatMinor, money } from '../../lib/money.js';
import { decodeCursor, paginate } from '../../lib/pagination.js';
import { can } from '../../lib/permissions.js';

export const MAX_WALLETS = 4;

export async function presentWallet(db: Db, a: AccountRow) {
  const held = await activeHoldsMinor(db, a.id);
  return {
    id: a.id,
    accountNumber: a.account_number,
    name: a.name,
    currency: a.currency,
    status: a.status,
    balance: money(a.balance_minor, a.currency),
    held: money(held, a.currency),
    available: money(a.balance_minor - held, a.currency),
    simulated: true,
    createdAt: a.created_at,
  };
}

/**
 * Resource-level authorization: customers can only reach their own wallets; staff with
 * customers:read can view any. A wallet that is not yours is reported as not found (404), so its
 * existence is not revealed.
 */
export async function walletFor(db: Db, actor: Actor, walletId: string): Promise<AccountRow> {
  const { rows } = await db.query<AccountRow>(`SELECT * FROM ledger_accounts WHERE id = $1 AND kind = 'customer_wallet'`, [walletId]);
  const wallet = rows[0];
  if (!wallet) throw notFound('Wallet');
  if (wallet.owner_id !== actor.actorId && !can(actor.role, 'customers:read')) throw notFound('Wallet');
  return wallet;
}

export const walletService = {
  async list(actor: Actor, ownerId = actor.actorId) {
    const { rows } = await pool.query<AccountRow>(
      `SELECT * FROM ledger_accounts WHERE owner_id = $1 AND kind = 'customer_wallet' ORDER BY created_at`,
      [ownerId],
    );
    return Promise.all(rows.map((r) => presentWallet(pool, r)));
  },

  async create(actor: Actor, input: { currency: string; name: string }) {
    return withTransaction(async (db) => {
      // Serialize wallet creation per customer so the limit cannot be exceeded by parallel requests.
      await db.query('SELECT id FROM users WHERE id = $1 FOR UPDATE', [actor.actorId]);
      const { rows: count } = await db.query<{ n: number }>(
        `SELECT count(*)::int AS n FROM ledger_accounts WHERE owner_id = $1 AND kind = 'customer_wallet' AND status <> 'closed'`,
        [actor.actorId],
      );
      if (count[0]!.n >= MAX_WALLETS) throw new AppError(422, 'WALLET_LIMIT', `You can have at most ${MAX_WALLETS} wallets.`);
      const { rows } = await db.query<AccountRow>(
        `INSERT INTO ledger_accounts (account_number, owner_id, kind, type, currency, name)
         VALUES ('FC' || lpad(nextval('wallet_number_seq')::text, 10, '0'), $1, 'customer_wallet', 'liability', $2, $3) RETURNING *`,
        [actor.actorId, input.currency, input.name],
      );
      const wallet = rows[0]!;
      await recordAudit(db, actor, {
        action: 'wallet.created',
        entityType: 'wallet',
        entityId: wallet.id,
        after: { currency: wallet.currency, name: wallet.name },
      });
      return presentWallet(db, wallet);
    });
  },

  async get(actor: Actor, walletId: string) {
    return presentWallet(pool, await walletFor(pool, actor, walletId));
  },

  /** Ledger entries for one wallet, newest first, keyset-paginated. */
  async transactions(actor: Actor, walletId: string, q: { limit: number; cursor?: string; direction?: 'debit' | 'credit' }) {
    const wallet = await walletFor(pool, actor, walletId);
    const cursor = decodeCursor(q.cursor);
    const params: unknown[] = [wallet.id, q.limit + 1];
    let where = 'e.account_id = $1';
    if (q.direction) {
      params.push(q.direction);
      where += ` AND e.direction = $${params.length}`;
    }
    if (cursor) {
      params.push(cursor.createdAt, Number(cursor.id));
      where += ` AND (e.created_at, e.id) < ($${params.length - 1}::timestamptz, $${params.length}::bigint)`;
    }
    const { rows } = await pool.query<{
      id: number;
      created_at: Date;
      direction: string;
      amount_minor: number;
      currency: string;
      journal_id: string;
      type: string;
      description: string;
    }>(
      `SELECT e.id, e.created_at, e.created_at::text AS cursor_ts, e.direction, e.amount_minor, e.currency, e.journal_id, j.type, j.description
         FROM ledger_entries e JOIN journal_transactions j ON j.id = e.journal_id
        WHERE ${where} ORDER BY e.created_at DESC, e.id DESC LIMIT $2`,
      params,
    );
    const { items, nextCursor } = paginate(rows, q.limit);
    return {
      items: items.map((r) => ({
        id: String(r.id),
        journalId: r.journal_id,
        type: r.type,
        description: r.description,
        direction: r.direction,
        ...money(r.amount_minor, r.currency),
        createdAt: r.created_at,
      })),
      nextCursor,
    };
  },

  /** Statement for [from, to): opening balance, every entry with a running balance, closing balance. */
  async statement(actor: Actor, walletId: string, from: string, to: string) {
    const wallet = await walletFor(pool, actor, walletId);
    if (new Date(to) <= new Date(from)) throw new AppError(400, 'VALIDATION_ERROR', 'The end date must be after the start date.');
    if ((new Date(to).getTime() - new Date(from).getTime()) / 86_400_000 > 366)
      throw new AppError(400, 'VALIDATION_ERROR', 'A statement can cover at most 366 days.');
    const signed = `CASE WHEN e.direction = 'credit' THEN e.amount_minor ELSE -e.amount_minor END`;
    const { rows: openingRows } = await pool.query<{ total: string }>(
      `SELECT coalesce(sum(${signed}), 0) AS total FROM ledger_entries e WHERE e.account_id = $1 AND e.created_at < $2`,
      [wallet.id, from],
    );
    const opening = Number(openingRows[0]!.total);
    const { rows } = await pool.query<{
      id: number;
      created_at: Date;
      direction: 'debit' | 'credit';
      amount_minor: number;
      type: string;
      description: string;
      journal_id: string;
    }>(
      `SELECT e.id, e.created_at, e.created_at::text AS cursor_ts, e.direction, e.amount_minor, j.type, j.description, e.journal_id
         FROM ledger_entries e JOIN journal_transactions j ON j.id = e.journal_id
        WHERE e.account_id = $1 AND e.created_at >= $2 AND e.created_at < $3 ORDER BY e.created_at, e.id`,
      [wallet.id, from, to],
    );
    let running = opening;
    let credits = 0;
    let debits = 0;
    const lines = rows.map((r) => {
      if (r.direction === 'credit') {
        running += r.amount_minor;
        credits += r.amount_minor;
      } else {
        running -= r.amount_minor;
        debits += r.amount_minor;
      }
      return {
        entryId: String(r.id),
        journalId: r.journal_id,
        date: r.created_at,
        type: r.type,
        description: r.description,
        direction: r.direction,
        amount: formatMinor(r.amount_minor),
        runningBalance: formatMinor(running),
      };
    });
    return {
      wallet: { id: wallet.id, accountNumber: wallet.account_number, name: wallet.name, currency: wallet.currency },
      period: { from, to },
      currency: wallet.currency,
      opening: formatMinor(opening),
      credits: formatMinor(credits),
      debits: formatMinor(debits),
      closing: formatMinor(running),
      balanced: opening + credits - debits === running,
      lines,
      simulated: true,
    };
  },
};

/** CSV export. Values are quoted and formula-leading characters are neutralised (CSV injection). */
export function statementCsv(s: Awaited<ReturnType<typeof walletService.statement>>) {
  const cell = (v: string) => {
    const safe = /^[=+\-@\t\r]/.test(v) && !/^-?\d/.test(v) ? `'${v}` : v;
    return `"${safe.replace(/"/g, '""')}"`;
  };
  const header = ['date', 'type', 'description', 'direction', 'amount', 'running_balance', 'journal_id'];
  const lines = s.lines.map((l) =>
    [new Date(l.date).toISOString(), l.type, l.description, l.direction, l.amount, l.runningBalance, l.journalId].map(cell).join(','),
  );
  const meta = [
    `# FinCore statement (SIMULATED FUNDS) for ${s.wallet.accountNumber} ${s.currency}`,
    `# period ${s.period.from} to ${s.period.to}; opening ${s.opening}; credits ${s.credits}; debits ${s.debits}; closing ${s.closing}`,
  ];
  return [...meta, header.join(','), ...lines].join('\n') + '\n';
}
