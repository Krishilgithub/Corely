# 10 · Auth, sessions and connector OAuth state (Wave 1, A1)

Closes ENT-01, ENT-02, ENT-06, ENT-08, ENT-14, ENT-15, ENT-23, ENT-12 (connect/callback part) and the
auth-server part of ENT-27.

## What we built

- **Server-side sessions** ([`lib/session.ts`](../lib/session.ts)). Login and register create a `sessions` row; the
  `corely_session` cookie is a JWT that only carries `sid`, `userId`, `workspaceId`, `typ: "session"` and audience
  `corely:session` ([`lib/session-token.ts`](../lib/session-token.ts), edge-safe). `auth()` in
  [`lib/auth-server.ts`](../lib/auth-server.ts) accepts the cookie only while the row is not revoked or expired and the
  user is not `deactivated`; it returns `{ user, workspace, session }`. `lastSeenAt` is written at most every 5 minutes.
- **Revocation**: logout revokes its row; password change ([`app/api/settings/password`](../app/api/settings/password/route.ts))
  revokes all *other* sessions; password reset revokes all. `revokeAllSessions(userId)` is exported for deactivation.
- **Signed-in devices**: `GET /api/sessions`, `DELETE /api/sessions/:id`, `POST /api/sessions/revoke-others`
  (own sessions only), shown in Settings → Security ([`SecurityTab.tsx`](../app/dashboard/settings/components/SecurityTab.tsx)).
- **Sign-in hardening** ([`app/api/auth/login`](../app/api/auth/login/route.ts), [`throttle.ts`](../app/api/auth/login/throttle.ts)):
  no more "set a password for accounts without one"; per-account lockout (5 failures → 15 min, doubling, max 24h);
  failure limits per IP+email (5/15 min) and per IP (30/15 min); dummy bcrypt compare for unknown users; `lastLoginAt`.
- **DB rate limiter** ([`lib/rate-limit.ts`](../lib/rate-limit.ts)): `rateLimit({ key, limit, windowSec })`, one atomic
  upsert on `rate_limits`, fixed window. Also `checkRateLimit` (peek), `resetRateLimit`, `clientIp`, `emailKey`.
  The old positional `rateLimit(id, limit, windowSec)` still works (ask, search). Redis is no longer used here.
- **Password reset** ([`forgot-password`](../app/api/auth/forgot-password/route.ts), [`reset-link.ts`](../app/api/auth/forgot-password/reset-link.ts),
  [`reset-password`](../app/api/auth/reset-password/route.ts)): only `sha256(token)` is stored, 1h expiry, single use
  (conditional `updateMany`), same 200 answer for unknown emails and failed sends, lookup + email run in `after()` so
  timing doesn't leak, per-IP and per-email limits, clears lockout, revokes all sessions.
- **OAuth state** ([`lib/oauth-state.ts`](../lib/oauth-state.ts)): 32 random bytes, only the sha256 stored in
  `oauth_states`, 10-minute expiry, single use, bound to provider. `beginOAuthConnect(provider)` (requires
  `sources:write`) and `verifyOAuthCallback(params, provider)` (provider error, params, signed-in + `sources:write`,
  consume, same user **and** workspace) are used by all six connect/callback routes. Errors redirect to
  `/dashboard/sources?error=<code>&provider=<p>`; not signed in redirects to `/login?next=/dashboard/sources`.
  Slack/Linear reconnect now only updates the caller's own source (Slack: same team).
- **Middleware** ([`middleware.ts`](../middleware.ts)): `/dashboard/*` without a valid session JWT →
  `/login?next=<path>` (and drops a bad cookie). Login honours `next` via [`lib/safe-next.ts`](../lib/safe-next.ts)
  (same-site paths only, never `/login` or `/api`).
- **Security headers** ([`next.config.ts`](../next.config.ts)): CSP, HSTS (prod), `X-Frame-Options: DENY` +
  `frame-ancestors 'none'`, Referrer-Policy, Permissions-Policy, nosniff, COOP; `poweredByHeader: false`.

## Decisions

- **Session table over a `sessionVersion` counter**: the schema already had `Session`, and rows give per-device
  sign-out, a device list and audit data. One indexed primary-key lookup per request; `lastSeenAt` throttled.
- **JWT kept as the cookie format** so middleware can reject junk on the edge without a database; the DB stays the
  source of truth. Audience + `typ` claims mean no other JWT signed with `JWT_SECRET` can act as a login (ENT-01).
- **Only failures count toward login limits**, so shared office IPs and QA scripts that sign in often never hit 429.
  The IP+email limit and the account lock trigger at the same count with the same message, so a lock doesn't
  reveal that an account exists.
- **Rate limits fail open on DB errors** (logged): the DB holds users and sessions too, so a DB outage fails the
  request anyway, and a transient error shouldn't lock everybody out.
- **CSP uses `'unsafe-inline'` for scripts** instead of nonces: the theme boot script and Next's streamed inline
  scripts need it, and nonces would force every page to render dynamically. Everything else is `'self'`;
  `frame-ancestors 'none'`, `object-src 'none'`, `base-uri 'self'`, `form-action 'self'` do the heavy lifting.
- **Relative `Location` for connect/callback error redirects**, so a missing `NEXT_PUBLIC_APP_URL` never bounces a
  developer to production. OAuth `redirect_uri` uses `appUrl()` (pinned by config, not `X-Forwarded-Host`).
- **Accounts without a password get the generic 401** (no email sent from the login route, which could be used to
  spam); they use "Forgot password" or, later, SSO.

## Gotchas

- Next route files may only export handlers and route config; helpers (`throttle.ts`, `reset-link.ts`) live next to
  the route instead of being exported from `route.ts`.
- `rate_limits.reset_at` is `timestamp without time zone` holding UTC (Prisma's convention), so the SQL compares with
  `now() AT TIME ZONE 'UTC'`, not `now()`.
- Deploying this signs everyone out once: old cookies have no `sid`/audience and are rejected (and middleware deletes them).
- `auth()` no longer auto-assigns the Admin role to legacy `role = 'admin'` users without `roleId` (ENT-27). Such
  users need the one-time data migration from the RBAC owner, or `requirePermission` will refuse them.

## How to test it

```bash
TEST_DATABASE_URL=postgresql://postgres@localhost:5433/corely_test DATABASE_URL=postgresql://postgres@localhost:5433/corely_test \
  npx vitest run lib/session.test.ts lib/rate-limit.test.ts lib/oauth-state.test.ts app/api/auth/auth-routes.test.ts middleware.test.ts
```

Manually: sign in as admin@acme-qa.test / QaPassw0rd! in two browsers, open Settings → Security, sign the other
one out, and its next request goes to /login. `curl -I localhost:3200/dashboard` → 307 to `/login?next=%2Fdashboard`
with the security headers. Locally, set `NEXT_PUBLIC_APP_URL=http://localhost:3200` to try connector OAuth.

## Still open

- **Owner**: register each connector's OAuth redirect URI as `https://noviant.krishilagrawal.dev/api/sources/<provider>/callback`
  (already the case if they were set up for that domain); keep `JWT_SECRET` set in Vercel. No new env vars.
- Admin "sign out this member everywhere" UI/API (use `revokeAllSessions`), deactivation revoking sessions (ENT-09, B5),
  MFA step-up using `sessions.mfa_verified` (B5), audit events for login/logout/session revocation (B6 / ENT-10).
- CAPTCHA on signup / forgot-password (ENT-14 suggestion) is not done; rate limits cover the abuse for now.
- Sources page should map the new `error=forbidden` code to a readable message (`catalog.ts`).
- Nonce-based CSP if the app ever needs to drop `'unsafe-inline'`; add hosts (e.g. `js.stripe.com`) when a
  browser-side third-party script is introduced.
- Expired `sessions`, `oauth_states` and `rate_limits` rows are cleaned opportunistically; a periodic sweep job (A3) would be tidier.
