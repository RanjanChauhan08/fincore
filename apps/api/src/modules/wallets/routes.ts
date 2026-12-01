import { Router } from 'express';
import { z } from 'zod';
import { actor } from '../../lib/context.js';
import { sendData, sendPage } from '../../lib/http.js';
import { CURRENCIES } from '../../lib/money.js';
import { pageQuerySchema } from '../../lib/pagination.js';
import { requirePermission } from '../../middleware/auth.js';
import { validate } from '../../middleware/validate.js';
import { statementCsv, walletService } from './service.js';

const idParams = z.object({ walletId: z.string().uuid('Invalid wallet id.') });
const createSchema = z.object({ currency: z.enum(CURRENCIES), name: z.string().trim().min(1).max(60).default('Main wallet') });
const txQuery = pageQuerySchema.extend({ direction: z.enum(['debit', 'credit']).optional() });
const day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Use YYYY-MM-DD.');
const statementQuery = z.object({ from: day, to: day, format: z.enum(['json', 'csv']).default('json') });

export const walletRoutes = Router();
walletRoutes.get('/', async (req, res) => sendData(res, await walletService.list(actor(req))));
walletRoutes.post('/', requirePermission('wallet:own'), validate({ body: createSchema }), async (req, res) =>
  sendData(res, await walletService.create(actor(req), req.valid.body as z.infer<typeof createSchema>), 201),
);
walletRoutes.get('/:walletId', validate({ params: idParams }), async (req, res) =>
  sendData(res, await walletService.get(actor(req), req.params.walletId as string)),
);
walletRoutes.get('/:walletId/transactions', validate({ params: idParams, query: txQuery }), async (req, res) => {
  const page = await walletService.transactions(actor(req), req.params.walletId as string, req.valid.query as z.infer<typeof txQuery>);
  sendPage(res, page.items, page.nextCursor);
});
walletRoutes.get('/:walletId/statement', validate({ params: idParams, query: statementQuery }), async (req, res) => {
  const q = req.valid.query as z.infer<typeof statementQuery>;
  const statement = await walletService.statement(actor(req), req.params.walletId as string, q.from, q.to);
  if (q.format === 'csv') {
    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', `attachment; filename="statement-${statement.wallet.accountNumber}-${q.from}-${q.to}.csv"`);
    res.send(statementCsv(statement));
    return;
  }
  sendData(res, statement);
});
