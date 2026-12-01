# ADR 0001 — Raw SQL with `pg` instead of an ORM

**Status:** accepted. **Context:** the ledger relies on row locks in a fixed order, `FOR UPDATE SKIP LOCKED`, deferred
constraint triggers, partial unique indexes, `unnest` bulk inserts and `ON CONFLICT` semantics. **Decision:** `pg`
with parameterised SQL in small repositories/services; numbered SQL migrations with checksums. **Consequences:** full
control and visibility of every money query; no generated types — Zod validates inputs and TypeScript row types are
declared next to queries; all SQL uses placeholders (no injection).
