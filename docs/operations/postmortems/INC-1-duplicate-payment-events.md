# INC-1 — Duplicate payment events (drill, 2026-12-01)

**Severity:** Sev-2 potential (double credit) · **Customer impact:** none · **Evidence:** `evidence/runs/incident-drills.txt`, `evidence/runs/capstone-run.txt`

## Timeline (UTC)
- 15:45:24.9 Ravi's wallet 21,500.00. A 250.00 top-up is confirmed with `simulate.duplicateWebhook` → the provider queues the same `payment_intent.succeeded` event twice.
- 15:45:26.2 Intent `succeeded`; balance 21,750.00 (+250.00, once).
- 15:45:26.3 Metrics: `fincore_webhook_events_total{outcome="duplicate"}` incremented; `provider_events` holds one row for the event.

## Root cause
Providers deliver webhooks **at least once** (retries after timeouts, network splits). Without deduplication a
second delivery would post a second top-up journal.

## Why it did not cause harm (the corrective design)
`provider_events` has `UNIQUE (provider, provider_event_id)`; the insert happens in the same transaction as the
posting, so the second delivery inserts nothing and returns `200 duplicate=true`. Independently, the intent is locked
and only `processing` intents are credited, and `payment_intents.journal_id` is UNIQUE — a redelivery under a new
event id is `ignored`.

## Proof of recovery / regression tests
`payments.test.ts › credits the wallet only when the signed webhook arrives, exactly once for duplicate deliveries`
(3 concurrent deliveries + a new event id). Capstone step 1.

## Prevention
Alert when `outcome="duplicate"` exceeds its baseline (provider health signal); keep the dedupe table for 13 months.
