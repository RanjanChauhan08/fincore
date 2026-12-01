# Runbook

| Symptom | Check | Action |
| --- | --- | --- |
| `/ready` = 503 | `docker compose ps`, `logs db api` | Database down: restart `db`; money movement stops until it is back (by design) |
| `/ready` = `degraded` (Redis fail) | `logs redis` | Transfers still work; notifications/jobs queue in the outbox and catch up after Redis returns |
| Top-ups stuck in `processing` | `SELECT * FROM provider_events ORDER BY id DESC LIMIT 20;` and worker logs | Webhook not delivered or rejected (`fincore_webhook_events_total{outcome="rejected"}` → check `PROVIDER_WEBHOOK_SECRET`). Never credit by hand: replay the provider event. |
| `provider_amount_mismatch` alert | the alert's `details`, reconciliation run | Do not credit. Contact the provider; resolve with an approved adjustment journal (two-person rule). INC-2. |
| Settlement `failed` | settlement `failure_reason` | Payments were released; fix the cause and run settlement again. `pending` too long → `POST /ops/settlements/{id}/retry`. |
| Ledger invariant not ok | `GET /ops/ledger/trial-balance` | Sev-1: freeze affected wallets, stop deploys, follow incident-response.md. |
| Many `failed_jobs` | Administration page | Fix cause, then Retry (processors are idempotent). |
| Risk scan 503 | engine container | Restart `finance-engine`; nothing else is affected. INC-4. |
| Customer locked out | Administration → Unlock (audited) | |
| Suspected account takeover | | Freeze wallet (reauth required), `logout-all` for the user (admin disables/re-enables), review audit trail |

Useful SQL (read-only):

```sql
SELECT * FROM audit_events WHERE entity_id = '<id>' ORDER BY id;
SELECT outcome, count(*) FROM provider_events GROUP BY 1;
SELECT status, count(*) FROM notifications GROUP BY 1;
```
