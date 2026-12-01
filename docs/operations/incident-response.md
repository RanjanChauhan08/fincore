# Incident response

1. **Detect** — alert, reconciliation exception, customer report or dispute spike.
2. **Triage (≤ 15 min)** — severity: Sev-1 money wrong or ledger unbalanced; Sev-2 money delayed; Sev-3 degraded.
3. **Contain** — freeze wallets, disable a provider path, stop deploys. Never edit ledger rows (they are immutable
   anyway); corrections are reviewed reversal/adjustment journals.
4. **Investigate** — logs by `requestId`, `audit_events`, `provider_events`, reconciliation items, metrics.
5. **Fix** — hotfix branch from the release tag (git-workflow.md), regression test, review, release, deploy.
6. **Prove recovery** — ledger invariants ok, reconciliation clean or explained, affected customers made whole.
7. **Postmortem** within 2 working days: timeline, root cause, corrective actions, prevention. Blameless.

Postmortems (each reproduced against the running system; raw output in `evidence/runs/`):

| Id | Incident | File |
| --- | --- | --- |
| INC-1 | Duplicate payment events | [postmortems/INC-1-duplicate-payment-events.md](postmortems/INC-1-duplicate-payment-events.md) |
| INC-2 | Mismatched provider amount / settlement | [postmortems/INC-2-mismatched-provider-settlement.md](postmortems/INC-2-mismatched-provider-settlement.md) |
| INC-3 | Unbalanced ledger attempt | [postmortems/INC-3-unbalanced-ledger-attempt.md](postmortems/INC-3-unbalanced-ledger-attempt.md) |
| INC-4 | Latency: finance engine unavailable | [postmortems/INC-4-latency-finance-engine.md](postmortems/INC-4-latency-finance-engine.md) |
| INC-5 | Suspicious activity alerts (structuring) | [postmortems/INC-5-suspicious-activity.md](postmortems/INC-5-suspicious-activity.md) |
| INC-6 | Real defect: statement pagination skipped entries | [postmortems/2026-12-01-statement-pagination-skipped-entries.md](postmortems/2026-12-01-statement-pagination-skipped-entries.md) |
