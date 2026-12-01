import { Router } from 'express';
import { z } from 'zod';
import { actor } from '../../lib/context.js';
import { AppError } from '../../lib/errors.js';
import { sendData, sendPage } from '../../lib/http.js';
import { amountField } from '../../lib/money.js';
import { pageQuerySchema } from '../../lib/pagination.js';
import { requirePermission, requireRecentReauth } from '../../middleware/auth.js';
import { idempotent } from '../../middleware/idempotency.js';
import { validate } from '../../middleware/validate.js';
import { paymentService } from './service.js';

const KEY = /^[A-Za-z0-9_-]{8,100}$/;
const createSchema = z.object({ walletId: z.string().uuid('Choose a wallet.'), amount: amountField });
const confirmSchema = z.object({
  testCard: z.string().regex(/^\d{16}$/, 'Use a 16-digit test card number.'),
  simulate: z
    .object({ duplicateWebhook: z.boolean().optional(), amountOverrideMinor: z.number().int().positive().optional() })
    .strict()
    .optional(),
});
const refundSchema = z.object({ amount: amountField, reason: z.string().trim().min(3).max(200) });
const idParams = z.object({ intentId: z.string().uuid('Invalid payment id.') });
const listQuery = pageQuerySchema.extend({
  status: z.enum(['requires_confirmation', 'processing', 'succeeded', 'failed', 'canceled']).optional(),
});

export const paymentRoutes = Router();

paymentRoutes.post('/', requirePermission('wallet:own'), validate({ body: createSchema }), async (req, res) => {
  const key = req.header('idempotency-key');
  if (!key || !KEY.test(key))
    throw new AppError(400, 'IDEMPOTENCY_KEY_REQUIRED', 'Send an Idempotency-Key header so retries cannot charge twice.');
  const body = req.valid.body as z.infer<typeof createSchema>;
  const result = await paymentService.create(actor(req), key, { walletId: body.walletId, amountMinor: body.amount });
  if (result.replayed) res.setHeader('Idempotent-Replayed', 'true');
  sendData(res, result.intent, result.replayed ? 200 : 201);
});
paymentRoutes.get('/', validate({ query: listQuery }), async (req, res) => {
  const page = await paymentService.list(actor(req), req.valid.query as z.infer<typeof listQuery>);
  sendPage(res, page.items, page.nextCursor);
});
paymentRoutes.get('/:intentId', validate({ params: idParams }), async (req, res) =>
  sendData(res, await paymentService.get(actor(req), req.params.intentId as string)),
);
paymentRoutes.post(
  '/:intentId/confirm',
  requirePermission('wallet:own'),
  validate({ params: idParams, body: confirmSchema }),
  async (req, res) =>
    sendData(
      res,
      await paymentService.confirm(actor(req), req.params.intentId as string, req.valid.body as z.infer<typeof confirmSchema>),
      202,
    ),
);
paymentRoutes.post(
  '/:intentId/refunds',
  requirePermission('money:refund'),
  requireRecentReauth,
  idempotent,
  validate({ params: idParams, body: refundSchema }),
  async (req, res) => {
    const key = req.header('idempotency-key');
    if (!key) throw new AppError(400, 'IDEMPOTENCY_KEY_REQUIRED', 'Send an Idempotency-Key header so retries cannot refund twice.');
    const body = req.valid.body as z.infer<typeof refundSchema>;
    sendData(
      res,
      await paymentService.refund(actor(req), req.params.intentId as string, key, { amountMinor: body.amount, reason: body.reason }),
      201,
    );
  },
);
