# ADR 0004 — Integer minor units in the API, Decimal in the engine, shared fee vectors

**Decision:** the API stores and computes money as integer minor units (`bigint`), never floats; the Python engine uses
`Decimal` with half-even rounding for analytics. The transfer fee is needed synchronously when money moves, so the API
computes it itself (no network dependency on the money path); the engine has the same rule. Both suites run
`fixtures/fee-vectors.json`, and CODEOWNERS requires review of all three files together.
**Consequence:** no drift, no float error, and the money path keeps working if the engine is down (INC-4).
