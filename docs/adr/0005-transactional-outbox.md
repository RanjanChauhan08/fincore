# ADR 0005 — Transactional outbox for notifications and jobs

**Decision:** business transactions write `outbox_events` and `notifications` rows in the same transaction as the
money movement; a dispatcher claims them with `FOR UPDATE SKIP LOCKED` and enqueues BullMQ jobs with deterministic ids.
Processors are idempotent (`dedupe_key`, status checks). **Consequences:** no "money moved but email lost" or "email
sent but transaction rolled back"; jobs survive Redis outages (they stay in the outbox); failed jobs are recorded with a
controlled retry.
