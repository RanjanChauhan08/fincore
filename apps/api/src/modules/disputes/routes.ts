/**
 * Disputes. Customers open them; support agents take them for review; finance admins resolve them.
 * States: open -> under_review -> resolved_customer | resolved_rejected.
 * Concurrency: optimistic. Each change sends the version it read; a stale version gets 409, so two
 * agents cannot silently overwrite each other's decision. (Money movements use row locks instead;
 * see docs/adr/0003-concurrency.md.)
 */
import { Router } from 'express';
import { z } from 'zod';
import { pool } from '../../db/pool.js';
import { withTransaction } from '../../db/tx.js';
import { recordAudit } from '../../lib/audit.js';
import { actor, type Actor } from '../../lib/context.js';
import { AppError, notFound } from '../../lib/errors.js';
import { sendData, sendPage } from '../../lib/http.js';
import { queueNotification } from '../../lib/notify.js';
import { decodeCursor, paginate, pageQuerySchema } from '../../lib/pagination.js';
import { can } from '../../lib/permissions.js';
import { requirePermission, requireRecentReauth } from '../../middleware/auth.js';
import { validate } from '../../middleware/validate.js';
import { transferService } from '../transfers/service.js';

type Status = 'open' | 'under_review' | 'resolved_customer' | 'resolved_rejected';
export const DISPUTE_TRANSITIONS: Record<Status, Status[]> = {
  open: ['under_review'],
  under_review: ['resolved_customer', 'resolved_rejected'],
  resolved_customer: [],
  resolved_rejected: [],
};

const createSchema = z
  .object({
    transferId: z.string().uuid().optional(),
    paymentIntentId: z.string().uuid().optional(),
    reason: z.enum(['unauthorized', 'wrong_amount', 'not_received', 'duplicate', 'other']),
    description: z.string().trim().min(10, 'Describe the problem in at least 10 characters.').max(1000),
  })
  .refine((v) => Boolean(v.transferId) !== Boolean(v.paymentIntentId), {
    message: 'Choose exactly one transfer or payment.',
    path: ['transferId'],
  });
const idParams = z.object({ disputeId: z.string().uuid() });
const reviewSchema = z.object({ version: z.number().int().positive() });
const resolveSchema = z.object({
  version: z.number().int().positive(),
  outcome: z.enum(['customer', 'rejected']),
  note: z.string().trim().min(5).max(1000),
});
const listQuery = pageQuerySchema.extend({ status: z.enum(['open', 'under_review', 'resolved_customer', 'resolved_rejected']).optional() });

interface DisputeRow {
  id: string;
  owner_id: string;
  transfer_id: string | null;
  payment_intent_id: string | null;
  reason: string;
  description: string;
  status: Status;
  assigned_to: string | null;
  resolution_note: string | null;
  version: number;
  created_at: Date;
  updated_at: Date;
  owner_name?: string;
  assignee_name?: string | null;
}

const SELECT = `SELECT d.*, d.created_at::text AS cursor_ts, u.full_name AS owner_name, s.full_name AS assignee_name FROM disputes d JOIN users u ON u.id = d.owner_id LEFT JOIN users s ON s.id = d.assigned_to`;
const present = (d: DisputeRow) => ({
  id: d.id,
  status: d.status,
  reason: d.reason,
  description: d.description,
  transferId: d.transfer_id,
  paymentIntentId: d.payment_intent_id,
  customer: { id: d.owner_id, name: d.owner_name },
  assignedTo: d.assigned_to ? { id: d.assigned_to, name: d.assignee_name } : null,
  resolutionNote: d.resolution_note,
  version: d.version,
  createdAt: d.created_at,
  updatedAt: d.updated_at,
});

async function load(db: Pick<typeof pool, 'query'>, a: Actor, id: string, lock = false) {
  const { rows } = await db.query<DisputeRow>(`${SELECT} WHERE d.id = $1 ${lock ? 'FOR UPDATE OF d' : ''}`, [id]);
  const d = rows[0];
  if (!d || (d.owner_id !== a.actorId && !can(a.role, 'disputes:review') && !can(a.role, 'customers:read'))) throw notFound('Dispute');
  return d;
}

function assertVersionAndTransition(d: DisputeRow, version: number, to: Status) {
  if (d.version !== version)
    throw new AppError(409, 'VERSION_CONFLICT', 'Someone else updated this dispute. Reload and try again.', { currentVersion: d.version });
  if (!DISPUTE_TRANSITIONS[d.status].includes(to))
    throw new AppError(409, 'INVALID_STATE', `A dispute that is ${d.status} cannot move to ${to}.`);
}

export const disputeRoutes = Router();

disputeRoutes.post('/', requirePermission('wallet:own'), validate({ body: createSchema }), async (req, res) => {
  const a = actor(req);
  const body = req.valid.body as z.infer<typeof createSchema>;
  const created = await withTransaction(async (db) => {
    if (body.transferId) {
      const { rows } = await db.query<{ owner_id: string; status: string }>('SELECT owner_id, status FROM transfers WHERE id = $1', [
        body.transferId,
      ]);
      if (!rows[0] || rows[0].owner_id !== a.actorId) throw notFound('Transfer');
      if (rows[0].status !== 'completed') throw new AppError(422, 'NOT_DISPUTABLE', 'Only completed transfers can be disputed.');
    } else {
      const { rows } = await db.query<{ owner_id: string; status: string }>('SELECT owner_id, status FROM payment_intents WHERE id = $1', [
        body.paymentIntentId,
      ]);
      if (!rows[0] || rows[0].owner_id !== a.actorId) throw notFound('Payment');
      if (rows[0].status !== 'succeeded') throw new AppError(422, 'NOT_DISPUTABLE', 'Only succeeded payments can be disputed.');
    }
    const ins = await db
      .query<{ id: string }>(
        `INSERT INTO disputes (owner_id, transfer_id, payment_intent_id, reason, description) VALUES ($1, $2, $3, $4, $5) RETURNING id`,
        [a.actorId, body.transferId ?? null, body.paymentIntentId ?? null, body.reason, body.description],
      )
      .catch((err) => {
        if (err.code === '23505') throw new AppError(409, 'DISPUTE_ALREADY_OPEN', 'There is already an open dispute for this transaction.');
        throw err;
      });
    await recordAudit(db, a, {
      action: 'dispute.opened',
      entityType: 'dispute',
      entityId: ins.rows[0]!.id,
      after: { reason: body.reason },
    });
    return load(db, a, ins.rows[0]!.id);
  });
  sendData(res, present(created), 201);
});

disputeRoutes.get('/', validate({ query: listQuery }), async (req, res) => {
  const a = actor(req);
  const q = req.valid.query as z.infer<typeof listQuery>;
  const cursor = decodeCursor(q.cursor);
  const params: unknown[] = [q.limit + 1];
  const where: string[] = [];
  if (a.role === 'customer') where.push(`d.owner_id = $${params.push(a.actorId)}`);
  else if (!can(a.role, 'disputes:review') && !can(a.role, 'customers:read'))
    throw new AppError(403, 'FORBIDDEN', 'You do not have permission to do this.');
  if (q.status) where.push(`d.status = $${params.push(q.status)}`);
  if (cursor) {
    params.push(cursor.createdAt, cursor.id);
    where.push(`(d.created_at, d.id) < ($${params.length - 1}::timestamptz, $${params.length}::uuid)`);
  }
  const { rows } = await pool.query<DisputeRow>(
    `${SELECT} ${where.length ? 'WHERE ' + where.join(' AND ') : ''} ORDER BY d.created_at DESC, d.id DESC LIMIT $1`,
    params,
  );
  const page = paginate(rows, q.limit);
  sendPage(res, page.items.map(present), page.nextCursor);
});

disputeRoutes.get('/:disputeId', validate({ params: idParams }), async (req, res) =>
  sendData(res, present(await load(pool, actor(req), req.params.disputeId as string))),
);

disputeRoutes.post(
  '/:disputeId/review',
  requirePermission('disputes:review'),
  validate({ params: idParams, body: reviewSchema }),
  async (req, res) => {
    const a = actor(req);
    const { version } = req.valid.body as z.infer<typeof reviewSchema>;
    const updated = await withTransaction(async (db) => {
      const d = await load(db, a, req.params.disputeId as string, true);
      assertVersionAndTransition(d, version, 'under_review');
      await db.query(
        `UPDATE disputes SET status = 'under_review', assigned_to = $2, version = version + 1, updated_at = now() WHERE id = $1`,
        [d.id, a.actorId],
      );
      await recordAudit(db, a, {
        action: 'dispute.review_started',
        entityType: 'dispute',
        entityId: d.id,
        before: { status: d.status },
        after: { status: 'under_review' },
      });
      return load(db, a, d.id);
    });
    sendData(res, present(updated));
  },
);

/**
 * Resolution in the customer's favour reverses a disputed transfer in the same transaction, so the
 * decision and the money movement commit together. For a disputed top-up, the refund must be issued
 * first (it goes through the provider), and the resolution records it.
 */
disputeRoutes.post(
  '/:disputeId/resolve',
  requirePermission('disputes:resolve'),
  requireRecentReauth,
  validate({ params: idParams, body: resolveSchema }),
  async (req, res) => {
    const a = actor(req);
    const body = req.valid.body as z.infer<typeof resolveSchema>;
    const status: Status = body.outcome === 'customer' ? 'resolved_customer' : 'resolved_rejected';
    const updated = await withTransaction(async (db) => {
      const d = await load(db, a, req.params.disputeId as string, true);
      assertVersionAndTransition(d, body.version, status);
      if (status === 'resolved_customer') {
        if (d.transfer_id) {
          const t = await db.query<{ status: string }>('SELECT status FROM transfers WHERE id = $1', [d.transfer_id]);
          if (t.rows[0]?.status !== 'reversed') await transferService.reverse(a, d.transfer_id, `Dispute ${d.id} upheld`, db);
        } else {
          const p = await db.query<{ refunded_minor: number }>('SELECT refunded_minor FROM payment_intents WHERE id = $1', [
            d.payment_intent_id,
          ]);
          if (!p.rows[0]?.refunded_minor)
            throw new AppError(422, 'REFUND_REQUIRED_FIRST', 'Issue the refund for this payment first, then resolve the dispute.');
        }
      }
      await db.query(`UPDATE disputes SET status = $2, resolution_note = $3, version = version + 1, updated_at = now() WHERE id = $1`, [
        d.id,
        status,
        body.note,
      ]);
      await recordAudit(db, a, {
        action: 'dispute.resolved',
        entityType: 'dispute',
        entityId: d.id,
        before: { status: d.status },
        after: { status, note: body.note },
      });
      await queueNotification(db, {
        userId: d.owner_id,
        channel: 'email',
        template: 'dispute.resolved',
        subject: 'Your dispute has been resolved',
        body:
          status === 'resolved_customer'
            ? 'We resolved your dispute in your favour. Any money has been returned (simulated funds).'
            : `We reviewed your dispute and could not uphold it. ${body.note}`,
        dedupeKey: `dispute.resolved:${d.id}`,
      });
      return load(db, a, d.id);
    });
    sendData(res, present(updated));
  },
);
