# Testing strategy (Assessment 12)

| Layer | Tool | Where | Count |
| --- | --- | --- | --- |
| API integration (real PostgreSQL, Redis and the real Python engine) + unit | Vitest + Supertest | `apps/api/tests` | 96 |
| Finance engine unit + API | pytest + FastAPI TestClient (HTTPX) | `services/analytics/tests` | 52 |
| Web unit, component (React Testing Library) and route-handler tests | Vitest + RTL | `apps/web/tests` | 26 |
| End-to-end, full stack, desktop + mobile | Playwright | `apps/web/tests/e2e` | 13 |
| Capstone and incident drills against a running stack | `apps/api/scripts/*.ts` | `evidence/runs` | 6 + 5 |

Captured runs: `evidence/test-results/`. Coverage: API 85 % lines, engine 97 %.

## Required cases → tests

| Case | Test |
| --- | --- |
| Insufficient funds (incl. fee, exact boundary) | `transfers.test.ts › refuses insufficient funds…`, `› counts the fee in the balance check (exact boundary)` |
| Duplicate requests | `transfers.test.ts › replays a retried request…`; `concurrency.test.ts › 10 simultaneous retries…`; `payments.test.ts › payment intent creation is idempotent`; web `› reuses the same Idempotency-Key when retrying` |
| Concurrent transfers | `concurrency.test.ts › 20 simultaneous transfers…`, `› opposite directions … do not deadlock`; capstone step 2 |
| Reversals | `transfers.test.ts › finance can reverse once…` (parallel double reversal → 200 + 409), `› refuses a reversal when the receiver already spent the money`; `disputes.test.ts` |
| Webhook replay | `payments.test.ts › … exactly once for duplicate deliveries` (3 concurrent + new event id), `› rejects … stale …`, refund webhook duplicate; capstone step 1 |
| Rounding boundaries | `pure.test.ts › fee for $amount…` (17 shared vectors) and `› rounds half to even`; `test_money_fees.py`; `test_calculations.py › interest rounds once` |
| Failed settlement | `payments.test.ts › settlement: a failed payout writes no ledger entry…`; capstone step 4 |
| Ledger balance invariants | `expectLedgerHealthy()` after every money test; `ledger-db.test.ts` (DB rejects unbalanced, immutable, negative, double reversal) |
| Authorization / boundaries | `auth.test.ts`, `wallets-ops.test.ts › role matrix`, other customers' wallets/beneficiaries → 404, web middleware |
| Invalid input | Zod field errors on every endpoint; engine refuses floats/extra fields; web form tests |
| Failure paths | finance engine down (`incident-latency-drill.txt`), declined card, expired hold, wrong OTP, stale version |

## How to run

```bash
# Postgres + Redis (Docker) and a Python env with services/analytics/requirements-dev.txt
docker compose up -d db redis
cd apps/api && npm ci && PYTHON=python npm test           # starts the finance engine itself
cd apps/web && npm ci && npm test && npm run test:e2e      # e2e builds and starts the full stack
cd services/analytics && pip install -r requirements-dev.txt && pytest
```
