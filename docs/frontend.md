# Frontend (Assessment 01)

Next.js 15 App Router + React 19 + TypeScript + Tailwind; TanStack Query for server state; React Hook Form + Zod
for forms. Code in `apps/web/src`.

## Screens

| Area | Route | What it shows |
| --- | --- | --- |
| Sign in | `/login` | Password, then (staff) one-time code; demo accounts when `SHOW_DEMO_ACCOUNTS=true` |
| Customer | `/app` | Wallet cards (balance, available, held), recent transfers with status badges |
| | `/app/wallets/[id]` | Ledger history with "Load more" (keyset), statement viewer + CSV download |
| | `/app/transfers` | Send money (live fee quote, idempotency key per attempt, one-time-code step for ≥ 10,000.00, cancel to release hold), history filtered by status |
| | `/app/beneficiaries` | List, add (password re-confirmation dialog), remove |
| | `/app/top-up` | Test-card top-up; polls until the webhook confirms; history with refunds |
| | `/app/disputes` | Open a dispute on a completed transfer; status and outcome |
| | `/app/notifications` | Email/SMS sandbox messages (codes masked) |
| Operations | `/ops` | Financial report: ledger health, liabilities, fee revenue, open alerts, transfers by status, 24-h histogram from the engine |
| | `/ops/customers` | Search, wallets, recent transfers, freeze/unfreeze (finance/admin) |
| | `/ops/transfers` | All transfers, reverse (finance) |
| | `/ops/disputes` | Queue: review (support/finance), uphold/reject (finance), version-conflict message |
| | `/ops/risk` | Alerts with the "decision support, not proof of fraud" notice; scan and review (analyst) |
| | `/ops/ledger` | Trial balance + invariants, settlements (incl. simulated failure), reconciliation runs and exceptions |
| | `/ops/audit`, `/ops/admin` | Audit trail; users/roles/unlock and failed jobs (platform admin) |

Navigation is filtered by role (`lib/navigation.ts`); the middleware and server layouts keep customers in `/app` and
staff in `/ops`; the API enforces everything again.

## Simulated balances and transaction states

Every page header shows a **Simulated funds** badge; wallet cards repeat it; the login page and CSV exports say so.
Statuses use one colour language (`lib/format.ts`): awaiting confirmation (amber), completed (green), failed (red,
with the reason), cancelled (grey), reversed (indigo).

## Accessibility and usability

Semantic tables with captions, labelled inputs with `aria-invalid`/`aria-describedby`, `role="alert"` for errors and
`role="status"` for results, a skip link, visible focus, keyboard-operable dialog, loading/empty/error states for every
query, responsive layout (Playwright runs the smoke suite on a Pixel 7 viewport). Money is formatted from decimal
strings (Indian digit grouping for INR) without ever converting to a float.

Tests: `apps/web/tests` (26) and Playwright e2e (13). Screenshots: `evidence/screenshots/`.
