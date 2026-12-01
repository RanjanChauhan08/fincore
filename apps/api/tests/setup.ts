import { afterAll, beforeAll } from 'vitest';
import { TEST_ENV } from './env.js';

Object.assign(process.env, TEST_ENV);

beforeAll(async () => {
  const { getRedis } = await import('../src/lib/redis.js');
  await getRedis().flushdb(); // clears rate-limit counters and queues between files
});

afterAll(async () => {
  const { closeQueues } = await import('../src/jobs/queues.js');
  const { closeRedis } = await import('../src/lib/redis.js');
  const { pool } = await import('../src/db/pool.js');
  await closeQueues();
  await closeRedis();
  await pool.end();
});
