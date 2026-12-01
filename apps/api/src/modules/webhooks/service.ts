/**
 * Provider webhook processing. Guarantees:
 *  - Only correctly signed, fresh requests are processed (providers/signature.ts).
 *  - Each provider event id is applied at most once: provider_events has UNIQUE (provider, event id),
 *    and the insert happens in the same transaction as the ledger posting. A duplicate delivery,
 *    even one arriving concurrently, finds the row and changes nothing.
 *  - A payment is credited at most once: the intent row is locked and its status checked, and
 *    payment_intents.journal_id is UNIQUE.
 *  - An event that disagrees with our records (e.g. a different amount) is flagged for operations,
 *    never "fixed" automatically.
 */
import type pg from 'pg';
import { withTransaction } from '../../db/tx.js';
import { recordAudit } from '../../lib/audit.js';
import { lockAccounts, postJournal, systemAccount } from '../../lib/ledger.js';
import { logger } from '../../lib/logger.js';
import { webhookEvents } from '../../lib/metrics.js';
import { formatMinor } from '../../lib/money.js';
import { queueNotification } from '../../lib/notify.js';
import { emit } from '../../lib/outbox.js';
import type { ProviderEvent } from '../../providers/types.js';
import { completeRefund, type IntentRow } from '../payments/service.js';

type Outcome = { outcome: 'applied' | 'ignored' | 'flagged'; detail: string };

async function raiseAlert(
  db: pg.PoolClient,
  userId: string | null,
  rule: string,
  reason: string,
  details: Record<string, unknown>,
  dedupe: string,
) {
  await db.query(
    `INSERT INTO risk_alerts (user_id, rule, severity, score, reason, details, dedupe_key) VALUES ($1, $2, 'high', 90, $3, $4, $5) ON CONFLICT (dedupe_key) DO NOTHING`,
    [userId, rule, reason, JSON.stringify(details), dedupe],
  );
}

async function onPaymentSucceeded(db: pg.PoolClient, evt: ProviderEvent): Promise<Outcome> {
  const obj = evt.data.object;
  const { rows } = await db.query<IntentRow>('SELECT * FROM payment_intents WHERE provider_intent_id = $1 FOR UPDATE', [obj.id]);
  const p = rows[0];
  if (!p) {
    await raiseAlert(
      db,
      null,
      'provider_unknown_payment',
      `Provider reported payment ${obj.id} that FinCore has no record of.`,
      { event: evt.id },
      `unknown:${obj.id}`,
    );
    return { outcome: 'flagged', detail: 'unknown payment intent' };
  }
  if (p.status === 'succeeded') return { outcome: 'ignored', detail: 'already credited' };
  if (p.status !== 'processing' && p.status !== 'requires_confirmation') return { outcome: 'ignored', detail: `intent is ${p.status}` };
  if (obj.amount !== p.amount_minor || obj.currency.toUpperCase() !== p.currency) {
    await raiseAlert(
      db,
      p.owner_id,
      'provider_amount_mismatch',
      `Provider reported ${formatMinor(obj.amount)} ${obj.currency} for a ${formatMinor(p.amount_minor)} ${p.currency} payment. Not credited; needs review.`,
      { event: evt.id, intentId: p.id, providerAmountMinor: obj.amount, expectedMinor: p.amount_minor },
      `mismatch:${p.id}`,
    );
    return { outcome: 'flagged', detail: 'amount mismatch' };
  }
  const clearing = await systemAccount(db, 'provider_clearing', p.currency);
  await lockAccounts(db, [p.account_id, clearing.id]);
  const journalId = await postJournal(db, {
    type: 'topup',
    currency: p.currency,
    description: `Card top-up ${p.provider_intent_id}`,
    postings: [
      { accountId: clearing.id, direction: 'debit', amountMinor: p.amount_minor },
      { accountId: p.account_id, direction: 'credit', amountMinor: p.amount_minor },
    ],
  });
  await db.query(`UPDATE payment_intents SET status = 'succeeded', journal_id = $2, updated_at = now() WHERE id = $1`, [p.id, journalId]);
  await recordAudit(
    db,
    { actorId: null, actorRole: 'provider' },
    { action: 'payment_intent.succeeded', entityType: 'payment_intent', entityId: p.id, after: { event: evt.id, journalId } },
  );
  await emit(db, 'topup.succeeded', { intentId: p.id, userId: p.owner_id });
  await queueNotification(db, {
    userId: p.owner_id,
    channel: 'email',
    template: 'topup.succeeded',
    subject: 'Top-up received (test mode)',
    body: `${formatMinor(p.amount_minor)} ${p.currency} was added to your wallet (simulated funds).`,
    dedupeKey: `topup:${p.id}`,
  });
  return { outcome: 'applied', detail: `credited ${p.amount_minor}` };
}

async function onPaymentFailed(db: pg.PoolClient, evt: ProviderEvent): Promise<Outcome> {
  const { rowCount } = await db.query(
    `UPDATE payment_intents SET status = 'failed', failure_reason = $2, updated_at = now()
      WHERE provider_intent_id = $1 AND status IN ('requires_confirmation', 'processing')`,
    [evt.data.object.id, evt.data.object.failure_reason ?? 'payment_failed'],
  );
  return rowCount ? { outcome: 'applied', detail: 'marked failed' } : { outcome: 'ignored', detail: 'not in a pending state' };
}

async function onRefund(db: pg.PoolClient, evt: ProviderEvent, succeeded: boolean): Promise<Outcome> {
  const { rows } = await db.query<{ id: string; status: string }>('SELECT id, status FROM refunds WHERE provider_refund_id = $1', [
    evt.data.object.id,
  ]);
  if (!rows[0]) return { outcome: 'ignored', detail: 'unknown refund (may still be in flight)' };
  if (!succeeded) {
    const res = await db.query(`UPDATE refunds SET status = 'failed', updated_at = now() WHERE id = $1 AND status = 'pending'`, [
      rows[0].id,
    ]);
    return { outcome: res.rowCount ? 'applied' : 'ignored', detail: 'refund failed' };
  }
  return (await completeRefund(db, rows[0].id, null))
    ? { outcome: 'applied', detail: 'refund posted' }
    : { outcome: 'ignored', detail: 'refund already posted' };
}

export async function processProviderEvent(providerName: string, evt: ProviderEvent) {
  const result = await withTransaction(async (db) => {
    const inserted = await db.query<{ id: number }>(
      `INSERT INTO provider_events (provider, provider_event_id, type, object_id, payload) VALUES ($1, $2, $3, $4, $5)
       ON CONFLICT (provider, provider_event_id) DO NOTHING RETURNING id`,
      [providerName, evt.id, evt.type, evt.data?.object?.id ?? null, JSON.stringify(evt)],
    );
    if (!inserted.rows[0]) return { duplicate: true as const };
    let outcome: Outcome;
    switch (evt.type) {
      case 'payment_intent.succeeded':
        outcome = await onPaymentSucceeded(db, evt);
        break;
      case 'payment_intent.payment_failed':
        outcome = await onPaymentFailed(db, evt);
        break;
      case 'refund.succeeded':
        outcome = await onRefund(db, evt, true);
        break;
      case 'refund.failed':
        outcome = await onRefund(db, evt, false);
        break;
      default:
        outcome = { outcome: 'ignored', detail: 'event type not handled' };
    }
    await db.query('UPDATE provider_events SET processed_at = now(), outcome = $2, detail = $3 WHERE id = $1', [
      inserted.rows[0].id,
      outcome.outcome,
      outcome.detail,
    ]);
    return { duplicate: false as const, ...outcome };
  });
  webhookEvents.inc({ outcome: result.duplicate ? 'duplicate' : result.outcome });
  logger.info(
    { event: evt.id, type: evt.type, duplicate: result.duplicate, outcome: 'outcome' in result ? result.outcome : undefined },
    'provider event',
  );
  return result;
}
