# INC-6 — Transaction history pagination skipped entries (real defect, found and fixed 2026-12-01)

**Severity:** Sev-3 (display only; balances and statements were correct) · **Found by:** automated test during development

## What happened
Paging a wallet's history one entry at a time returned the first entry and then **nothing** — the rest of the
seeded entries were skipped. Totals and statements were unaffected (they do not paginate).

## Reproduction
`GET /wallets/{id}/transactions?limit=1`, then the same with the returned `cursor`: second page empty although the
wallet has more entries.

## Root cause
Keyset cursors stored `created_at` as a JavaScript `Date` (millisecond precision). PostgreSQL stores microseconds.
All entries of one transaction share `now()`, e.g. `…:32.123456`; the cursor said `…:32.123` and the next query asked
for rows `< (…:32.123, id)` — which excludes every row at `.123456`, whatever its id.

## Fix (hotfix v1.0.1)
Select `created_at::text AS cursor_ts` and put that exact text into the cursor (`lib/pagination.ts`), for wallets,
transfers, payment intents and disputes.

## Regression test
`wallets-ops.test.ts › regression: pagination with identical timestamps` walks every entry one page at a time and
asserts no gaps and no repeats.

## Prevention
Rule in the code review checklist: cursors must carry database-native precision; tests seed rows with identical timestamps.
