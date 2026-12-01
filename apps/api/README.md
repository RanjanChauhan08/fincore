# FinCore API

Express 5 + TypeScript. Modules in `src/modules` (auth, wallets, beneficiaries, transfers, payments, webhooks,
disputes, ops, me, health); the ledger in `src/lib/ledger.ts`; providers in `src/providers`; jobs in `src/jobs`.

Scripts: `dev`, `dev:worker`, `build`, `start`, `start:worker`, `migrate`, `seed`, `db:reset`, `test`,
`test:coverage`, `lint`, `typecheck`, `capstone`. Incident drills: `npx tsx scripts/incident-drill.ts all`.
Configuration: `.env.example` (validated at start-up by `src/config/env.ts`; `NAME_FILE` reads Docker secrets).
