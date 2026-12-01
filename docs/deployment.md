# Deployment, recovery and environments (Assessment 14)

Two supported targets. Both use HTTPS and keep the database off the public internet.

## Environments

| | test | staging | production |
| --- | --- | --- | --- |
| Config file | `config/environments/test.env.example` | `staging.env.example` | `production.env.example` |
| Secrets | throwaway values in CI | `./secrets/*` on the staging host | `./secrets/*` on the production host (different values) |
| Data | reset every run | synthetic | synthetic (still simulated funds) |
| On-screen one-time codes, demo account list | on | on | **off** |
| Deployed by | CI | `release.yml` on every tag | `deploy.yml`, manual, approval required |

`APP_ENV` is reported in logs and gates the simulation controls (refused in `production`).

## Option A — Virtual machine with Docker Compose (full control)

1. Ubuntu 24.04 VM, 2 GB RAM. Firewall: allow 22 (your IP only), 80, 443. Nothing else.
2. DNS: `A fincore.example.com → VM IP` (and `staging.` for staging).
3. `git clone`, then create secrets (mode 600, owned by root, never committed):
   ```bash
   mkdir -p secrets && chmod 700 secrets
   for s in jwt_access_secret service_token_secret provider_webhook_secret postgres_password backup_key; do
     openssl rand -hex 32 > secrets/$s; done
   echo "postgres://fincore:$(cat secrets/postgres_password)@db:5432/fincore" > secrets/database_url
   echo "db:5432:*:fincore:$(cat secrets/postgres_password)" > secrets/pgpass && chmod 600 secrets/*
   cp config/environments/production.env.example config/environments/production.env   # set DOMAIN, GHCR_OWNER, IMAGE_TAG
   ```
   Store `backup_key` in a password manager as well: without it backups cannot be restored.
4. TLS certificate (Let's Encrypt): `certbot certonly --webroot -w infra/nginx/acme -d fincore.example.com`
   (run nginx on port 80 first), renewal by the certbot timer.
5. Start: `docker compose --env-file config/environments/production.env -f docker-compose.yml -f docker-compose.prod.yml up -d`.
   Only nginx publishes ports; `db` and `redis` sit on the internal `data` network with no published port, the API
   reads secrets from `/run/secrets`, containers run as non-root, API/worker/engine root filesystems are read-only.
6. Restricted database access: no published port, `internal: true` network, a dedicated `fincore` role; for admin
   access use `docker compose exec db psql` over SSH. Never expose 5432.

## Option B — Render (managed, HTTPS built in)

`render.yaml` is a Blueprint: New → Blueprint → this repository → Apply. It creates the web app, API and finance
engine on the free plan and puts FinCore's database on the workspace's existing private Postgres server, with generated
secrets, and HTTPS on `*.onrender.com` (custom domain: add it in the web service settings and a CNAME).

Free-plan limits and how the blueprint handles them:

| Limit | Handling |
| --- | --- |
| No background workers | The API runs the job runner itself (`RUN_JOBS_IN_API=true`) |
| One free Key Value per workspace | `JOB_BACKEND=inline`: no Redis at all. Jobs are claimed from the PostgreSQL outbox (`FOR UPDATE SKIP LOCKED`), retried 5× with back-off, failures recorded in `failed_jobs`; rate limits are kept in memory; `/ready` reports `redis: disabled`. Correct for one instance; for several instances use `bullmq` with a Key Value (paid plan). Tested by `tests/api/inline-mode.test.ts`. |
| No release command | Migrations at start-up under an advisory lock (`MIGRATE_ON_START=true`) |
| Services sleep after 15 minutes | First request takes about a minute |
| One free Postgres per workspace (already used by WorkSphere) | FinCore uses its own database `fincore` on the same server: `SHARED_PG_*` come from `worksphere-db` via `fromDatabase`, and the API creates the database on first start (`src/db/ensure-database.ts`). Data, tables and migrations stay separate. |
| Free Postgres expires after 30 days, no managed backups | Use `infra/backup/backup.sh` with the external connection string, or a paid plan |

## Encrypted backups and restore drills

- `infra/backup/backup.sh`: `pg_dump` (custom format) piped through **AES-256 (OpenSSL, PBKDF2, 200k iterations)**,
  written atomically with a SHA-256 file; retention 14/30 days. Runs daily in the `backup` container (non-root, data
  network only), key from a Docker secret. Also run by `deploy.yml` before every migration.
- `infra/backup/restore.sh`: verifies the checksum, decrypts, restores into a **new** database and prints counts plus
  a `ledger_balanced` check. Live data is never touched.
- `infra/backup/restore-drill.sh`: backup → prove the file is not plaintext and the wrong key fails → restore → compare
  live vs restored counts and totals → report time taken. Last drill: `evidence/runs/backup-restore-drill.txt`
  (passed; RTO ≈ seconds at this data size; RPO ≤ 24 h, or "since the last deploy").
- Recommended: copy `backups/` off the host (e.g. `rclone` to object storage). Files are already encrypted.

## Monitoring

- Liveness `/health`, readiness `/ready` (DB + Redis) on the API; `/health`/`/ready` on the engine; Docker
  health checks restart unhealthy containers.
- Prometheus metrics at `/metrics` on the API (blocked at nginx): `http_request_duration_seconds`,
  `fincore_money_movements_total{type,outcome}`, `fincore_webhook_events_total{outcome}`, `jobs_processed_total`.
  Scrape from inside the network (or Grafana Agent). Suggested alerts: `/ready` failing 2 min; 5xx > 1 %;
  p95 latency > 1 s; any `outcome="unbalanced_rejected"`; webhook `rejected` spike; `failed_jobs` growing;
  open high-severity risk alerts; backup log missing `backup_complete` for 26 h.
- Uptime check from outside (e.g. UptimeRobot) on `https://<domain>/login`.
- Logs: JSON on stdout from every container (`docker compose logs`), joined by `requestId`.

## Evidence to capture after deploying

`curl -I https://<domain>/login` (shows HSTS), the certificate in the browser, `nmap -p 5432,6379 <ip>` showing them
closed, a backup log line, and the drill output. Put screenshots in `evidence/screenshots/`.
