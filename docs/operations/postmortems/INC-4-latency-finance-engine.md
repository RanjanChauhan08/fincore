# INC-4 — Latency: finance engine unavailable (drill, 2026-12-01)

**Severity:** Sev-3 · **Impact:** analytics features degraded for ~25 s; money movement unaffected · **Evidence:** `evidence/runs/incident-latency-drill.txt`, `/metrics`

## Timeline (UTC)
- 15:45:39 Finance engine stopped (simulated crash).
- 15:45:40.2 Operations report: 200 in 295 ms with `last24h: {unavailable: true}`; ledger figures intact.
- 15:45:40.6 Risk scan: `503 FINANCE_ENGINE_UNAVAILABLE` in 380 ms (fail fast, nothing changed).
- 15:45:40.6 Customer transfer list: 200 in 8 ms (no dependency on the engine).
- 15:45:44 First restart attempt failed fast: the engine refused to start without `SERVICE_TOKEN_SECRET` (configuration check working as designed).
- 15:46:05 Engine restarted with its secret; report 200 in 16 ms with analytics; scan 200 in 13 ms.

## Root cause
A dependency outage. The risk was requests hanging on it and exhausting API capacity.

## What kept latency bounded
5 s timeout per call, 2 retries with jittered back-off only for pure computations, a degraded report instead of an
error, and no engine call on any money path. p95 of `/ops/reports/summary` stayed < 0.7 s (`http_request_duration_seconds`).

## Corrective actions
Docker health check restarts the engine; alert on `/ready` of the engine and on `FINANCE_ENGINE_UNAVAILABLE` rate.
Possible next step: circuit breaker to skip calls for 30 s after repeated failures.
