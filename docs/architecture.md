# Architecture

FinCore is a simulated digital wallet, double-entry ledger and payment-processing platform. **No real money,
cards, bank accounts or personal data are used**; every balance is labelled "Simulated funds" and the payment
provider runs in test mode.

![System overview](diagrams/system-overview.png)

## Services and what each one owns

| Service | Technology | Owns | Does not own |
| --- | --- | --- | --- |
| `apps/web` | Next.js 15 App Router, React 19, TypeScript, Tailwind, TanStack Query, React Hook Form + Zod | Screens, client-side validation (for convenience only), the BFF proxy that keeps tokens in httpOnly cookies | Any business rule or data. It never talks to PostgreSQL. |
| `apps/api` | Node 22, Express 5, TypeScript, `pg` (raw SQL), Zod, BullMQ | **All authoritative data** (PostgreSQL), every business rule, authentication/RBAC, the ledger, transfers, payments, disputes, audit | Decimal analytics (delegated to the engine) |
| `apps/api` worker | same image, `dist/worker.js` | Outbox dispatch, email/SMS delivery, simulated webhook delivery, risk-scoring jobs, hold expiry | — |
| `services/analytics` (finance engine) | Python 3.13, FastAPI, Pydantic, `decimal` | Pure calculations: fees, interest, statement checks, reconciliation matching, risk rules, operations report | **Nothing persistent.** It receives records, computes, forgets. |
| PostgreSQL 16 | | System of record | |
| Redis 7 | | BullMQ queues, rate-limit counters (no authoritative data; `noeviction`) | |

Avoiding duplicated authoritative data: the finance engine never stores anything; the web app holds only a
cache of API responses (TanStack Query). The fee rule exists in both TypeScript (integer minor units, used when
money moves) and Python (Decimal, used for analytics), and **both are pinned to the same test vectors** in
`fixtures/fee-vectors.json`, so they cannot drift apart silently (ADR 0004).

## Request trace: "send money" from browser to database and back

![Transfer flow](diagrams/transfer-flow.png)

1. The browser posts to `/api/bff/transfers` with an `Idempotency-Key` it generated once for this attempt.
2. The BFF checks the Origin (CSRF), reads the access token from the httpOnly cookie (refreshing it if needed)
   and forwards the call to `POST /api/v1/transfers`.
3. Express: request id → auth (token + live session + role re-read from the DB) → Zod validation →
   `transferService.create`.
4. One transaction locks the three accounts in id order, checks the available balance, writes the journal and
   entries (a trigger updates balances; a CHECK forbids negative wallets), the transfer row, the audit event, the
   outbox event and the notification rows. At COMMIT a deferred trigger re-checks debits = credits.
5. The response travels back through the BFF; the worker later sends the (sandbox) email and runs risk scoring.

## Concurrency decisions

| Where | Choice | Why |
| --- | --- | --- |
| Money movement (transfers, confirmations, reversals, refunds, top-up crediting, settlements) | **Pessimistic row locks** (`SELECT … FOR UPDATE`), accounts locked in a fixed order (by id) | A money movement must not fail on a version clash and push the client into a blind retry. Locking serialises spenders of the same wallet; fixed order prevents deadlocks. Proven by `tests/api/concurrency.test.ts` (20 parallel transfers → exactly 5 succeed; opposite-direction transfers do not deadlock). |
| Duplicate requests | `UNIQUE (owner_id, idempotency_key)` on transfers and payment intents; the losing insert rolls back the whole transaction | Correct even when retries arrive in parallel (10 simultaneous retries → 1 transfer). |
| Duplicate webhooks | `UNIQUE (provider, provider_event_id)` inserted in the same transaction as the posting, plus a status check under lock | At-least-once delivery becomes exactly-once effect. |
| Disputes | **Optimistic concurrency** (`version` column, 409 `VERSION_CONFLICT`) | Human workflow: a stale screen should be told, not blocked. |
| Background work | Transactional outbox + `FOR UPDATE SKIP LOCKED`; job ids derived from row ids; idempotent processors | Retry-safe; failed jobs land in `failed_jobs` with a controlled retry. |
| Pagination | Keyset `(created_at, id)` cursors with microsecond precision | See postmortem 2026-12-01 (pagination skipped entries). |

## Cross-cutting

- **Errors:** one shape `{ error: { code, message, requestId, fields?, details? } }`; no stack traces leave the API.
- **Observability:** pino JSON logs with redaction (passwords, tokens, one-time codes, signatures), `X-Request-Id`
  propagated edge → web → API → engine, Prometheus metrics (`/metrics`: HTTP latency, money movements, webhook
  outcomes, jobs), `/health` (liveness) and `/ready` (DB + Redis).
- **Graceful shutdown:** API stops accepting, finishes in-flight requests, stops workers, closes Redis and the pool;
  the engine reports not-ready and drains (`--timeout-graceful-shutdown 20`); containers use tini.
- **Versioning:** everything is under `/api/v1`; breaking changes would go to `/api/v2`.

Decision records: [docs/adr](adr/).
