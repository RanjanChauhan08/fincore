/**
 * Top-ups (payment intents) and refunds through the payment provider.
 *
 * Lifecycle: requires_confirmation -> processing -> succeeded | failed (| canceled).
 * The wallet is credited only when the provider's signed webhook says the payment succeeded, never
 * because the browser says so. Provider calls happen outside database transactions (no network I/O
 * while holding row locks) and always carry an idempotency key, so a retried call cannot charge twice.
 */
import type pg from 'pg';
import { env } from '../../config/env.js';
import { pool } from '../../db/pool.js';
import { withTransaction } from '../../db/tx.js';
import { deliverInline } from '../../jobs/inline.js';
import { getQueue, QUEUES } from '../../jobs/queues.js';
import { redisEnabled } from '../../config/env.js';
import { recordAudit } from '../../lib/audit.js';
import type { Actor } from '../../lib/context.js';
import { sha256 } from '../../lib/crypto.js';
import { AppError, notFound } from '../../lib/errors.js';
import { availableMinor, lockAccounts, postJournal, systemAccount } from '../../lib/ledger.js';
import { formatMinor, money } from '../../lib/money.js';
import { queueNotification } from '../../lib/notify.js';
import { emit } from '../../lib/outbox.js';
import { decodeCursor, paginate } from '../../lib/pagination.js';
import { can } from '../../lib/permissions.js';
import { provider } from '../../providers/index.js';
import type { ConfirmOptions, ProviderEvent } from '../../providers/types.js';

export interface IntentRow {
  id: string;
  owner_id: string;
  account_id: string;
  amount_minor: number;
  currency: string;
  status: 'requires_confirmation' | 'processing' | 'succeeded' | 'failed' | 'canceled';
  provider: string;
  provider_intent_id: string;
  idempotency_key: string;
  request_hash: string;
  journal_id: string | null;
  refunded_minor: number;
  settlement_id: string | null;
  failure_reason: string | null;
  created_at: Date;
  updated_at: Date;
  account_number?: string;
}

const SELECT_INTENT = `SELECT p.*, p.created_at::text AS cursor_ts, a.account_number FROM payment_intents p JOIN ledger_accounts a ON a.id = p.account_id`;

export const presentIntent = (p: IntentRow) => ({
  id: p.id,
  status: p.status,
  walletId: p.account_id,
  accountNumber: p.account_number,
  amount: money(p.amount_minor, p.currency),
  refunded: money(p.refunded_minor, p.currency),
  provider: p.provider,
  providerIntentId: p.provider_intent_id,
  failureReason: p.failure_reason,
  settled: Boolean(p.settlement_id),
  createdAt: p.created_at,
  updatedAt: p.updated_at,
  testMode: true,
});

async function intentFor(db: Pick<pg.Pool, 'query'>, actor: Actor, id: string, lock = false) {
  const { rows } = await db.query<IntentRow>(`${SELECT_INTENT} WHERE p.id = $1 ${lock ? 'FOR UPDATE OF p' : ''}`, [id]);
  const p = rows[0];
  if (!p || (p.owner_id !== actor.actorId && !can(actor.role, 'customers:read'))) throw notFound('Payment');
  return p;
}

/** Simulated provider only: hand its webhook events to the job runner for signed, retried delivery. */
export async function enqueueSimulatedWebhooks(events: ProviderEvent[]) {
  if (!events.length) return;
  if (!redisEnabled) return deliverInline(events);
  await getQueue(QUEUES.provider).addBulk(
    events.map((e, i) => ({ name: 'deliver-webhook', data: { event: e }, opts: { jobId: `webhook-${e.id}-${i}` } })),
  );
}

export const paymentService = {
  async create(actor: Actor, idempotencyKey: string, input: { walletId: string; amountMinor: number }) {
    const hash = sha256(JSON.stringify([input.walletId, input.amountMinor]));
    const existing = await pool.query<IntentRow>(`${SELECT_INTENT} WHERE p.owner_id = $1 AND p.idempotency_key = $2`, [
      actor.actorId,
      idempotencyKey,
    ]);
    if (existing.rows[0]) {
      if (existing.rows[0].request_hash !== hash)
        throw new AppError(422, 'IDEMPOTENCY_KEY_REUSED', 'This Idempotency-Key was already used for a different payment.');
      return { intent: presentIntent(existing.rows[0]), replayed: true };
    }
    if (input.amountMinor > env.MAX_TRANSACTION_MINOR)
      throw new AppError(422, 'AMOUNT_TOO_LARGE', `A single top-up can be at most ${formatMinor(env.MAX_TRANSACTION_MINOR)}.`);
    const { rows: w } = await pool.query<{ owner_id: string; currency: string; status: string }>(
      `SELECT owner_id, currency, status FROM ledger_accounts WHERE id = $1 AND kind = 'customer_wallet'`,
      [input.walletId],
    );
    if (!w[0] || w[0].owner_id !== actor.actorId) throw notFound('Wallet');
    if (w[0].status !== 'active') throw new AppError(422, 'ACCOUNT_FROZEN', 'This wallet is frozen. Contact support.');

    const providerKey = sha256(`${actor.actorId}:${idempotencyKey}`).slice(0, 40);
    const remote = await provider.createIntent({ amountMinor: input.amountMinor, currency: w[0].currency, idempotencyKey: providerKey });
    try {
      const created = await withTransaction(async (db) => {
        const { rows } = await db.query<{ id: string }>(
          `INSERT INTO payment_intents (owner_id, account_id, amount_minor, currency, status, provider, provider_intent_id, idempotency_key, request_hash)
           VALUES ($1, $2, $3, $4, 'requires_confirmation', $5, $6, $7, $8) RETURNING id`,
          [actor.actorId, input.walletId, input.amountMinor, w[0]!.currency, provider.name, remote.id, idempotencyKey, hash],
        );
        await recordAudit(db, actor, {
          action: 'payment_intent.created',
          entityType: 'payment_intent',
          entityId: rows[0]!.id,
          after: { amountMinor: input.amountMinor, providerIntentId: remote.id },
        });
        return rows[0]!.id;
      });
      return { intent: presentIntent(await intentFor(pool, actor, created)), replayed: false };
    } catch (err) {
      if ((err as { code?: string }).code === '23505') {
        const winner = await pool.query<IntentRow>(`${SELECT_INTENT} WHERE p.owner_id = $1 AND p.idempotency_key = $2`, [
          actor.actorId,
          idempotencyKey,
        ]);
        if (winner.rows[0]) return { intent: presentIntent(winner.rows[0]), replayed: true };
      }
      throw err;
    }
  },

  async confirm(actor: Actor, id: string, options: ConfirmOptions) {
    if (options.simulate && (provider.name !== 'simulated' || env.APP_ENV === 'production'))
      throw new AppError(
        422,
        'SIMULATION_DISABLED',
        'Simulation controls are only available with the simulated provider outside production.',
      );
    const moved = await withTransaction(async (db) => {
      const p = await intentFor(db, actor, id, true);
      if (p.owner_id !== actor.actorId) throw notFound('Payment');
      if (p.status !== 'requires_confirmation') return { already: p };
      await db.query(`UPDATE payment_intents SET status = 'processing', updated_at = now() WHERE id = $1`, [p.id]);
      return { p };
    });
    if ('already' in moved) return presentIntent(moved.already!); // confirming twice is harmless
    const result = await provider.confirmIntent(moved.p.provider_intent_id, options);
    await enqueueSimulatedWebhooks(result.events);
    return presentIntent(await intentFor(pool, actor, id));
  },

  async get(actor: Actor, id: string) {
    return presentIntent(await intentFor(pool, actor, id));
  },

  async list(actor: Actor, q: { limit: number; cursor?: string; all?: boolean; status?: string }) {
    const cursor = decodeCursor(q.cursor);
    const params: unknown[] = [q.limit + 1];
    const where: string[] = [];
    if (!q.all) where.push(`p.owner_id = $${params.push(actor.actorId)}`);
    if (q.status) where.push(`p.status = $${params.push(q.status)}`);
    if (cursor) {
      params.push(cursor.createdAt, cursor.id);
      where.push(`(p.created_at, p.id) < ($${params.length - 1}::timestamptz, $${params.length}::uuid)`);
    }
    const { rows } = await pool.query<IntentRow>(
      `${SELECT_INTENT} ${where.length ? 'WHERE ' + where.join(' AND ') : ''} ORDER BY p.created_at DESC, p.id DESC LIMIT $1`,
      params,
    );
    const { items, nextCursor } = paginate(rows, q.limit);
    return { items: items.map(presentIntent), nextCursor };
  },

  /**
   * Refund part or all of a succeeded top-up. The money leaves the customer's wallet and goes back
   * through the provider. The intent row is locked, so concurrent refunds cannot exceed the amount
   * (the refund_within_amount CHECK backs this up).
   */
  async refund(actor: Actor, intentId: string, idempotencyKey: string, input: { amountMinor: number; reason: string }) {
    const pre = await intentFor(pool, actor, intentId);
    if (pre.status !== 'succeeded')
      throw new AppError(409, 'INVALID_STATE', `Only succeeded payments can be refunded (this one is ${pre.status}).`);
    if (input.amountMinor > pre.amount_minor - pre.refunded_minor)
      throw new AppError(
        422,
        'REFUND_EXCEEDS_PAYMENT',
        `At most ${formatMinor(pre.amount_minor - pre.refunded_minor)} can still be refunded.`,
      );
    const wallet = await pool.query<{ balance_minor: number }>('SELECT balance_minor FROM ledger_accounts WHERE id = $1', [pre.account_id]);
    if (wallet.rows[0]!.balance_minor < input.amountMinor)
      throw new AppError(422, 'INSUFFICIENT_FUNDS', 'The wallet no longer holds enough money for this refund.');

    const remote = await provider.refund({
      providerIntentId: pre.provider_intent_id,
      amountMinor: input.amountMinor,
      currency: pre.currency,
      idempotencyKey: sha256(`refund:${intentId}:${idempotencyKey}`).slice(0, 40),
    });
    const refund = await withTransaction(async (db) => {
      const existing = await db.query<{ id: string }>('SELECT id FROM refunds WHERE provider_refund_id = $1', [remote.id]);
      if (existing.rows[0]) return existing.rows[0].id; // provider idempotency returned the same refund
      const p = await intentFor(db, actor, intentId, true);
      if (input.amountMinor > p.amount_minor - p.refunded_minor)
        throw new AppError(
          422,
          'REFUND_EXCEEDS_PAYMENT',
          'Another refund was issued at the same time; the remaining amount is smaller now.',
        );
      const { rows } = await db.query<{ id: string }>(
        `INSERT INTO refunds (payment_intent_id, amount_minor, reason, status, provider_refund_id, created_by) VALUES ($1, $2, $3, 'pending', $4, $5) RETURNING id`,
        [p.id, input.amountMinor, input.reason, remote.id, actor.actorId],
      );
      await recordAudit(db, actor, {
        action: 'refund.created',
        entityType: 'refund',
        entityId: rows[0]!.id,
        after: { intentId, amountMinor: input.amountMinor, reason: input.reason },
      });
      if (remote.status === 'succeeded') await completeRefund(db, rows[0]!.id, actor.actorId);
      return rows[0]!.id;
    });
    await enqueueSimulatedWebhooks(remote.events);
    const { rows } = await pool.query(
      'SELECT id, payment_intent_id, amount_minor, status, provider_refund_id, reason, created_at FROM refunds WHERE id = $1',
      [refund],
    );
    const r = rows[0];
    return {
      id: r.id,
      paymentIntentId: r.payment_intent_id,
      amount: money(r.amount_minor, pre.currency),
      status: r.status,
      providerRefundId: r.provider_refund_id,
      reason: r.reason,
      createdAt: r.created_at,
    };
  },
};

/** Posts a refund to the ledger exactly once (status check under lock). Used by the API and the webhook. */
export async function completeRefund(db: pg.PoolClient, refundId: string, actorId: string | null) {
  const { rows } = await db.query<{ id: string; status: string; amount_minor: number; payment_intent_id: string }>(
    'SELECT * FROM refunds WHERE id = $1 FOR UPDATE',
    [refundId],
  );
  const r = rows[0]!;
  if (r.status !== 'pending') return false;
  const { rows: ps } = await db.query<IntentRow>('SELECT * FROM payment_intents WHERE id = $1 FOR UPDATE', [r.payment_intent_id]);
  const p = ps[0]!;
  const clearing = await systemAccount(db, 'provider_clearing', p.currency);
  const locked = await lockAccounts(db, [p.account_id, clearing.id]);
  if ((await availableMinor(db, locked.get(p.account_id)!)) < r.amount_minor)
    throw new AppError(422, 'INSUFFICIENT_FUNDS', 'The wallet no longer holds enough money for this refund.');
  const journalId = await postJournal(db, {
    type: 'refund',
    currency: p.currency,
    description: `Refund of top-up ${p.id}`,
    createdBy: actorId,
    postings: [
      { accountId: p.account_id, direction: 'debit', amountMinor: r.amount_minor },
      { accountId: clearing.id, direction: 'credit', amountMinor: r.amount_minor },
    ],
  });
  await db.query(`UPDATE refunds SET status = 'succeeded', journal_id = $2, updated_at = now() WHERE id = $1`, [r.id, journalId]);
  await db.query('UPDATE payment_intents SET refunded_minor = refunded_minor + $2, updated_at = now() WHERE id = $1', [
    p.id,
    r.amount_minor,
  ]);
  await emit(db, 'refund.succeeded', { refundId: r.id });
  await queueNotification(db, {
    userId: p.owner_id,
    channel: 'email',
    template: 'refund.succeeded',
    subject: 'Refund issued (test mode)',
    body: `${formatMinor(r.amount_minor)} ${p.currency} from your top-up was refunded to your card (simulated).`,
    dedupeKey: `refund:${r.id}`,
  });
  return true;
}
