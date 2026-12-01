# INC-2 — Provider reports a different amount; settlement mismatch (drill, 2026-12-01)

**Severity:** Sev-2 · **Customer impact:** one top-up delayed, not lost · **Evidence:** `evidence/runs/incident-drills.txt`, `capstone-run.txt` step 4

## Timeline (UTC)
- 15:45:26 Ravi tops up 400.00. The drill makes the provider report **4,000.01** in its success event.
- 15:45:32 Webhook verified; amount ≠ intent → outcome `flagged`; wallet **not** credited (balance unchanged 21,750.00);
  high-severity alert `provider_amount_mismatch`: "Provider reported 4000.01 INR for a 400.00 INR payment. Not credited; needs review."
- 15:45:32 Analyst runs reconciliation: `clean=false`, `status_mismatch` for the reference (provider succeeded, ledger processing).
- Separately (capstone): a provider payout fails (`bank_account_restricted (simulated)`); settlement `failed`, no
  journal written, payments released; the next run settles the same payments (76,000.00 in the capstone run).

## Root cause
Provider-side data disagreed with ours (in real life: currency conversion, partial capture, provider bug). The risk was
"fixing" it automatically by crediting either amount.

## Corrective action
Credit only when amount **and** currency match the intent; otherwise flag and hold. Payout failures never produce
ledger entries; the settlement records the reason and releases the payments.

## Proof of recovery
Wallet untouched, alert raised, reconciliation shows the exception with both amounts; ledger invariants ok.
Resolution path (runbook): confirm with the provider, then post an approved adjustment or refund; reconciliation becomes clean.

## Regression tests
`payments.test.ts › flags a provider amount mismatch instead of crediting it`, `› settlement: a failed payout writes no ledger entry…`, `› reconciliation … finds provider records missing from the ledger`.

## Prevention
Daily reconciliation run (scheduled job recommended), alert on any non-matched item.
