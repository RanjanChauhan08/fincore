# Contributing

1. Branch from `main`: `feat/<topic>`, `fix/<topic>`; hotfixes from the release tag (`docs/git-workflow.md`).
2. Commit with Conventional Commits, e.g. `feat(payments): …`, `fix(ledger): …`.
3. Before pushing: `npm run lint && npm run typecheck && npm test` in `apps/api` and `apps/web`; `ruff check . && pytest` in `services/analytics`.
4. Database changes: a **new** migration file; never edit an applied one.
5. API changes: update `apps/api/openapi.yaml` and run `python scripts/openapi_to_postman.py`.
6. Money/ledger/fee changes need a second reviewer (CODEOWNERS) and the PR template's ledger section.
7. Never commit secrets or real personal/financial data.
