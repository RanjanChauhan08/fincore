import { Router } from 'express';
import { z } from 'zod';
import { actor } from '../../lib/context.js';
import { AppError } from '../../lib/errors.js';
import { sendData, sendPage } from '../../lib/http.js';
import { amountField, CURRENCIES } from '../../lib/money.js';
import { pageQuerySchema } from '../../lib/pagination.js';
import { requirePermission, requireRecentReauth } from '../../middleware/auth.js';
import { validate } from '../../middleware/validate.js';
import { transferService } from './service.js';

const KEY = /^[A-Za-z0-9_-]{8,100}$/;
const createSchema = z.object({
  fromWalletId: z.string().uuid('Choose a wallet to send from.'),
  beneficiaryId: z.string().uuid('Choose a beneficiary.'),
  amount: amountField,
  note: z.string().trim().max(140, 'Keep the note under 140 characters.').optional(),
});
const quoteSchema = z.object({ amount: amountField, currency: z.enum(CURRENCIES).default('INR') });
const idParams = z.object({ transferId: z.string().uuid('Invalid transfer id.') });
const confirmSchema = z.object({
  code: z
    .string()
    .trim()
    .regex(/^\d{6}$/, 'Enter the 6-digit code.'),
});
const reverseSchema = z.object({ reason: z.string().trim().min(5, 'Give a reason (at least 5 characters).').max(200) });
const listQuery = pageQuerySchema.extend({
  status: z.enum(['pending_confirmation', 'completed', 'failed', 'cancelled', 'reversed']).optional(),
});

export const transferRoutes = Router();

transferRoutes.post('/quote', validate({ body: quoteSchema }), (req, res) => {
  const q = req.valid.body as z.infer<typeof quoteSchema>;
  sendData(res, transferService.quote(q.amount, q.currency));
});

transferRoutes.post('/', requirePermission('wallet:own'), validate({ body: createSchema }), async (req, res) => {
  const key = req.header('idempotency-key');
  if (!key || !KEY.test(key))
    throw new AppError(
      400,
      'IDEMPOTENCY_KEY_REQUIRED',
      'Send an Idempotency-Key header (8-100 letters, digits, - or _) so retries cannot pay twice.',
    );
  const body = req.valid.body as z.infer<typeof createSchema>;
  const result = await transferService.create(actor(req), key, {
    fromWalletId: body.fromWalletId,
    beneficiaryId: body.beneficiaryId,
    amountMinor: body.amount,
    note: body.note,
  });
  if (result.replayed) res.setHeader('Idempotent-Replayed', 'true');
  res
    .status(result.httpStatus)
    .json({ data: result.transfer, ...('confirmation' in result && result.confirmation ? { confirmation: result.confirmation } : {}) });
});

transferRoutes.get('/', validate({ query: listQuery }), async (req, res) => {
  const page = await transferService.list(actor(req), req.valid.query as z.infer<typeof listQuery>);
  sendPage(res, page.items, page.nextCursor);
});
transferRoutes.get('/:transferId', validate({ params: idParams }), async (req, res) =>
  sendData(res, await transferService.get(actor(req), req.params.transferId as string)),
);
transferRoutes.post(
  '/:transferId/confirm',
  requirePermission('wallet:own'),
  validate({ params: idParams, body: confirmSchema }),
  async (req, res) =>
    sendData(res, await transferService.confirm(actor(req), req.params.transferId as string, (req.valid.body as { code: string }).code)),
);
transferRoutes.post('/:transferId/cancel', requirePermission('wallet:own'), validate({ params: idParams }), async (req, res) =>
  sendData(res, await transferService.cancel(actor(req), req.params.transferId as string)),
);
transferRoutes.post(
  '/:transferId/reverse',
  requirePermission('money:reverse'),
  requireRecentReauth,
  validate({ params: idParams, body: reverseSchema }),
  async (req, res) =>
    sendData(
      res,
      await transferService.reverse(actor(req), req.params.transferId as string, (req.valid.body as { reason: string }).reason),
    ),
);
