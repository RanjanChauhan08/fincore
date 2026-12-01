# ADR 0003 — Pessimistic locks for money, optimistic versions for disputes

**Context:** money movements must never double-spend and must not push clients into blind retries.
**Decision:** transfers, confirmations, reversals, refunds, webhook credits and settlements lock the affected rows
with `SELECT … FOR UPDATE`, accounts in id order (no deadlocks); duplicates are stopped by unique constraints on
idempotency keys and provider event ids. Human workflows (disputes) use a `version` column and 409 on conflict.
**Alternatives:** SERIALIZABLE isolation with retry loops (more aborts under contention, retries of whole money
transactions); optimistic versions on balances (clients would see conflicts on every busy wallet).
**Evidence:** `concurrency.test.ts`, capstone steps 2–3.
