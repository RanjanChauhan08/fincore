# Payments, webhooks and notifications (Assessment 08)

## Provider adapters

`apps/api/src/providers/types.ts` defines what FinCore needs from a provider (create/confirm intent, refund,
payout, list records). Two implementations:

| Provider | Status | Notes |
| --- | --- | --- |
| `simulated` ("SimPay") — default | **Complete, used by all tests and the demo** | Keeps its own records in `sim_provider_objects` (standing in for the provider's remote database), honours idempotency keys, accepts only test cards, and reports outcomes through **signed webhooks delivered asynchronously** by the worker with retries. |
| `stripe` (test mode) | **Implemented, not exercised in CI** (needs network and a key) | REST calls with `Idempotency-Key` on every POST, 8 s timeout, bounded retries only for idempotent calls; `sk_live_` keys are refused at start-up. Payouts are not supported in this mode. |

This is a sandbox integration: no real card data or money is ever processed.

## Webhook processing guarantees

1. **Authenticity:** HMAC-SHA256 over `t.rawBody`, constant-time comparison, 5-minute tolerance.
2. **At most once:** `provider_events (provider, provider_event_id)` is UNIQUE and inserted in the same transaction
   as the ledger posting. Duplicates (sequential or concurrent) return 200 `duplicate: true`.
3. **Credit once:** the payment intent is locked and its status checked; `journal_id` is UNIQUE.
4. **Disagreements are flagged, not fixed:** a different amount or an unknown payment raises a high-severity alert
   and leaves the wallet untouched (INC-2).
5. Every event is stored with its outcome (`applied`, `ignored`, `flagged`) for audit and reconciliation.

## Reconciling provider event ids

`POST /ops/reconciliation/runs` pulls the provider's records and FinCore's payment intents, sends both to the finance
engine and stores every exception (`reconciliation_items`). Settlement (`POST /ops/settlements`) pays collected
top-ups to the settlement bank; a failed payout writes **no** ledger entry and releases the payments for the next run.

## Email / SMS sandbox

| Channel | Sandbox | Where to look |
| --- | --- | --- |
| Email | SMTP to **Mailpit** (Docker), or log-only when `SMTP_URL` is unset | http://localhost:8025 |
| SMS | Sandbox logger with simulated message ids (no SMS gateway) | API logs, `GET /me/notifications`, the Messages page |

Notifications are rows written in the business transaction with a `dedupe_key` (unique) and an outbox event; the
worker sends them with retries (5 attempts, exponential back-off) and skips rows already `sent`, so retries never
message a customer twice. Exhausted jobs go to `failed_jobs` (retry from Administration).

## Tests

`apps/api/tests/api/payments.test.ts`: duplicate and concurrent webhooks, bad/stale/tampered signatures, amount
mismatch, declined card, idempotent intent creation, refunds (permission, over-refund, refund-webhook duplicate),
failed then successful settlement, reconciliation finding a provider record missing from the ledger.
