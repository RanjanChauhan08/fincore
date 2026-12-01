import { spawn, type ChildProcess } from 'node:child_process';
import path from 'node:path';
import { ENGINE_PORT, TEST_ENV } from './env.js';

/**
 * 1. Rebuilds the test database from the migrations and loads the demo seed.
 * 2. Starts the real Python finance engine (integration, not a mock) on a test port.
 *    PYTHON points at an interpreter with services/analytics/requirements.txt installed.
 */
export default async function globalSetup() {
  Object.assign(process.env, TEST_ENV);
  const { pool } = await import('../src/db/pool.js');
  const { migrate } = await import('../src/db/migrate.js');
  const { seed } = await import('../src/db/seed.js');
  const client = await pool.connect();
  try {
    await client.query('DROP SCHEMA public CASCADE; CREATE SCHEMA public;');
    await migrate(client);
  } finally {
    client.release();
  }
  await seed();
  await pool.end();

  let engine: ChildProcess | null = null;
  const healthy = async () =>
    fetch(`http://127.0.0.1:${ENGINE_PORT}/health`).then(
      (r) => r.ok,
      () => false,
    );
  if (!(await healthy())) {
    engine = spawn(
      process.env.PYTHON ?? 'python3',
      ['-m', 'uvicorn', 'app.main:app', '--port', String(ENGINE_PORT), '--log-level', 'warning'],
      {
        cwd: path.resolve(import.meta.dirname, '../../../services/analytics'),
        env: { ...process.env, SERVICE_TOKEN_SECRET: TEST_ENV.SERVICE_TOKEN_SECRET, LOG_LEVEL: 'WARNING' },
        stdio: 'inherit',
      },
    );
    for (let i = 0; i < 50 && !(await healthy()); i++) await new Promise((r) => setTimeout(r, 200));
    if (!(await healthy())) throw new Error('finance engine did not start; set PYTHON to an interpreter with its requirements installed');
  }
  return () => {
    engine?.kill('SIGTERM');
  };
}
