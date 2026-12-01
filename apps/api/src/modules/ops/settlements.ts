/**
 * Settlement: the provider pays the top-ups it collected into the platform's bank account.
 *   1. Reserve: lock unsettled succeeded payments (SKIP LOCKED) and create a pending settlement.
 *   2. Ask the provider to pay out, keyed by the settlement id (retry-safe).
 *   3. Settled -> post settlement_bank DR / provider_clearing CR. Failed -> release the payments so
 *      the next run picks them up, record why, and alert operations. No ledger entry is written for a
 *      failed payout, so the ledger never shows money that did not arrive.
 * A settlement stuck in "pending" (process died between steps) is finished by retrySettlement.
 */
import { pool } from '../../db/pool.js';
import { withTransaction } from '../../db/tx.js';
import { recordAudit } from '../../lib/audit.js';
import type { Actor } from '../../lib/context.js';
import { AppError, notFound } from '../../lib/errors.js';
import { lockAccounts, postJournal, systemAccount } from '../../lib/ledger.js';
import { formatMinor, money } from '../../lib/money.js';
import { provider } from '../../providers/index.js';

interface SettlementRow {
  id: string;
  provider: string;
  provider_settlement_id: string;
  currency: string;
  amount_minor: number;
  item_count: number;
  status: 'pending' | 'settled' | 'failed';
  failure_reason: string | null;
  journal_id: string | null;
  created_at: Date;
  closed_at: Date | null;
}

export const presentSettlement = (s: SettlementRow) => ({
  id: s.id,
  provider: s.provider,
  providerSettlementId: s.provider_settlement_id,
  amount: money(s.amount_minor, s.currency),
  itemCount: s.item_count,
  status: s.status,
  failureReason: s.failure_reason,
  journalId: s.journal_id,
  createdAt: s.created_at,
  closedAt: s.closed_at,
});

async function finish(actor: Actor, settlementId: string, simulateFailure: boolean) {
  const s0 = (await pool.query<SettlementRow>('SELECT * FROM settlements WHERE id = $1', [settlementId])).rows[0]!;
  const payout = await provider.payout({ amountMinor: s0.amount_minor, currency: s0.currency, idempotencyKey: s0.id, simulateFailure });
  return withTransaction(async (db) => {
    const { rows } = await db.query<SettlementRow>('SELECT * FROM settlements WHERE id = $1 FOR UPDATE', [settlementId]);
    const s = rows[0]!;
    if (s.status !== 'pending') return presentSettlement(s); // already finished by another run
    if (payout.status === 'paid') {
      const bank = await systemAccount(db, 'settlement_bank', s.currency);
      const clearing = await systemAccount(db, 'provider_clearing', s.currency);
      await lockAccounts(db, [bank.id, clearing.id]);
      const journalId = await postJournal(db, {
        type: 'settlement',
        currency: s.currency,
        description: `Provider payout ${payout.id}`,
        createdBy: actor.actorId,
        requestId: actor.requestId,
        postings: [
          { accountId: bank.id, direction: 'debit', amountMinor: s.amount_minor },
          { accountId: clearing.id, direction: 'credit', amountMinor: s.amount_minor },
        ],
      });
      await db.query(
        `UPDATE settlements SET status = 'settled', provider_settlement_id = $2, journal_id = $3, closed_at = now() WHERE id = $1`,
        [s.id, payout.id, journalId],
      );
      await recordAudit(db, actor, {
        action: 'settlement.settled',
        entityType: 'settlement',
        entityId: s.id,
        after: { amountMinor: s.amount_minor, journalId },
      });
    } else {
      await db.query(
        `UPDATE settlements SET status = 'failed', provider_settlement_id = $2, failure_reason = $3, closed_at = now() WHERE id = $1`,
        [s.id, payout.id, payout.failureReason ?? 'payout failed'],
      );
      await db.query('UPDATE payment_intents SET settlement_id = NULL WHERE settlement_id = $1', [s.id]);
      await db.query(
        `INSERT INTO risk_alerts (rule, severity, score, reason, details, dedupe_key) VALUES ('settlement_failed', 'high', 80, $1, $2, $3) ON CONFLICT (dedupe_key) DO NOTHING`,
        [
          `Provider payout of ${formatMinor(s.amount_minor)} ${s.currency} failed: ${payout.failureReason}. Payments were released for the next run.`,
          JSON.stringify({ settlementId: s.id }),
          `settlement_failed:${s.id}`,
        ],
      );
      await recordAudit(db, actor, {
        action: 'settlement.failed',
        entityType: 'settlement',
        entityId: s.id,
        after: { reason: payout.failureReason },
      });
    }
    return presentSettlement((await db.query<SettlementRow>('SELECT * FROM settlements WHERE id = $1', [s.id])).rows[0]!);
  });
}

export async function runSettlement(actor: Actor, currency: string, simulateFailure = false) {
  const settlementId = await withTransaction(async (db) => {
    const { rows } = await db.query<{ id: string; amount_minor: number; refunded_minor: number }>(
      `SELECT id, amount_minor, refunded_minor FROM payment_intents WHERE status = 'succeeded' AND settlement_id IS NULL AND currency = $1
        ORDER BY created_at FOR UPDATE SKIP LOCKED`,
      [currency],
    );
    const net = rows.reduce((sum, r) => sum + r.amount_minor - r.refunded_minor, 0);
    if (!rows.length || net <= 0) throw new AppError(422, 'NOTHING_TO_SETTLE', `There are no unsettled ${currency} payments.`);
    const ins = await db.query<{ id: string }>(
      `INSERT INTO settlements (provider, provider_settlement_id, currency, amount_minor, item_count, status, created_by)
       VALUES ($1, 'pending:' || gen_random_uuid(), $2, $3, $4, 'pending', $5) RETURNING id`,
      [provider.name, currency, net, rows.length, actor.actorId],
    );
    await db.query('UPDATE payment_intents SET settlement_id = $1 WHERE id = ANY($2::uuid[])', [ins.rows[0]!.id, rows.map((r) => r.id)]);
    await recordAudit(db, actor, {
      action: 'settlement.started',
      entityType: 'settlement',
      entityId: ins.rows[0]!.id,
      after: { netMinor: net, items: rows.length },
    });
    return ins.rows[0]!.id;
  });
  return finish(actor, settlementId, simulateFailure);
}

export async function retrySettlement(actor: Actor, id: string) {
  const { rows } = await pool.query<SettlementRow>('SELECT * FROM settlements WHERE id = $1', [id]);
  if (!rows[0]) throw notFound('Settlement');
  if (rows[0].status !== 'pending')
    throw new AppError(
      409,
      'INVALID_STATE',
      `Only pending settlements can be retried; this one is ${rows[0].status}. Failed payouts are retried by the next run.`,
    );
  return finish(actor, id, false);
}

export async function listSettlements() {
  const { rows } = await pool.query<SettlementRow>('SELECT * FROM settlements ORDER BY created_at DESC LIMIT 100');
  return rows.map(presentSettlement);
}
