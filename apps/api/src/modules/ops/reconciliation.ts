import { pool } from '../../db/pool.js';
import { withTransaction } from '../../db/tx.js';
import { recordAudit } from '../../lib/audit.js';
import type { Actor } from '../../lib/context.js';
import { notFound } from '../../lib/errors.js';
import { callEngine } from '../../lib/finance-engine.js';
import { formatMinor, money, parseAmount } from '../../lib/money.js';
import { provider } from '../../providers/index.js';

interface ReconResult {
  providerTotal: string;
  ledgerTotal: string;
  difference: string;
  summary: Record<string, number>;
  clean: boolean;
  items: { kind: string; ref: string; [k: string]: unknown }[];
}

const ledgerStatus = (s: string) => (s === 'requires_confirmation' ? 'pending' : s === 'canceled' ? 'failed' : s);

/** Compares the provider's records with ours using the finance engine, and stores the result. */
export async function runReconciliation(actor: Actor, currency: string) {
  const providerRecords = await provider.intentRecords(currency);
  const { rows } = await pool.query<{ provider_intent_id: string; amount_minor: number; status: string }>(
    'SELECT provider_intent_id, amount_minor, status FROM payment_intents WHERE currency = $1 AND provider = $2',
    [currency, provider.name],
  );
  const result = await callEngine<ReconResult>(
    '/v1/reconcile',
    {
      currency,
      provider: providerRecords.map((r) => ({ ref: r.ref, amount: formatMinor(r.amountMinor), status: r.status })),
      ledger: rows.map((r) => ({ ref: r.provider_intent_id, amount: formatMinor(r.amount_minor), status: ledgerStatus(r.status) })),
    },
    actor.actorId,
    actor.requestId,
  );
  const runId = await withTransaction(async (db) => {
    const run = await db.query<{ id: string }>(
      `INSERT INTO reconciliation_runs (provider, currency, clean, summary, provider_total_minor, ledger_total_minor, created_by)
       VALUES ($1, $2, $3, $4, $5, $6, $7) RETURNING id`,
      [
        provider.name,
        currency,
        result.clean,
        JSON.stringify(result.summary),
        parseAmount(result.providerTotal),
        parseAmount(result.ledgerTotal),
        actor.actorId,
      ],
    );
    const exceptions = result.items.filter((i) => i.kind !== 'matched');
    for (const item of result.items) {
      const { kind, ref, ...details } = item;
      await db.query('INSERT INTO reconciliation_items (run_id, kind, ref, details) VALUES ($1, $2, $3, $4)', [
        run.rows[0]!.id,
        kind,
        ref,
        JSON.stringify(details),
      ]);
    }
    await recordAudit(db, actor, {
      action: 'reconciliation.run',
      entityType: 'reconciliation_run',
      entityId: run.rows[0]!.id,
      after: { clean: result.clean, exceptions: exceptions.length },
    });
    return run.rows[0]!.id;
  });
  return getRun(runId);
}

export async function getRun(id: string) {
  const { rows } = await pool.query('SELECT * FROM reconciliation_runs WHERE id = $1', [id]);
  if (!rows[0]) throw notFound('Reconciliation run');
  const items = await pool.query('SELECT kind, ref, details FROM reconciliation_items WHERE run_id = $1 ORDER BY (kind = $2), kind, ref', [
    id,
    'matched',
  ]);
  const r = rows[0];
  return {
    id: r.id,
    provider: r.provider,
    currency: r.currency,
    clean: r.clean,
    summary: r.summary,
    providerTotal: money(Number(r.provider_total_minor), r.currency),
    ledgerTotal: money(Number(r.ledger_total_minor), r.currency),
    createdAt: r.created_at,
    items: items.rows,
  };
}

export async function listRuns() {
  const { rows } = await pool.query(
    'SELECT id, provider, currency, clean, summary, created_at FROM reconciliation_runs ORDER BY created_at DESC LIMIT 50',
  );
  return rows;
}
