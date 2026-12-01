# Database (Assessment 03)

PostgreSQL 16 is the system of record. Schema changes are numbered SQL migrations in
`apps/api/src/db/migrations`, applied in order under an advisory lock; each file's checksum is stored, so an
applied migration can never be edited (write a new one). Query layer: `pg` with hand-written SQL — see ADR 0001.

![ER diagram](diagrams/er-diagram.png)

## Money representation and precision

- Amounts are **`bigint` minor units** (paise/cents). No `float`, no `numeric` arithmetic in the app.
- Each entry is `CHECK (amount_minor > 0 AND amount_minor <= 1e14)`; direction is a separate column.
- Currencies are `char(3)` restricted to INR/USD; a trigger rejects an entry whose currency differs from its account.

## Ledger rules enforced by the database (not just the code)

| Rule | Mechanism | Test |
| --- | --- | --- |
| Every journal balances (debits = credits), has ≥ 2 entries, one currency | `DEFERRABLE INITIALLY DEFERRED` constraint trigger `ledger_entries_balanced` checked at COMMIT | `ledger-db.test.ts › rejects an unbalanced journal at COMMIT` |
| Entries and journals are immutable | `BEFORE UPDATE OR DELETE` + `BEFORE TRUNCATE` triggers raising | `› ledger entries, journals and audit events are immutable` |
| Wallets never go negative | `CHECK (kind <> 'customer_wallet' OR balance_minor >= 0)` | `› refuses to drive a wallet negative` |
| A journal is reversed at most once | `journal_transactions.reverses_id UNIQUE` | `› a journal can be reversed only once` |
| Cached balance = sum of entries | `AFTER INSERT` trigger `apply_ledger_entry`; verified by `ledgerInvariants()` | `› cached balances always equal the sum of entries` |
| Audit trail append-only | same reject triggers on `audit_events` | as above |
| One system account per kind and currency | partial unique index | — |
| Refunds never exceed the payment | `CHECK (refunded_minor BETWEEN 0 AND amount_minor)` | `payments.test.ts › refunds …` |
| State consistency | e.g. `completed_has_journal`, `reversed_has_reversal`, `settled_has_journal`, `failed_has_reason` | throughout |

## Sign convention

`balance_minor` is stored in each account's normal-balance direction:
assets/expenses = debits − credits; liabilities/revenue = credits − debits. A wallet is a liability (the platform
owes the customer), so crediting a wallet increases it.

| Movement | Debit | Credit |
| --- | --- | --- |
| Card top-up succeeds | provider_clearing (asset) | customer wallet |
| Transfer | sender wallet (amount + fee) | receiver wallet (amount), fee_revenue (fee) |
| Reversal | mirror image of the original journal | |
| Refund | customer wallet | provider_clearing |
| Provider payout (settlement) | settlement_bank (asset) | provider_clearing |

## Tables

- Identity: `users`, `customer_profiles`, `sessions`, `refresh_tokens`, `mfa_challenges`, `idempotency_keys`, `audit_events`.
- Ledger: `ledger_accounts`, `journal_transactions`, `ledger_entries`, `holds`, `settlements`.
- Payments: `beneficiaries`, `transfers`, `payment_intents`, `refunds`, `provider_events`, `sim_provider_objects`
  (the simulated provider's own records), `disputes`.
- Operations: `risk_alerts`, `reconciliation_runs`, `reconciliation_items`, `notifications`, `outbox_events`, `failed_jobs`.

## Indexes (driven by the query patterns)

`ledger_entries (account_id, created_at DESC, id DESC)` for history and statements; `transfers (owner_id, created_at DESC, id DESC)`
and `(to_account_id, created_at)` for a customer's sent/received list; partial indexes for active holds, unsettled
payments, queued notifications and pending outbox rows.

## Seed data

`npm run seed` (or the `seed` Compose service) creates 3 customers and 4 staff users with synthetic names
(password `Password123!`), INR/USD system accounts, four wallets funded **through the ledger** (as top-ups),
beneficiaries and one historical transfer. Running it twice does nothing.
