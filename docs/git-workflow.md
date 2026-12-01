# Git and change governance (Assessment 10)

## Branches and protection

- `main` is protected (GitHub → Settings → Branches → rule for `main`):
  require a pull request, **1 approval (2 for paths owned in CODEOWNERS as money-critical)**, review from code owners,
  dismiss stale approvals, all CI checks green (`api`, `web`, `python`, `contract`, `e2e`, `security`, `images`,
  `commitlint`), linear history, no force pushes, no deletion; include administrators.
- Short-lived branches: `feat/…`, `fix/…`, `docs/…`; `release/x.y` when stabilising; `hotfix/…` from a tag.

## Semantic commits and releases

[Conventional Commits](https://www.conventionalcommits.org) enforced on pull requests by `commitlint.yml`
(scopes: `api, web, engine, ledger, payments, auth, db, deploy, ci, docs, deps, infra, release`).
Releases are annotated tags `vMAJOR.MINOR.PATCH`; a tag triggers `release.yml` (signed images, GitHub release,
staging deploy). History in this repository: `v1.0.0` (all assessments) and `v1.0.1` (hotfix below).

## Reviewed changes to ledger and calculation logic

`.github/CODEOWNERS` routes `lib/ledger.ts`, `lib/money.ts`, the transfers/payments/webhooks modules, the finance
engine and `fixtures/fee-vectors.json` to designated owners. The PR template has a **money and ledger impact**
section: invariant tests pass, fee vectors unchanged or changed in both engines together, second reviewer.

## Migration reviews

Migrations are append-only (the runner refuses edited files by checksum). The PR template's migration checklist:
new file, additive and backward-compatible (the previous release must run on the new schema, because deploys
migrate before switching images), locks considered, rollback plan.

## Safe hotfix workflow (demonstrated in this history)

```bash
git switch -c hotfix/pagination-cursor-precision v1.0.0   # branch from the released tag, not from main
# fix + regression test (wallets-ops.test.ts › pagination with identical timestamps)
git commit -m "fix(api): keep microsecond precision in pagination cursors"
# PR into main → CI → review → merge (no fast-forward, keeps the hotfix visible)
git switch main && git merge --no-ff hotfix/pagination-cursor-precision
git tag -a v1.0.1 -m "v1.0.1: hotfix pagination cursor precision"
# release.yml builds/signs v1.0.1 and deploys to staging; production via deploy.yml (approval required)
# rollback if needed: run deploy.yml with image_tag=v1.0.0
```

See `git log --graph --oneline --decorate` and docs/operations/postmortems/2026-12-01-statement-pagination-skipped-entries.md.
