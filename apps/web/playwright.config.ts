import { defineConfig, devices } from '@playwright/test';

const WEB_PORT = 3100;
const API_PORT = 4100;
const ENGINE_PORT = 8100;
const SECRET = process.env.E2E_JWT_SECRET ?? 'e2e-access-secret-that-is-at-least-32-characters';
// Use an installed Chrome when Playwright's own browser download is not possible (PW_CHANNEL=chrome).
const channel = process.env.PW_CHANNEL ? { channel: process.env.PW_CHANNEL } : {};

/**
 * End-to-end tests run the real stack: Next.js → Express API + worker + Python finance engine →
 * PostgreSQL + Redis. Postgres and Redis must be running (docker compose up -d db redis). The
 * database in E2E_DATABASE_URL is wiped and re-seeded at the start of every run.
 */
export default defineConfig({
  testDir: './tests/e2e',
  fullyParallel: false,
  workers: 1,
  retries: process.env.CI ? 2 : 0,
  reporter: [['list'], ['html', { open: 'never' }]],
  use: { baseURL: `http://localhost:${WEB_PORT}`, trace: 'retain-on-failure', screenshot: 'only-on-failure' },
  projects: [
    { name: 'desktop', use: { ...devices['Desktop Chrome'], ...channel } },
    { name: 'mobile', use: { ...devices['Pixel 7'], ...channel }, testMatch: /smoke\.spec\.ts/ },
  ],
  webServer: [
    {
      command: 'npm --prefix ../api run build && node ../api/scripts/e2e-stack.mjs',
      url: `http://localhost:${API_PORT}/ready`,
      reuseExistingServer: !process.env.CI,
      timeout: 180_000,
      env: {
        NODE_ENV: 'test',
        APP_ENV: 'test',
        PORT: String(API_PORT),
        DATABASE_URL: process.env.E2E_DATABASE_URL ?? 'postgres://fincore:fincore@localhost:5432/fincore_e2e',
        REDIS_URL: process.env.E2E_REDIS_URL ?? 'redis://localhost:6379/14',
        JWT_ACCESS_SECRET: SECRET,
        SERVICE_TOKEN_SECRET: 'e2e-service-secret-that-is-at-least-32-characters',
        PROVIDER_WEBHOOK_SECRET: 'e2e-provider-webhook-secret',
        FINANCE_ENGINE_URL: `http://127.0.0.1:${ENGINE_PORT}`,
        SIM_WEBHOOK_URL: `http://127.0.0.1:${API_PORT}/api/v1/webhooks/provider`,
        MFA_DEV_ECHO: 'true',
        LOGIN_RATE_LIMIT: '1000',
        LOG_LEVEL: 'warn',
        PYTHON: process.env.PYTHON ?? 'python3',
      },
    },
    {
      command: `npm run build && npm run start -- -p ${WEB_PORT}`,
      url: `http://localhost:${WEB_PORT}/login`,
      reuseExistingServer: !process.env.CI,
      timeout: 240_000,
      env: { API_URL: `http://localhost:${API_PORT}`, JWT_ACCESS_SECRET: SECRET, SHOW_DEMO_ACCOUNTS: 'true' },
    },
  ],
});
