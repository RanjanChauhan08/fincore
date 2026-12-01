# INC-5 — Suspicious activity alert: structuring (drill, 2026-12-01)

**Severity:** n/a (detection working) · **Evidence:** `evidence/runs/incident-drills.txt`, screenshot `13-risk-alerts-decision-support.png`

## Timeline (UTC)
- 15:45:32.6–.69 Asha sends three transfers of 9,800.00 — each just below the 10,000.00 confirmation threshold, so none needs a one-time code.
- 15:45:32.70 Risk scan (and the per-transfer risk job) evaluate the last hour: alert `structuring`, high: "3 transfers just below the 10000.00 confirmation threshold."
- 15:45:32.72 Analyst escalates with a note. The customer is **not** blocked automatically; finance decides (e.g. freeze the wallet with re-authentication, or dismiss).

## Root cause
Splitting amounts to stay under a control threshold is a known evasion pattern.

## Response
Analyst review → escalate → finance may freeze (audited) and request information. Scores are decision support,
not proof of fraud; false positives (e.g. rent in instalments) are expected and dismissed with a note.

## Regression tests
`test_risk.py › test_structuring_flag`, `wallets-ops.test.ts › risk scan calls the finance engine and stores deduplicated alerts`, web `ops.test.tsx › risk alerts`.

## Prevention / follow-up
Tune thresholds on real (consented) data before any production use; consider requiring confirmation for repeated
near-threshold transfers within 24 h.
