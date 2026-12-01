# Secure CI/CD (Assessment 11)

| Workflow | Trigger | What it does |
| --- | --- | --- |
| `ci.yml` | every push/PR | **api**: lint, format, types, 96 tests incl. ledger/concurrency with coverage, build · **web**: lint, format, types, tests with coverage · **python**: ruff, pytest, Decimal benchmark · **contract**: Redocly lint + Postman collection up to date · **e2e**: Playwright full stack · **security**: gitleaks (full history), `npm audit --omit=dev --audit-level=high`, `pip-audit`, Trivy filesystem/config/secret scan · **images**: build all three images, Trivy image scan (HIGH/CRITICAL fail), assert non-root user, validate both Compose files |
| `commitlint.yml` | PRs | Conventional Commits |
| `release.yml` | tag `v*.*.*` | Build versioned images with SBOM + provenance, push to GHCR, **sign with cosign (keyless, GitHub OIDC)**, create the GitHub release, deploy to **staging** |
| `deploy.yml` | called by release (staging) or run by hand (staging/production) | **Verify cosign signatures**, wait for the `production` environment approval (required reviewers), back up, migrate, roll out, `/ready` check with **automatic rollback** to the previous tag, then HTTPS/header smoke tests |
| `dependabot.yml` | weekly/monthly | npm, pip, Actions and Docker base-image updates |

## Staging validation and approvals

GitHub → Settings → Environments: `staging` (no approval, secrets for the staging VM, `PUBLIC_URL`) and
`production` (required reviewers, wait timer optional, only `v*` tags may deploy). Production is never deployed by a
push; it is a manual run of `deploy.yml` with a release tag that has already passed staging.

## Rollback

Automatic when the new version fails `/ready`; manual by running `deploy.yml` with the previous tag. Migrations are
additive, so the previous version runs on the newer schema.

## Evidence

Local equivalents of every CI step were run before pushing; outputs are in `evidence/test-results/`. After the first
push, the Actions tab shows the CI run (add a screenshot to `evidence/screenshots/ci-run.png`).
