# FinCore — Digital Wallet, Ledger & Payment Processing (Project 02)

> **Training system. Simulated funds only.** No real money, cards, bank accounts or personal data are used.
> The payment provider runs in test mode and every customer is synthetic.

Customers open wallets, add beneficiaries, top up by test card, send money, read statements and raise disputes.
Operations staff (support, operations analyst, finance admin, platform admin) investigate risk alerts, resolve
disputes, reverse transfers, settle and reconcile provider payments — on a double-entry ledger that the database
itself keeps balanced.

![System overview](docs/diagrams/system-overview.png)

| Part | Stack | Folder |
| --- | --- | --- |
| Web app (customer + operations) | Next.js 15, React 19, TypeScript, Tailwind, TanStack Query, React Hook Form + Zod | `apps/web` |
| Business API + worker | Node 22, Express 5, TypeScript, PostgreSQL (`pg`), Redis + BullMQ, Zod, pino, Prometheus | `apps/api` |
| Finance engine | Python 3.13, FastAPI, Pydantic, `decimal` | `services/analytics` |
| Infrastructure | Docker, Compose, nginx, encrypted backups, GitHub Actions, Render blueprint | root, `infra/`, `.github/` |

## Quick start (Docker)

Prerequisites: Docker Desktop (or Docker Engine + Compose v2).

```bash
cp .env.example .env            # then replace every placeholder secret
docker compose up --build       # db, redis, mailpit, migrate, seed, api, worker, finance-engine, web
```

- Web app: http://localhost:3000 · API docs: http://localhost:4000/api/docs · Mailpit (email sandbox): http://localhost:8025
- Sign in with a demo account (password `Password123!`): `asha@fincore.test` (customer), `support@`, `analyst@`,
  `finance@`, `admin@fincore.test` (staff; the one-time code is shown on screen in demo mode).
- Ports busy (e.g. another project on 3000/4000)? Set `WEB_HOST_PORT`, `API_HOST_PORT`, `MAIL_UI_HOST_PORT`, `DB_HOST_PORT`, `REDIS_HOST_PORT` in `.env`.
- Windows: double-click `scripts\windows\start-local.cmd` (output in `docker-start.log`).

## Local development without Docker for the apps

```bash
docker compose up -d db redis mailpit
# finance engine
cd services/analytics && python -m venv .venv && .venv/bin/pip install -r requirements-dev.txt   # Windows: .venv\Scripts\pip
SERVICE_TOKEN_SECRET=<same as API> .venv/bin/uvicorn app.main:app --port 8000
# API (new terminal)
cd apps/api && cp .env.example .env && npm ci
npm run migrate && npm run seed      # migrations and synthetic demo data
npm run dev                          # API on :4000
npm run dev:worker                   # worker (outbox, email/SMS sandbox, webhooks, risk jobs)
# web (new terminal)
cd apps/web && cp .env.example .env.local && npm ci && npm run dev   # :3000
```

`npm run db:reset` (API) rebuilds the database from the migrations and the seed (refuses to run in production).

## Tests

| Suite | Command | Result |
| --- | --- | --- |
| API (integration with real PostgreSQL, Redis and the Python engine; ledger, concurrency, webhooks…) | `cd apps/api && PYTHON=python npm test` | 96 passed |
| Finance engine | `cd services/analytics && pytest` | 52 passed |
| Web (unit, component, route handlers) | `cd apps/web && npm test` | 26 passed |
| End-to-end (full stack, desktop + mobile) | `cd apps/web && npm run test:e2e` | 13 passed |
| Capstone (concurrency, duplicate webhooks, failed settlement, reversal) | `cd apps/api && npm run capstone` (stack running) | 6/6 checks |

Test runs, screenshots, drills and the backup/restore report are in [`evidence/`](evidence/).

## Deployment

- **Render** (managed, HTTPS): `render.yaml` blueprint — see [docs/deployment.md](docs/deployment.md#option-b--render-managed-https-built-in).
- **VM** (nginx TLS, Docker secrets, private database, encrypted daily backups): [docs/deployment.md](docs/deployment.md).
- CI/CD: tests, dependency/secret/image scanning, signed versioned images, staging, approval-gated production with
  automatic rollback — [docs/ci-cd.md](docs/ci-cd.md).

## Documentation

| Topic | Link |
| --- | --- |
| Assessment-by-assessment map (start here for review) | [docs/assessments.md](docs/assessments.md) |
| Architecture, service boundaries, concurrency decisions | [docs/architecture.md](docs/architecture.md) |
| Database, ER diagram, ledger rules | [docs/database.md](docs/database.md) |
| API contract: lifecycles, idempotency, errors, webhooks, pagination, statements, test mode | [docs/api.md](docs/api.md) |
| Frontend | [docs/frontend.md](docs/frontend.md) |
| Security, MFA, RBAC | [docs/security.md](docs/security.md) |
| Financial calculations (Decimal, rounding) | [docs/financial-calculations.md](docs/financial-calculations.md) |
| Risk analytics | [docs/risk-analytics.md](docs/risk-analytics.md) |
| Payments, webhooks, notifications | [docs/payments.md](docs/payments.md) |
| Testing strategy | [docs/testing-strategy.md](docs/testing-strategy.md) |
| Git governance, hotfix workflow | [docs/git-workflow.md](docs/git-workflow.md) |
| Incidents and postmortems | [docs/operations/incident-response.md](docs/operations/incident-response.md) |
| Decisions | [docs/adr](docs/adr) |
| Limitations and mocks | [docs/limitations.md](docs/limitations.md) |
| Demo script | [docs/demo-script.md](docs/demo-script.md) |

## Repository layout

```
apps/api            Express API + worker (src/modules/*, src/lib/ledger.ts, migrations, tests, scripts/capstone.ts)
apps/web            Next.js app (src/app/app = customer, src/app/ops = operations, tests, e2e)
services/analytics  FastAPI finance engine (app/, tests/, bench.py, samples/)
fixtures            fee-vectors.json shared by the TypeScript and Python test suites
infra               nginx config, encrypted backup/restore scripts
config/environments test / staging / production settings (examples)
docs                documentation, diagrams, ADRs, postmortems, Postman collection
evidence            test runs, screenshots, capstone, drills, backup/restore report
```
