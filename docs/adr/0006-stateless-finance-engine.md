# ADR 0006 — Stateless Python finance engine

**Decision:** FastAPI service with no database; the API sends records and receives results, authenticated with a
60-second service JWT. It owns calculations (Decimal), risk rules and reconciliation matching. **Consequences:** single
source of truth stays in PostgreSQL; the engine scales and restarts freely; the API must bound calls with timeouts and
degrade gracefully (INC-4).
