import { pool } from '../db/pool.js';
import { withTransaction } from '../db/tx.js';
import { getQueue, QUEUES } from './queues.js';

/**
 * Transactional outbox dispatcher. Claims undispatched rows with SKIP LOCKED (several workers can run),
 * enqueues one job per row and marks them dispatched. Job ids are derived from the row, so if the
 * process dies after enqueueing but before marking, the re-enqueue is ignored by BullMQ. The id
 * includes the creation time because ids restart after a database restore (see postmortem 2026-11-30).
 */
export async function dispatchOutbox(batchSize = 100): Promise<number> {
  return withTransaction(async (db) => {
    const { rows } = await db.query<{ id: number; type: string; payload: Record<string, string>; created_at: Date }>(
      `SELECT id, type, payload, created_at FROM outbox_events WHERE dispatched_at IS NULL ORDER BY id LIMIT $1 FOR UPDATE SKIP LOCKED`,
      [batchSize],
    );
    if (!rows.length) return 0;
    const notify = rows.filter((r) => r.type === 'notify');
    const events = rows.filter((r) => r.type !== 'notify');
    if (notify.length)
      await getQueue(QUEUES.notifications).addBulk(
        notify.map((r) => ({
          name: 'send',
          data: { notificationId: r.payload.notificationId },
          opts: { jobId: `notify-${r.payload.notificationId}` },
        })),
      );
    if (events.length)
      await getQueue(QUEUES.events).addBulk(
        events.map((r) => ({ name: r.type, data: r.payload, opts: { jobId: `outbox-${r.id}-${r.created_at.getTime()}` } })),
      );
    await db.query('UPDATE outbox_events SET dispatched_at = now() WHERE id = ANY($1)', [rows.map((r) => r.id)]);
    return rows.length;
  });
}

export async function outboxBacklog(): Promise<number> {
  const { rows } = await pool.query<{ n: number }>('SELECT count(*)::int AS n FROM outbox_events WHERE dispatched_at IS NULL');
  return rows[0]!.n;
}
