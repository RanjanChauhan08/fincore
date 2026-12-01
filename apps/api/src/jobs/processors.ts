import { UnrecoverableError } from 'bullmq';
import { env } from '../config/env.js';
import { pool } from '../db/pool.js';
import { sendEmail, sendSms } from '../lib/channels.js';
import { logger } from '../lib/logger.js';
import { runRiskScan } from '../modules/ops/risk.js';
import { signPayload } from '../providers/signature.js';
import type { ProviderEvent } from '../providers/types.js';

/**
 * Sends one notification. Idempotent: a row already marked sent is skipped, so a retried job or a
 * duplicate dispatch never messages the customer twice.
 */
export async function sendNotification(notificationId: string, attempt: number) {
  const { rows } = await pool.query<{
    id: string;
    channel: 'email' | 'sms';
    subject: string;
    body: string;
    status: string;
    email: string;
    phone: string | null;
  }>(
    `SELECT n.id, n.channel, n.subject, n.body, n.status, u.email, u.phone FROM notifications n JOIN users u ON u.id = n.user_id WHERE n.id = $1`,
    [notificationId],
  );
  const n = rows[0];
  if (!n) throw new UnrecoverableError('notification not found');
  if (n.status === 'sent') return { skipped: true };
  try {
    const message = { to: n.email, phone: n.phone, subject: n.subject, body: n.body };
    const providerId = n.channel === 'email' ? await sendEmail(message) : await sendSms(message);
    await pool.query(
      `UPDATE notifications SET status = 'sent', attempts = $2, provider_message_id = $3, sent_at = now(), last_error = NULL WHERE id = $1 AND status <> 'sent'`,
      [n.id, attempt, providerId],
    );
    return { sent: true };
  } catch (err) {
    await pool.query('UPDATE notifications SET attempts = $2, last_error = $3 WHERE id = $1', [
      n.id,
      attempt,
      (err as Error).message.slice(0, 300),
    ]);
    throw err;
  }
}

export async function markNotificationFailed(notificationId: string) {
  await pool.query(`UPDATE notifications SET status = 'failed' WHERE id = $1 AND status = 'queued'`, [notificationId]);
}

/** Domain events from the outbox. Each handler is safe to run more than once. */
export async function processEvent(type: string, data: Record<string, string>) {
  switch (type) {
    case 'transfer.completed':
    case 'topup.succeeded':
      // Near-real-time risk scoring for the customer involved; alerts are deduplicated per rule and day.
      return runRiskScan({ userId: data.userId, hours: 24, subject: 'system:risk-job' });
    default:
      return { ignored: type };
  }
}

/** Simulated provider: delivers one signed webhook to the API, exactly as a real provider would. */
export async function deliverProviderWebhook(event: ProviderEvent) {
  const body = JSON.stringify(event);
  const res = await fetch(env.SIM_WEBHOOK_URL, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'FinCore-Signature': signPayload(env.PROVIDER_WEBHOOK_SECRET, body) },
    body,
    signal: AbortSignal.timeout(5_000),
  });
  if (res.status >= 500 || res.status === 429) throw new Error(`webhook endpoint returned ${res.status}`);
  if (!res.ok) throw new UnrecoverableError(`webhook rejected with ${res.status}`);
  logger.debug({ event: event.id }, 'simulated webhook delivered');
  return { status: res.status };
}
