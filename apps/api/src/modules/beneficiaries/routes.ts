import { Router } from 'express';
import { z } from 'zod';
import { pool } from '../../db/pool.js';
import { withTransaction } from '../../db/tx.js';
import { recordAudit } from '../../lib/audit.js';
import { actor } from '../../lib/context.js';
import { AppError, notFound } from '../../lib/errors.js';
import { sendData } from '../../lib/http.js';
import { requirePermission, requireRecentReauth } from '../../middleware/auth.js';
import { validate } from '../../middleware/validate.js';

const createSchema = z.object({
  accountNumber: z
    .string()
    .trim()
    .toUpperCase()
    .regex(/^FC\d{10}$/, 'Account numbers look like FC1000000001.'),
  nickname: z.string().trim().min(1, 'Nickname is required.').max(60),
});
const idParams = z.object({ beneficiaryId: z.string().uuid() });

const present = (r: { id: string; nickname: string; account_number: string; currency: string; holder: string; created_at: Date }) => ({
  id: r.id,
  nickname: r.nickname,
  accountNumber: r.account_number,
  currency: r.currency,
  holderName: r.holder.replace(
    /^(\S+)(.*)$/,
    (_m, first: string, rest: string) => `${first}${rest ? ' ' + rest.trim().charAt(0) + '.' : ''}`,
  ),
  createdAt: r.created_at,
});

export const beneficiaryRoutes = Router();
beneficiaryRoutes.use(requirePermission('wallet:own'));

beneficiaryRoutes.get('/', async (req, res) => {
  const { rows } = await pool.query(
    `SELECT b.id, b.nickname, b.created_at, a.account_number, a.currency, u.full_name AS holder
       FROM beneficiaries b JOIN ledger_accounts a ON a.id = b.account_id JOIN users u ON u.id = a.owner_id
      WHERE b.owner_id = $1 AND b.status = 'active' ORDER BY b.nickname`,
    [req.auth!.userId],
  );
  sendData(res, rows.map(present));
});

/** Adding a payee is a classic account-takeover step, so it needs a fresh password confirmation. */
beneficiaryRoutes.post('/', requireRecentReauth, validate({ body: createSchema }), async (req, res) => {
  const body = req.valid.body as z.infer<typeof createSchema>;
  const a = actor(req);
  const created = await withTransaction(async (db) => {
    const { rows } = await db.query<{ id: string; account_number: string; currency: string; status: string; holder: string }>(
      `SELECT a.id, a.account_number, a.currency, a.status, u.full_name AS holder FROM ledger_accounts a JOIN users u ON u.id = a.owner_id
        WHERE a.account_number = $1 AND a.kind = 'customer_wallet'`,
      [body.accountNumber],
    );
    const target = rows[0];
    if (!target || target.status === 'closed')
      throw new AppError(422, 'ACCOUNT_NOT_FOUND', 'No open FinCore wallet has that account number.');
    const inserted = await db.query<{ id: string; created_at: Date }>(
      `INSERT INTO beneficiaries (owner_id, account_id, nickname) VALUES ($1, $2, $3)
       ON CONFLICT (owner_id, account_id) WHERE status = 'active' DO NOTHING RETURNING id, created_at`,
      [a.actorId, target.id, body.nickname],
    );
    if (!inserted.rows[0]) throw new AppError(409, 'BENEFICIARY_EXISTS', 'This account is already one of your beneficiaries.');
    await recordAudit(db, a, {
      action: 'beneficiary.added',
      entityType: 'beneficiary',
      entityId: inserted.rows[0].id,
      after: { accountNumber: body.accountNumber },
    });
    return present({ ...target, ...inserted.rows[0], nickname: body.nickname });
  });
  sendData(res, created, 201);
});

beneficiaryRoutes.delete('/:beneficiaryId', validate({ params: idParams }), async (req, res) => {
  const a = actor(req);
  await withTransaction(async (db) => {
    const { rowCount } = await db.query(
      `UPDATE beneficiaries SET status = 'removed', removed_at = now() WHERE id = $1 AND owner_id = $2 AND status = 'active'`,
      [req.params.beneficiaryId, a.actorId],
    );
    if (!rowCount) throw notFound('Beneficiary');
    await recordAudit(db, a, { action: 'beneficiary.removed', entityType: 'beneficiary', entityId: req.params.beneficiaryId as string });
  });
  res.status(204).end();
});
