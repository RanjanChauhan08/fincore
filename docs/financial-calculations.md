# Financial calculations (Assessment 05)

Code: `services/analytics/app/{money,fees,interest,statements,reconcile}.py`. Tests: `services/analytics/tests/`.
Benchmark: `services/analytics/bench.py` (output in `evidence/runs/decimal-benchmark.txt`).

## Rules

- Every amount is a `decimal.Decimal`. Amounts enter as **strings**; floats (and booleans) are rejected at the boundary
  with `INVALID_AMOUNT`. Pydantic models forbid unknown fields.
- Intermediate maths runs in a decimal128 context (34 significant digits).
- **Rounding:** `ROUND_HALF_EVEN` (banker's rounding) to the currency's minor unit (INR/USD 2 places, JPY 0),
  applied **once at the end** of each calculation. Half-even removes the upward bias of half-up over many postings.
- Validation: at most the currency's decimal places, > 0 unless explicitly allowed, finite, ≤ 1,000,000,000.

## Fee schedule (shared with the Node API)

`fee = 0` if amount ≤ 1,000.00; otherwise `round_half_even(amount × 0.50 %)` clamped to [5.00, 250.00].
The Node API (which moves the money) implements the same rule in integer minor units (`divRoundHalfEven`).
Both test suites run the same 17 vectors in `fixtures/fee-vectors.json`, including the ties:

| Amount | Raw 0.5 % | Fee | Why |
| --- | --- | --- | --- |
| 2001.00 | 10.005 | 10.00 | tie → even (0) |
| 2003.00 | 10.015 | 10.02 | tie → even (2) |
| 2005.00 | 10.025 | 10.02 | tie → even (2) |
| 1000.01 | 5.00005 | 5.00 | minimum fee |
| 50001.00 | 250.005 | 250.00 | maximum fee |

## Interest

ACT/365 simple daily interest on each day's closing balance, summed at full precision, rounded once:
10.00 at 3.65 % for 10 days → 0.001/day → **0.01** (rounding daily would give 0.00). Rates are limited to 0–50 %;
periods to 366 days.

## Statements

`opening + credits − debits = closing`, checked to the minor unit; a difference is reported, never hidden.
The API computes statements in integer minor units (`walletService.statement`) and returns `balanced`.

## Reconciliation

Matches provider records and ledger records by provider reference and classifies each as `matched`,
`amount_mismatch`, `status_mismatch`, `missing_in_ledger`, `missing_at_provider`, `duplicate_at_provider`,
with Decimal totals and difference.

## Sample input/output

`services/analytics/samples/` contains request/response pairs (`fee-*.json`, `reconcile-*.json`). Example:

```http
POST /v1/fees/transfer      {"amount": "2005.00", "currency": "INR"}
200 {"data": {"amount": "2005.00", "fee": "10.02", "total": "2015.02", "currency": "INR"}}
```

## Benchmark (correctness and performance)

```
correctness: 1,000,000 x 0.10 -> float 100000.00000133288 (drift 0.0000013329), Decimal 100000.00
performance: 100,000 fee calculations in ~0.5s (~200,000/s)
performance: reconciled 50,000 + 50,000 records in ~0.3s
```
