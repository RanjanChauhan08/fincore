# 10-minute demo script

1. **Login page** — "Simulated funds" label, demo accounts. Sign in as `asha@fincore.test`.
2. **Dashboard** — balances, available vs held, status badges.
3. **Send 2,005.00 to Ravi** — live fee 10.02 (half-even), success, history. Send 15,000.00 → held, one-time code → confirm.
4. **Add money** with `4242…` → processing → succeeded when the signed webhook arrives. Try `4000…0002` → failed.
5. **Statement** — opening + credits − debits = closing; download CSV.
6. **Dispute** a transfer. Sign out; `support@` (one-time code) → Start review.
7. `finance@` → Uphold (password re-confirmation) → transfer shows Reversed; Ledger → trial balance still balanced;
   Simulate failed payout → no ledger entry; Run settlement → settled; Run reconciliation.
8. `analyst@` → Run risk scan → alerts with the "not proof of fraud" notice; escalate one.
9. Terminal: `npm run capstone` (6/6 PASS) and `npx tsx scripts/incident-drill.ts duplicate`.
10. Show tests (`npm test`), OpenAPI at `/api/docs`, and `git log --graph` (v1.0.0 → hotfix → v1.0.1).
