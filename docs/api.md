# API contract (Assessment 02 and 13)

- Machine-readable spec: [`apps/api/openapi.yaml`](../apps/api/openapi.yaml) (OpenAPI 3.0.3, 60 operations, lints clean
  with Redocly). Served live at `/api/v1/openapi.json`, Swagger UI at `/api/docs`.
- Postman: [`docs/api/fincore.postman_collection.json`](api/fincore.postman_collection.json), generated from the spec
  by `python scripts/openapi_to_postman.py` (CI fails if it is out of date).
- Contract test: `apps/api/tests/api/platform.test.ts` calls every documented operation and fails if any is missing.

Base URL `/api/v1`. JSON only. Authentication: `Authorization: Bearer <access token>` (the web app's BFF adds it
from an httpOnly cookie). Every response carries `X-Request-Id`.

## Money

Requests send amounts as **decimal strings** (`"2005.00"`, max two decimals). JSON numbers are refused for amounts
(a float like `0.1` is already inexact). Responses give both forms:

```json
{ "amount": "2005.00", "amountMinor": 200500, "currency": "INR" }
```

Every wallet and transfer response also carries `"simulated": true`.

## Transaction lifecycles

```
Transfer:       pending_confirmation ──► completed ──► reversed
                       │      └────────► cancelled      (customer cancels, or hold expires after 15 min)
                       └───────────────► failed         (recorded with failure_code, e.g. INSUFFICIENT_FUNDS)
Top-up:         requires_confirmation ─► processing ─► succeeded | failed      (final state set ONLY by webhook)
Refund:         pending ─► succeeded | failed
Dispute:        open ─► under_review ─► resolved_customer | resolved_rejected
Settlement:     pending ─► settled | failed  (failed: payments released for the next run)
```

Transitions not listed are refused with `409 INVALID_STATE`. The tables live in
`apps/api/src/modules/transfers/state.ts` and `apps/api/src/modules/disputes/routes.ts` and are unit-tested.

## Ledger semantics

Each money movement is one journal with two or more entries; debits equal credits (checked in code and again by
the database at COMMIT). Entries are never edited or deleted; a correction is a **reversal journal** that mirrors the
original and points to it (`reverses_id`, unique → reversible once). Wallets are liabilities: a credit increases them.
Transfers of more than 1,000.00 pay a fee of 0.50 % (half-even, min 5.00, max 250.00) credited to `fee_revenue`.
See [database.md](database.md) for the posting table and [financial-calculations.md](financial-calculations.md).

## Idempotency

| Endpoint | Header | Behaviour |
| --- | --- | --- |
| `POST /transfers` | `Idempotency-Key` **required** (8–100 chars `[A-Za-z0-9_-]`) | Same key + same body → original result again with `Idempotent-Replayed: true` (including a recorded failure). Same key + different body → `422 IDEMPOTENCY_KEY_REUSED`. Parallel duplicates are safe (database UNIQUE). |
| `POST /payment-intents` | required | Same, and the key is passed on to the provider so it never creates two charges. |
| `POST /payment-intents/{id}/refunds` | required | Stored-response replay + provider refund idempotency key. |
| `POST /transfers/{id}/confirm`, `/cancel` | — | Naturally idempotent: confirming a completed transfer returns it unchanged. |

Clients should create **one key per user intention** and reuse it for retries (the web app does exactly that).

## Errors

Always `{ "error": { "code", "message", "requestId", "fields"?, "details"? } }`. Messages are safe to show.

| HTTP | Code | Meaning |
| --- | --- | --- |
| 400 | `VALIDATION_ERROR` | Bad input; `fields` maps field → messages |
| 400 | `INVALID_JSON`, `IDEMPOTENCY_KEY_REQUIRED`, `INVALID_SIGNATURE`, `MFA_INVALID`, `MFA_EXPIRED`, `MFA_ALREADY_USED` | |
| 401 | `UNAUTHENTICATED`, `TOKEN_INVALID`, `SESSION_REVOKED`, `TOKEN_REUSED`, `INVALID_CREDENTIALS`, `MFA_CODE_INCORRECT` (login) | |
| 403 | `FORBIDDEN` | Role not allowed |
| 403 | `REAUTH_REQUIRED` | Sensitive action: `POST /auth/reauth` with the password, then retry |
| 404 | `NOT_FOUND`, `ROUTE_NOT_FOUND` | Also returned for other customers' resources (existence not revealed) |
| 409 | `INVALID_STATE`, `ALREADY_REVERSED`, `VERSION_CONFLICT`, `DISPUTE_ALREADY_OPEN`, `BENEFICIARY_EXISTS`, `TRANSFER_EXPIRED`, `REFRESH_ALREADY_ROTATED`, `CONCURRENT_UPDATE` | |
| 413 | `PAYLOAD_TOO_LARGE` | |
| 422 | `INSUFFICIENT_FUNDS` (`details.transferId`), `IDEMPOTENCY_KEY_REUSED`, `ACCOUNT_FROZEN`, `CURRENCY_MISMATCH`, `SAME_ACCOUNT`, `AMOUNT_TOO_LARGE`, `BENEFICIARY_UNAVAILABLE`, `ACCOUNT_NOT_FOUND`, `REVERSAL_INSUFFICIENT_FUNDS`, `REFUND_EXCEEDS_PAYMENT`, `REFUND_REQUIRED_FIRST`, `NOT_DISPUTABLE`, `NOTHING_TO_SETTLE`, `CARD_NOT_TEST_CARD`, `WALLET_LIMIT`, `MFA_CODE_INCORRECT` (transfer, `details.attemptsLeft`) | Business rule refused |
| 423 | `ACCOUNT_LOCKED` | 5 failed sign-ins → 15-minute lock |
| 429 | `RATE_LIMITED`, `MFA_TOO_MANY_ATTEMPTS` | `Retry-After` header |
| 500 | `INTERNAL_ERROR` | Details only in logs, by request id |
| 503 | `FINANCE_ENGINE_UNAVAILABLE` | Analytics down; nothing was changed |

## Webhook signatures

`POST /api/v1/webhooks/provider`, header `FinCore-Signature` (Stripe's `Stripe-Signature` is accepted too, same scheme):

```
FinCore-Signature: t=1764604800,v1=<hex HMAC-SHA256(PROVIDER_WEBHOOK_SECRET, "1764604800." + rawBody)>
```

Rejected (400 `INVALID_SIGNATURE`) if missing, malformed, mismatched (constant-time compare) or older than 300 s.
The HMAC covers the **raw bytes**, so the route is mounted before the JSON parser. Responses: `200` with
`{ received, duplicate, outcome: applied | ignored | flagged }`; duplicates return 200 so the provider stops retrying.

Signing an event yourself (Node):

```js
const body = JSON.stringify(event);
const t = Math.floor(Date.now() / 1000);
const sig = crypto.createHmac('sha256', secret).update(`${t}.${body}`).digest('hex');
fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json', 'FinCore-Signature': `t=${t},v1=${sig}` }, body });
```

## Pagination

Keyset pagination on list endpoints: `?limit=1..100` (default 25) and `?cursor=<opaque>`; responses are
`{ data: [...], page: { nextCursor } }` (null on the last page). Cursors encode `(created_at, id)` at microsecond
precision, so pages never skip or repeat rows even when many rows share a timestamp. Lists also accept filters
(`status`, `direction`).

## Statement exports

`GET /wallets/{id}/statement?from=YYYY-MM-DD&to=YYYY-MM-DD[&format=csv]` covers `[from, to)` (max 366 days).
JSON gives opening, credits, debits, closing, `balanced` and every entry with a running balance. CSV starts with
two `#` header lines (marked **SIMULATED FUNDS**), quotes every cell and neutralises spreadsheet formula injection
(cells beginning `= + - @` that are not numbers get a leading `'`).

## Test-mode setup

- Default provider: **simulated** ("SimPay"), no network. Test cards: `4242424242424242` succeeds,
  `4000000000000002` is declined; anything else → `422 CARD_NOT_TEST_CARD`. Outcomes arrive as signed webhooks
  delivered by the worker to `SIM_WEBHOOK_URL`.
- Incident drills (non-production only): `simulate.duplicateWebhook` and `simulate.amountOverrideMinor` on confirm;
  `simulateFailure` on settlements.
- Stripe test mode: `PAYMENT_PROVIDER=stripe` + `STRIPE_SECRET_KEY=sk_test_…` (live keys are refused at start-up) and
  point a Stripe test webhook at `/api/v1/webhooks/provider` with its signing secret in `PROVIDER_WEBHOOK_SECRET`.
- Email: Mailpit at http://localhost:8025 (Docker). SMS: sandbox log + `GET /me/notifications`.
- MFA: `MFA_DEV_ECHO=true` returns one-time codes in responses (demo/test only; off in production config).

## Demo accounts (synthetic)

| Email | Role | MFA |
| --- | --- | --- |
| asha@fincore.test, ravi@fincore.test, meera@fincore.test | customer | no |
| support@fincore.test | support_agent | yes |
| analyst@fincore.test | operations_analyst | yes |
| finance@fincore.test | finance_admin | yes |
| admin@fincore.test | platform_admin | yes |

Password for all: `Password123!`.
