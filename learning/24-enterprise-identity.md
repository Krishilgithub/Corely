# 24 · Enterprise identity: memberships, deactivation, MFA, SSO, SCIM

Wave 2, agent B5. Closes ENT-31 (one user, many workspaces), ENT-09 (member lifecycle) and ENT-07
(SSO, SCIM, MFA, verified domains).

## What we built

- **Memberships (ENT-31).** [`lib/memberships.ts`](../lib/memberships.ts) is the one place for "who is in a
  workspace and with what role". The active workspace is `sessions.workspace_id`; `validateSession`
  ([`lib/session.ts`](../lib/session.ts) `userInWorkspace`) returns the user with `workspaceId`, `workspace`,
  `roleId`, `workspaceRole` and the legacy `role` taken from the Membership, so every existing route that reads
  `user.workspaceId` keeps working and acts in the active workspace. Backfill:
  [`prisma/sql/031_memberships.sql`](../prisma/sql/031_memberships.sql). Registration, invites, SSO JIT and SCIM
  all create memberships. API: `GET/POST /api/workspaces`, `POST /api/workspaces/switch` (re-issues the session),
  `POST /api/workspaces/leave`. UI: [`WorkspaceSwitcher.tsx`](../app/dashboard/components/WorkspaceSwitcher.tsx)
  in the desktop Topbar and the phone Menu, with "Create workspace".
- **Invites** ([`app/api/workspace/members/invite.ts`](../app/api/workspace/members/invite.ts)): an existing email
  gets a membership instead of a 409; seat limit checked; `member.invite` audited. Used by
  `POST /api/teams/members` and `POST /api/workspace/members`.
- **Deactivation (ENT-09):** `PATCH /api/workspace/members/:id {status}` deactivates/reactivates; sessions in that
  workspace are revoked; if it was their only workspace `users.status` becomes `deactivated` and every sign-in is
  refused with a clear message. Remove = delete the membership (account deactivated, not deleted, when it was the
  last one). Roles can now be edited/deleted (`/api/teams/roles/:id`). Members tab shows status, 2FA and actions.
- **MFA (TOTP)** ([`lib/mfa.ts`](../lib/mfa.ts), [`app/api/auth/mfa/**`](../app/api/auth/mfa)): otplib secret
  encrypted with lib/crypto, QR as data URL, 10 hashed single-use recovery codes, replay protection per time step,
  rate-limited verification. Password sign-in of an MFA user → 10-minute "pending" session (`mfaVerified=false`,
  JWT claim `mfa: "verify" | "enroll"`) that `auth()` rejects and middleware sends to
  [`/login/mfa`](../app/login/mfa/page.tsx). Workspace setting "Require two-factor" (Security tab) forces enrolment.
  Profile → Security has [`MfaSection.tsx`](../app/dashboard/profile/MfaSection.tsx).
- **SSO** ([`lib/sso/`](../lib/sso)): OIDC (discovery, code + PKCE, state/nonce, jose JWKS validation of
  iss/aud/azp/exp/nonce) and SAML 2.0 (@node-saml, signed assertions required, issuer, audience, recipient, clock
  skew, InResponseTo, replay). Routes under `app/api/auth/sso/**`, "Sign in with SSO" on the login page →
  [`/login/sso`](../app/login/sso/page.tsx). JIT provisioning with the default role. Enforcement blocks password
  sign-in for verified domains except break-glass admins. Settings → Single sign-on configures it, shows the URLs,
  tests the config and runs a test sign-in that signs nobody in.
- **Domains:** TXT `noviant-verification=<token>`, checked with `node:dns/promises`.
- **SCIM 2.0** ([`app/api/scim/v2/**`](../app/api/scim/v2), [`lib/sso/scim.ts`](../lib/sso/scim.ts)): Users and
  Groups (= Teams), filters, paging, PATCH in Okta and Entra shapes, bearer tokens hashed in `scim_tokens`.

## Decisions

- **Override the user object in `auth()`** rather than touching 100+ routes: routes keep `user.workspaceId` but it now
  means "active workspace". `users.workspace_id`/`role_id` stay as the *home* workspace, kept pointing at a live
  membership (`rehomeUser`). Users with no membership rows at all are treated as legacy members of their home only.
- **Switching re-issues the session** (revoke + new row) instead of mutating it: the JWT carries `workspaceId`, and a
  copied old cookie must not follow the switch.
- **Pending MFA = JWT claim + `mfaVerified=false`.** The claim lets the edge middleware redirect without a DB call;
  the row is the authority. Verification replaces the pending session with a fresh full one.
- **SSO counts as MFA-verified**: the IdP owns the second factor; "Require two-factor" applies to password sign-in.
- **The IdP is trusted only for the workspace's verified domains.** Without this, any workspace admin could configure
  an IdP that asserts `ceo@othercompany.com` and take over that account (emails are global).
- **SSO flow state in an encrypted, browser-bound cookie, not `oauth_states`**: that table's `user_id` is required and
  nobody is signed in yet. The state hash is burned in `rate_limits` so it's single use. SAML's IdP POST is cross-site
  (no Lax cookie), so SAML request IDs and seen assertion IDs live server-side in `rate_limits` (node-saml cache).
- **SP-initiated SAML only** (`validateInResponseTo: always`): IdP-initiated logins can't be bound to a request.
- **SCIM responses are raw SCIM JSON**, not the `{success,data}` envelope: IdP clients require the protocol format.
- **Break-glass** = active member whose role holds every default permission; enforcing SSO requires the actor to be one.

## Gotchas

- node-saml only *warns* about a wrong `Recipient`/`Destination`; we check the bearer SubjectConfirmation Recipient
  ourselves (`assertRecipient`).
- otplib v13 is a rewrite: async `verify()` returns `{ valid, timeStep }`; secrets must be ≥16 bytes.
- Same TOTP code twice in one 30 s window is refused (replay); tests use `epoch ± 30` codes.
- `rate_limits.reset_at` is `timestamp without time zone` in UTC: raw SQL compares with `now() AT TIME ZONE 'UTC'`.
- Auth0-style issuers end with `/`: validate ID tokens against the discovery document's exact `issuer`.
- Entra ID may omit `email`; we fall back to `preferred_username`/`upn`, still restricted to verified domains.
- The `corely_test` DB can be reset by `db:sync` runs; re-apply `031_memberships.sql` after one.

## How to test it

```
TEST_DATABASE_URL=postgresql://postgres@localhost:5433/corely_test DATABASE_URL=postgresql://postgres@localhost:5433/corely_test \
  npx vitest run lib/sso lib/memberships.test.ts app/api/auth app/api/scim middleware.test.ts
```

- `lib/sso/oidc.test.ts`: ID token checks against a local JWKS. `lib/sso/saml.test.ts`: responses signed with a key
  generated in the test (signature, tamper, audience, issuer, expiry, recipient, InResponseTo, replay).
  `lib/sso/sso-flow.test.ts`: OIDC end to end with a mocked IdP, JIT, domains, enforcement + break-glass.
  `app/api/auth/mfa/mfa.test.ts`, `app/api/scim/v2/scim.test.ts`, `lib/memberships.test.ts`.
- By hand: Settings → Single sign-on → add a SAML connection (any self-signed cert) → Test; Settings → Security →
  Require two-factor; Profile → Security → Turn on two-factor; topbar workspace name → Create workspace / switch.

## Still open (needs the owner)

- **First customer, Okta (OIDC):** Applications → Create App Integration → OIDC, Web Application. Sign-in redirect URI
  = the "Redirect URI" shown in Settings → Single sign-on (`<app>/api/auth/sso/oidc/callback`). Grant type
  Authorization Code (PKCE is used automatically). Copy the Okta org URL as issuer (or the authorization server URL,
  e.g. `https://acme.okta.com/oauth2/default`), client ID, client secret. Assign people. SCIM: in a SAML/SWA app
  with provisioning, base URL `<app>/api/scim/v2`, unique identifier `userName`, auth "HTTP Header" with the Noviant
  SCIM token; enable Create/Update/Deactivate and Push Groups.
- **Entra ID (OIDC):** App registrations → New, Web redirect URI as above; Certificates & secrets → client secret;
  issuer `https://login.microsoftonline.com/<tenant-id>/v2.0` (tenant-specific, not `common`); API permissions
  `openid email profile`; optional claim `email`. SCIM: Enterprise app → Provisioning → Automatic, Tenant URL
  `<app>/api/scim/v2`, Secret token = Noviant SCIM token.
- **Google Workspace:** OIDC via Google Cloud console OAuth client (Web), issuer `https://accounts.google.com`; or
  SAML via Admin console → Apps → Web and mobile apps → Add custom SAML app with ACS URL and Entity ID from Noviant
  and Name ID = primary email. Google has no SCIM to custom apps.
- Every customer must **verify their email domain** (DNS TXT) before SSO signs anyone in.
- Env: `ENCRYPTION_KEYS` (or `ENCRYPTION_KEY`) is required for MFA secrets and OIDC client secrets; `JWT_SECRET`
  as before; `NEXT_PUBLIC_APP_URL` decides every SSO/SCIM URL.
- Not done: SAML single logout, signed AuthnRequests / encrypted assertions, WebAuthn, SCIM Bulk/sort/ETags,
  source-ownership transfer when removing a member, "Require MFA" grace periods. `oauth_states.user_id` nullable
  would let OIDC state move server-side.
- Other areas still list people with `users.workspace_id` (teams `/api/teams/:id/members`, analytics/context-stats
  counts, insights, compliance export): people who joined a second workspace are missing there until those move to
  `listWorkspaceMembers`.
