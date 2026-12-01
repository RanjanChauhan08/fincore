import express from 'express';
import helmet from 'helmet';
import { pinoHttp } from 'pino-http';
import { logger } from './lib/logger.js';
import { authenticate } from './middleware/auth.js';
import { errorHandler, notFoundHandler } from './middleware/error-handler.js';
import { requestContext } from './middleware/request-context.js';
import { authRoutes } from './modules/auth/routes.js';
import { beneficiaryRoutes } from './modules/beneficiaries/routes.js';
import { disputeRoutes } from './modules/disputes/routes.js';
import { docsRoutes } from './modules/health/docs.js';
import { healthRoutes } from './modules/health/routes.js';
import { meRoutes } from './modules/me/routes.js';
import { opsRoutes } from './modules/ops/routes.js';
import { paymentRoutes } from './modules/payments/routes.js';
import { transferRoutes } from './modules/transfers/routes.js';
import { walletRoutes } from './modules/wallets/routes.js';
import { webhookRoutes } from './modules/webhooks/routes.js';

export function createApp() {
  const app = express();
  app.disable('x-powered-by');
  app.set('trust proxy', 1); // one reverse proxy (nginx / the host's load balancer) in front
  app.use(requestContext);
  app.use(
    pinoHttp({
      logger,
      genReqId: (req) => (req as express.Request).requestId,
      autoLogging: { ignore: (req) => req.url === '/health' || req.url === '/metrics' },
    }),
  );
  app.use(helmet());
  app.use(healthRoutes);
  app.use(docsRoutes);

  const v1 = express.Router();
  // Needs the raw body for signature checks, so it is mounted before the JSON parser.
  v1.use('/webhooks', webhookRoutes);
  v1.use(express.json({ limit: '100kb' }));
  v1.use('/auth', authRoutes);
  v1.use('/me', authenticate, meRoutes);
  v1.use('/wallets', authenticate, walletRoutes);
  v1.use('/beneficiaries', authenticate, beneficiaryRoutes);
  v1.use('/transfers', authenticate, transferRoutes);
  v1.use('/payment-intents', authenticate, paymentRoutes);
  v1.use('/disputes', authenticate, disputeRoutes);
  v1.use('/ops', authenticate, opsRoutes);

  app.use('/api/v1', v1);
  app.use(notFoundHandler);
  app.use(errorHandler);
  return app;
}
