/**
 * Sandbox notification channels. Email goes to an SMTP sandbox (Mailpit in Docker Compose: nothing
 * leaves the machine) when SMTP_URL is set, otherwise it is only logged. SMS is always a sandbox: the
 * message is logged and given a simulated message id. No real customer is ever contacted.
 */
import { randomBytes } from 'node:crypto';
import nodemailer, { type Transporter } from 'nodemailer';
import { env } from '../config/env.js';
import { logger } from './logger.js';

let transport: Transporter | null = null;

export interface OutgoingMessage {
  to: string;
  phone: string | null;
  subject: string;
  body: string;
}

export async function sendEmail(m: OutgoingMessage): Promise<string> {
  if (!env.SMTP_URL) {
    logger.info({ channel: 'email', to: m.to.replace(/^(.).*@/, '$1***@'), subject: m.subject }, 'email (log-only sandbox)');
    return `log_${randomBytes(6).toString('hex')}`;
  }
  transport ??= nodemailer.createTransport(env.SMTP_URL, { connectionTimeout: 5_000, socketTimeout: 10_000 });
  const info = await transport.sendMail({
    from: env.MAIL_FROM,
    to: m.to,
    subject: `[SIMULATED] ${m.subject}`,
    text: `${m.body}\n\nThis is a FinCore training environment. No real money was moved.`,
  });
  return info.messageId;
}

export async function sendSms(m: OutgoingMessage): Promise<string> {
  if (!m.phone) throw new Error('user has no phone number');
  logger.info({ channel: 'sms', to: m.phone.replace(/\d(?=\d{2})/g, '*') }, 'sms (sandbox)');
  return `sms_sim_${randomBytes(6).toString('hex')}`;
}
