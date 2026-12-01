# ADR 0002 — Backend-for-frontend with httpOnly cookies

**Decision:** the browser never holds a token. Next.js route handlers sign in, store access/refresh tokens in
httpOnly SameSite=Lax cookies and proxy `/api/bff/*` to the API, refreshing tokens transparently and checking Origin
on writes. **Consequences:** XSS cannot steal tokens; one extra hop; the API stays a clean Bearer-token REST API usable
by Postman and tests.
