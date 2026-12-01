/**
 * Transfer consistency engine.
 *
 * Concurrency: pessimistic row locks. Every transfer locks the sender, receiver and fee accounts with
 * SELECT ... FOR UPDATE in id order, checks the available balance while holding the locks, then posts.
 * Concurrent transfers from one wallet are therefore applied one after another and can never spend
 * the same money twice; locking in a fixed order prevents deadlocks. Optimistic concurrency was
 * rejected here because a money movement that fails on a version clash would have to be retried by
 * the client, and blind retries of non-idempotent writes are exactly what we must avoid.
 *
 * Duplicates: an Idempotency-Key is mandatory. (owner_id, idempotency_key) is UNIQUE, so even two
 * identical requests racing in parallel create one transfer; the loser's transaction rolls back
 * completely (journal included) and the stored result is replayed.
 */
import type pg from 'pg';
import { env } from '../../config/env.js';
import { pool } from '../../db/pool.js';
import { withTransaction } from '../../db/tx.js';
import { recordAudit } from '../../lib/audit.js';
import type { Actor } from '../../lib/context.js';
import { sha256 } from '../../lib/crypto.js';
import { AppError, notFound } from '../../lib/errors.js';
import { availableMinor, lockAccounts, postJournal, reversePostings, systemAccount } from '../../lib/ledger.js';
import { createChallenge, verifyChallenge } from '../../lib/mfa.js';
import { formatMinor, money, transferFee } from '../../lib/money.js';
import { queueNotification } from '../../lib/notify.js';
import { emit } from '../../lib/outbox.js';
import { decodeCursor, paginate } from '../../lib/pagination.js';
import { can } from '../../lib/permissions.js';
import { canTransition, type TransferStatus } from './state.js';

export interface TransferRow {
  id: string;
  owner_id: string;
  from_account_id: string;
  to_account_id: string;
  beneficiary_id: string | null;
  amount_minor: number;
  fee_minor: number;
  currency: string;
  note: string | null;
  status: TransferStatus;
  failure_code: string | null;
  idempotency_key: string;
  request_hash: string;
  hold_id: string | null;
  journal_id: string | null;
  reversal_journal_id: string | null;
  created_at: Date;
  completed_at: Date | null;
  from_number?: string;
  to_number?: string;
  to_owner_id?: string;
  nickname?: string | null;
}

export interface CreateTransferInput {
  fromWalletId: string;
  beneficiaryId: string;
  amountMinor: number;
  note?: string;
}

const HOLD_MINUTES = 15;
const SELECT_TRANSFER = `
  SELECT t.*, t.created_at::text AS cursor_ts, fa.account_number AS from_number, ta.account_number AS to_number, ta.owner_id AS to_owner_id, b.nickname
    FROM transfers t
    JOIN ledger_accounts fa ON fa.id = t.from_account_id
    JOIN ledger_accounts ta ON ta.id = t.to_account_id
    LEFT JOIN beneficiaries b ON b.id = t.beneficiary_id`;

export function presentTransfer(t: TransferRow, viewerId?: string) {
  return {
    id: t.id,
    status: t.status,
    direction: viewerId && t.owner_id !== viewerId && t.to_owner_id === viewerId ? 'incoming' : 'outgoing',
    from: { walletId: t.from_account_id, accountNumber: t.from_number },
    to: { walletId: t.to_account_id, accountNumber: t.to_number, nickname: t.nickname ?? null },
    amount: money(t.amount_minor, t.currency),
    fee: money(t.fee_minor, t.currency),
    total: money(t.amount_minor + t.fee_minor, t.currency),
    note: t.note,
    failureCode: t.failure_code,
    journalId: t.journal_id,
    reversalJournalId: t.reversal_journal_id,
    createdAt: t.created_at,
    completedAt: t.completed_at,
    simulated: true,
  };
}

async function loadTransfer(db: Pick<pg.Pool, 'query'>, id: string, lock = false) {
  const { rows } = await db.query<TransferRow>(`${SELECT_TRANSFER} WHERE t.id = $1 ${lock ? 'FOR UPDATE OF t' : ''}`, [id]);
  return rows[0] ?? null;
}

const requestHash = (input: CreateTransferInput) =>
  sha256(JSON.stringify([input.fromWalletId, input.beneficiaryId, input.amountMinor, input.note ?? null]));

function replay(existing: TransferRow, hash: string, viewer: string) {
  if (existing.request_hash !== hash)
    throw new AppError(422, 'IDEMPOTENCY_KEY_REUSED', 'This Idempotency-Key was already used for a different transfer.');
  if (existing.status === 'failed')
    throw new AppError(422, existing.failure_code ?? 'TRANSFER_FAILED', 'This transfer failed and was not applied.', {
      transferId: existing.id,
      replayed: true,
    });
  return {
    transfer: presentTransfer(existing, viewer),
    replayed: true,
    httpStatus: existing.status === 'pending_confirmation' ? 202 : 201,
  };
}

async function postTransfer(
  db: pg.PoolClient,
  t: { id?: string; from: string; to: string; fee: string; amount: number; feeMinor: number; currency: string; toNumber: string },
  actor: Actor,
) {
  return postJournal(db, {
    type: 'transfer',
    currency: t.currency,
    description: `Transfer to ${t.toNumber}`,
    createdBy: actor.actorId,
    requestId: actor.requestId,
    postings: [
      { accountId: t.from, direction: 'debit', amountMinor: t.amount + t.feeMinor },
      { accountId: t.to, direction: 'credit', amountMinor: t.amount },
      { accountId: t.fee, direction: 'credit', amountMinor: t.feeMinor },
    ],
  });
}

async function afterCompleted(
  db: pg.PoolClient,
  t: { id: string; owner: string; toOwner: string; amount: number; currency: string; toNumber: string; fromNumber: string },
) {
  await emit(db, 'transfer.completed', { transferId: t.id, userId: t.owner });
  await queueNotification(db, {
    userId: t.owner,
    channel: 'email',
    template: 'transfer.sent',
    subject: 'Transfer sent (simulated funds)',
    body: `You sent ${formatMinor(t.amount)} ${t.currency} to ${t.toNumber}. Reference ${t.id}.`,
    dedupeKey: `transfer.sent:${t.id}`,
  });
  if (t.toOwner !== t.owner)
    await queueNotification(db, {
      userId: t.toOwner,
      channel: 'email',
      template: 'transfer.received',
      subject: 'Money received (simulated funds)',
      body: `You received ${formatMinor(t.amount)} ${t.currency} from ${t.fromNumber}. Reference ${t.id}.`,
      dedupeKey: `transfer.received:${t.id}`,
    });
}

export const transferService = {
  quote(amountMinor: number, currency: string) {
    const fee = transferFee(amountMinor);
    return {
      amount: money(amountMinor, currency),
      fee: money(fee, currency),
      total: money(amountMinor + fee, currency),
      requiresConfirmation: amountMinor >= env.TRANSFER_CONFIRM_THRESHOLD_MINOR,
    };
  },

  async create(actor: Actor, idempotencyKey: string, input: CreateTransferInput) {
    const hash = requestHash(input);
    const prior = await pool.query<TransferRow>(`${SELECT_TRANSFER} WHERE t.owner_id = $1 AND t.idempotency_key = $2`, [
      actor.actorId,
      idempotencyKey,
    ]);
    if (prior.rows[0]) return replay(prior.rows[0], hash, actor.actorId);
    if (input.amountMinor > env.MAX_TRANSACTION_MINOR)
      throw new AppError(422, 'AMOUNT_TOO_LARGE', `A single transfer can be at most ${formatMinor(env.MAX_TRANSACTION_MINOR)}.`);

    let outcome: {
      result?: { transfer: ReturnType<typeof presentTransfer>; replayed: boolean; httpStatus: number; confirmation?: unknown };
      error?: AppError;
    };
    try {
      outcome = await withTransaction(async (db) => {
        const { rows: bens } = await db.query<{ account_id: string }>(
          `SELECT account_id FROM beneficiaries WHERE id = $1 AND owner_id = $2 AND status = 'active'`,
          [input.beneficiaryId, actor.actorId],
        );
        if (!bens[0]) throw notFound('Beneficiary');
        const toId = bens[0].account_id;
        const pre = await db.query<{ owner_id: string; currency: string }>(
          `SELECT owner_id, currency FROM ledger_accounts WHERE id = $1 AND kind = 'customer_wallet'`,
          [input.fromWalletId],
        );
        if (!pre.rows[0] || pre.rows[0].owner_id !== actor.actorId) throw notFound('Wallet');
        const feeAcct = await systemAccount(db, 'fee_revenue', pre.rows[0].currency);

        const locked = await lockAccounts(db, [input.fromWalletId, toId, feeAcct.id]);
        const from = locked.get(input.fromWalletId)!;
        const to = locked.get(toId)!;
        if (from.id === to.id) throw new AppError(422, 'SAME_ACCOUNT', 'You cannot send money to the same wallet.');
        if (from.currency !== to.currency)
          throw new AppError(
            422,
            'CURRENCY_MISMATCH',
            `This beneficiary's wallet is in ${to.currency}; your wallet is in ${from.currency}.`,
          );
        if (from.status !== 'active') throw new AppError(422, 'ACCOUNT_FROZEN', 'Your wallet is frozen. Contact support.');
        if (to.status !== 'active')
          throw new AppError(422, 'BENEFICIARY_UNAVAILABLE', 'The beneficiary wallet cannot receive money right now.');

        const fee = transferFee(input.amountMinor);
        const total = input.amountMinor + fee;
        const available = await availableMinor(db, from);
        const base = [
          actor.actorId,
          from.id,
          to.id,
          input.beneficiaryId,
          input.amountMinor,
          fee,
          from.currency,
          input.note ?? null,
          idempotencyKey,
          hash,
        ];
        const insert = (status: TransferStatus, extra: { failure?: string; hold?: string; journal?: string } = {}) =>
          db.query<{ id: string }>(
            `INSERT INTO transfers (owner_id, from_account_id, to_account_id, beneficiary_id, amount_minor, fee_minor, currency, note,
               idempotency_key, request_hash, status, failure_code, hold_id, journal_id, completed_at)
             VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14, CASE WHEN $11 = 'completed' THEN now() END) RETURNING id`,
            [...base, status, extra.failure ?? null, extra.hold ?? null, extra.journal ?? null],
          );

        if (available < total) {
          // Recorded, so a retry with the same key gets the same answer and analysts can see the attempt.
          const { rows } = await insert('failed', { failure: 'INSUFFICIENT_FUNDS' });
          await recordAudit(db, actor, {
            action: 'transfer.failed',
            entityType: 'transfer',
            entityId: rows[0]!.id,
            after: { reason: 'INSUFFICIENT_FUNDS', amountMinor: input.amountMinor },
          });
          return {
            error: new AppError(
              422,
              'INSUFFICIENT_FUNDS',
              `Available balance ${formatMinor(available)} is less than ${formatMinor(total)} (amount plus fee).`,
              {
                transferId: rows[0]!.id,
              },
            ),
          };
        }

        if (input.amountMinor >= env.TRANSFER_CONFIRM_THRESHOLD_MINOR) {
          // Large transfer: reserve the funds now and wait for the one-time code.
          const hold = await db.query<{ id: string }>(
            `INSERT INTO holds (account_id, amount_minor, reason, expires_at) VALUES ($1, $2, 'transfer_confirmation', now() + make_interval(mins => $3)) RETURNING id`,
            [from.id, total, HOLD_MINUTES],
          );
          const { rows } = await insert('pending_confirmation', { hold: hold.rows[0]!.id });
          const confirmation = await createChallenge(
            db,
            actor.actorId,
            'transfer_confirmation',
            rows[0]!.id,
            `Confirm transfer of ${formatMinor(input.amountMinor)} ${from.currency} to ${to.account_number}.`,
          );
          await recordAudit(db, actor, {
            action: 'transfer.pending_confirmation',
            entityType: 'transfer',
            entityId: rows[0]!.id,
            after: { amountMinor: input.amountMinor, feeMinor: fee },
          });
          const t = (await loadTransfer(db, rows[0]!.id))!;
          return { result: { transfer: presentTransfer(t, actor.actorId), replayed: false, httpStatus: 202, confirmation } };
        }

        const journalId = await postTransfer(
          db,
          {
            from: from.id,
            to: to.id,
            fee: feeAcct.id,
            amount: input.amountMinor,
            feeMinor: fee,
            currency: from.currency,
            toNumber: to.account_number,
          },
          actor,
        );
        const { rows } = await insert('completed', { journal: journalId });
        await recordAudit(db, actor, {
          action: 'transfer.completed',
          entityType: 'transfer',
          entityId: rows[0]!.id,
          after: { amountMinor: input.amountMinor, feeMinor: fee, journalId },
        });
        await afterCompleted(db, {
          id: rows[0]!.id,
          owner: actor.actorId,
          toOwner: to.owner_id!,
          amount: input.amountMinor,
          currency: from.currency,
          toNumber: to.account_number,
          fromNumber: from.account_number,
        });
        const t = (await loadTransfer(db, rows[0]!.id))!;
        return { result: { transfer: presentTransfer(t, actor.actorId), replayed: false, httpStatus: 201 } };
      });
    } catch (err) {
      // Lost a race with an identical request: everything we did rolled back; return the winner's result.
      if (
        (err as { code?: string; constraint?: string }).code === '23505' &&
        (err as { constraint?: string }).constraint === 'transfers_owner_id_idempotency_key_key'
      ) {
        const winner = await pool.query<TransferRow>(`${SELECT_TRANSFER} WHERE t.owner_id = $1 AND t.idempotency_key = $2`, [
          actor.actorId,
          idempotencyKey,
        ]);
        return replay(winner.rows[0]!, hash, actor.actorId);
      }
      throw err;
    }
    if (outcome.error) throw outcome.error;
    return outcome.result!;
  },

  /** Confirms a large transfer with its one-time code: captures the hold and posts the journal atomically. */
  async confirm(actor: Actor, transferId: string, code: string) {
    const outcome = await withTransaction(async (db) => {
      const t = await loadTransfer(db, transferId, true);
      if (!t || t.owner_id !== actor.actorId) throw notFound('Transfer');
      if (t.status === 'completed') return { result: presentTransfer(t, actor.actorId) }; // confirming twice is harmless
      if (!canTransition(t.status, 'completed')) throw new AppError(409, 'INVALID_STATE', `A ${t.status} transfer cannot be confirmed.`);
      const hold = await db.query<{ expired: boolean }>(`SELECT expires_at < now() AS expired FROM holds WHERE id = $1 FOR UPDATE`, [
        t.hold_id,
      ]);
      if (hold.rows[0]?.expired) {
        await db.query(`UPDATE holds SET status = 'released', closed_at = now() WHERE id = $1`, [t.hold_id]);
        await db.query(`UPDATE transfers SET status = 'cancelled', updated_at = now() WHERE id = $1`, [t.id]);
        return {
          error: new AppError(
            409,
            'TRANSFER_EXPIRED',
            'The confirmation window has passed. The funds were released; start a new transfer.',
          ),
        };
      }
      const { rows: ch } = await db.query<{ id: string }>(
        `SELECT id FROM mfa_challenges WHERE target_id = $1 AND purpose = 'transfer_confirmation' AND consumed_at IS NULL ORDER BY created_at DESC LIMIT 1`,
        [t.id],
      );
      if (!ch[0]) throw new AppError(400, 'MFA_INVALID', 'There is no open confirmation for this transfer.');
      const check = await verifyChallenge(db, ch[0].id, code, 'transfer_confirmation', actor.actorId);
      if (!check.ok)
        return { error: new AppError(422, 'MFA_CODE_INCORRECT', 'The code is incorrect.', { attemptsLeft: check.attemptsLeft }) };

      const feeAcct = await systemAccount(db, 'fee_revenue', t.currency);
      const locked = await lockAccounts(db, [t.from_account_id, t.to_account_id, feeAcct.id]);
      const to = locked.get(t.to_account_id)!;
      if (locked.get(t.from_account_id)!.status !== 'active' || to.status !== 'active')
        throw new AppError(422, 'ACCOUNT_FROZEN', 'One of the wallets is frozen. The transfer cannot complete.');
      await db.query(`UPDATE holds SET status = 'captured', closed_at = now() WHERE id = $1 AND status = 'active'`, [t.hold_id]);
      const journalId = await postTransfer(
        db,
        {
          from: t.from_account_id,
          to: t.to_account_id,
          fee: feeAcct.id,
          amount: t.amount_minor,
          feeMinor: t.fee_minor,
          currency: t.currency,
          toNumber: to.account_number,
        },
        actor,
      );
      await db.query(`UPDATE transfers SET status = 'completed', journal_id = $2, completed_at = now(), updated_at = now() WHERE id = $1`, [
        t.id,
        journalId,
      ]);
      await recordAudit(db, actor, {
        action: 'transfer.confirmed',
        entityType: 'transfer',
        entityId: t.id,
        before: { status: t.status },
        after: { status: 'completed', journalId },
      });
      await afterCompleted(db, {
        id: t.id,
        owner: t.owner_id,
        toOwner: to.owner_id!,
        amount: t.amount_minor,
        currency: t.currency,
        toNumber: to.account_number,
        fromNumber: t.from_number!,
      });
      return { result: presentTransfer((await loadTransfer(db, t.id))!, actor.actorId) };
    });
    if (outcome.error) throw outcome.error;
    return outcome.result!;
  },

  async cancel(actor: Actor, transferId: string) {
    return withTransaction(async (db) => {
      const t = await loadTransfer(db, transferId, true);
      if (!t || t.owner_id !== actor.actorId) throw notFound('Transfer');
      if (t.status === 'cancelled') return presentTransfer(t, actor.actorId);
      if (!canTransition(t.status, 'cancelled')) throw new AppError(409, 'INVALID_STATE', `A ${t.status} transfer cannot be cancelled.`);
      await db.query(`UPDATE holds SET status = 'released', closed_at = now() WHERE id = $1 AND status = 'active'`, [t.hold_id]);
      await db.query(`UPDATE transfers SET status = 'cancelled', updated_at = now() WHERE id = $1`, [t.id]);
      await recordAudit(db, actor, { action: 'transfer.cancelled', entityType: 'transfer', entityId: t.id, before: { status: t.status } });
      return presentTransfer((await loadTransfer(db, t.id))!, actor.actorId);
    });
  },

  async get(actor: Actor, transferId: string) {
    const t = await loadTransfer(pool, transferId);
    if (!t) throw notFound('Transfer');
    const mine = t.owner_id === actor.actorId || t.to_owner_id === actor.actorId;
    if (!mine && !can(actor.role, 'transfers:read_all')) throw notFound('Transfer');
    return presentTransfer(t, actor.actorId);
  },

  async list(actor: Actor, q: { limit: number; cursor?: string; status?: TransferStatus; all?: boolean; userId?: string }) {
    const cursor = decodeCursor(q.cursor);
    const params: unknown[] = [q.limit + 1];
    const where: string[] = [];
    if (!q.all) {
      params.push(actor.actorId);
      where.push(`(t.owner_id = $${params.length} OR ta.owner_id = $${params.length})`);
    } else if (q.userId) {
      params.push(q.userId);
      where.push(`(t.owner_id = $${params.length} OR ta.owner_id = $${params.length})`);
    }
    if (q.status) {
      params.push(q.status);
      where.push(`t.status = $${params.length}`);
    }
    if (cursor) {
      params.push(cursor.createdAt, cursor.id);
      where.push(`(t.created_at, t.id) < ($${params.length - 1}::timestamptz, $${params.length}::uuid)`);
    }
    const { rows } = await pool.query<TransferRow>(
      `${SELECT_TRANSFER} ${where.length ? 'WHERE ' + where.join(' AND ') : ''} ORDER BY t.created_at DESC, t.id DESC LIMIT $1`,
      params,
    );
    const { items, nextCursor } = paginate(rows, q.limit);
    return { items: items.map((t) => presentTransfer(t, q.all ? undefined : actor.actorId)), nextCursor };
  },

  /**
   * Reverses a completed transfer with a mirror-image journal (fee included). The original entries
   * stay untouched. reverses_id is UNIQUE, so a transfer can be reversed at most once even if two
   * admins click at the same moment. Runs inside the caller's transaction when one is given
   * (dispute resolution), so the dispute and the reversal commit together.
   */
  async reverse(actor: Actor, transferId: string, reason: string, db?: pg.PoolClient) {
    const run = async (c: pg.PoolClient) => {
      const t = await loadTransfer(c, transferId, true);
      if (!t) throw notFound('Transfer');
      if (t.status === 'reversed') throw new AppError(409, 'ALREADY_REVERSED', 'This transfer has already been reversed.');
      if (!canTransition(t.status, 'reversed')) throw new AppError(409, 'INVALID_STATE', `A ${t.status} transfer cannot be reversed.`);
      const feeAcct = await systemAccount(c, 'fee_revenue', t.currency);
      const locked = await lockAccounts(c, [t.from_account_id, t.to_account_id, feeAcct.id]);
      const to = locked.get(t.to_account_id)!;
      if ((await availableMinor(c, to)) < t.amount_minor)
        throw new AppError(
          422,
          'REVERSAL_INSUFFICIENT_FUNDS',
          'The receiving wallet no longer holds enough money to reverse this transfer. Escalate to finance for a manual recovery.',
        );
      const postings = await reversePostings(c, t.journal_id!);
      const journalId = await postJournal(c, {
        type: 'reversal',
        currency: t.currency,
        description: `Reversal of transfer ${t.id}: ${reason}`,
        postings,
        reversesId: t.journal_id!,
        createdBy: actor.actorId,
        requestId: actor.requestId,
      });
      await c.query(`UPDATE transfers SET status = 'reversed', reversal_journal_id = $2, updated_at = now() WHERE id = $1`, [
        t.id,
        journalId,
      ]);
      await recordAudit(c, actor, {
        action: 'transfer.reversed',
        entityType: 'transfer',
        entityId: t.id,
        before: { status: t.status },
        after: { status: 'reversed', reason, journalId },
      });
      await emit(c, 'transfer.reversed', { transferId: t.id });
      for (const userId of new Set([t.owner_id, to.owner_id!]))
        await queueNotification(c, {
          userId,
          channel: 'email',
          template: 'transfer.reversed',
          subject: 'Transfer reversed (simulated funds)',
          body: `Transfer ${t.id} of ${formatMinor(t.amount_minor)} ${t.currency} was reversed. Reason: ${reason}`,
          dedupeKey: `transfer.reversed:${t.id}:${userId}`,
        });
      return presentTransfer((await loadTransfer(c, t.id))!);
    };
    return db ? run(db) : withTransaction(run);
  },

  /** Maintenance job: cancels unconfirmed transfers whose hold has expired and releases the funds. */
  async expirePending() {
    return withTransaction(async (db) => {
      const { rows } = await db.query<{ id: string; hold_id: string }>(
        `SELECT t.id, t.hold_id FROM transfers t JOIN holds h ON h.id = t.hold_id
          WHERE t.status = 'pending_confirmation' AND h.expires_at < now() FOR UPDATE OF t SKIP LOCKED`,
      );
      for (const r of rows) {
        await db.query(`UPDATE holds SET status = 'released', closed_at = now() WHERE id = $1 AND status = 'active'`, [r.hold_id]);
        await db.query(`UPDATE transfers SET status = 'cancelled', updated_at = now() WHERE id = $1`, [r.id]);
        await recordAudit(
          db,
          { actorId: null, actorRole: 'system' },
          { action: 'transfer.expired', entityType: 'transfer', entityId: r.id },
        );
      }
      return rows.length;
    });
  },
};
