# Noviant full implementation plan (coordinator notes)

## Waves
- **W0 (done)** schema W1, vitest, deps, pipeline contract, learning/, app-url, Supabase RLS on.
- **W1** A1 auth/sessions/OAuth state · A2 data access/privacy · A3 jobs/scheduler/pipeline · A4 hardening/CI/hygiene · A5 retrieval/AI core.
- **W2** B1 Google (Drive, Gmail, Calendar) · B2 Slack + Notion · B3 GitHub + Linear · B4 ACL mirroring + identity mapping (CON-02) ·
  B5 enterprise identity (SSO OIDC+SAML, SCIM, MFA, domains, multi-workspace ENT-31, deactivate ENT-09) ·
  B6 compliance (ENT-18 retention/export/erasure/workspace deletion, ENT-10 audit everywhere + hash chain, ENT-11 scoped API keys + /api/v1) ·
  B7 billing (ENT-26 Stripe, plan limits, metering, billing UI).
- **W3** C1 Atlassian (Jira+Confluence) · C2 CRM (HubSpot+Salesforce) · C3 Microsoft 365 (Outlook, OneDrive/SharePoint, Teams, Calendar) ·
  C4 WhatsApp Business + Zendesk + Intercom · C5 Asana + Dropbox + Box · C6 workflow engine + actions + approvals + Ask tools (AI-03, AI-18) ·
  C7 memory & insights (AI-09, AI-05, digests, stale alerts, AI-15, feedback loop) · C8 Slack bot (+ Teams bot).
- **W4** integration: migrations (baseline = prod schema 31478bb; diff → final), full tests, build, local QA, docs refresh, DESIGN.md.
- **W5** desktop design pass (Vyapar desktop console lessons + React Bits / UIBrik / UIArc components), then deploy:
  apply migrations to Supabase gokycdqcfvczsdjsnwqr, PR → master, verify https://noviant.krishilagrawal.dev.
- **End**: owner checklist (keys, OAuth apps + redirect URIs on noviant.krishilagrawal.dev, IdP, Stripe, cron, Vercel env).

## W2 schema draft
- DocumentAccess(documentId, principalType user_email|group|domain|anyone|workspace, principalId) @@id; Document.aclMode
- ExternalIdentity(userId, provider, externalId, email) unique(provider, externalId)
- Membership(userId, workspaceId, roleId, status, createdAt) unique(userId, workspaceId)
- SsoConnection(workspaceId, type oidc|saml, name, issuer, clientId, clientSecretEnc, discoveryUrl, samlEntityId, samlSsoUrl, samlCert, domains Json, enforce, jitProvisioning, defaultRoleId, enabled)
- VerifiedDomain(workspaceId, domain unique, token, verifiedAt)
- ScimToken(workspaceId, name, tokenHash unique, lastUsedAt, revokedAt); User.externalId, User.scimActive; Team.externalId
- User.mfaSecretEnc, mfaEnabledAt, mfaRecoveryCodes Json
- Workspace: deletionRequestedAt, deletionScheduledFor, stripeCustomerId, stripeSubscriptionId, planStatus, currentPeriodEnd, seatLimit
- DataExport(workspaceId, userId, scope, status, storagePath, error, createdAt, expiresAt)
- ApiKey: keyPrefix, scopes Json, createdById, expiresAt, revokedAt
