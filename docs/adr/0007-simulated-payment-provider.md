# ADR 0007 — Simulated provider by default, Stripe test mode as an adapter

**Context:** the assessment requires a test-mode provider integration, CI has no network, and no real payment data may
be used. **Decision:** a provider interface with a fully simulated provider (own records, idempotency, test cards,
signed asynchronous webhooks, payouts that can fail) used by tests and the demo, plus a Stripe test-mode adapter that
refuses live keys. **Consequences:** every failure mode (duplicates, mismatches, failed payouts) can be reproduced on
demand; the Stripe adapter is marked "not exercised in CI" (docs/limitations.md).
