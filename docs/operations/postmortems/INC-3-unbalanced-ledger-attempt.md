# INC-3 — Attempt to write an unbalanced journal (drill, 2026-12-01)

**Severity:** Sev-1 potential · **Impact:** none — blocked · **Evidence:** `evidence/runs/incident-drills.txt`

## Timeline (UTC)
- 15:45:32.48 A direct database session (simulating a buggy script or an operator) inserts a journal with a single
  1,000.00 credit to Ravi's wallet and tries to COMMIT.
- 15:45:32.48 COMMIT rejected: `journal … is unbalanced (debits 0, credits 100000, entries 1, currencies 1)`. Nothing persisted.
- 15:45:32.48 Editing an existing entry: `ledger_entries is append-only: UPDATE is not allowed`.
- 15:45:32.50 Trial balance invariants `ok=true`; balance unchanged.

## Root cause (of the risk)
Application checks alone do not protect against code paths that bypass them (scripts, migrations, future bugs).

## Controls
Deferred constraint trigger (debits = credits, ≥ 2 entries, one currency) at COMMIT; immutability triggers; wallet
non-negative CHECK; `assertBalanced()` in code (metric `fincore_money_movements_total{outcome="unbalanced_rejected"}`).

## Regression tests
`ledger-db.test.ts` (unbalanced, single-entry, currency mismatch, negative wallet, immutability, double reversal),
`pure.test.ts › ledger guard`.

## Prevention
Least privilege: the application role should not own the tables in production (owner role for migrations only);
alert on any `unbalanced_rejected`.
