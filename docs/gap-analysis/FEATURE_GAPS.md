# Corely Feature gaps

Audit date 2026-11-29, branch `claude/lucid-brown-fe5vnq` (code as of commit `31478bb`). Capabilities the product goal or the project docs call for that are missing or only exist as a stub.

Each gap was found by a read-only audit and cites the file and line it comes from. "Required by" names the project doc or the product goal it is measured against. See [README.md](README.md) for the overall verdict and the other gap files.

| Critical | High | Medium | Low | Total |
|---|---|---|---|---|
| 4 | 10 | 8 | 0 | 22 |

## Summary

| ID | Severity | Area | Gap |
|---|---|---|---|
| [CON-02](#con-02--no-document-level-acls-from-source-systems) | Critical | Connectors & ingestion | No document-level ACLs from source systems |
| [AI-03](#ai-03--workflows-have-no-engine-no-triggers-no-actions-no-scheduler-no-write-back-to-tools) | Critical | AI features | Workflows have no engine: no triggers, no actions, no scheduler, no write-back to tools |
| [ENT-07](#ent-07--no-sso-samloidc-scim-mfa-or-domain-verification) | Critical | Enterprise & security | No SSO (SAML/OIDC), SCIM, MFA, or domain verification |
| [ENT-19](#ent-19--marketing-and-legal-pages-claim-soc-2-type-ii-ssosaml-vpc-isolation-e2e-encryption-pen-testing-and-fine-tuning-that-do-not-exist) | Critical | Enterprise & security | Marketing and legal pages claim SOC 2 Type II, SSO/SAML, VPC isolation, E2E encryption, pen testing and fine-tuning that do not exist |
| [CON-04](#con-04--no-scheduled-sync-bullmq-queue-and-worker-are-dead-code) | High | Connectors & ingestion | No scheduled sync; BullMQ queue and worker are dead code |
| [CON-05](#con-05--webhooks-are-stubs-no-incrementalchange-feed-sync-for-any-connector) | High | Connectors & ingestion | Webhooks are stubs; no incremental/change-feed sync for any connector |
| [CON-19](#con-19--missing-enterprise-integrations-including-ones-the-docs-explicitly-planned) | High | Connectors & ingestion | Missing enterprise integrations, including ones the docs explicitly planned |
| [AI-05](#ai-05--insights-are-rule-based-system-telemetry-not-proactive-content-insights-or-blockers) | High | AI features | Insights are rule-based system telemetry, not proactive content insights or blockers |
| [AI-09](#ai-09--org-memory-workspace-level-memory-is-manual-only-not-searchable-and-never-used-in-answers-snapshots-are-empty) | High | AI features | Org memory: workspace-level memory is manual-only, not searchable, and never used in answers; snapshots are empty |
| [AI-18](#ai-18--ask-is-answer-only-no-toolsagentic-actions-no-structured-queries-over-tools) | High | AI features | Ask is answer-only: no tools/agentic actions, no structured queries over tools |
| [ENT-09](#ent-09--no-user-lifecycle-admin-cannot-change-roles-deactivate-or-remove-users-from-the-workspace) | High | Enterprise & security | No user lifecycle admin: cannot change roles, deactivate or remove users from the workspace |
| [ENT-18](#ent-18--no-data-retention-workspace-deletion-user-data-export-or-erasure-gdprdpa) | High | Enterprise & security | No data retention, workspace deletion, user data export or erasure (GDPR/DPA) |
| [ENT-21](#ent-21--no-ci-gitignore-ignores-github-and-all-env-so-no-envexample) | High | Enterprise & security | No CI; .gitignore ignores .github/ and all .env* (so no .env.example) |
| [ENT-22](#ent-22--effectively-no-automated-tests) | High | Enterprise & security | Effectively no automated tests |
| [CON-16](#con-16--attachment-and-file-parsing-gaps-gmail-attachments-slack-files-notion-files-legacy-doc-xlsxpptx) | Medium | Connectors & ingestion | Attachment and file parsing gaps (Gmail attachments, Slack files, Notion files, legacy .doc, xlsx/pptx) |
| [AI-08](#ai-08--no-llm-tokencost-tracking-budgets-or-per-workspace-limits) | Medium | AI features | No LLM token/cost tracking, budgets or per-workspace limits |
| [ENT-11](#ent-11--api-keys-are-non-functional-unscoped-and-manageable-by-any-member) | Medium | Enterprise & security | API keys are non-functional, unscoped, and manageable by any member |
| [ENT-17](#ent-17--tenant-isolation-is-app-level-only-no-rls-service-role-supabase-client-single-shared-db) | Medium | Enterprise & security | Tenant isolation is app-level only: no RLS, service-role Supabase client, single shared DB |
| [ENT-24](#ent-24--observability-is-consolelog-otel-tracer-not-registered-and-ships-prompts-in-span-attributes) | Medium | Enterprise & security | Observability is console.log; OTel tracer not registered and ships prompts in span attributes |
| [ENT-25](#ent-25--deployment-is-single-host-dev-grade-no-migrations-no-worker-service-no-dbbackup-story-bloated-image) | Medium | Enterprise & security | Deployment is single-host dev-grade: no migrations, no worker service, no DB/backup story, bloated image |
| [ENT-26](#ent-26--no-plan-enforcement-metering-or-billing) | Medium | Enterprise & security | No plan enforcement, metering or billing |
| [ENT-31](#ent-31--single-workspace-per-user-global-unique-email-blocks-multi-org-enterprise-use) | Medium | Enterprise & security | Single workspace per user (global unique email) blocks multi-org enterprise use |

## Files affected

| File | Gaps |
|---|---|
| [`prisma/schema.prisma`](../../prisma/schema.prisma) | CON-02, AI-03, ENT-07, AI-05, AI-09, ENT-09, ENT-18, AI-08, ENT-11, ENT-26, ENT-31 |
| [`app/api/ask/route.ts`](../../app/api/ask/route.ts) | CON-02, AI-09, AI-18, AI-08, ENT-24 |
| [`app/pricing/page.tsx`](../../app/pricing/page.tsx) | ENT-07, ENT-19, ENT-17, ENT-26 |
| [`package.json`](../../package.json) | ENT-21, ENT-22, ENT-24, ENT-25 |
| [`workers/index.ts`](../../workers/index.ts) | AI-03, CON-04, AI-18 |
| [`app/api/auth/register/route.ts`](../../app/api/auth/register/route.ts) | ENT-26, ENT-31 |
| [`app/api/sources/[sourceId]/sync/route.ts`](../../app/api/sources/%5BsourceId%5D/sync/route.ts) | CON-04, CON-19 |
| [`app/api/teams/members/route.ts`](../../app/api/teams/members/route.ts) | ENT-09, ENT-31 |
| [`app/api/usage/route.ts`](../../app/api/usage/route.ts) | AI-08, ENT-26 |
| [`app/api/webhooks/drive/route.ts`](../../app/api/webhooks/drive/route.ts) | CON-04, CON-05 |
| [`app/api/webhooks/notion/route.ts`](../../app/api/webhooks/notion/route.ts) | CON-04, CON-05 |
| [`app/dpa/page.tsx`](../../app/dpa/page.tsx) | ENT-19, ENT-18 |
| [`docker-compose.yml`](../../docker-compose.yml) | ENT-24, ENT-25 |
| [`lib/db.ts`](../../lib/db.ts) | ENT-17, ENT-25 |
| [`lib/project-memory.ts`](../../lib/project-memory.ts) | AI-09, AI-08 |
| [`lib/supabase.ts`](../../lib/supabase.ts) | ENT-17, ENT-25 |
| [`modules/sources/connectors/google-drive.ts`](../../modules/sources/connectors/google-drive.ts) | CON-02, CON-05 |
| [`.gitignore`](../../.gitignore) | ENT-21 |
| [`Dockerfile`](../../Dockerfile) | ENT-25 |
| [`app/api/auth/login/route.ts`](../../app/api/auth/login/route.ts) | ENT-07 |
| [`app/api/insights/route.ts`](../../app/api/insights/route.ts) | AI-05 |
| [`app/api/memory/route.ts`](../../app/api/memory/route.ts) | AI-09 |
| [`app/api/memory/snapshots/route.ts`](../../app/api/memory/snapshots/route.ts) | AI-09 |
| [`app/api/projects/[id]/memory/route.ts`](../../app/api/projects/%5Bid%5D/memory/route.ts) | AI-09 |
| [`app/api/search/route.ts`](../../app/api/search/route.ts) | CON-02 |
| [`app/api/settings/api-keys/route.ts`](../../app/api/settings/api-keys/route.ts) | ENT-11 |
| [`app/api/sources/[sourceId]/route.ts`](../../app/api/sources/%5BsourceId%5D/route.ts) | ENT-18 |
| [`app/api/sources/github/connect/route.ts`](../../app/api/sources/github/connect/route.ts) | CON-02 |
| [`app/api/sources/linear/connect/route.ts`](../../app/api/sources/linear/connect/route.ts) | AI-03 |
| [`app/api/sources/slack/callback/route.ts`](../../app/api/sources/slack/callback/route.ts) | ENT-24 |
| [`app/api/sources/slack/connect/route.ts`](../../app/api/sources/slack/connect/route.ts) | AI-03 |
| [`app/api/sources/upload/route.ts`](../../app/api/sources/upload/route.ts) | CON-16 |
| [`app/api/teams/roles/route.ts`](../../app/api/teams/roles/route.ts) | ENT-09 |
| [`app/api/workflows/[id]/run/route.ts`](../../app/api/workflows/%5Bid%5D/run/route.ts) | AI-03 |
| [`app/api/workflows/route.ts`](../../app/api/workflows/route.ts) | AI-03 |
| [`app/dashboard/profile/page.tsx`](../../app/dashboard/profile/page.tsx) | ENT-07 |
| [`app/dashboard/settings/components/SettingsMain.tsx`](../../app/dashboard/settings/components/SettingsMain.tsx) | ENT-19 |
| [`app/dashboard/sources/components/SourcesMain.tsx`](../../app/dashboard/sources/components/SourcesMain.tsx) | CON-04 |
| [`app/privacy/page.tsx`](../../app/privacy/page.tsx) | ENT-19 |
| [`components/landing/FeaturesSection.tsx`](../../components/landing/FeaturesSection.tsx) | ENT-19 |
| [`components/landing/HeroSection.tsx`](../../components/landing/HeroSection.tsx) | ENT-19 |
| [`components/landing/IntegrationSection.tsx`](../../components/landing/IntegrationSection.tsx) | ENT-19 |
| [`docs/md/Corely.md`](../../docs/md/Corely.md) | CON-19 |
| [`docs/md/MVP_PLAN.md`](../../docs/md/MVP_PLAN.md) | CON-19 |
| [`lib/embeddings.ts`](../../lib/embeddings.ts) | ENT-25 |
| [`lib/insights-generator.ts`](../../lib/insights-generator.ts) | AI-05 |
| [`lib/llm-models.ts`](../../lib/llm-models.ts) | AI-08 |
| [`lib/notifications.ts`](../../lib/notifications.ts) | AI-05 |
| [`lib/rbac.ts`](../../lib/rbac.ts) | CON-02 |
| [`lib/redis.ts`](../../lib/redis.ts) | CON-04 |
| [`lib/source-access.ts`](../../lib/source-access.ts) | CON-02 |
| [`modules/sources/connectors/gmail-utils.test.ts`](../../modules/sources/connectors/gmail-utils.test.ts) | ENT-22 |
| [`modules/sources/connectors/gmail-utils.ts`](../../modules/sources/connectors/gmail-utils.ts) | CON-16 |
| [`modules/sources/connectors/gmail.ts`](../../modules/sources/connectors/gmail.ts) | CON-05 |
| [`modules/sources/connectors/linear.ts`](../../modules/sources/connectors/linear.ts) | CON-05 |
| [`modules/sources/connectors/notion.ts`](../../modules/sources/connectors/notion.ts) | CON-16 |

## Critical

### CON-02 · No document-level ACLs from source systems

**Severity:** Critical · **Area:** Connectors & ingestion

- **What the code does:** Each connector indexes with the connecting user's token (Drive drive.readonly, GitHub 'repo', Slack bot). No Drive file permissions, Slack channel membership, GitHub repo access or Notion page sharing is stored. The schema has no permission table; filtering is by source_id only.
- **What is required:** Enterprise search must not show a user a document they cannot open in the source tool.
- **Required by:** MISSING_CONNECTORS_IMPLEMENTATION_GUIDE.md s14 (DocumentPermission model), s8.10, s10.10, s11.10
- **Fix:** Add the DocumentPermission table from s14. Have each connector capture principals (Drive permissions.list, Slack conversations.members, GitHub collaborators/teams, Notion shared users). Map Corely users to provider identities by email and filter at retrieval time.
- **Files:** [`prisma/schema.prisma:102-124`](../../prisma/schema.prisma#L102-L124), [`modules/sources/connectors/google-drive.ts:178-186`](../../modules/sources/connectors/google-drive.ts#L178-L186), [`app/api/sources/github/connect/route.ts:37`](../../app/api/sources/github/connect/route.ts#L37), [`app/api/ask/route.ts:200-205`](../../app/api/ask/route.ts#L200-L205), [`lib/source-access.ts:17-30`](../../lib/source-access.ts#L17-L30), [`lib/rbac.ts:152-196`](../../lib/rbac.ts#L152-L196), [`app/api/ask/route.ts:153-184`](../../app/api/ask/route.ts#L153-L184), [`app/api/search/route.ts:36-60`](../../app/api/search/route.ts#L36-L60)
- **Also reported as:** ENT-04 (merged)

### AI-03 · Workflows have no engine: no triggers, no actions, no scheduler, no write-back to tools

**Severity:** Critical · **Area:** AI features

- **What the code does:** The Workflow model stores only presentation strings (icon, colours, triggerDesc). There are no trigger config, conditions, steps or action definitions. POST /run increments 'executions' and logs 'recorded'. Nothing calls any external write API, and connector OAuth scopes are read-only (Slack channels:history/read, Linear 'read'). The worker has no workflow job type.
- **What is required:** Typed triggers (schedule, source event, condition on insights or memory), action steps (post to Slack, create a Linear or Jira issue, update a HubSpot or Salesforce record, send an email) run by a durable queue, with human approval and audit for AI-proposed actions.
- **Required by:** enterprise goal (automate workflows, take actions in Slack/Linear/Jira/CRM); MVP_PLAN 'Features NOT in MVP' (Workflows, Actions)
- **Fix:** Design a workflow schema (trigger JSON, steps JSON, run table with inputs, outputs and errors). Implement a BullMQ-based runner with repeatable jobs. Add write scopes and an action layer per connector (Slack chat:write, Linear issueCreate) behind an approval step. Expose the same actions to Ask as Claude tools.
- **Files:** [`prisma/schema.prisma:238-280`](../../prisma/schema.prisma#L238-L280), [`app/api/workflows/route.ts:35-54`](../../app/api/workflows/route.ts#L35-L54), [`app/api/workflows/[id]/run/route.ts:22-50`](../../app/api/workflows/%5Bid%5D/run/route.ts#L22-L50), [`workers/index.ts:203-241`](../../workers/index.ts#L203-L241), [`app/api/sources/slack/connect/route.ts:30`](../../app/api/sources/slack/connect/route.ts#L30), [`app/api/sources/linear/connect/route.ts:31`](../../app/api/sources/linear/connect/route.ts#L31)

### ENT-07 · No SSO (SAML/OIDC), SCIM, MFA, or domain verification

**Severity:** Critical · **Area:** Enterprise & security · **Type:** auth

- **What the code does:** The only auth is email/password. The schema has no identity-provider, connection or external-ID fields. User.email is globally unique, so a person can belong to only one workspace. There are no /scim endpoints, and 2FA is a disabled 'Coming soon' card. Pricing advertises 'SSO & SAML support'.
- **What is required:** Per-workspace SAML/OIDC connections (Okta, Azure AD, Google), enforced SSO, JIT provisioning, SCIM 2.0 Users/Groups, MFA, and verified email domains.
- **Required by:** enterprise goal (SSO Okta/Azure AD, SCIM); app/pricing/page.tsx Enterprise tier
- **Fix:** Adopt an identity broker (WorkOS, Auth0, BoxyHQ SAML Jackson or Keycloak) or NextAuth with SAML. Add Workspace.ssoConnection, a Membership table (user to many workspaces), a SCIM endpoint authenticated by scoped API keys, and TOTP/WebAuthn MFA.
- **Files:** [`app/api/auth/login/route.ts:9-12`](../../app/api/auth/login/route.ts#L9-L12), [`prisma/schema.prisma:54-76`](../../prisma/schema.prisma#L54-L76), [`prisma/schema.prisma:57`](../../prisma/schema.prisma#L57), [`app/dashboard/profile/page.tsx:331-340`](../../app/dashboard/profile/page.tsx#L331-L340), [`app/pricing/page.tsx:142`](../../app/pricing/page.tsx#L142)

### ENT-19 · Marketing and legal pages claim SOC 2 Type II, SSO/SAML, VPC isolation, E2E encryption, pen testing and fine-tuning that do not exist

**Severity:** Critical · **Area:** Enterprise & security · **Type:** compliance

- **What the code does:** The pricing FAQ says 'Corely is SOC 2 Type II compliant... dedicated VPCs... on-premise'. The Enterprise tier lists SSO & SAML, Dedicated VPC & Data Isolation, SOC2 and Custom LLM Fine-tuning. The landing page says 'SOC2 Type II compliant... Strict role-based access control'. The DPA claims SOC 2, end-to-end encryption and routine external penetration testing. Privacy claims 'enterprise-grade encryption for data at rest'. The code has no SSO, no audit controls, plaintext document content, no deployment-isolation tooling and no fine-tuning.
- **What is required:** Claims limited to what is implemented and attested, or labelled as roadmap.
- **Required by:** enterprise goal (truthful security posture)
- **Fix:** Remove or qualify these claims now (legal and procurement risk with enterprise buyers). Reintroduce them as features and attestations land.
- **Files:** [`app/pricing/page.tsx:25-26`](../../app/pricing/page.tsx#L25-L26), [`app/pricing/page.tsx:142-146`](../../app/pricing/page.tsx#L142-L146), [`components/landing/FeaturesSection.tsx:99`](../../components/landing/FeaturesSection.tsx#L99), [`app/dpa/page.tsx:25`](../../app/dpa/page.tsx#L25), [`app/privacy/page.tsx:25`](../../app/privacy/page.tsx#L25), [`app/pricing/page.tsx:14`](../../app/pricing/page.tsx#L14), [`app/pricing/page.tsx:25`](../../app/pricing/page.tsx#L25), [`app/pricing/page.tsx:142`](../../app/pricing/page.tsx#L142), [`components/landing/HeroSection.tsx:12`](../../components/landing/HeroSection.tsx#L12), [`components/landing/IntegrationSection.tsx:9`](../../components/landing/IntegrationSection.tsx#L9), [`app/dashboard/settings/components/SettingsMain.tsx:695`](../../app/dashboard/settings/components/SettingsMain.tsx#L695)
- **Also reported as:** UI-28 (merged)

## High

### CON-04 · No scheduled sync; BullMQ queue and worker are dead code

**Severity:** High · **Area:** Connectors & ingestion

- **What the code does:** sourceQueue is never enqueued anywhere. Syncs run only when a user clicks Sync now (or once after the Notion/Gmail callback), as fire-and-forget promises inside the web request process. The UI says scheduling is 'Coming soon'.
- **What is required:** Durable background jobs with a repeatable 15-30 min schedule per source, retries, and survival across restarts.
- **Required by:** MVP_PLAN.md Feature 1 line 67 'Background sync (polling-based, every 15-30 min)'; GOOGLE_DRIVE_CONNECTOR.md:633 (sourceQueue.add)
- **Fix:** Have the sync route and OAuth callbacks call sourceQueue.add('sync-<type>', {sourceId}, {jobId: sourceId}) and register per-source repeatable jobs (upsertJobScheduler). Run the worker as a deployed process and move the afterSync project refresh into the worker.
- **Files:** [`lib/redis.ts:27-35`](../../lib/redis.ts#L27-L35), [`workers/index.ts:70-113`](../../workers/index.ts#L70-L113), [`app/api/sources/[sourceId]/sync/route.ts:54-120`](../../app/api/sources/%5BsourceId%5D/sync/route.ts#L54-L120), [`app/dashboard/sources/components/SourcesMain.tsx:1348-1355`](../../app/dashboard/sources/components/SourcesMain.tsx#L1348-L1355), [`app/api/sources/[sourceId]/sync/route.ts:43-63`](../../app/api/sources/%5BsourceId%5D/sync/route.ts#L43-L63), [`workers/index.ts:178-247`](../../workers/index.ts#L178-L247), [`app/api/webhooks/drive/route.ts:16-23`](../../app/api/webhooks/drive/route.ts#L16-L23), [`app/api/webhooks/notion/route.ts:5-12`](../../app/api/webhooks/notion/route.ts#L5-L12)
- **Also reported as:** AI-04 (merged)

### CON-05 · Webhooks are stubs; no incremental/change-feed sync for any connector

**Severity:** High · **Area:** Connectors & ingestion

- **What the code does:** Drive/Notion webhook routes return 202 'not implemented' and verify nothing. Every connector re-lists its whole corpus each run: Drive downloads/exports every file before the hash compare, Notion fetches every block, Linear re-reads 1000 issues. Gmail stores historyId but never calls history.list, and buildQuery always returns the stored config.query, so the after:<date> branch never runs.
- **What is required:** Cursor-based incremental sync (Drive Changes API startPageToken, Gmail history.list, Slack oldest=lastSyncTs, Linear updatedAt filter, GitHub since=) plus verified provider webhooks.
- **Required by:** MISSING_CONNECTORS_IMPLEMENTATION_GUIDE.md s8.9, s9.9, s10.9, s11.9, s13
- **Fix:** Store per-source cursors in Source.config and implement the incremental calls listed in the guide. Then make the webhooks verify signatures and enqueue a targeted sync job.
- **Files:** [`app/api/webhooks/drive/route.ts:6-24`](../../app/api/webhooks/drive/route.ts#L6-L24), [`app/api/webhooks/notion/route.ts:7-13`](../../app/api/webhooks/notion/route.ts#L7-L13), [`modules/sources/connectors/gmail.ts:136-150`](../../modules/sources/connectors/gmail.ts#L136-L150), [`modules/sources/connectors/gmail.ts:89-94`](../../modules/sources/connectors/gmail.ts#L89-L94), [`modules/sources/connectors/google-drive.ts:264-348`](../../modules/sources/connectors/google-drive.ts#L264-L348), [`modules/sources/connectors/linear.ts:52-54`](../../modules/sources/connectors/linear.ts#L52-L54)

### CON-19 · Missing enterprise integrations, including ones the docs explicitly planned

**Severity:** High · **Area:** Connectors & ingestion

- **What the code does:** modules/sources/connectors contains only github, gmail, google-drive, linear, notion and slack. There are no Jira, Confluence, HubSpot, Microsoft 365 (Outlook, Teams, OneDrive, SharePoint, Calendar), Salesforce, WhatsApp, Google Calendar, Zendesk, Asana, Dropbox or Box connectors, and the sync dispatcher marks unknown types as errors.
- **What is required:** Jira and Confluence (MVP scope), then HubSpot and MS365 (scoped), then Salesforce/Zendesk/etc. for enterprise coverage.
- **Required by:** MVP_PLAN.md Feature 1 line 65 (Confluence, Jira), lines 335-336 and 460; Corely.md:40-43 (HubSpot, Microsoft 365); MVP_PLAN.md:27 (Jira, HubSpot); enterprise goal
- **Fix:** Build a connector registry (type -> {connect, callback, sync, refresh}) to replace the if/else dispatch in the sync route and worker, then add Atlassian (one OAuth 3LO app covers Jira and Confluence) and Microsoft Graph (one app covers Outlook, Teams, OneDrive, SharePoint and Calendar) first.
- **Files:** [`docs/md/MVP_PLAN.md:65`](../../docs/md/MVP_PLAN.md#L65), [`docs/md/MVP_PLAN.md:460`](../../docs/md/MVP_PLAN.md#L460), [`docs/md/Corely.md:40-43`](../../docs/md/Corely.md#L40-L43), [`app/api/sources/[sourceId]/sync/route.ts:114-120`](../../app/api/sources/%5BsourceId%5D/sync/route.ts#L114-L120)

### AI-05 · Insights are rule-based system telemetry, not proactive content insights or blockers

**Severity:** High · **Area:** AI features

- **What the code does:** generateDynamicInsights only counts sources in error or stale, documents indexed, chat sessions, negative feedback, teams and missing connectors. It never reads document content or project memory (risks, open questions), makes no LLM call, is recomputed on every request, is not persisted (DashboardInsight is unused), is not personalised, and sends no notifications or digest. A module-level id counter is shared across concurrent requests.
- **What is required:** A scheduled job that analyses recent content and memory (new risks, stalled Linear issues, unanswered questions, decision reversals, overdue milestones) with an LLM, saves insights with citations, and notifies relevant users through the app, email or Slack.
- **Required by:** MVP_PLAN Feature 5 'Top Insights … powered by a daily digest pipeline'; Phase 3 milestone 'surfaces a useful insight the user didn't ask for'; enterprise goal (surface blockers proactively)
- **Fix:** Add an insight pipeline job: gather the last 24h of documents and project memories (risk, question) per project, have Claude produce cited insights, and write them to DashboardInsight with dedupe keys. Use createNotification or email for a daily digest. Keep the operational rules as a separate 'system health' panel.
- **Files:** [`lib/insights-generator.ts:23`](../../lib/insights-generator.ts#L23), [`lib/insights-generator.ts:91-301`](../../lib/insights-generator.ts#L91-L301), [`app/api/insights/route.ts:15`](../../app/api/insights/route.ts#L15), [`prisma/schema.prisma:169-186`](../../prisma/schema.prisma#L169-L186), [`lib/notifications.ts:5-29`](../../lib/notifications.ts#L5-L29)

### AI-09 · Org memory: workspace-level memory is manual-only, not searchable, and never used in answers; snapshots are empty

**Severity:** High · **Area:** AI features

- **What the code does:** Automatic extraction exists only for project-scoped documents. Workspace memories (including Q&A pinned from Ask) are plain rows with no embedding, and /api/ask reads OrgMemory only when projectId is set. No people or entity extraction. MemorySnapshot stores only a title. /api/memory GET returns every memory and the latest 100 synced document titles and URLs with no source-visibility filter, unlike the project memory route.
- **What is required:** Memories extracted across the whole workspace (decisions, owners, people, glossary), embedded and retrieved alongside chunks with citations back to source documents, snapshots that capture memory state, and permission-filtered listing.
- **Required by:** MVP_PLAN Feature 4 'Auto-extract key facts, decisions, and people… Memory is searchable and contributes to future query context'; Phase 3
- **Fix:** Embed OrgMemory rows (vector column) and include the top-k relevant memories in every Ask, cited as sources. Run extraction for non-project documents too, with a people or entity type. Make snapshots copy memory rows, or a JSON dump, with a diff view. Apply getVisibleSourceIds in /api/memory GET.
- **Files:** [`app/api/memory/route.ts:23-46`](../../app/api/memory/route.ts#L23-L46), [`app/api/memory/snapshots/route.ts:44-49`](../../app/api/memory/snapshots/route.ts#L44-L49), [`prisma/schema.prisma:201-236`](../../prisma/schema.prisma#L201-L236), [`app/api/ask/route.ts:310-329`](../../app/api/ask/route.ts#L310-L329), [`lib/project-memory.ts:182-194`](../../lib/project-memory.ts#L182-L194), [`app/api/projects/[id]/memory/route.ts:27-33`](../../app/api/projects/%5Bid%5D/memory/route.ts#L27-L33)

### AI-18 · Ask is answer-only: no tools/agentic actions, no structured queries over tools

**Severity:** High · **Area:** AI features

- **What the code does:** The Claude call passes no tools. Questions such as 'open Linear issues assigned to me' or 'deals closing this week in HubSpot' are answered only from embedded text chunks, and no action can be proposed or run. There are no HubSpot, Salesforce, Jira or WhatsApp connectors to query (worker job list).
- **What is required:** Tool use for live and structured lookups (Linear, GitHub, CRM APIs) and for proposed actions (post a Slack message, create a ticket, update a CRM field), with a user confirmation step.
- **Required by:** enterprise goal (take actions back in tools; answer operational questions across tools)
- **Fix:** Add Claude tool definitions backed by connector clients (read tools first, then write tools gated by confirmation and audit log), sharing the action layer with Workflows (AI-03).
- **Files:** [`app/api/ask/route.ts:354-363`](../../app/api/ask/route.ts#L354-L363), [`workers/index.ts:203-241`](../../workers/index.ts#L203-L241)

### ENT-09 · No user lifecycle admin: cannot change roles, deactivate or remove users from the workspace

**Severity:** High · **Area:** Enterprise & security · **Type:** admin

- **What the code does:** The only user mutations are self-service name/password and invite-create. There is no endpoint to change a member's roleId, deactivate, delete or transfer ownership, and roles cannot be edited or deleted. Source.user has no onDelete, so deleting a user with sources would fail anyway.
- **What is required:** Admin APIs and UI to change roles, suspend or remove members, edit or delete custom roles, and transfer owned sources.
- **Required by:** enterprise goal (admin, RBAC)
- **Fix:** Add User.status (active/suspended), PATCH/DELETE /api/members/[id], PATCH/DELETE /api/teams/roles/[id], and source ownership reassignment. Audit every change.
- **Files:** [`app/api/teams/members/route.ts:19-154`](../../app/api/teams/members/route.ts#L19-L154), [`app/api/teams/roles/route.ts:32-60`](../../app/api/teams/roles/route.ts#L32-L60), [`prisma/schema.prisma:96`](../../prisma/schema.prisma#L96), [`prisma/schema.prisma:54-76`](../../prisma/schema.prisma#L54-L76)

### ENT-18 · No data retention, workspace deletion, user data export or erasure (GDPR/DPA)

**Severity:** High · **Area:** Enterprise & security · **Type:** compliance

- **What the code does:** There is no endpoint to delete a workspace or account, export workspace data, configure retention for chats, documents or audit logs, or purge a disconnected source's content beyond single-source delete. The DPA page promises processing commitments.
- **What is required:** Configurable retention per data type, workspace offboarding with verified purge (DB, vectors, Supabase storage), DSAR export and erasure.
- **Required by:** app/dpa/page.tsx; enterprise goal (data retention/deletion)
- **Fix:** Add Workspace.retentionDays settings, a scheduled purge job (BullMQ worker), DELETE /api/workspace with a grace period, and an export job.
- **Files:** [`app/dpa/page.tsx:13`](../../app/dpa/page.tsx#L13), [`app/api/sources/[sourceId]/route.ts:31-38`](../../app/api/sources/%5BsourceId%5D/route.ts#L31-L38), [`prisma/schema.prisma:10-38`](../../prisma/schema.prisma#L10-L38)

### ENT-21 · No CI; .gitignore ignores .github/ and all .env* (so no .env.example)

**Severity:** High · **Area:** Enterprise & security · **Type:** infra

- **What the code does:** No CI config exists, and .gitignore excludes .github/, so workflows could not be committed. The .env* rule blocks any .env.example, and none exists, so the roughly 20 required variables (JWT_SECRET, ENCRYPTION_KEY, DATABASE_URL, SUPABASE_*, OAuth client IDs/secrets, EMAIL_*, REDIS_URL, ANTHROPIC/OPENAI keys) are undocumented.
- **What is required:** CI running lint, typecheck, tests, build, dependency audit and secret scan on every PR, and a committed .env.example.
- **Required by:** enterprise goal (quality/infra)
- **Fix:** Remove '.github/' from .gitignore, change '.env*' to '.env*' plus '!.env.example', add .env.example, and add a GitHub Actions workflow.
- **Files:** `.gitignore:82`, `.gitignore:92`, [`package.json:5-13`](../../package.json#L5-L13)

### ENT-22 · Effectively no automated tests

**Severity:** High · **Area:** Enterprise & security · **Type:** quality

- **What the code does:** One node:test file (gmail-utils.test.ts) and no 'test' script in package.json. There are no tests for auth, RBAC, tenant isolation or OAuth flows.
- **What is required:** Unit and integration tests for auth, permission checks on every route, cross-tenant access, and connectors, plus e2e smoke tests.
- **Required by:** enterprise goal (quality)
- **Fix:** Add vitest or node:test with a test DB. Start with a table-driven test that calls every route handler without and with insufficient permissions.
- **Files:** `modules/sources/connectors/gmail-utils.test.ts:1-2`, [`package.json:5-13`](../../package.json#L5-L13)

## Medium

### CON-16 · Attachment and file parsing gaps (Gmail attachments, Slack files, Notion files, legacy .doc, xlsx/pptx)

**Severity:** Medium · **Area:** Connectors & ingestion

- **What the code does:** Gmail extracts text/plain or html bodies only. Slack ignores files. Notion skips file/pdf/image/bookmark blocks. The upload route sends '.doc' to mammoth (DOCX only) and reads other binaries as text. There is no upload size limit and no OCR.
- **What is required:** Attachments parsed through one shared extractor (PDF, DOCX, XLSX, PPTX), with size limits.
- **Required by:** MISSING_CONNECTORS_IMPLEMENTATION_GUIDE.md s8.10 'Files attached to messages'; enterprise goal
- **Fix:** Create lib/extract-text.ts (pdf-parse, mammoth, xlsx/pptx parsers) used by Drive, Upload, Gmail attachments and Slack files. Reject unsupported types and enforce a maximum size.
- **Files:** [`modules/sources/connectors/gmail-utils.ts:64-104`](../../modules/sources/connectors/gmail-utils.ts#L64-L104), [`modules/sources/connectors/notion.ts:314-353`](../../modules/sources/connectors/notion.ts#L314-L353), [`app/api/sources/upload/route.ts:19`](../../app/api/sources/upload/route.ts#L19), [`app/api/sources/upload/route.ts:54-62`](../../app/api/sources/upload/route.ts#L54-L62)

### AI-08 · No LLM token/cost tracking, budgets or per-workspace limits

**Severity:** Medium · **Area:** AI features

- **What the code does:** finalMessage().usage is never read. ChatMessage has no model or token fields, and no usage table exists. Ask defaults to Opus with max_tokens 64000 for every question, and memory extraction runs Haiku over up to 10 documents per active project after every sync. /api/usage reports only document and chat counts and says no limits are enforced. Rate limiting covers /api/ask only (20 per minute per user), not search or extraction.
- **What is required:** Per-request records (model, input, output and cache tokens, cost, latency) per user and workspace, plan quotas, and dashboards built from them.
- **Required by:** enterprise goal (cost/usage governance); MVP_PLAN Feature 6 billing & plan
- **Fix:** Add an LlmUsage table written from final.usage in ask and from res.usage in extraction, expose it via /api/usage and analytics, add workspace monthly budgets, and size max_tokens to the task (for example 4-8k for answers).
- **Files:** [`app/api/ask/route.ts:354-363`](../../app/api/ask/route.ts#L354-L363), [`app/api/ask/route.ts:386-387`](../../app/api/ask/route.ts#L386-L387), [`prisma/schema.prisma:138-149`](../../prisma/schema.prisma#L138-L149), [`lib/project-memory.ts:86-94`](../../lib/project-memory.ts#L86-L94), [`lib/project-memory.ts:182-194`](../../lib/project-memory.ts#L182-L194), [`app/api/usage/route.ts:30-35`](../../app/api/usage/route.ts#L30-L35), [`lib/llm-models.ts:10`](../../lib/llm-models.ts#L10)

### ENT-11 · API keys are non-functional, unscoped, and manageable by any member

**Severity:** Medium · **Area:** Enterprise & security · **Type:** security

- **What the code does:** Nothing authenticates requests with API keys. The ApiKey model has no scopes, expiry, createdBy or revokedAt. GET, POST and DELETE call only auth(), so a Viewer can mint or revoke workspace keys. The bcrypt hash also cannot be looked up efficiently by prefix.
- **What is required:** Scoped, expiring keys created by admins, verified via a lookup id plus a SHA-256 hash, and accepted by the auth helper.
- **Required by:** enterprise goal (API keys with scopes)
- **Fix:** Add scopes[], expiresAt and createdById, require a settings/admin permission, and accept 'Authorization: Bearer crl_...' in auth() with scope enforcement.
- **Files:** [`app/api/settings/api-keys/route.ts:10-11`](../../app/api/settings/api-keys/route.ts#L10-L11), [`app/api/settings/api-keys/route.ts:12-14`](../../app/api/settings/api-keys/route.ts#L12-L14), [`app/api/settings/api-keys/route.ts:37-56`](../../app/api/settings/api-keys/route.ts#L37-L56), [`app/api/settings/api-keys/route.ts:75-88`](../../app/api/settings/api-keys/route.ts#L75-L88), [`prisma/schema.prisma:282-294`](../../prisma/schema.prisma#L282-L294)

### ENT-17 · Tenant isolation is app-level only: no RLS, service-role Supabase client, single shared DB

**Severity:** Medium · **Area:** Enterprise & security · **Type:** tenancy

- **What the code does:** All access goes through Prisma or supabaseAdmin with the service-role key, so isolation depends on each handler remembering the workspaceId filter (ENT-03, ENT-05 and ENT-13 show where it is missed or too coarse). There are no Postgres RLS policies and no per-tenant schema or database option.
- **What is required:** Defense in depth: RLS with SET app.workspace_id per request (or a Prisma client extension that injects the tenant filter), plus a dedicated-DB option for enterprise.
- **Required by:** enterprise goal (workspace isolation); app/pricing/page.tsx 'Dedicated VPC & Data Isolation'
- **Fix:** Add a Prisma $extends that requires workspaceId on tenant models, enable RLS on document_chunks, documents and sources, and write cross-tenant tests.
- **Files:** [`lib/supabase.ts:3-12`](../../lib/supabase.ts#L3-L12), [`lib/db.ts:132-146`](../../lib/db.ts#L132-L146), [`app/pricing/page.tsx:143`](../../app/pricing/page.tsx#L143)

### ENT-24 · Observability is console.log; OTel tracer not registered and ships prompts in span attributes

**Severity:** Medium · **Area:** Enterprise & security · **Type:** infra

- **What the code does:** About 121 console.* calls, no structured logger, request IDs, error tracking or metrics. Tracing exists only in /api/ask, with no instrumentation.ts registering the AWS ADOT SDK. When it is enabled, user questions are recorded verbatim as span attributes (input.value), which sends sensitive content to the trace backend without redaction. The Slack callback logs the full token-exchange error payload.
- **What is required:** Structured JSON logs with request and workspace IDs, OTel registered in instrumentation.ts with PII redaction, error tracking, SLO metrics, and a /health endpoint.
- **Required by:** enterprise goal (observability)
- **Fix:** Add instrumentation.ts, pino, a redaction policy, Sentry or similar, and /api/health checking the DB and Redis.
- **Files:** [`app/api/ask/route.ts:110-116`](../../app/api/ask/route.ts#L110-L116), [`app/api/ask/route.ts:214-216`](../../app/api/ask/route.ts#L214-L216), [`package.json:17`](../../package.json#L17), [`app/api/sources/slack/callback/route.ts:54-57`](../../app/api/sources/slack/callback/route.ts#L54-L57), [`docker-compose.yml:65-70`](../../docker-compose.yml#L65-L70), [`app/api/ask/route.ts:221-225`](../../app/api/ask/route.ts#L221-L225), [`app/api/ask/route.ts:338-348`](../../app/api/ask/route.ts#L338-L348), [`app/api/ask/route.ts:393`](../../app/api/ask/route.ts#L393)
- **Also reported as:** AI-14 (merged)

### ENT-25 · Deployment is single-host dev-grade: no migrations, no worker service, no DB/backup story, bloated image

**Severity:** Medium · **Area:** Enterprise & security · **Type:** infra

- **What the code does:** Schema changes use 'prisma db push' (no prisma/migrations directory). Sync runs inline in the web request and compose has no worker. Redis has no auth. There is no Postgres in compose and no backup or restore guidance. The image is about 2.6 GB and ships dev deps and full source because runtime deps sit in devDependencies. lib/db.ts and lib/supabase.ts fall back to dummy connection values, so a misconfigured deploy starts and fails later instead of failing fast.
- **What is required:** Versioned migrations (prisma migrate deploy), a separate worker deployment, Helm/Terraform or managed platform IaC, HA Postgres with PITR backups, an authenticated Redis, a slim image, and fail-fast config validation.
- **Required by:** enterprise goal (scalable deployment, backups)
- **Fix:** Move @prisma/adapter-pg, pg and tsx to dependencies, use output:'standalone' with 'npm ci --omit=dev', adopt prisma migrate, add a zod env schema validated at boot in production, and document backup and DR.
- **Files:** `Dockerfile:40-45`, `Dockerfile:75-79`, `Dockerfile:112`, [`docker-compose.yml:81-97`](../../docker-compose.yml#L81-L97), [`docker-compose.yml:105-124`](../../docker-compose.yml#L105-L124), [`lib/db.ts:132-134`](../../lib/db.ts#L132-L134), [`lib/supabase.ts:3-5`](../../lib/supabase.ts#L3-L5), [`lib/embeddings.ts:10`](../../lib/embeddings.ts#L10), [`package.json:12`](../../package.json#L12)

### ENT-26 · No plan enforcement, metering or billing

**Severity:** Medium · **Area:** Enterprise & security · **Type:** admin

- **What the code does:** Workspace.plan is a free-text string ('trial' at signup) and nothing reads it for limits. /api/usage returns counts only and says nothing enforces limits. The Billing tab is disabled. There is no trial expiry.
- **What is required:** Entitlements per plan, usage metering (docs, queries, tokens), enforcement, and Stripe or invoicing integration.
- **Required by:** app/pricing/page.tsx (tiers, '50,000 indexed documents/user'); enterprise goal (usage/billing)
- **Fix:** Add a Subscription/Entitlement model, meter LLM tokens per workspace in /api/ask, and enforce limits in middleware.
- **Files:** [`app/api/auth/register/route.ts:50`](../../app/api/auth/register/route.ts#L50), [`app/api/usage/route.ts:30-35`](../../app/api/usage/route.ts#L30-L35), [`prisma/schema.prisma:14`](../../prisma/schema.prisma#L14), [`app/pricing/page.tsx:123`](../../app/pricing/page.tsx#L123)

### ENT-31 · Single workspace per user (global unique email) blocks multi-org enterprise use

**Severity:** Medium · **Area:** Enterprise & security · **Type:** tenancy

- **What the code does:** User.email is @unique and User.workspaceId is a single FK. The same person cannot be invited to a second workspace (409), and an enterprise with subsidiaries, or a consultant, cannot belong to several. The session JWT pins one workspaceId.
- **What is required:** A User to Membership(workspaceId, roleId) many-to-many relation with a workspace switcher.
- **Required by:** enterprise goal (multi-tenancy)
- **Fix:** Introduce a Membership table and move roleId onto it. Resolve the workspace from the session plus membership.
- **Files:** [`prisma/schema.prisma:56-57`](../../prisma/schema.prisma#L56-L57), [`app/api/teams/members/route.ts:43-49`](../../app/api/teams/members/route.ts#L43-L49), [`app/api/auth/register/route.ts:29-35`](../../app/api/auth/register/route.ts#L29-L35)
