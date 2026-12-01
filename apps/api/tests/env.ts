// Test configuration. Separate database and Redis DB, so tests never touch development data.
export const ENGINE_PORT = Number(process.env.TEST_ENGINE_PORT ?? 18_000);
export const TEST_ENV = {
  NODE_ENV: 'test',
  APP_ENV: 'test',
  DATABASE_URL: process.env.TEST_DATABASE_URL ?? 'postgres://postgres@localhost:5432/fincore_test',
  REDIS_URL: process.env.TEST_REDIS_URL ?? 'redis://localhost:6379/15',
  JWT_ACCESS_SECRET: 'test-access-secret-that-is-at-least-32-characters',
  SERVICE_TOKEN_SECRET: 'test-service-secret-that-is-at-least-32-characters',
  PROVIDER_WEBHOOK_SECRET: 'test-provider-webhook-secret',
  FINANCE_ENGINE_URL: `http://127.0.0.1:${ENGINE_PORT}`,
  LOG_LEVEL: 'silent',
  MFA_DEV_ECHO: 'true',
  LOGIN_RATE_LIMIT: '1000',
};
