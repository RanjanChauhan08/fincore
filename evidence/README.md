# Evidence

| Folder / file | What it shows |
| --- | --- |
| `test-results/api-vitest.txt` | 96 API tests (verbose) + coverage (85 % lines) |
| `test-results/engine-pytest.txt` | 52 engine tests + coverage (97 %) |
| `test-results/web-vitest.txt` | 26 web tests + coverage |
| `test-results/e2e-playwright.txt` | 13 end-to-end tests, desktop + mobile |
| `runs/capstone-run.txt` | Capstone: duplicate webhook, concurrent transfers, idempotent retries, failed settlement, reversal, balanced ledger |
| `runs/incident-drills.txt`, `runs/incident-latency-drill.txt` | Assessment 15 reproductions with timelines |
| `runs/backup-restore-drill.txt` | Encrypted backup, wrong-key rejection, restore, live-vs-restored comparison |
| `runs/decimal-benchmark.txt` | Decimal vs float correctness and performance |
| `runs/docker-compose-windows.txt` | Full stack built and run with Docker Compose on Windows (all containers healthy, webhook flow working) |
| `screenshots/` | 19 screens: customer and operations journeys, MFA, errors, mobile |

To add after pushing/deploying: GitHub Actions run (`ci-run.png`), live URL with HTTPS padlock, Render dashboard.
