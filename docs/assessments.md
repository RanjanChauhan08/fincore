# Assessment map — where each requirement is implemented and evidenced

| # | Assessment | Implementation | Tests / evidence | Docs |
| --- | --- | --- | --- | --- |
| 01 | Financial customer frontend | `apps/web` (customer `/app`, operations `/ops`) | 26 web tests, 13 e2e, 19 screenshots | [frontend.md](frontend.md) |
| 02 | Financial REST APIs | `apps/api/src/modules/*` (60 operations: accounts/profile, wallets, beneficiaries, transfers, payment intents, refunds, reversals, disputes, statements, ops) | `transfers`, `payments`, `disputes`, `wallets-ops` tests; Postman | [api.md](api.md) |
| 03 | Double-entry ledger database | `migrations/002_ledger.sql` (accounts, journals, entries, holds, settlements), audit table, triggers, checks | `ledger-db.test.ts`, invariants after every money test | [database.md](database.md) |
| 04 | Identity and authorization | `modules/auth`, `lib/mfa.ts`, `middleware/auth.ts`, `lib/permissions.ts` | `auth.test.ts`, role matrix test, web route tests | [security.md](security.md) |
| 05 | Python financial calculations | `services/analytics/app/{money,fees,interest,statements,reconcile}.py`, `bench.py`, `samples/` | 52 pytest tests, shared fee vectors, benchmark | [financial-calculations.md](financial-calculations.md) |
| 06 | FastAPI risk analytics | `app/risk.py`, `/v1/risk/score`, `/v1/reports/operations`, `modules/ops/risk.ts` | `test_risk.py`, risk scan test, INC-5 | [risk-analytics.md](risk-analytics.md) |
| 07 | Transfer consistency engine | `modules/transfers/service.ts`, `state.ts`, `lib/ledger.ts` | `transfers.test.ts`, `concurrency.test.ts`, capstone | [architecture.md](architecture.md#concurrency-decisions), ADR 0003 |
| 08 | Payment and notification integrations | `providers/*`, `modules/webhooks`, `modules/payments`, `lib/channels.ts`, worker | `payments.test.ts`, INC-1/2 | [payments.md](payments.md) |
| 09 | Containerized financial stack | 3 Dockerfiles (non-root), `docker-compose.yml` (+ Mailpit, internal data network, health checks, volumes), `docker-compose.prod.yml` (Docker secrets, read-only, no DB ports, nginx, backups) | CI image build + Trivy + non-root check; local run on Windows | [deployment.md](deployment.md) |
| 10 | Git and change governance | CODEOWNERS, PR template (ledger + migration review), commitlint, tags `v1.0.0`/`v1.0.1`, hotfix branch in history | `git log --graph` | [git-workflow.md](git-workflow.md) |
| 11 | Secure financial CI/CD | `.github/workflows/{ci,release,deploy,commitlint}.yml`, Dependabot | first Actions run | [ci-cd.md](ci-cd.md) |
| 12 | Ledger and payment testing | all of the above | 96 + 52 + 26 + 13 tests, `evidence/test-results` | [testing-strategy.md](testing-strategy.md) |
| 13 | Financial API contracts | `openapi.yaml` (Redocly-clean), Postman collection, contract test | `platform.test.ts` | [api.md](api.md) |
| 14 | Secure deployment and recovery | `render.yaml`, nginx TLS, `infra/backup/*` (AES-256 encrypted, restore drill), env configs | `evidence/runs/backup-restore-drill.txt` | [deployment.md](deployment.md) |
| 15 | Financial incident simulation | `scripts/incident-drill.ts`, 6 postmortems | `evidence/runs/incident-*.txt` | [operations/incident-response.md](operations/incident-response.md) |
| Capstone | Concurrent transfers, duplicate webhooks, failed settlement, reversal, balanced ledger | `scripts/capstone.ts` | `evidence/runs/capstone-run.txt` (6/6 pass) | this file |

Submission package checklist (handbook section 9): repository + history ✓ · README with setup/migrations/seed/run/test/deploy ✓ ·
architecture, ER and data-flow diagrams ✓ (`docs/diagrams`) · OpenAPI + Postman ✓ · tests + reports ✓ · Dockerfiles + Compose ✓ ·
workflows ✓ (run evidence after first push) · deployment notes, HTTPS, backup/restore evidence ✓ (live URL after deploy) ·
demo script (`docs/demo-script.md`) and limitations ✓.
