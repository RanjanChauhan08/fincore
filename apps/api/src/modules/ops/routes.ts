/** Operations back office: customers, ledger, risk, settlements, reconciliation, reports, audit, jobs. */
import { Router } from 'express';
import { z } from 'zod';
import { pool } from '../../db/pool.js';
import { withTransaction } from '../../db/tx.js';
import { retryFailedJob } from '../../jobs/failed-jobs.js';
import { recordAudit } from '../../lib/audit.js';
import { actor } from '../../lib/context.js';
import { AppError, notFound } from '../../lib/errors.js';
import { callEngine } from '../../lib/finance-engine.js';
import { sendData, sendPage } from '../../lib/http.js';
import { ledgerInvariants } from '../../lib/ledger.js';
import { CURRENCIES, formatMinor, money } from '../../lib/money.js';
import { pageQuerySchema } from '../../lib/pagination.js';
import { requirePermission, requireRecentReauth } from '../../middleware/auth.js';
import { validate } from '../../middleware/validate.js';
import { paymentService } from '../payments/service.js';
import { transferService } from '../transfers/service.js';
import { walletService } from '../wallets/service.js';
import { getRun, listRuns, runReconciliation } from './reconciliation.js';
import { runRiskScan } from './risk.js';
import { listSettlements, retrySettlement, runSettlement } from './settlements.js';

const uuid = z.string().uuid();
export const opsRoutes = Router();

// ---- customers
opsRoutes.get(
  '/customers',
  requirePermission('customers:read'),
  validate({ query: z.object({ q: z.string().trim().max(100).optional() }) }),
  async (req, res) => {
    const { q } = req.valid.query as { q?: string };
    const { rows } = await pool.query(
      `SELECT u.id, u.email, u.full_name AS name, u.disabled_at, p.kyc_status, p.risk_tier,
            (SELECT count(*)::int FROM risk_alerts r WHERE r.user_id = u.id AND r.status = 'open') AS open_alerts
       FROM users u LEFT JOIN customer_profiles p ON p.user_id = u.id
      WHERE u.role = 'customer' AND ($1::text IS NULL OR u.email ILIKE '%' || $1 || '%' OR u.full_name ILIKE '%' || $1 || '%')
      ORDER BY u.full_name LIMIT 50`,
      [q || null],
    );
    sendData(res, rows);
  },
);
opsRoutes.get(
  '/customers/:userId',
  requirePermission('customers:read'),
  validate({ params: z.object({ userId: uuid }) }),
  async (req, res) => {
    const { rows } = await pool.query(
      `SELECT u.id, u.email, u.full_name AS name, u.phone, u.created_at, p.kyc_status, p.risk_tier, p.city FROM users u
       LEFT JOIN customer_profiles p ON p.user_id = u.id WHERE u.id = $1 AND u.role = 'customer'`,
      [req.params.userId],
    );
    if (!rows[0]) throw notFound('Customer');
    const a = actor(req);
    const [wallets, transfers] = await Promise.all([
      walletService.list(a, rows[0].id),
      transferService.list(a, { limit: 20, all: true, userId: rows[0].id }),
    ]);
    // Support sees a masked phone number; it is not needed to resolve most cases.
    sendData(res, {
      ...rows[0],
      phone: rows[0].phone ? rows[0].phone.replace(/^(\+\d{2})\d+(\d{2})$/, '$1******$2') : null,
      wallets,
      recentTransfers: transfers.items,
    });
  },
);

opsRoutes.get(
  '/transfers',
  requirePermission('transfers:read_all'),
  validate({
    query: pageQuerySchema.extend({ status: z.enum(['pending_confirmation', 'completed', 'failed', 'cancelled', 'reversed']).optional() }),
  }),
  async (req, res) => {
    const page = await transferService.list(actor(req), { ...(req.valid.query as { limit: number }), all: true });
    sendPage(res, page.items, page.nextCursor);
  },
);
opsRoutes.get('/payments', requirePermission('transfers:read_all'), validate({ query: pageQuerySchema }), async (req, res) => {
  const page = await paymentService.list(actor(req), { ...(req.valid.query as { limit: number }), all: true });
  sendPage(res, page.items, page.nextCursor);
});

// ---- ledger
opsRoutes.get('/ledger/trial-balance', requirePermission('ledger:read'), async (_req, res) => {
  const { rows } = await pool.query<{ kind: string; type: string; currency: string; accounts: number; balance: string }>(
    `SELECT kind, type, currency, count(*)::int AS accounts, sum(balance_minor) AS balance FROM ledger_accounts GROUP BY kind, type, currency ORDER BY currency, kind`,
  );
  sendData(res, {
    accounts: rows.map((r) => ({ kind: r.kind, type: r.type, accounts: r.accounts, balance: money(Number(r.balance), r.currency) })),
    invariants: await ledgerInvariants(pool),
  });
});
opsRoutes.get(
  '/ledger/journals/:journalId',
  requirePermission('ledger:read'),
  validate({ params: z.object({ journalId: uuid }) }),
  async (req, res) => {
    const j = await pool.query('SELECT * FROM journal_transactions WHERE id = $1', [req.params.journalId]);
    if (!j.rows[0]) throw notFound('Journal');
    const e = await pool.query(
      `SELECT e.id, e.direction, e.amount_minor, e.currency, a.account_number, a.kind FROM ledger_entries e JOIN ledger_accounts a ON a.id = e.account_id WHERE e.journal_id = $1 ORDER BY e.id`,
      [req.params.journalId],
    );
    sendData(res, {
      ...j.rows[0],
      entries: e.rows.map((r) => ({
        id: String(r.id),
        account: r.account_number,
        kind: r.kind,
        direction: r.direction,
        ...money(Number(r.amount_minor), r.currency),
      })),
    });
  },
);

const freezeSchema = z.object({ reason: z.string().trim().min(5).max(200) });
for (const [path, status] of [
  ['freeze', 'frozen'],
  ['unfreeze', 'active'],
] as const) {
  opsRoutes.post(
    `/wallets/:walletId/${path}`,
    requirePermission('accounts:freeze'),
    requireRecentReauth,
    validate({ params: z.object({ walletId: uuid }), body: freezeSchema }),
    async (req, res) => {
      const a = actor(req);
      const reason = (req.valid.body as { reason: string }).reason;
      const wallet = await withTransaction(async (db) => {
        const { rows } = await db.query(
          `UPDATE ledger_accounts SET status = $2 WHERE id = $1 AND kind = 'customer_wallet' AND status <> 'closed' RETURNING *`,
          [req.params.walletId, status],
        );
        if (!rows[0]) throw notFound('Wallet');
        await recordAudit(db, a, {
          action: `wallet.${path}`,
          entityType: 'wallet',
          entityId: req.params.walletId as string,
          after: { status, reason },
        });
        return rows[0];
      });
      sendData(res, { id: wallet.id, accountNumber: wallet.account_number, status: wallet.status });
    },
  );
}

// ---- risk
opsRoutes.post(
  '/risk/scan',
  requirePermission('risk:manage'),
  validate({ body: z.object({ hours: z.number().int().min(1).max(720).default(24) }) }),
  async (req, res) => {
    const a = actor(req);
    sendData(res, await runRiskScan({ hours: (req.valid.body as { hours: number }).hours, subject: a.actorId, requestId: a.requestId }));
  },
);
opsRoutes.get(
  '/risk/alerts',
  requirePermission('risk:read'),
  validate({ query: z.object({ status: z.enum(['open', 'acknowledged', 'dismissed', 'escalated']).optional() }) }),
  async (req, res) => {
    const { status } = req.valid.query as { status?: string };
    const { rows } = await pool.query(
      `SELECT r.id, r.rule, r.severity, r.score, r.reason, r.details, r.status, r.review_note, r.created_at, r.reviewed_at, u.id AS user_id, u.full_name AS customer_name
       FROM risk_alerts r LEFT JOIN users u ON u.id = r.user_id WHERE ($1::text IS NULL OR r.status = $1) ORDER BY r.created_at DESC LIMIT 200`,
      [status ?? null],
    );
    sendData(res, { alerts: rows, disclaimer: 'Risk scores are decision support for analysts, not proof of fraud.' });
  },
);
opsRoutes.patch(
  '/risk/alerts/:alertId',
  requirePermission('risk:manage'),
  validate({
    params: z.object({ alertId: uuid }),
    body: z.object({ status: z.enum(['acknowledged', 'dismissed', 'escalated']), note: z.string().trim().min(3).max(500) }),
  }),
  async (req, res) => {
    const a = actor(req);
    const body = req.valid.body as { status: string; note: string };
    const updated = await withTransaction(async (db) => {
      const { rows } = await db.query(
        `UPDATE risk_alerts SET status = $2, review_note = $3, reviewed_by = $4, reviewed_at = now() WHERE id = $1 RETURNING *`,
        [req.params.alertId, body.status, body.note, a.actorId],
      );
      if (!rows[0]) throw notFound('Alert');
      await recordAudit(db, a, {
        action: 'risk_alert.reviewed',
        entityType: 'risk_alert',
        entityId: req.params.alertId as string,
        after: body,
      });
      return rows[0];
    });
    sendData(res, updated);
  },
);

// ---- settlements & reconciliation
opsRoutes.get('/settlements', requirePermission('ledger:read'), async (_req, res) => sendData(res, await listSettlements()));
opsRoutes.post(
  '/settlements',
  requirePermission('settlements:run'),
  validate({ body: z.object({ currency: z.enum(CURRENCIES).default('INR'), simulateFailure: z.boolean().default(false) }) }),
  async (req, res) => {
    const body = req.valid.body as { currency: string; simulateFailure: boolean };
    sendData(res, await runSettlement(actor(req), body.currency, body.simulateFailure), 201);
  },
);
opsRoutes.post(
  '/settlements/:settlementId/retry',
  requirePermission('settlements:run'),
  validate({ params: z.object({ settlementId: uuid }) }),
  async (req, res) => sendData(res, await retrySettlement(actor(req), req.params.settlementId as string)),
);
opsRoutes.get('/reconciliation/runs', requirePermission('reconciliation:run'), async (_req, res) => sendData(res, await listRuns()));
opsRoutes.post(
  '/reconciliation/runs',
  requirePermission('reconciliation:run'),
  validate({ body: z.object({ currency: z.enum(CURRENCIES).default('INR') }) }),
  async (req, res) => sendData(res, await runReconciliation(actor(req), (req.valid.body as { currency: string }).currency), 201),
);
opsRoutes.get(
  '/reconciliation/runs/:runId',
  requirePermission('reconciliation:run'),
  validate({ params: z.object({ runId: uuid }) }),
  async (req, res) => sendData(res, await getRun(req.params.runId as string)),
);

// ---- reports
opsRoutes.get('/reports/summary', requirePermission('reports:read'), async (req, res) => {
  const [transfers, wallets, fees, alerts, disputes, invariants, recent] = await Promise.all([
    pool.query(
      `SELECT status, currency, count(*)::int AS n, coalesce(sum(amount_minor), 0) AS volume FROM transfers GROUP BY status, currency ORDER BY status`,
    ),
    pool.query(
      `SELECT currency, count(*)::int AS n, sum(balance_minor) AS total FROM ledger_accounts WHERE kind = 'customer_wallet' GROUP BY currency`,
    ),
    pool.query(`SELECT currency, balance_minor FROM ledger_accounts WHERE kind = 'fee_revenue'`),
    pool.query(`SELECT severity, count(*)::int AS n FROM risk_alerts WHERE status = 'open' GROUP BY severity`),
    pool.query(`SELECT status, count(*)::int AS n FROM disputes GROUP BY status`),
    ledgerInvariants(pool),
    pool.query<{ id: string; owner_id: string; amount_minor: number; currency: string; created_at: Date; type: string }>(
      `SELECT id, owner_id, amount_minor, currency, created_at, 'transfer_out' AS type FROM transfers WHERE status = 'completed' AND created_at > now() - interval '24 hours'
       UNION ALL SELECT id, owner_id, amount_minor, currency, created_at, 'topup' FROM payment_intents WHERE status = 'succeeded' AND created_at > now() - interval '24 hours' LIMIT 20000`,
    ),
  ]);
  let engine: unknown = null;
  try {
    engine = await callEngine(
      '/v1/reports/operations',
      {
        transactions: recent.rows.map((r) => ({
          id: r.id,
          userId: r.owner_id,
          type: r.type,
          amount: formatMinor(r.amount_minor),
          currency: r.currency,
          createdAt: r.created_at.toISOString(),
        })),
      },
      req.auth!.userId,
      req.requestId,
    );
  } catch {
    engine = { unavailable: true }; // the rest of the report does not depend on the engine
  }
  sendData(res, {
    transfersByStatus: transfers.rows.map((r) => ({ status: r.status, count: r.n, volume: money(Number(r.volume), r.currency) })),
    walletLiabilities: wallets.rows.map((r) => ({ wallets: r.n, total: money(Number(r.total), r.currency) })),
    feeRevenue: fees.rows.map((r) => money(Number(r.balance_minor), r.currency)),
    openAlerts: alerts.rows,
    disputes: disputes.rows,
    ledger: invariants,
    last24h: engine,
    simulated: true,
  });
});

// ---- audit & jobs
opsRoutes.get(
  '/audit',
  requirePermission('audit:read'),
  validate({
    query: z.object({
      entityType: z.string().max(40).optional(),
      entityId: z.string().max(80).optional(),
      before: z.coerce.number().int().positive().optional(),
      limit: z.coerce.number().int().min(1).max(200).default(50),
    }),
  }),
  async (req, res) => {
    const q = req.valid.query as { entityType?: string; entityId?: string; before?: number; limit: number };
    const { rows } = await pool.query(
      `SELECT a.id, a.action, a.entity_type, a.entity_id, a.before, a.after, a.actor_role, a.request_id, a.created_at, u.full_name AS actor_name
       FROM audit_events a LEFT JOIN users u ON u.id = a.actor_id
      WHERE ($1::text IS NULL OR a.entity_type = $1) AND ($2::text IS NULL OR a.entity_id = $2) AND ($3::bigint IS NULL OR a.id < $3)
      ORDER BY a.id DESC LIMIT $4`,
      [q.entityType ?? null, q.entityId ?? null, q.before ?? null, q.limit],
    );
    sendData(
      res,
      rows.map((r) => ({ ...r, id: String(r.id) })),
    );
  },
);
opsRoutes.get('/failed-jobs', requirePermission('jobs:manage'), async (_req, res) => {
  const { rows } = await pool.query(
    'SELECT id, queue, job_id, job_name, error, attempts, failed_at, retried_at FROM failed_jobs ORDER BY failed_at DESC LIMIT 100',
  );
  sendData(res, rows);
});
opsRoutes.post(
  '/failed-jobs/:jobId/retry',
  requirePermission('jobs:manage'),
  validate({ params: z.object({ jobId: uuid }) }),
  async (req, res) => {
    const result = await retryFailedJob(req.params.jobId as string);
    if (!result) throw notFound('Failed job');
    await recordAudit(pool, actor(req), {
      action: 'job.retried',
      entityType: 'failed_job',
      entityId: req.params.jobId as string,
      after: result,
    });
    sendData(res, result);
  },
);

// ---- platform admin: users
opsRoutes.get('/users', requirePermission('users:manage'), async (_req, res) => {
  const { rows } = await pool.query(
    'SELECT id, email, full_name AS name, role, mfa_enabled, disabled_at, locked_until, created_at FROM users ORDER BY role, full_name',
  );
  sendData(res, rows);
});
opsRoutes.patch(
  '/users/:userId',
  requirePermission('users:manage'),
  requireRecentReauth,
  validate({
    params: z.object({ userId: uuid }),
    body: z
      .object({
        role: z.enum(['customer', 'support_agent', 'operations_analyst', 'finance_admin', 'platform_admin']).optional(),
        disabled: z.boolean().optional(),
        unlock: z.boolean().optional(),
      })
      .refine((v) => Object.keys(v).length > 0, 'Nothing to change.'),
  }),
  async (req, res) => {
    const a = actor(req);
    const body = req.valid.body as { role?: string; disabled?: boolean; unlock?: boolean };
    if (req.params.userId === a.actorId && (body.disabled || (body.role && body.role !== a.role)))
      throw new AppError(422, 'CANNOT_CHANGE_SELF', 'You cannot disable yourself or change your own role.');
    const updated = await withTransaction(async (db) => {
      const before = await db.query('SELECT role, disabled_at FROM users WHERE id = $1 FOR UPDATE', [req.params.userId]);
      if (!before.rows[0]) throw notFound('User');
      const { rows } = await db.query(
        `UPDATE users SET role = coalesce($2, role), mfa_enabled = mfa_enabled OR coalesce($2, role) <> 'customer',
              disabled_at = CASE WHEN $3::boolean IS NULL THEN disabled_at WHEN $3 THEN coalesce(disabled_at, now()) ELSE NULL END,
              locked_until = CASE WHEN $4 THEN NULL ELSE locked_until END, failed_logins = CASE WHEN $4 THEN 0 ELSE failed_logins END
        WHERE id = $1 RETURNING id, email, full_name AS name, role, mfa_enabled, disabled_at`,
        [req.params.userId, body.role ?? null, body.disabled ?? null, body.unlock ?? false],
      );
      if (body.disabled || body.role)
        await db.query(`UPDATE sessions SET revoked_at = now(), revoke_reason = 'admin_change' WHERE user_id = $1 AND revoked_at IS NULL`, [
          req.params.userId,
        ]);
      await recordAudit(db, a, {
        action: 'user.updated',
        entityType: 'user',
        entityId: req.params.userId as string,
        before: before.rows[0],
        after: body,
      });
      return rows[0];
    });
    sendData(res, updated);
  },
);
