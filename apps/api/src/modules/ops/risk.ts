import { pool } from '../../db/pool.js';
import { callEngine } from '../../lib/finance-engine.js';
import { formatMinor } from '../../lib/money.js';

interface RiskResult {
  userId: string;
  score: number;
  severity: 'low' | 'medium' | 'high';
  flags: { rule: string; score: number; reason: string; transactionId?: string }[];
}

/**
 * Sends recent activity to the finance engine and stores its flags as alerts. dedupe_key =
 * rule + customer + day, so re-running a scan (or the per-transfer job retrying) never duplicates.
 * Alerts are for analysts to review; nothing here blocks a customer or moves money.
 */
export async function runRiskScan(opts: { userId?: string; hours?: number; requestId?: string; subject: string }) {
  const hours = opts.hours ?? 24;
  const params: unknown[] = [hours];
  const userFilter = opts.userId ? `AND x.user_id = $${params.push(opts.userId)}` : '';
  const { rows } = await pool.query<{
    id: string;
    user_id: string;
    type: string;
    amount_minor: number;
    currency: string;
    created_at: Date;
    beneficiary_added_at: Date | null;
  }>(
    `SELECT * FROM (
       SELECT t.id, t.owner_id AS user_id, 'transfer_out' AS type, t.amount_minor, t.currency, t.created_at, b.created_at AS beneficiary_added_at
         FROM transfers t LEFT JOIN beneficiaries b ON b.id = t.beneficiary_id
        WHERE t.status IN ('completed', 'pending_confirmation', 'reversed')
       UNION ALL
       SELECT p.id, p.owner_id, 'topup', p.amount_minor, p.currency, p.created_at, NULL FROM payment_intents p WHERE p.status = 'succeeded'
     ) x WHERE x.created_at > now() - make_interval(hours => $1) ${userFilter} ORDER BY x.created_at LIMIT 50000`,
    params,
  );
  const transactions = rows.map((r) => ({
    id: r.id,
    userId: r.user_id,
    type: r.type,
    amount: formatMinor(r.amount_minor),
    currency: r.currency,
    createdAt: r.created_at.toISOString(),
    beneficiaryAddedAt: r.beneficiary_added_at?.toISOString() ?? null,
  }));
  if (!transactions.length) return { evaluated: 0, alertsCreated: 0, results: [] as RiskResult[] };
  const data = await callEngine<{ results: RiskResult[]; evaluated: number; disclaimer: string }>(
    '/v1/risk/score',
    { transactions },
    opts.subject,
    opts.requestId,
  );
  const day = new Date().toISOString().slice(0, 10);
  let created = 0;
  for (const r of data.results)
    for (const f of r.flags) {
      const res = await pool.query(
        `INSERT INTO risk_alerts (user_id, rule, severity, score, reason, details, dedupe_key) VALUES ($1, $2, $3, $4, $5, $6, $7) ON CONFLICT (dedupe_key) DO NOTHING`,
        [
          r.userId,
          f.rule,
          r.severity,
          f.score,
          f.reason,
          JSON.stringify({ customerScore: r.score, transactionId: f.transactionId ?? null }),
          `${f.rule}:${r.userId}:${day}`,
        ],
      );
      created += res.rowCount ?? 0;
    }
  return { evaluated: data.evaluated, alertsCreated: created, results: data.results, disclaimer: data.disclaimer };
}
