# Noviant Learning Log

What we learned while building Noviant, written down so the next person (or agent) doesn't relearn it.
Each file covers one piece of work: what was built, the decisions and why, what went wrong, and how to test it.
The overall product and system design lives in [`../DESIGN.md`](../DESIGN.md).

## How to write an entry

One file per area, named `NN-area.md` (NN = wave, e.g. `10-auth-sessions.md`). Use these headings:

1. **What we built:** a few lines, linking to the main files.
2. **Decisions:** each choice, the alternatives considered and why this one won.
3. **Gotchas:** anything that surprised us or broke, and the fix.
4. **How to test it:** commands, seed data, what to click.
5. **Still open:** what's left and what it depends on (often a key, an account or a decision from the owner).

## Entries

| File | Topic |
|---|---|
| [00-gap-analysis.md](00-gap-analysis.md) | Auditing Noviant against its goals with parallel agents |
| [01-ui-build.md](01-ui-build.md) | Completing the dashboard UI honestly, the shared UI foundation |
| [02-mobile-from-vyapar.md](02-mobile-from-vyapar.md) | Phone experience, patterns taken from the Vyapar app |
| [03-supabase-rls.md](03-supabase-rls.md) | Turning on Row Level Security in production |

### Wave 1: foundations

| File | Topic |
|---|---|
| [10-auth-sessions.md](10-auth-sessions.md) | Revocable sessions, lockout, rate limits, single-use OAuth state, security headers |
| [11-data-access.md](11-data-access.md) | Per-source visibility, private chats, per-user notification reads, RBAC clean-up |
| [12-jobs-pipeline.md](12-jobs-pipeline.md) | Postgres job queue, scheduled sync, the ingestion pipeline, the btree vector-index bug |
| [13-platform-hardening.md](13-platform-hardening.md) | AES-GCM token encryption, CI, logging, email providers, repo hygiene |
| [14-retrieval-ai.md](14-retrieval-ai.md) | Hybrid retrieval, prompt-injection defence, citation checks, usage budgets |
| [15-db-sync.md](15-db-sync.md) | Why `prisma db push` is banned and how `npm run db:sync` applies schema + SQL |

### Wave 2: connectors and enterprise

| File | Topic |
|---|---|
| [20-google-connectors.md](20-google-connectors.md) | Google Drive, Gmail and Calendar on the pipeline: change feeds, push channels, file parsers |
| [21-slack-notion.md](21-slack-notion.md) | Slack and Notion connectors: incremental sync, events/webhooks, per-message chunks, attachments |
| [22-github-linear.md](22-github-linear.md) | GitHub and Linear connectors: issues, PRs, docs, releases, webhooks and rate limits |
| [23-document-acl.md](23-document-acl.md) | Per-document ACLs mirrored from each tool, connected accounts, identity matching |
| [24-enterprise-identity.md](24-enterprise-identity.md) | Memberships and workspace switching, deactivation, TOTP MFA, OIDC/SAML SSO, verified domains, SCIM |
| [25-compliance-api.md](25-compliance-api.md) | Retention, data export and erasure, workspace deletion, hash-chained audit log, scoped API keys and /api/v1 |
| [26-billing.md](26-billing.md) | Stripe billing, plans and limits from one file, metering, the Billing tab |

### Wave 3: fixes, more connectors, workflows and memory

| File | Topic |
|---|---|
| [30-workflows.md](30-workflows.md) | Workflow engine, action registry, approvals and agentic Ask (AI-03, AI-18) |
| [31-memory-insights.md](31-memory-insights.md) | Organisational memory, content insights, digests and the feedback learning loop |
| [32-bots.md](32-bots.md) | Noviant inside Slack and Microsoft Teams: slash command, mentions, DMs, private answers |
| [33-integration-fixes.md](33-integration-fixes.md) | Wave 2 follow-ups: no secrets in source config, Shared Drive/repo pickers, disconnect clean-up, freshness per type, citation ACLs in chat history, memberships everywhere |
| [34-integration-fixes-3a.md](34-integration-fixes-3a.md) | Wave 3a follow-ups: one Slack scope list, no self-indexing, feedback in retrieval, scheduler safety net, bot usage, allow-list UI |
| [35-memory-governance.md](35-memory-governance.md) | Admin memory governance: see, correct, archive and delete everything Noviant remembers, forget by source |

### Wave 3b: more connectors

| File | Topic |
|---|---|
| [40-atlassian.md](40-atlassian.md) | Jira and Confluence connectors |
| [41-crm.md](41-crm.md) | HubSpot and Salesforce connectors |
| [42-microsoft-365.md](42-microsoft-365.md) | Microsoft 365: Outlook, OneDrive/SharePoint, Teams and Calendar connectors |
| [43-support-messaging.md](43-support-messaging.md) | WhatsApp Business, Zendesk and Intercom connectors |
| [44-asana-dropbox-box.md](44-asana-dropbox-box.md) | Asana, Dropbox and Box connectors |

### Wave 4: integration

| File | Topic |
|---|---|
| [50-connectors-integration.md](50-connectors-integration.md) | Sources UI for every connector, disconnect cleanup, pickers, Drive continuation, Gmail push, group members |
| [51-platform-integration.md](51-platform-integration.md) | Group-shared documents, grouped permission labels, bot answers in usage, at-most-once workflow actions, editing Ask proposals, the memory topic column, Turnstile CAPTCHA |

### Wave 5: design

| File | Topic |
|---|---|
| [60-design-foundation.md](60-design-foundation.md) | Design tokens, the fx motion kit (CountUp, SpotlightCard, GlowBorder, Aurora…), PageHeader, StatTile, the new desktop sidebar and top bar |
| [61-design-home-ask.md](61-design-home-ask.md) | Home hero and Ask Noviant box, panel grid and empty states; Ask Noviant chat, citations, composer, history |
| [62-design-knowledge.md](62-design-knowledge.md) | Sources cards and Add source grid, Memory timeline and category chips, Insights severity cards and charts |
| [63-design-work.md](63-design-work.md) | Projects timeline and hero, avatar stacks, Teams, Automations flow and builder, Approval decision cards, Notifications by day |
| [64-design-settings.md](64-design-settings.md) | Settings sub-nav sections, settings rows, billing, audit log, API keys, SSO/SCIM, Profile |
| [65-design-public.md](65-design-public.md) | Sign-in layout with brand panel, landing page, pricing and inner pages; honest claims only |
| [66-saas-polish.md](66-saas-polish.md) | Lessons from Stripe, Vercel, Linear, Attio and Notion: one KPI strip, quiet tables, one primary per view |
| [67-roadmap-quick-wins.md](67-roadmap-quick-wins.md) | Sync schedule picker, GitHub Live updates tab, the UI check (screenshots, page errors, axe) in CI |
| [68-guided-first-run.md](68-guided-first-run.md) | Guided first run on Home: live indexing progress and first questions written from your own documents |
| [69-answer-quality.md](69-answer-quality.md) | Answer quality loop: a metrics row per answer, Settings → Answer quality, golden retrieval questions in CI |
| [70-ask-about-this.md](70-ask-about-this.md) | "Ask about this" from Sources, Memory and Insights, and source-scoped `?q=&source=` links into Ask Noviant |
| [71-adoption.md](71-adoption.md) | Settings → Adoption: use by team, unanswered questions (shared chats only), knowledge gaps, sources in answers |
| [72-phone-and-loading-pass.md](72-phone-and-loading-pass.md) | Phone pass on dense pages (templates, API example) and skeletons instead of "Loading..." text |
| [../brand.config.ts](../brand.config.ts) | Brand colours: one file, `npm run theme` regenerates app/theme.css and the icons (see DESIGN.md) |

Add a row here when a note lands, using the file name the note actually has.
