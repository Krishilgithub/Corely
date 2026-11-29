# Corely Gap Analysis

Audit date 2026-11-29. Code as of commit `31478bb` on branch `claude/lucid-brown-fe5vnq`.

This folder checks whether Corely is being built to its goals and specs. The goal is to connect every tool a large enterprise uses (Slack, WhatsApp, Google Docs and Drive, Linear, GitHub, HubSpot, Salesforce and others) and help people with their day-to-day work. We read the whole codebase and every plan, report, deck and web page that describes it, and we checked each promise against the code.

## Files

| File | What it holds |
|---|---|
| [UI_GAPS.md](UI_GAPS.md) | 28 UI gaps (1 critical, 5 high): dashboard, Sources, Ask, Workflows, Teams, Settings, login, website |
| [FEATURE_GAPS.md](FEATURE_GAPS.md) | 22 feature gaps (4 critical, 10 high): capabilities the goal or docs call for that are missing or stubbed |
| [IMPLEMENTATION_GAPS.md](IMPLEMENTATION_GAPS.md) | 37 implementation gaps (3 critical, 11 high): things that exist but are built wrong |
| [REQUIREMENTS_COVERAGE.md](REQUIREMENTS_COVERAGE.md) | 174 requirements from 24 documents, each graded built, partial, stub or missing, plus 28 contradictions between docs |
| [UI_BUILD_STATUS.md](UI_BUILD_STATUS.md) | Status of every UI gap after the UI build, how it was verified, and what is still open |
| [gap-audit.html](gap-audit.html) | Source of the interactive report (published as an artifact) |

Each gap file has a summary table, a table of the source files the gaps touch (linked to the line), and a full entry per gap: what the code does, what is required, which doc requires it, the fix, and the files.

## Verdict: partly on track

**27 of 161 documented requirements (17%) are fully built.**

| Phase | Requirements | Built | Partial | Stub | Missing |
|---|---|---|---|---|---|
| MVP | 83 | 26 | 44 | 4 | 9 |
| post-MVP | 45 | 0 | 9 | 1 | 35 |
| marketing-claim | 29 | 1 | 13 | 4 | 11 |

**On track**
- Ask Corely works end to end: vector search, streamed Claude answers, numbered citations, freshness labels and a "no knowledge" guard.
- Six connectors are real (Notion, Google Drive with Docs and Sheets, Gmail, GitHub, Slack, Linear), plus PDF and Word upload.
- Project memory uses Claude to extract decisions, risks, milestones and facts with source links.
- The dashboard mostly shows real data, and every UI call maps to an existing API route.

**Off track**
- Permissions don't restrict anything. Every role, Viewer included, can retrieve every source, including a colleague's personal Gmail, and chats are shared across the workspace.
- Data goes stale. Nothing syncs on a schedule, the BullMQ queue and worker are dead code, webhooks are stubs, and deleted files stay searchable.
- Corely can't act. Workflows store definitions and "run" only bumps a counter. Ask has no tools, and every connector has read-only scopes.
- The enterprise tool list is thin: no Jira, Confluence, HubSpot, Salesforce, Microsoft 365 or WhatsApp. There's no SSO, SCIM, admin console, real audit log or billing.
- The website claims SOC 2 Type II, SSO/SAML, VPC isolation, end-to-end encryption and autonomous agents. None of these is built.

## Decision needed: who is the customer?

The goal stated on 2026-11-29 is **large enterprises**, with Corely helping on **day-to-day tasks** across every tool. The scope agreed on 2026-10-21 (`docs/corely-feature-gap.html`) says companies of 50 to 1,000 people, positions Corely as "enterprise memory", and puts autonomous agents that act in other tools out of scope. The project report targets small teams and start-ups. Pick one before starting Phase 4 below. Taking actions in Slack, Linear or the CRM is the largest piece of work, and only today's goal needs it.

## Critical gaps

| ID | Type | Gap |
|---|---|---|
| CON-01 | implementation | Any workspace member can retrieve every source, including colleagues' personal Gmail |
| CON-02 | feature | No document-level ACLs from source systems |
| AI-03 | feature | Workflows have no engine: no triggers, no actions, no scheduler, no write-back to tools |
| ENT-01 | implementation | OAuth state token is a valid 24h session cookie and is sent to third parties |
| ENT-03 | implementation | GET /api/documents returns all workspace documents with raw content to any member |
| ENT-07 | feature | No SSO (SAML/OIDC), SCIM, MFA, or domain verification |
| ENT-19 | feature | Marketing and legal pages claim SOC 2 Type II, SSO/SAML, VPC isolation, E2E encryption, pen testing and fine-tuning that do not exist |
| UI-01 | ui | Most enterprise integrations in the product goal are absent from the Sources UI; GitHub connector exists but cannot be connected |

## Suggested order

1. **Make it safe (1–2 weeks):** ENT-01, ENT-03, CON-01, ENT-06, ENT-05, ENT-02, ENT-08, ENT-12, ENT-13, ENT-20 (rotate the token in `.mcp.json`), ENT-19 (remove false website claims).
2. **Fresh, trustworthy answers (3–4 weeks):** CON-04, CON-05, CON-06, CON-07, CON-12, CON-09, CON-10, AI-11, AI-06, AI-07, AI-12, AI-13.
3. **Enterprise identity and permissions (4–6 weeks):** CON-02, ENT-07, ENT-09, ENT-10, ENT-11, ENT-17, ENT-18, ENT-27, UI-05, UI-07, UI-26.
4. **Enterprise connectors (6–8 weeks):** CON-19, UI-01, CON-08, CON-16. Jira and Confluence first (promised in the MVP), then HubSpot, Microsoft 365 and Salesforce.
5. **Day-to-day assistant (6+ weeks):** AI-03, AI-18, UI-04, AI-05, UI-13, AI-09, UI-12, UI-11.
6. **Ready to run at scale (ongoing):** ENT-21, ENT-22, ENT-24, ENT-25, ENT-26, ENT-31, AI-08.

## How this was checked

Six read-only audits ran in parallel: connectors and ingestion, AI features, enterprise readiness and security, dashboard UI, docs and specs, and requirement grading. Gaps that more than one audit reported were merged; each merged gap lists the IDs it absorbed. The critical security findings (ENT-01, ENT-03, ENT-06, CON-01, ENT-19, ENT-20) were re-checked by hand against the code. `node_modules` is not installed, so nothing was compiled or run.

This audit updates the earlier ones in `docs/corely-findings.html` (2026-10-04) and `docs/corely-feature-gap.html` (2026-10-21). Some of their findings were fixed in commit `3a2cd05`. Where they disagree with this folder, this folder reflects the current code.
