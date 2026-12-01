# Known limitations, mocks and assumptions

Be explicit about what is real and what is simulated (handbook section 11).

| Area | Status |
| --- | --- |
| Funds, cards, bank accounts, customers | **Simulated / synthetic.** No real money or personal data. |
| Payment provider | **Simulated provider (complete)** used everywhere. Stripe test-mode adapter **implemented but not exercised** in CI or the demo (needs network + key). Payouts only in the simulated provider. |
| Email | Real SMTP to a **sandbox** (Mailpit) in Docker; log-only otherwise. |
| SMS / MFA | **Simulated** SMS channel (log + outbox). One-time codes are shown on screen only when `MFA_DEV_ECHO=true` (demo/staging); production config turns it off. No TOTP app. |
| KYC | Status field only (`verified_simulated`). |
| Multi-currency | INR and USD wallets; transfers only within the same currency; no FX. |
| Interest | Calculated by the engine (Python) for analysis; not posted to wallets. |
| Risk scoring | Simple explainable rules on synthetic data; decision support only. |
| Image signing, staging/production environments, approvals | Configured in workflows; require the GitHub repository settings (environments, branch protection, GHCR) to be switched on by the owner. Not executed before the first push. |
| Hosting | Render free plan or a VM; free-plan sleep/expiry limits (docs/deployment.md). |
| Coverage | API 85 % lines, engine 97 %, web ~49 % (screens are mostly exercised by e2e). |
| Compliance | Educational project, not PCI DSS/RBI/PSD2 compliant; any real use needs legal, security and compliance review. |
