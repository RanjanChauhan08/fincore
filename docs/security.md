# Identity, authorization and security (Assessment 04)

| Control | Implementation |
| --- | --- |
| Passwords | bcrypt (cost 12 for changes, 10 for seed); never logged; equal timing for unknown emails; strength rules on change |
| Lockout | 5 wrong passwords → 15-minute lock (`423 ACCOUNT_LOCKED`), audited; admin can unlock |
| Sessions | 15-minute HS256 access JWT + rotating refresh token (SHA-256 stored); reuse of an old refresh token revokes the session; logout / logout-all revoke immediately (every request checks the session row) |
| MFA (simulated) | All staff roles must have MFA (database CHECK). Sign-in step 2 is a 6-digit one-time code sent by the SMS sandbox: HMAC-stored, 5-minute expiry, 5 attempts, single use. `MFA_DEV_ECHO` shows the code on screen for demos only. |
| Transaction confirmation | Transfers ≥ 10,000.00 hold the funds and require a one-time code (`POST /transfers/{id}/confirm`) |
| Sensitive-action re-authentication | Password re-entry within 5 minutes required for: adding a beneficiary, changing password, reversals, refunds, dispute resolution, freezing wallets, changing users (`403 REAUTH_REQUIRED`; the UI prompts and retries) |
| RBAC | `apps/api/src/lib/permissions.ts`; role re-read from the DB on every request; separation of duties (platform admins manage users, not money) |
| Resource-level authorization | Customers reach only their own wallets, transfers, payments, disputes; others' resources are 404 |
| Audit trail | Append-only `audit_events` (DB triggers reject UPDATE/DELETE/TRUNCATE) for logins, lockouts, re-auth, money movements, reversals, refunds, settlements, freezes, role changes |
| Browser | Tokens only in httpOnly, SameSite=Lax, Secure cookies; BFF checks Origin on writes (CSRF); CSP, HSTS, X-Frame-Options via nginx; helmet on the API |
| Input | Zod on every API input; Pydantic `extra=forbid` in the engine; client-side checks are convenience only |
| Secrets | Only `.env.example` files committed; production secrets as Docker secrets (`*_FILE`); weak secrets stop start-up; gitleaks in CI |
| Logs | Redaction of authorization, cookies, passwords, tokens, one-time codes, signatures; masked phone numbers and names in UI |
| Service-to-service | 60-second HS256 JWT (issuer, audience, scope) for API → finance engine |
| Rate limiting | Redis-backed limits on login/MFA/refresh/reauth; nginx limits at the edge |

Matrix of role permissions:

| Permission | customer | support | ops analyst | finance admin | platform admin |
| --- | :-: | :-: | :-: | :-: | :-: |
| Own wallets, transfers, top-ups, disputes | ✓ | | | | |
| Read customers and all transfers | | ✓ | ✓ | ✓ | ✓ |
| Review disputes | | ✓ | | ✓ | |
| Resolve disputes, reverse, refund, run settlements | | | | ✓ | |
| Risk scan / review alerts | | read | ✓ | read | |
| Ledger, reports | | | ✓ | ✓ | ✓ |
| Reconciliation | | | ✓ | ✓ | |
| Freeze wallets | | | | ✓ | ✓ |
| Audit trail | | | | ✓ | ✓ |
| Users, failed jobs | | | | | ✓ |

Tests: `apps/api/tests/api/auth.test.ts`, `wallets-ops.test.ts › enforces the role matrix`, web `routes.test.ts`.
