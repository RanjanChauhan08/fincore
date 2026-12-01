## What and why

<!-- One or two sentences. Link the issue: Closes #123 -->

## Type

- [ ] feat  - [ ] fix  - [ ] hotfix  - [ ] refactor  - [ ] docs/chore

## Money and ledger impact

- [ ] This change does **not** touch money movement, the ledger, fees or rounding
- [ ] It does, and: ledger invariant tests pass, the fee vectors in `fixtures/fee-vectors.json` are unchanged (or both engines and the vectors changed together), and a second reviewer approved

## Migration review (only if `apps/api/src/db/migrations/` changed)

- [ ] New file; existing migrations are never edited (the runner rejects changed checksums)
- [ ] Additive and backwards compatible: the previous release still runs against the new schema
- [ ] Locks considered (no long `ACCESS EXCLUSIVE` on big tables; `CREATE INDEX CONCURRENTLY` where needed)
- [ ] Rollback plan written below

## How to test

## Checklist

- [ ] Tests: success path, invalid input, permission/boundary case, failure path
- [ ] `npm run lint`, `npm run typecheck`, `npm test` and `pytest` pass locally
- [ ] API changes reflected in `apps/api/openapi.yaml` and the Postman collection regenerated
- [ ] No secrets, real personal or financial data
- [ ] Commit messages follow Conventional Commits
