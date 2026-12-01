import { readFileSync } from 'node:fs';
import { z } from 'zod';

const secret = z.string().min(32, 'must be at least 32 characters');
const bool = (def: 'true' | 'false') =>
  z
    .enum(['true', 'false'])
    .default(def)
    .transform((v) => v === 'true');

const schema = z
  .object({
    NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
    /** Which deployment this is. Each has its own config file and secrets (see docs/deployment.md). */
    APP_ENV: z.enum(['local', 'test', 'staging', 'production']).default('local'),
    PORT: z.coerce.number().int().positive().default(4000),
    DATABASE_URL: z.string().url(),
    /**
     * Connection to an existing database on the same server, used only to CREATE the FinCore database
     * when it does not exist yet (shared-server hosting; see withSharedServer below).
     */
    DATABASE_ADMIN_URL: z.string().url().optional(),
    REDIS_URL: z.string().url().optional(),
    /**
     * bullmq (default): jobs go through Redis queues and a separate worker.
     * inline: no Redis at all. The API runs jobs itself from the PostgreSQL outbox and keeps rate-limit
     * counters in memory. Meant for one-instance hosting such as Render's free plan (see docs/deployment.md).
     */
    JOB_BACKEND: z.enum(['bullmq', 'inline']).default('bullmq'),
    JWT_ACCESS_SECRET: secret,
    SERVICE_TOKEN_SECRET: secret,
    // Accepts a bare host:port (as Render's private-network references give) and adds http://.
    FINANCE_ENGINE_URL: z
      .string()
      .default('http://localhost:8000')
      .transform((v) => (/^https?:\/\//.test(v) ? v : `http://${v}`))
      .pipe(z.string().url()),
    LOG_LEVEL: z.enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace', 'silent']).default('info'),
    ACCESS_TOKEN_TTL_SECONDS: z.coerce.number().int().positive().default(900),
    REFRESH_TOKEN_TTL_DAYS: z.coerce.number().int().positive().default(7),
    LOGIN_RATE_LIMIT: z.coerce.number().int().positive().default(10),
    /** Transfers at or above this amount (minor units) need a one-time code. Default 10,000.00. */
    TRANSFER_CONFIRM_THRESHOLD_MINOR: z.coerce.number().int().positive().default(1_000_000),
    /** Largest single transfer or top-up (minor units). Default 200,000.00. */
    MAX_TRANSACTION_MINOR: z.coerce.number().int().positive().default(20_000_000),
    REAUTH_WINDOW_SECONDS: z.coerce.number().int().positive().default(300),
    // Payment provider: 'simulated' (default, no network) or 'stripe' (test mode only).
    PAYMENT_PROVIDER: z.enum(['simulated', 'stripe']).default('simulated'),
    PROVIDER_WEBHOOK_SECRET: z.string().min(16),
    /** Where the simulated provider's job runner delivers webhooks (normally this API's own endpoint). */
    SIM_WEBHOOK_URL: z.string().url().default('http://127.0.0.1:4000/api/v1/webhooks/provider'),
    STRIPE_SECRET_KEY: z
      .string()
      .refine((v) => v.startsWith('sk_test_'), 'only Stripe test-mode keys (sk_test_...) are allowed')
      .optional(),
    // Sandbox notification channels. SMTP_URL points at Mailpit locally; unset means "log only".
    SMTP_URL: z.string().url().optional(),
    MAIL_FROM: z.string().default('FinCore (simulated) <no-reply@fincore.test>'),
    /** Simulation aid: return one-time codes in API responses so the demo works without a real phone. */
    MFA_DEV_ECHO: bool('true'),
    RUN_JOBS_IN_API: bool('false'),
    MIGRATE_ON_START: bool('false'),
    SEED_DEMO_DATA: bool('false'),
  })
  .superRefine((v, ctx) => {
    if (v.RUN_JOBS_IN_API === false && v.JOB_BACKEND === 'inline')
      ctx.addIssue({
        code: 'custom',
        path: ['RUN_JOBS_IN_API'],
        message: 'must be true when JOB_BACKEND=inline (there is no separate worker)',
      });
    if (v.PAYMENT_PROVIDER === 'stripe' && !v.STRIPE_SECRET_KEY)
      ctx.addIssue({ code: 'custom', path: ['STRIPE_SECRET_KEY'], message: 'required when PAYMENT_PROVIDER=stripe' });
  });

export type Env = z.infer<typeof schema>;

/**
 * Secret injection: any setting can instead be given as NAME_FILE=/run/secrets/name (Docker or
 * Kubernetes secrets), so secrets never have to sit in environment variables or compose files.
 */
const FILE_SECRETS = [
  'DATABASE_URL',
  'REDIS_URL',
  'JWT_ACCESS_SECRET',
  'SERVICE_TOKEN_SECRET',
  'PROVIDER_WEBHOOK_SECRET',
  'STRIPE_SECRET_KEY',
  'SMTP_URL',
];
function withFileSecrets(source: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  const out = { ...source };
  for (const name of FILE_SECRETS) {
    const file = source[`${name}_FILE`];
    if (file && !out[name]) out[name] = readFileSync(file, 'utf8').trim();
  }
  return out;
}

/**
 * Shared PostgreSQL server: when DATABASE_URL is not set but SHARED_PG_* are (Render passes them from
 * another app's database with fromDatabase, so no password is copied by hand), FinCore uses its OWN
 * database (DATABASE_NAME, default "fincore") on that server. Separate database = separate tables,
 * migrations and data from the other app.
 */
function withSharedServer(source: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  const {
    SHARED_PG_HOST: host,
    SHARED_PG_PORT: port = '5432',
    SHARED_PG_USER: user,
    SHARED_PG_PASSWORD: password,
    SHARED_PG_DATABASE: adminDb,
  } = source;
  if (source.DATABASE_URL || !host || !user || !password || !adminDb) return source;
  const name = source.DATABASE_NAME ?? 'fincore';
  if (!/^[a-z_][a-z0-9_]{0,62}$/.test(name)) throw new Error('Invalid configuration: DATABASE_NAME must be a plain lowercase identifier');
  const base = `postgres://${encodeURIComponent(user)}:${encodeURIComponent(password)}@${host}:${port}`;
  return { ...source, DATABASE_URL: `${base}/${name}`, DATABASE_ADMIN_URL: `${base}/${encodeURIComponent(adminDb)}` };
}

/** Fails fast at startup with a readable list of bad settings (never prints their values). */
export function loadEnv(source: NodeJS.ProcessEnv = process.env): Env {
  const parsed = schema.safeParse(withSharedServer(withFileSecrets(source)));
  if (!parsed.success) {
    const problems = parsed.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; ');
    throw new Error(`Invalid configuration: ${problems}`);
  }
  const data = parsed.data;
  if (!data.REDIS_URL && data.JOB_BACKEND === 'bullmq') data.REDIS_URL = 'redis://localhost:6379';
  return data;
}

export const env = loadEnv();

/** False in inline mode: no Redis connection is ever opened. */
export const redisEnabled = env.JOB_BACKEND === 'bullmq';
