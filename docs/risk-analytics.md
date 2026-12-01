# Risk analytics (Assessment 06)

> **Risk scores are decision support for an operations analyst, not proof of fraud.** No rule blocks a customer,
> freezes a wallet or moves money on its own. Every alert carries this disclaimer in the API and the UI, and needs a
> human decision (acknowledge, escalate, dismiss — all audited).

Engine: `services/analytics/app/risk.py` (FastAPI `POST /v1/risk/score`, `POST /v1/reports/operations`).
Caller: `apps/api/src/modules/ops/risk.ts`. Data: synthetic only.

## Rules

| Rule | Signal | Score |
| --- | --- | --- |
| `velocity` | more than 5 outgoing transfers inside any 1-hour window (sliding window) | 40 + 10 per extra transfer |
| `large_vs_usual` | largest transfer ≥ 5,000.00 and ≥ 5× the customer's median of the others | 50 |
| `structuring` | 3+ transfers between 90 % and 100 % of the 10,000.00 confirmation threshold | 70 |
| `new_beneficiary` | ≥ 5,000.00 to a beneficiary added less than 24 h earlier | 45 |
| `rapid_in_out` | ≥ 80 % of a top-up sent out within 30 minutes | 40 |

Customer score = highest rule score + 10 per additional rule (max 100); severity high ≥ 70, medium ≥ 40.
Platform-level alerts also come from payments: `provider_amount_mismatch`, `provider_unknown_payment`, `settlement_failed`.

## How it runs

- On demand: an analyst runs **Run risk scan** (`POST /ops/risk/scan`, last N hours).
- Near real time: every completed transfer and top-up emits an outbox event; the worker scores that customer.
- Alerts are deduplicated by `rule + customer + day`, so rescans and job retries never duplicate them.
- If the engine is down the scan fails fast with `503 FINANCE_ENGINE_UNAVAILABLE`; money movement is unaffected
  (it never depends on the engine). See postmortem INC-4.

## Operations reporting

`GET /ops/reports/summary` combines SQL figures (transfers by status, wallet liabilities, fee revenue, open alerts,
disputes, ledger invariants) with the engine's 24-hour volumes and hourly histogram; it degrades gracefully when the
engine is unavailable.

## Limitations

Rules are deliberately simple and explainable; thresholds are not tuned on real data (there is none). False
positives are expected — e.g. a customer paying rent in three instalments can trigger `structuring`.
