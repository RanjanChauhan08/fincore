import { Router } from 'express';
import { z } from 'zod';
import { pool } from '../../db/pool.js';
import { sendData } from '../../lib/http.js';
import { pageQuerySchema } from '../../lib/pagination.js';
import { validate } from '../../middleware/validate.js';

export const meRoutes = Router();

meRoutes.get('/profile', async (req, res) => {
  const { rows } = await pool.query(
    `SELECT u.id, u.email, u.full_name AS name, u.phone, u.role, u.mfa_enabled, p.kyc_status, p.risk_tier, p.city
       FROM users u LEFT JOIN customer_profiles p ON p.user_id = u.id WHERE u.id = $1`,
    [req.auth!.userId],
  );
  sendData(res, rows[0]);
});

meRoutes.patch('/profile', validate({ body: z.object({ city: z.string().trim().min(1).max(80) }) }), async (req, res) => {
  const { city } = req.valid.body as { city: string };
  await pool.query(
    `INSERT INTO customer_profiles (user_id, city) VALUES ($1, $2) ON CONFLICT (user_id) DO UPDATE SET city = EXCLUDED.city, updated_at = now()`,
    [req.auth!.userId, city],
  );
  sendData(res, { city });
});

/** The sandbox outbox: every email and SMS FinCore "sent" to this user. */
meRoutes.get('/notifications', validate({ query: pageQuerySchema.pick({ limit: true }) }), async (req, res) => {
  const { limit } = req.valid.query as { limit: number };
  const { rows } = await pool.query(
    `SELECT id, channel, template, subject, body, status, created_at, sent_at FROM notifications WHERE user_id = $1 ORDER BY created_at DESC LIMIT $2`,
    [req.auth!.userId, limit],
  );
  // One-time codes are masked here; they are only shown at the moment they are issued.
  sendData(
    res,
    rows.map((r) => ({ ...r, body: r.template.startsWith('mfa.') ? r.body.replace(/\b\d{6}\b/, '******') : r.body })),
  );
});
