import express, { Router } from 'express';
import { env } from '../../config/env.js';
import { AppError } from '../../lib/errors.js';
import { logger } from '../../lib/logger.js';
import { webhookEvents } from '../../lib/metrics.js';
import { provider } from '../../providers/index.js';
import { verifySignature } from '../../providers/signature.js';
import type { ProviderEvent } from '../../providers/types.js';
import { processProviderEvent } from './service.js';

export const webhookRoutes = Router();

/**
 * POST /api/v1/webhooks/provider. Mounted before the JSON parser: the signature covers the exact raw
 * bytes, so the body must not be re-serialized before checking it.
 */
webhookRoutes.post('/provider', express.raw({ type: 'application/json', limit: '256kb' }), async (req, res) => {
  const raw = Buffer.isBuffer(req.body) ? req.body : Buffer.from('');
  const header = req.header('fincore-signature') ?? req.header('stripe-signature');
  const check = verifySignature(env.PROVIDER_WEBHOOK_SECRET, raw, header);
  if (!check.ok) {
    webhookEvents.inc({ outcome: 'rejected' });
    logger.warn({ requestId: req.requestId, reason: check.reason }, 'webhook signature rejected');
    throw new AppError(400, 'INVALID_SIGNATURE', 'Webhook signature verification failed.');
  }
  let evt: ProviderEvent;
  try {
    evt = JSON.parse(raw.toString('utf8'));
  } catch {
    throw new AppError(400, 'INVALID_JSON', 'Webhook body must be JSON.');
  }
  if (typeof evt?.id !== 'string' || typeof evt?.type !== 'string' || typeof evt?.data?.object?.id !== 'string')
    throw new AppError(400, 'VALIDATION_ERROR', 'Webhook event is missing id, type or data.object.id.');
  const result = await processProviderEvent(provider.name, evt);
  // 200 for duplicates too: the provider should stop retrying an event we already have.
  res.json({ data: { received: true, ...result } });
});
