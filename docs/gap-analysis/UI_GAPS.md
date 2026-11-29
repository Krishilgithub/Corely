# Corely UI gaps

Audit date 2026-11-29, branch `claude/lucid-brown-fe5vnq` (code as of commit `31478bb`). Gaps in what people see and touch: the dashboard, Sources, Ask, Workflows, Teams, Settings, login and the marketing pages.

Each gap was found by a read-only audit and cites the file and line it comes from. "Required by" names the project doc or the product goal it is measured against. See [README.md](README.md) for the overall verdict and the other gap files.

| Critical | High | Medium | Low | Total |
|---|---|---|---|---|
| 1 | 5 | 14 | 8 | 28 |

## Summary

| ID | Severity | Area | Gap |
|---|---|---|---|
| [UI-01](#ui-01--most-enterprise-integrations-in-the-product-goal-are-absent-from-the-sources-ui-github-connector-exists-but-cannot-be-connected) | Critical | Dashboard UI | Most enterprise integrations in the product goal are absent from the Sources UI; GitHub connector exists but cannot be connected |
| [UI-03](#ui-03--citations-show-only-a-title-and-link-no-snippet-preview-or-hover-card) | High | Dashboard UI | Citations show only a title and link; no snippet preview or hover card |
| [UI-04](#ui-04--workflows-screen-is-a-definitions-only-placeholder-no-action-builder-no-execution-no-approvals) | High | Dashboard UI | Workflows screen is a definitions-only placeholder: no action builder, no execution, no approvals |
| [UI-05](#ui-05--no-admin-console-member-removal-role-changes-sso-2fa-billing-and-workspace-deletion-are-all-disabled) | High | Dashboard UI | No admin console: member removal, role changes, SSO, 2FA, billing and workspace deletion are all disabled |
| [UI-07](#ui-07--per-source-access-settings-only-reachable-for-google-drive-no-visibility-of-who-can-see-what) | High | Dashboard UI | Per-source access settings only reachable for Google Drive; no visibility of who can see what |
| [UI-08](#ui-08--oauth-connect-errors-and-slacklinear-success-redirects-are-silently-dropped) | High | Dashboard UI | OAuth connect errors and Slack/Linear success redirects are silently dropped |
| [UI-06](#ui-06--ui-does-not-gate-admin-actions-by-permission-outside-teamsprojects) | Medium | Dashboard UI | UI does not gate admin actions by permission outside Teams/Projects |
| [UI-09](#ui-09--two-separate-cmdk-surfaces-the-shortcut-opens-a-5-item-nav-palette-instead-of-knowledge-search) | Medium | Dashboard UI | Two separate Cmd+K surfaces; the shortcut opens a 5-item nav palette instead of knowledge search |
| [UI-10](#ui-10--notifications-are-a-20-item-popover-with-no-center-no-deep-links-and-no-preferences-that-take-effect) | Medium | Dashboard UI | Notifications are a 20-item popover with no center, no deep-links and no preferences that take effect |
| [UI-11](#ui-11--no-guided-onboarding-wizard-welcome-screen-promises-auto-sync-and-a-knowledge-graph-that-do-not-exist) | Medium | Dashboard UI | No guided onboarding wizard; welcome screen promises auto-sync and a knowledge graph that do not exist |
| [UI-12](#ui-12--home-lacks-the-specd-ask-corely-quick-input) | Medium | Dashboard UI | Home lacks the spec'd 'Ask Corely' quick input |
| [UI-13](#ui-13--insights-labelled-ai-generated-but-are-rule-based-with-no-drill-down-or-actions) | Medium | Dashboard UI | Insights labelled 'AI-generated' but are rule-based, with no drill-down or actions |
| [UI-14](#ui-14--pages-render-empty-states-instead-of-error-states-when-fetches-fail) | Medium | Dashboard UI | Pages render empty states instead of error states when fetches fail |
| [UI-15](#ui-15--destructive-actions-without-confirmation-or-failure-feedback) | Medium | Dashboard UI | Destructive actions without confirmation or failure feedback |
| [UI-16](#ui-16--long-lists-are-unpaginated-or-truncated-silently) | Medium | Dashboard UI | Long lists are unpaginated or truncated silently |
| [UI-17](#ui-17--many-coming-soon--disabled-controls-across-settings-profile-memory-and-workflows) | Medium | Dashboard UI | Many 'Coming soon' / disabled controls across Settings, Profile, Memory and Workflows |
| [UI-18](#ui-18--login-remember-me-does-nothing-and-errors-appear-as-windowalert-instead-of-the-inline-message) | Medium | Dashboard UI | Login: 'Remember me' does nothing and errors appear as window.alert instead of the inline message |
| [UI-22](#ui-22--clickable-rows-and-toggles-are-not-keyboardscreen-reader-accessible) | Medium | Dashboard UI | Clickable rows and toggles are not keyboard/screen-reader accessible |
| [UI-23](#ui-23--modals-lack-dialog-semantics-and-focus-management) | Medium | Dashboard UI | Modals lack dialog semantics and focus management |
| [UI-26](#ui-26--teams-no-add-member-to-team-no-role-editing-no-pending-invites) | Medium | Dashboard UI | Teams: no add-member-to-team, no role editing, no pending invites |
| [UI-19](#ui-19--settingsprofile-preferences-saved-but-never-applied-language-timezone-digests) | Low | Dashboard UI | Settings/profile preferences saved but never applied (language, timezone, digests) |
| [UI-20](#ui-20--memory-list-conflates-synced-documents-with-org-memory-and-uses-a-hardcoded-stock-avatar) | Low | Dashboard UI | Memory list conflates synced documents with org memory and uses a hardcoded stock avatar |
| [UI-21](#ui-21--dashboard-error-boundary-claims-our-team-has-been-notified-with-no-reporting-unauthenticated-server-render-hits-it) | Low | Dashboard UI | Dashboard error boundary claims 'Our team has been notified' with no reporting; unauthenticated server render hits it |
| [UI-24](#ui-24--inconsistent-design-system-usage-four-toast-systems-duplicate-components-inline-styles-and-hardcoded-colours) | Low | Dashboard UI | Inconsistent design-system usage: four toast systems, duplicate components, inline styles and hardcoded colours |
| [UI-25](#ui-25--redundant-polling-of-the-same-endpoints) | Low | Dashboard UI | Redundant polling of the same endpoints |
| [UI-27](#ui-27--ask-no-stopregenerate-no-source-scoping-negative-feedback-captures-no-reason) | Low | Dashboard UI | Ask: no stop/regenerate, no source scoping, negative feedback captures no reason |
| [UI-29](#ui-29--fixed-width-popovers-overflow-on-small-phones) | Low | Dashboard UI | Fixed-width popovers overflow on small phones |
| [UI-30](#ui-30--inconsistent-api-response-envelopes-force-defensive-parsing-in-the-ui) | Low | Dashboard UI | Inconsistent API response envelopes force defensive parsing in the UI |

## Files affected

| File | Gaps |
|---|---|
| [`app/dashboard/sources/components/SourcesMain.tsx`](../../app/dashboard/sources/components/SourcesMain.tsx) | UI-01, UI-07, UI-08, UI-06, UI-11, UI-14, UI-15, UI-16, UI-17, UI-24, UI-25 |
| [`app/dashboard/settings/components/SettingsMain.tsx`](../../app/dashboard/settings/components/SettingsMain.tsx) | UI-05, UI-06, UI-10, UI-14, UI-15, UI-16, UI-17, UI-22, UI-19, UI-21 |
| [`app/dashboard/components/Topbar.tsx`](../../app/dashboard/components/Topbar.tsx) | UI-09, UI-10, UI-22, UI-23, UI-24, UI-25, UI-29, UI-30 |
| [`app/dashboard/memory/page.tsx`](../../app/dashboard/memory/page.tsx) | UI-14, UI-15, UI-22, UI-23, UI-20, UI-30 |
| [`app/dashboard/ask-corely/components/AskRightSidebar.tsx`](../../app/dashboard/ask-corely/components/AskRightSidebar.tsx) | UI-15, UI-16, UI-27, UI-30 |
| [`app/dashboard/teams/page.tsx`](../../app/dashboard/teams/page.tsx) | UI-06, UI-23, UI-26, UI-24 |
| [`app/dashboard/DashboardClient.tsx`](../../app/dashboard/DashboardClient.tsx) | UI-01, UI-11, UI-12 |
| [`app/dashboard/ask-corely/components/AskMain.tsx`](../../app/dashboard/ask-corely/components/AskMain.tsx) | UI-03, UI-24, UI-27 |
| [`app/dashboard/profile/page.tsx`](../../app/dashboard/profile/page.tsx) | UI-05, UI-17, UI-19 |
| [`app/dashboard/workflows/components/WorkflowsLayout.tsx`](../../app/dashboard/workflows/components/WorkflowsLayout.tsx) | UI-04, UI-14, UI-24 |
| [`app/dashboard/workflows/components/WorkflowsMain.tsx`](../../app/dashboard/workflows/components/WorkflowsMain.tsx) | UI-04, UI-23, UI-24 |
| [`app/api/memory/route.ts`](../../app/api/memory/route.ts) | UI-16, UI-20 |
| [`app/api/notifications/route.ts`](../../app/api/notifications/route.ts) | UI-10, UI-30 |
| [`app/api/sources/linear/callback/route.ts`](../../app/api/sources/linear/callback/route.ts) | UI-01, UI-08 |
| [`app/api/sources/slack/callback/route.ts`](../../app/api/sources/slack/callback/route.ts) | UI-01, UI-08 |
| [`app/dashboard/insights/page.tsx`](../../app/dashboard/insights/page.tsx) | UI-13, UI-14 |
| [`app/dashboard/layout.tsx`](../../app/dashboard/layout.tsx) | UI-09, UI-24 |
| [`app/dashboard/memory/components/MemoryRightSidebar.tsx`](../../app/dashboard/memory/components/MemoryRightSidebar.tsx) | UI-15, UI-17 |
| [`app/dashboard/projects/page.tsx`](../../app/dashboard/projects/page.tsx) | UI-06, UI-22 |
| [`app/dashboard/teams/[id]/page.tsx`](../../app/dashboard/teams/%5Bid%5D/page.tsx) | UI-15, UI-26 |
| [`app/lib/auth-context.tsx`](../../app/lib/auth-context.tsx) | UI-18, UI-21 |
| [`app/api/analytics/route.ts`](../../app/api/analytics/route.ts) | UI-05 |
| [`app/api/ask/route.ts`](../../app/api/ask/route.ts) | UI-03 |
| [`app/api/audit-logs/route.ts`](../../app/api/audit-logs/route.ts) | UI-16 |
| [`app/api/chats/route.ts`](../../app/api/chats/route.ts) | UI-16 |
| [`app/api/context-stats/route.ts`](../../app/api/context-stats/route.ts) | UI-30 |
| [`app/api/documents/route.ts`](../../app/api/documents/route.ts) | UI-16 |
| [`app/api/sources/github/callback/route.ts`](../../app/api/sources/github/callback/route.ts) | UI-08 |
| [`app/api/sources/github/connect/route.ts`](../../app/api/sources/github/connect/route.ts) | UI-01 |
| [`app/api/teams/[id]/members/[memberId]/route.ts`](../../app/api/teams/%5Bid%5D/members/%5BmemberId%5D/route.ts) | UI-26 |
| [`app/dashboard/components/CommandPalette.tsx`](../../app/dashboard/components/CommandPalette.tsx) | UI-09 |
| [`app/dashboard/components/CustomChartTooltip.tsx`](../../app/dashboard/components/CustomChartTooltip.tsx) | UI-24 |
| [`app/dashboard/components/DataTable.tsx`](../../app/dashboard/components/DataTable.tsx) | UI-22 |
| [`app/dashboard/components/HelpModal.tsx`](../../app/dashboard/components/HelpModal.tsx) | UI-17 |
| [`app/dashboard/components/Sidebar.tsx`](../../app/dashboard/components/Sidebar.tsx) | UI-24 |
| [`app/dashboard/components/StatsCards.tsx`](../../app/dashboard/components/StatsCards.tsx) | UI-24 |
| [`app/dashboard/error.tsx`](../../app/dashboard/error.tsx) | UI-21 |
| [`app/dashboard/insights/insights.css`](../../app/dashboard/insights/insights.css) | UI-29 |
| [`app/dashboard/loading.tsx`](../../app/dashboard/loading.tsx) | UI-21 |
| [`app/dashboard/memory/components/AddMemoryModal.tsx`](../../app/dashboard/memory/components/AddMemoryModal.tsx) | UI-23 |
| [`app/dashboard/memory/memory.css`](../../app/dashboard/memory/memory.css) | UI-29 |
| [`app/dashboard/page.tsx`](../../app/dashboard/page.tsx) | UI-21 |
| [`app/dashboard/projects/[id]/page.tsx`](../../app/dashboard/projects/%5Bid%5D/page.tsx) | UI-15 |
| [`app/dashboard/projects/components/ProjectMemory.tsx`](../../app/dashboard/projects/components/ProjectMemory.tsx) | UI-15 |
| [`app/dashboard/projects/components/ProjectSources.tsx`](../../app/dashboard/projects/components/ProjectSources.tsx) | UI-15 |
| [`app/dashboard/sources/components/SourcesRightSidebar.tsx`](../../app/dashboard/sources/components/SourcesRightSidebar.tsx) | UI-25 |
| [`app/dashboard/workflows/components/WorkflowsRightSidebar.tsx`](../../app/dashboard/workflows/components/WorkflowsRightSidebar.tsx) | UI-04 |
| [`app/login/page.tsx`](../../app/login/page.tsx) | UI-18 |
| [`components/ui/animated-number.tsx`](../../components/ui/animated-number.tsx) | UI-24 |
| [`lib/insights-generator.ts`](../../lib/insights-generator.ts) | UI-13 |
| [`modules/sources/connectors/github.ts`](../../modules/sources/connectors/github.ts) | UI-01 |

## Critical

### UI-01 · Most enterprise integrations in the product goal are absent from the Sources UI; GitHub connector exists but cannot be connected

**Severity:** Critical · **Area:** Dashboard UI · **Type:** enterprise-ux

- **What the code does:** The Add-source modal hardcodes 5 providers (google_drive, notion, gmail, slack, linear). modules/sources/connectors also has github.ts and app/api/sources/github/connect exists, plus SourcesMain fetches /github/repos for config, but GitHub is not in PROVIDERS or connectHref, so it is unreachable. No Jira, Confluence, HubSpot, Salesforce, WhatsApp, Microsoft Teams/SharePoint connectors exist at all. The home onboarding copy tells users to 'Link Notion, Google Drive, Slack, or GitHub'.
- **What is required:** Every implemented connector is connectable, and the catalogue shows the planned enterprise tools (at minimum with a clear 'not available' state).
- **Required by:** MVP_PLAN.md Feature 1 (Notion, Google Drive, Slack, Confluence, Jira) + enterprise goal (WhatsApp, GitHub, HubSpot, Salesforce)
- **Fix:** Add GitHub to PROVIDERS/connectHref now; build Jira/Confluence (spec MVP) then HubSpot/Salesforce/WhatsApp/M365 connectors following the existing connector pipeline; show a 'Request integration' entry for the rest.
- **Files:** [`app/dashboard/sources/components/SourcesMain.tsx:135`](../../app/dashboard/sources/components/SourcesMain.tsx#L135), [`app/dashboard/sources/components/SourcesMain.tsx:165`](../../app/dashboard/sources/components/SourcesMain.tsx#L165), [`app/dashboard/sources/components/SourcesMain.tsx:1100`](../../app/dashboard/sources/components/SourcesMain.tsx#L1100), [`app/dashboard/DashboardClient.tsx:39`](../../app/dashboard/DashboardClient.tsx#L39), [`app/dashboard/DashboardClient.tsx:129`](../../app/dashboard/DashboardClient.tsx#L129), [`modules/sources/connectors/github.ts`](../../modules/sources/connectors/github.ts), [`app/api/sources/github/connect/route.ts`](../../app/api/sources/github/connect/route.ts), [`app/dashboard/sources/components/SourcesMain.tsx:135-141`](../../app/dashboard/sources/components/SourcesMain.tsx#L135-L141), [`app/dashboard/sources/components/SourcesMain.tsx:165-171`](../../app/dashboard/sources/components/SourcesMain.tsx#L165-L171), [`app/api/sources/slack/callback/route.ts:83-95`](../../app/api/sources/slack/callback/route.ts#L83-L95), [`app/api/sources/linear/callback/route.ts:97-109`](../../app/api/sources/linear/callback/route.ts#L97-L109)
- **Also reported as:** CON-17 (merged)

## High

### UI-03 · Citations show only a title and link; no snippet preview or hover card

**Severity:** High · **Area:** Dashboard UI · **Type:** enterprise-ux

- **What the code does:** Inline [n] citations only scroll to a source card; source cards render title, type and freshness badge. The /api/ask sources event omits the chunk text even though the route has it, so the UI cannot preview the quoted passage. Sources with no URL link to '#' (target _self), which jumps to the page top.
- **What is required:** Hovering/clicking a citation shows the cited passage, document, author/updated date and an 'open in <tool>' link; non-linkable sources are not rendered as anchors.
- **Required by:** MVP_PLAN.md Feature 2 (source attribution) + enterprise goal (citation previews)
- **Fix:** Include a trimmed snippet (and document id/updatedAt) in each source object; render a popover/preview panel on citation hover/focus; render URL-less sources as non-link buttons that open an in-app preview.
- **Files:** [`app/dashboard/ask-corely/components/AskMain.tsx:41`](../../app/dashboard/ask-corely/components/AskMain.tsx#L41), [`app/dashboard/ask-corely/components/AskMain.tsx:796`](../../app/dashboard/ask-corely/components/AskMain.tsx#L796), [`app/dashboard/ask-corely/components/AskMain.tsx:837`](../../app/dashboard/ask-corely/components/AskMain.tsx#L837), [`app/api/ask/route.ts:299`](../../app/api/ask/route.ts#L299)

### UI-04 · Workflows screen is a definitions-only placeholder: no action builder, no execution, no approvals

**Severity:** High · **Area:** Dashboard UI · **Type:** enterprise-ux

- **What the code does:** Forms capture only title, description, icon, trigger type and a free-text trigger description. 'Record a run' calls /api/workflows/[id]/run which only increments a counter; the page banner says triggers/actions are not executed. Templates ('Invoice Processing', 'Lead Qualification', 'Content Approval Flow') imply CRM/approval integrations that do not exist. Import is disabled 'Coming soon'.
- **What is required:** A step/action builder bound to connected tools, real run history with per-step status, and a human-in-the-loop approval queue for actions that write to external systems.
- **Required by:** Enterprise goal (Workflows/automation, action/approval UI); MVP_PLAN.md lists Workflows/Actions as post-MVP
- **Fix:** Either hide Workflows behind a feature flag until execution exists, or ship a minimal executor (e.g. scheduled Ask digest to Slack) with an approvals inbox; remove templates that reference non-existent integrations.
- **Files:** [`app/dashboard/workflows/components/WorkflowsMain.tsx:166`](../../app/dashboard/workflows/components/WorkflowsMain.tsx#L166), [`app/dashboard/workflows/components/WorkflowsMain.tsx:384`](../../app/dashboard/workflows/components/WorkflowsMain.tsx#L384), [`app/dashboard/workflows/components/WorkflowsMain.tsx:422`](../../app/dashboard/workflows/components/WorkflowsMain.tsx#L422), [`app/dashboard/workflows/components/WorkflowsMain.tsx:445`](../../app/dashboard/workflows/components/WorkflowsMain.tsx#L445), [`app/dashboard/workflows/components/WorkflowsLayout.tsx:146`](../../app/dashboard/workflows/components/WorkflowsLayout.tsx#L146), [`app/dashboard/workflows/components/WorkflowsRightSidebar.tsx:60`](../../app/dashboard/workflows/components/WorkflowsRightSidebar.tsx#L60)

### UI-05 · No admin console: member removal, role changes, SSO, 2FA, billing and workspace deletion are all disabled

**Severity:** High · **Area:** Dashboard UI · **Type:** enterprise-ux

- **What the code does:** Settings > Members 'Remove' is disabled 'Not available yet'; there is no change-role control anywhere (no PATCH endpoint either). Security tab shows 2FA and SSO as Coming soon with disabled buttons. Billing 'Contact Billing Team' disabled. Advanced 'Delete Workspace' disabled. Profile says 'Ask your workspace admin to remove your account' even though admins cannot. /api/analytics exists but no usage/admin analytics screen uses it.
- **What is required:** An admin area where admins can list users, change roles, deactivate/remove users, configure SSO/SCIM and 2FA policy, see usage and billing.
- **Required by:** MVP_PLAN.md Feature 3 (invite, remove, change roles) and Feature 6 (manage members, billing) + enterprise goal (admin console)
- **Fix:** Prioritise member remove + role change (spec MVP), then SSO/2FA; wire /api/analytics into a Usage tab; remove the contradictory profile copy until removal works.
- **Files:** [`app/dashboard/settings/components/SettingsMain.tsx:429`](../../app/dashboard/settings/components/SettingsMain.tsx#L429), [`app/dashboard/settings/components/SettingsMain.tsx:680`](../../app/dashboard/settings/components/SettingsMain.tsx#L680), [`app/dashboard/settings/components/SettingsMain.tsx:695`](../../app/dashboard/settings/components/SettingsMain.tsx#L695), [`app/dashboard/settings/components/SettingsMain.tsx:863`](../../app/dashboard/settings/components/SettingsMain.tsx#L863), [`app/dashboard/settings/components/SettingsMain.tsx:887`](../../app/dashboard/settings/components/SettingsMain.tsx#L887), [`app/dashboard/profile/page.tsx:354`](../../app/dashboard/profile/page.tsx#L354), [`app/api/analytics/route.ts:1`](../../app/api/analytics/route.ts#L1)

### UI-07 · Per-source access settings only reachable for Google Drive; no visibility of who can see what

**Severity:** High · **Area:** Dashboard UI · **Type:** enterprise-ux

- **What the code does:** The configure modal (with the 'Permissions' tab: Everyone / Admins only) is only offered in the row menu when source.type === 'google_drive'. Notion, Gmail, Slack and Linear sources cannot have their visibility changed. Ask answers never indicate that some sources were excluded by permissions, and upstream ACLs (private Slack channels, Drive sharing) are not mirrored or shown.
- **What is required:** Every source has a visibility setting and a clear 'who can search this' indicator; Ask can say when relevant content exists but is not accessible.
- **Required by:** Enterprise goal (per-source permission visibility)
- **Fix:** Expose the Permissions tab for every source type; show the visibility badge in the source list and in Ask source cards.
- **Files:** [`app/dashboard/sources/components/SourcesMain.tsx:584`](../../app/dashboard/sources/components/SourcesMain.tsx#L584), [`app/dashboard/sources/components/SourcesMain.tsx:1233`](../../app/dashboard/sources/components/SourcesMain.tsx#L1233), [`app/dashboard/sources/components/SourcesMain.tsx:1377`](../../app/dashboard/sources/components/SourcesMain.tsx#L1377), [`app/dashboard/sources/components/SourcesMain.tsx:118`](../../app/dashboard/sources/components/SourcesMain.tsx#L118)

### UI-08 · OAuth connect errors and Slack/Linear success redirects are silently dropped

**Severity:** High · **Area:** Dashboard UI · **Type:** api-mismatch

- **What the code does:** Callbacks redirect with ?error=access_denied|invalid_state|token_exchange_failed|github_not_configured..., Slack/Linear use ?success=slack_connected / linear_connected, GitHub uses ?connected=github. SourcesMain only reads `connected` for google_drive, notion and gmail; it never reads `error` or `success`. A failed connection looks like nothing happened.
- **What is required:** Every callback outcome produces a visible success or error message with a retry action.
- **Required by:** MVP_PLAN.md Feature 1 (OAuth 2.0 flow per connector)
- **Fix:** Normalise callback query params (connected=<type> / error=<code>) and map each error code to a human message in the Sources page.
- **Files:** [`app/dashboard/sources/components/SourcesMain.tsx:390`](../../app/dashboard/sources/components/SourcesMain.tsx#L390), [`app/api/sources/slack/callback/route.ts`](../../app/api/sources/slack/callback/route.ts), [`app/api/sources/linear/callback/route.ts`](../../app/api/sources/linear/callback/route.ts), [`app/api/sources/github/callback/route.ts`](../../app/api/sources/github/callback/route.ts)

## Medium

### UI-06 · UI does not gate admin actions by permission outside Teams/Projects

**Severity:** Medium · **Area:** Dashboard UI · **Type:** enterprise-ux

- **What the code does:** hasPermission() is used only in teams and projects pages. Sources (connect, disconnect, sync, delete document, permission config), Settings (workspace name/slug, default LLM, API keys) and Workflows render all controls to every role; non-admins just hit server errors or silent failures.
- **What is required:** Controls hidden/disabled with an explanation when the user lacks the permission.
- **Required by:** MVP_PLAN.md Feature 3 (Admin vs Member)
- **Fix:** Use useAuth().hasPermission for sources:manage, settings:manage, workflows:manage etc. and show read-only states.
- **Files:** [`app/dashboard/projects/page.tsx:34`](../../app/dashboard/projects/page.tsx#L34), [`app/dashboard/teams/page.tsx:149`](../../app/dashboard/teams/page.tsx#L149), [`app/dashboard/sources/components/SourcesMain.tsx:642`](../../app/dashboard/sources/components/SourcesMain.tsx#L642), [`app/dashboard/settings/components/SettingsMain.tsx:380`](../../app/dashboard/settings/components/SettingsMain.tsx#L380), [`app/dashboard/settings/components/SettingsMain.tsx:582`](../../app/dashboard/settings/components/SettingsMain.tsx#L582)

### UI-09 · Two separate Cmd+K surfaces; the shortcut opens a 5-item nav palette instead of knowledge search

**Severity:** Medium · **Area:** Dashboard UI · **Type:** enterprise-ux

- **What the code does:** CommandPalette (bound to Cmd/Ctrl+K) only routes to 5 pages, labels Memory as 'Timeline Memory', and omits Projects, Insights, Workflows, Profile and any actions. The real semantic search modal lives in Topbar and has no keyboard shortcut (comment says Cmd+K moved away). No recent items, no search across projects/memories/people.
- **What is required:** One palette on Cmd+K that combines navigation, actions (new chat, connect source, invite) and federated search across documents, memories, projects and people.
- **Required by:** Enterprise goal (global search/command palette)
- **Fix:** Merge the Topbar search into the cmdk palette and bind it to Cmd+K; add all routes and key actions.
- **Files:** [`app/dashboard/components/CommandPalette.tsx:15`](../../app/dashboard/components/CommandPalette.tsx#L15), [`app/dashboard/components/CommandPalette.tsx:40`](../../app/dashboard/components/CommandPalette.tsx#L40), [`app/dashboard/components/Topbar.tsx:137`](../../app/dashboard/components/Topbar.tsx#L137), [`app/dashboard/components/Topbar.tsx:173`](../../app/dashboard/components/Topbar.tsx#L173), [`app/dashboard/layout.tsx:45`](../../app/dashboard/layout.tsx#L45)

### UI-10 · Notifications are a 20-item popover with no center, no deep-links and no preferences that take effect

**Severity:** Medium · **Area:** Dashboard UI · **Type:** enterprise-ux

- **What the code does:** Topbar shows the latest 20 notifications; clicking a row only marks it read (does not follow notification.link even though dashboard-data uses it). No 'view all' page, no pagination, no per-type filtering. Notification toggles in Settings/Profile are saved but the page itself says 'these emails are not sent yet'.
- **What is required:** A notifications page with history, filters and deep links; preferences that actually route alerts (email/Slack).
- **Required by:** Enterprise goal (notifications center)
- **Fix:** Add link to AppNotification and navigate on click; add /dashboard/notifications with pagination; implement delivery for saved preferences or hide them.
- **Files:** [`app/dashboard/components/Topbar.tsx:20`](../../app/dashboard/components/Topbar.tsx#L20), [`app/dashboard/components/Topbar.tsx:444`](../../app/dashboard/components/Topbar.tsx#L444), [`app/dashboard/components/Topbar.tsx:448`](../../app/dashboard/components/Topbar.tsx#L448), [`app/api/notifications/route.ts:20`](../../app/api/notifications/route.ts#L20), [`app/dashboard/settings/components/SettingsMain.tsx:753`](../../app/dashboard/settings/components/SettingsMain.tsx#L753)

### UI-11 · No guided onboarding wizard; welcome screen promises auto-sync and a knowledge graph that do not exist

**Severity:** Medium · **Area:** Dashboard UI · **Type:** mock-data

- **What the code does:** Zero-source users see a static 3-step card ('Auto-sync: We build your knowledge graph') and one button to /dashboard/sources. Sources config says 'Automatic syncing is coming soon' and there is no knowledge graph feature. After the first source, a 3-step strip appears only while fewer than 3 sources are connected.
- **What is required:** A first-run wizard (create workspace -> connect first source with live sync progress -> ask first question with suggested prompts -> invite team), with copy that matches real behaviour.
- **Required by:** MVP_PLAN.md Phase 4 (5-step onboarding wizard) + Feature 1 (background sync every 15-30 min)
- **Fix:** Build a wizard route and fix the copy (manual sync, no graph) until scheduled sync ships.
- **Files:** [`app/dashboard/DashboardClient.tsx:114`](../../app/dashboard/DashboardClient.tsx#L114), [`app/dashboard/DashboardClient.tsx:125`](../../app/dashboard/DashboardClient.tsx#L125), [`app/dashboard/DashboardClient.tsx:130`](../../app/dashboard/DashboardClient.tsx#L130), [`app/dashboard/sources/components/SourcesMain.tsx:1355`](../../app/dashboard/sources/components/SourcesMain.tsx#L1355), [`app/dashboard/DashboardClient.tsx:197`](../../app/dashboard/DashboardClient.tsx#L197)

### UI-12 · Home lacks the spec'd 'Ask Corely' quick input

**Severity:** Medium · **Area:** Dashboard UI · **Type:** missing-state

- **What the code does:** DashboardClient renders header, onboarding strip, StatsCards, ActivityFeed, InsightsPanel and Recent actions only; there is no inline question box on the home page.
- **What is required:** A prompt input on Home that deep-links into /dashboard/ask-corely?q=...
- **Required by:** MVP_PLAN.md Feature 5 (Ask Corely quick input panel)
- **Fix:** Add a compact Ask input above the KPI tiles; ask-corely already supports ?q=.
- **Files:** [`app/dashboard/DashboardClient.tsx:150`](../../app/dashboard/DashboardClient.tsx#L150), [`app/dashboard/DashboardClient.tsx:219`](../../app/dashboard/DashboardClient.tsx#L219)

### UI-13 · Insights labelled 'AI-generated' but are rule-based, with no drill-down or actions

**Severity:** Medium · **Area:** Dashboard UI · **Type:** mock-data

- **What the code does:** Page subtitle says 'AI-generated insights' and the empty state mentions 'the next analysis cycle'; insights come from lib/insights-generator.ts rules with fixed impact ratings and no LLM or scheduled job. Table rows are not clickable even though the generator assigns hrefs; there is no dismiss/acknowledge/assign or link to evidence.
- **What is required:** Honest labelling, row click to evidence (documents/sources), and actions to acknowledge, dismiss or create a task.
- **Required by:** MVP_PLAN.md Feature 5 (Top Insights via daily digest) / enterprise goal (Insights)
- **Fix:** Rename to 'Detected signals' (or add an LLM pass), pass href into the table and make rows navigable, add an acknowledge/dismiss state persisted per user.
- **Files:** [`app/dashboard/insights/page.tsx:309`](../../app/dashboard/insights/page.tsx#L309), [`app/dashboard/insights/page.tsx:429`](../../app/dashboard/insights/page.tsx#L429), [`app/dashboard/insights/page.tsx:422`](../../app/dashboard/insights/page.tsx#L422), [`lib/insights-generator.ts:81`](../../lib/insights-generator.ts#L81)

### UI-14 · Pages render empty states instead of error states when fetches fail

**Severity:** Medium · **Area:** Dashboard UI · **Type:** missing-state

- **What the code does:** Sources: `if (!res.ok) return;` then loading=false -> users see 'connect your first source' even on a 500/401. Insights: `.catch(console.error)` and no res.ok check -> 'No insights generated yet'. Memory and Settings fetchers only console.error. Workflows load failure only logs. Workflow create/update/delete/run ignore non-OK responses.
- **What is required:** A distinct error state with retry wherever data fails to load, and error toasts for failed mutations.
- **Required by:** MVP_PLAN.md Phase 4 (error states throughout)
- **Fix:** Adopt a shared fetch helper that returns {data,error}; render EmptyState with an error variant and retry button.
- **Files:** [`app/dashboard/sources/components/SourcesMain.tsx:369`](../../app/dashboard/sources/components/SourcesMain.tsx#L369), [`app/dashboard/insights/page.tsx:101`](../../app/dashboard/insights/page.tsx#L101), [`app/dashboard/memory/page.tsx:114`](../../app/dashboard/memory/page.tsx#L114), [`app/dashboard/settings/components/SettingsMain.tsx:186`](../../app/dashboard/settings/components/SettingsMain.tsx#L186), [`app/dashboard/workflows/components/WorkflowsLayout.tsx:60`](../../app/dashboard/workflows/components/WorkflowsLayout.tsx#L60), [`app/dashboard/workflows/components/WorkflowsLayout.tsx:132`](../../app/dashboard/workflows/components/WorkflowsLayout.tsx#L132)

### UI-15 · Destructive actions without confirmation or failure feedback

**Severity:** Medium · **Area:** Dashboard UI · **Type:** missing-state

- **What the code does:** Immediate deletes with no confirmation: memory entries, memory snapshots, indexed documents, API key revoke, project memory, project source unlink. Project archive/unlink/memory delete ignore failed responses. Where confirmation exists, it is a mix of native confirm() (Ask sessions, team delete/member remove) and custom modals (sources, projects, workflows).
- **What is required:** Consistent confirm dialog for every irreversible action, plus undo/toast on failure.
- **Required by:** MVP_PLAN.md Phase 4 (polish) / enterprise UX
- **Fix:** Create a shared ConfirmDialog component and use it for all deletes/revokes; check res.ok and toast errors.
- **Files:** [`app/dashboard/memory/page.tsx:642`](../../app/dashboard/memory/page.tsx#L642), [`app/dashboard/memory/components/MemoryRightSidebar.tsx:170`](../../app/dashboard/memory/components/MemoryRightSidebar.tsx#L170), [`app/dashboard/sources/components/SourcesMain.tsx:1711`](../../app/dashboard/sources/components/SourcesMain.tsx#L1711), [`app/dashboard/settings/components/SettingsMain.tsx:637`](../../app/dashboard/settings/components/SettingsMain.tsx#L637), [`app/dashboard/projects/components/ProjectMemory.tsx:257`](../../app/dashboard/projects/components/ProjectMemory.tsx#L257), [`app/dashboard/projects/components/ProjectSources.tsx:155`](../../app/dashboard/projects/components/ProjectSources.tsx#L155), [`app/dashboard/projects/[id]/page.tsx:64`](../../app/dashboard/projects/%5Bid%5D/page.tsx#L64), [`app/dashboard/ask-corely/components/AskRightSidebar.tsx:94`](../../app/dashboard/ask-corely/components/AskRightSidebar.tsx#L94), [`app/dashboard/teams/[id]/page.tsx:59`](../../app/dashboard/teams/%5Bid%5D/page.tsx#L59)

### UI-16 · Long lists are unpaginated or truncated silently

**Severity:** Medium · **Area:** Dashboard UI · **Type:** missing-state

- **What the code does:** Ask history loads every session (GET /api/chats has no take). Source document list loads every document of a source (GET /api/documents has no limit). Memory merges memories with a hard 100-document cap so older documents silently disappear while the UI 'Load more' is client-side only. Audit log UI fetches only page 1 (25 rows) although the API returns totalPages, and has no filters.
- **What is required:** Server-side pagination/infinite scroll and filters on every growing list; audit log with date/actor/action filters.
- **Required by:** Enterprise scale
- **Fix:** Add cursor pagination to chats/documents/memory APIs and paginated tables in the UI; wire the audit log's page/totalPages.
- **Files:** [`app/api/chats/route.ts:17`](../../app/api/chats/route.ts#L17), [`app/dashboard/ask-corely/components/AskRightSidebar.tsx:192`](../../app/dashboard/ask-corely/components/AskRightSidebar.tsx#L192), [`app/api/documents/route.ts:30`](../../app/api/documents/route.ts#L30), [`app/dashboard/sources/components/SourcesMain.tsx:1681`](../../app/dashboard/sources/components/SourcesMain.tsx#L1681), [`app/api/memory/route.ts:45`](../../app/api/memory/route.ts#L45), [`app/dashboard/settings/components/SettingsMain.tsx:144`](../../app/dashboard/settings/components/SettingsMain.tsx#L144), [`app/api/audit-logs/route.ts:55`](../../app/api/audit-logs/route.ts#L55)

### UI-17 · Many 'Coming soon' / disabled controls across Settings, Profile, Memory and Workflows

**Severity:** Medium · **Area:** Dashboard UI · **Type:** dead-control

- **What the code does:** Disabled or no-op: Compact mode, Onboarding tips, Memory retention, Auto re-sync, API access (keys can be generated but 'cannot be used yet'), 2FA, SSO, Member remove, Contact billing, Delete workspace, Create snapshot, Import workflow, Documentation link in Help, scheduled sync radio buttons. Workspace logo and workspace-level language/region from the spec are absent.
- **What is required:** Either implement or hide unfinished features; never issue credentials (API keys) that do nothing.
- **Required by:** MVP_PLAN.md Feature 6 (workspace logo, language & region, manage sources) 
- **Fix:** Hide behind a feature flag; disable API key creation until /api/v1 endpoints authenticate with keys.
- **Files:** [`app/dashboard/settings/components/SettingsMain.tsx:66`](../../app/dashboard/settings/components/SettingsMain.tsx#L66), [`app/dashboard/settings/components/SettingsMain.tsx:310`](../../app/dashboard/settings/components/SettingsMain.tsx#L310), [`app/dashboard/settings/components/SettingsMain.tsx:487`](../../app/dashboard/settings/components/SettingsMain.tsx#L487), [`app/dashboard/settings/components/SettingsMain.tsx:521`](../../app/dashboard/settings/components/SettingsMain.tsx#L521), [`app/dashboard/settings/components/SettingsMain.tsx:657`](../../app/dashboard/settings/components/SettingsMain.tsx#L657), [`app/dashboard/memory/components/MemoryRightSidebar.tsx:187`](../../app/dashboard/memory/components/MemoryRightSidebar.tsx#L187), [`app/dashboard/components/HelpModal.tsx:83`](../../app/dashboard/components/HelpModal.tsx#L83), [`app/dashboard/sources/components/SourcesMain.tsx:1368`](../../app/dashboard/sources/components/SourcesMain.tsx#L1368), [`app/dashboard/profile/page.tsx:338`](../../app/dashboard/profile/page.tsx#L338)

### UI-18 · Login: 'Remember me' does nothing and errors appear as window.alert instead of the inline message

**Severity:** Medium · **Area:** Dashboard UI · **Type:** dead-control

- **What the code does:** rememberMe state is never sent to /api/auth/login (session JWT is fixed at 24h). auth-context login() catches errors, calls alert(), and does not rethrow, so the login page's setError('Invalid email or password') branch is unreachable. register() also alerts before rethrowing, producing a double error. No Google OAuth or SSO sign-in option although the spec lists Google OAuth.
- **What is required:** Remember-me extends session lifetime (or is removed); errors render inline; SSO/Google sign-in available for enterprise.
- **Required by:** MVP_PLAN.md Feature 3 (auth)
- **Fix:** Remove alert() and rethrow in auth-context; pass rememberMe to the API or delete the checkbox; add Google OAuth.
- **Files:** [`app/login/page.tsx:31`](../../app/login/page.tsx#L31), [`app/login/page.tsx:157`](../../app/login/page.tsx#L157), [`app/login/page.tsx:44`](../../app/login/page.tsx#L44), [`app/lib/auth-context.tsx:91`](../../app/lib/auth-context.tsx#L91), [`app/lib/auth-context.tsx:121`](../../app/lib/auth-context.tsx#L121)

### UI-22 · Clickable rows and toggles are not keyboard/screen-reader accessible

**Severity:** Medium · **Area:** Dashboard UI · **Type:** a11y

- **What the code does:** Memory rows and project rows use <tr onClick> with no tabIndex/role; notification rows and global search results are <div onClick>; Settings dark-mode and email-digest switches are <div onClick> with no role='switch', aria-checked or keyboard handler; DataTable sort headers are <th onClick> without aria-sort or a button.
- **What is required:** Interactive elements are buttons/links (or have role, tabIndex and key handlers) and expose state.
- **Required by:** Enterprise goal (WCAG compliance for enterprise procurement)
- **Fix:** Replace with <button>/<Link>, add role='switch' aria-checked to toggles, wrap sort labels in buttons with aria-sort.
- **Files:** [`app/dashboard/memory/page.tsx:613`](../../app/dashboard/memory/page.tsx#L613), [`app/dashboard/projects/page.tsx:164`](../../app/dashboard/projects/page.tsx#L164), [`app/dashboard/components/Topbar.tsx:448`](../../app/dashboard/components/Topbar.tsx#L448), [`app/dashboard/components/Topbar.tsx:665`](../../app/dashboard/components/Topbar.tsx#L665), [`app/dashboard/settings/components/SettingsMain.tsx:331`](../../app/dashboard/settings/components/SettingsMain.tsx#L331), [`app/dashboard/settings/components/SettingsMain.tsx:764`](../../app/dashboard/settings/components/SettingsMain.tsx#L764), [`app/dashboard/components/DataTable.tsx:49`](../../app/dashboard/components/DataTable.tsx#L49)

### UI-23 · Modals lack dialog semantics and focus management

**Severity:** Medium · **Area:** Dashboard UI · **Type:** a11y

- **What the code does:** Teams (3 modals), Workflows (3 modals), Memory detail and AddMemory modal, and the Topbar search overlay have no role='dialog'/aria-modal/aria-labelledby. No modal in the dashboard traps focus or restores it on close (no Radix Dialog usage; package.json lacks @radix-ui/react-dialog). The search input has no accessible label.
- **What is required:** All modals use an accessible Dialog primitive with focus trap, Esc, labelled title, focus return.
- **Required by:** Enterprise goal (accessibility)
- **Fix:** Introduce a shared Modal built on @radix-ui/react-dialog and migrate all modals.
- **Files:** [`app/dashboard/teams/page.tsx:592`](../../app/dashboard/teams/page.tsx#L592), [`app/dashboard/teams/page.tsx:722`](../../app/dashboard/teams/page.tsx#L722), [`app/dashboard/workflows/components/WorkflowsMain.tsx:698`](../../app/dashboard/workflows/components/WorkflowsMain.tsx#L698), [`app/dashboard/memory/page.tsx:714`](../../app/dashboard/memory/page.tsx#L714), [`app/dashboard/memory/components/AddMemoryModal.tsx:43`](../../app/dashboard/memory/components/AddMemoryModal.tsx#L43), [`app/dashboard/components/Topbar.tsx:537`](../../app/dashboard/components/Topbar.tsx#L537), [`app/dashboard/components/Topbar.tsx:561`](../../app/dashboard/components/Topbar.tsx#L561)

### UI-26 · Teams: no add-member-to-team, no role editing, no pending invites

**Severity:** Medium · **Area:** Dashboard UI · **Type:** enterprise-ux

- **What the code does:** Team detail only supports removing members and deleting the team; there is no UI or API (POST /api/teams/[id]/members) to add an existing user. Custom roles can be created but not edited or deleted. Invites create users immediately with a temporary password; there is no pending-invite list, resend or revoke.
- **What is required:** Full team membership management, role CRUD, and an invitations list.
- **Required by:** Enterprise goal (Teams/RBAC); MVP_PLAN.md Feature 3
- **Fix:** Add member picker to team detail, PATCH/DELETE for roles, and an invitation model with tokenised accept links instead of temp passwords.
- **Files:** [`app/dashboard/teams/[id]/page.tsx:74`](../../app/dashboard/teams/%5Bid%5D/page.tsx#L74), [`app/api/teams/[id]/members/[memberId]/route.ts:7`](../../app/api/teams/%5Bid%5D/members/%5BmemberId%5D/route.ts#L7), [`app/dashboard/teams/page.tsx:277`](../../app/dashboard/teams/page.tsx#L277), [`app/dashboard/teams/page.tsx:755`](../../app/dashboard/teams/page.tsx#L755)

## Low

### UI-19 · Settings/profile preferences saved but never applied (language, timezone, digests)

**Severity:** Low · **Area:** Dashboard UI · **Type:** dead-control

- **What the code does:** Profile language offers French/Spanish and 4 timezones, persisted to preferences, but no i18n or timezone-aware formatting exists (dates use browser locale/en-US). Email digest / weekly digest toggles save but nothing sends. Settings and Profile both have notification prefs with different keys (emailNotifications vs weeklyDigest/featureNews/teamActivity) and both have password change and theme controls.
- **What is required:** Preferences that take effect, defined in one place.
- **Required by:** MVP_PLAN.md Feature 6 (language & region, personal preferences)
- **Fix:** Consolidate personal prefs in Profile and workspace prefs in Settings; apply timezone to date formatting; hide unused language options.
- **Files:** [`app/dashboard/profile/page.tsx:48`](../../app/dashboard/profile/page.tsx#L48), [`app/dashboard/profile/page.tsx:80`](../../app/dashboard/profile/page.tsx#L80), [`app/dashboard/settings/components/SettingsMain.tsx:764`](../../app/dashboard/settings/components/SettingsMain.tsx#L764), [`app/dashboard/settings/components/SettingsMain.tsx:739`](../../app/dashboard/settings/components/SettingsMain.tsx#L739), [`app/dashboard/profile/page.tsx:94`](../../app/dashboard/profile/page.tsx#L94)

### UI-20 · Memory list conflates synced documents with org memory and uses a hardcoded stock avatar

**Severity:** Low · **Area:** Dashboard UI · **Type:** mock-data

- **What the code does:** GET /api/memory appends up to 100 synced documents as category 'document' with content 'Synced document from X'; the Memory page shows them as memory rows. The client maps missing avatarUrl to a fixed Unsplash stock photo URL.
- **What is required:** Memory shows extracted facts/decisions/people (with provenance), documents stay in Sources; no stock imagery for real users.
- **Required by:** MVP_PLAN.md Feature 4 (auto-extracted facts, decisions, people)
- **Fix:** Separate documents into a filter or remove them; drop the Unsplash fallback in favour of initials.
- **Files:** [`app/api/memory/route.ts:28`](../../app/api/memory/route.ts#L28), [`app/api/memory/route.ts:52`](../../app/api/memory/route.ts#L52), [`app/dashboard/memory/page.tsx:103`](../../app/dashboard/memory/page.tsx#L103), [`app/dashboard/memory/page.tsx:366`](../../app/dashboard/memory/page.tsx#L366)

### UI-21 · Dashboard error boundary claims 'Our team has been notified' with no reporting; unauthenticated server render hits it

**Severity:** Low · **Area:** Dashboard UI · **Type:** other

- **What the code does:** error.tsx only console.errors yet tells users the team was notified. There is no middleware; app/dashboard/page.tsx calls auth() which throws 'Unauthorized', so a logged-out visit renders the error boundary until the client-side AuthProvider redirect fires. The single dashboard loading.tsx shows a Home-shaped skeleton for every nested route; no dashboard not-found.tsx; unknown settings tabs silently render General.
- **What is required:** Truthful error copy (or real Sentry), server-side redirect to /login, per-route skeletons, 404 for unknown tabs/ids.
- **Required by:** MVP_PLAN.md Phase 4 (Sentry error monitoring)
- **Fix:** Add middleware.ts that redirects unauthenticated /dashboard/* to /login; add Sentry or change copy; add notFound() for invalid tab slugs.
- **Files:** [`app/dashboard/error.tsx:27`](../../app/dashboard/error.tsx#L27), [`app/dashboard/page.tsx:7`](../../app/dashboard/page.tsx#L7), [`app/lib/auth-context.tsx:66`](../../app/lib/auth-context.tsx#L66), [`app/dashboard/loading.tsx:7`](../../app/dashboard/loading.tsx#L7), [`app/dashboard/settings/components/SettingsMain.tsx:104`](../../app/dashboard/settings/components/SettingsMain.tsx#L104)

### UI-24 · Inconsistent design-system usage: four toast systems, duplicate components, inline styles and hardcoded colours

**Severity:** Low · **Area:** Dashboard UI · **Type:** consistency

- **What the code does:** Layout mounts sonner, but AskMain, SourcesMain, Teams and WorkflowsLayout each render their own hand-rolled toast. StatsCards re-implements AnimatedNumber while components/ui/animated-number.tsx is unused; dashboard/components/CustomChartTooltip.tsx is unused while Insights defines its own tooltip. ~228 inline style={{}} usages in dashboard TSX. Workflow icon colours are hardcoded light-mode hex values persisted into DB rows. Three separate logout implementations (Sidebar row, Sidebar user menu, Topbar menu) bypass AuthContext.logout. Landing uses Tailwind utility tokens while the dashboard uses bespoke ui-* CSS.
- **What is required:** One toast, one modal, one confirm, one account menu; tokens instead of hex.
- **Required by:** Enterprise goal (coherent design system)
- **Fix:** Standardise on sonner + a shared Modal/ConfirmDialog; delete unused components; move workflow colours to CSS tokens keyed by icon name.
- **Files:** [`app/dashboard/layout.tsx:35`](../../app/dashboard/layout.tsx#L35), [`app/dashboard/ask-corely/components/AskMain.tsx:208`](../../app/dashboard/ask-corely/components/AskMain.tsx#L208), [`app/dashboard/sources/components/SourcesMain.tsx:343`](../../app/dashboard/sources/components/SourcesMain.tsx#L343), [`app/dashboard/teams/page.tsx:152`](../../app/dashboard/teams/page.tsx#L152), [`app/dashboard/workflows/components/WorkflowsLayout.tsx:46`](../../app/dashboard/workflows/components/WorkflowsLayout.tsx#L46), [`app/dashboard/components/StatsCards.tsx:18`](../../app/dashboard/components/StatsCards.tsx#L18), [`components/ui/animated-number.tsx`](../../components/ui/animated-number.tsx), [`app/dashboard/components/CustomChartTooltip.tsx`](../../app/dashboard/components/CustomChartTooltip.tsx), [`app/dashboard/workflows/components/WorkflowsMain.tsx:281`](../../app/dashboard/workflows/components/WorkflowsMain.tsx#L281), [`app/dashboard/components/Topbar.tsx:519`](../../app/dashboard/components/Topbar.tsx#L519), [`app/dashboard/components/Sidebar.tsx:165`](../../app/dashboard/components/Sidebar.tsx#L165)

### UI-25 · Redundant polling of the same endpoints

**Severity:** Low · **Area:** Dashboard UI · **Type:** other

- **What the code does:** On the Sources page, SourcesMain and SourcesRightSidebar each poll GET /api/sources every 5s, and Topbar polls it every 10s on every dashboard page regardless of sync state (comment says 'if syncing'). Notifications poll every 30s. Three concurrent pollers of the same list per tab.
- **What is required:** One shared data layer (SWR/React Query) with dedup and backoff, or SSE for sync status.
- **Required by:** Performance / enterprise scale
- **Fix:** Introduce SWR with a shared key for /api/sources and only poll while a source is syncing.
- **Files:** [`app/dashboard/sources/components/SourcesMain.tsx:384`](../../app/dashboard/sources/components/SourcesMain.tsx#L384), [`app/dashboard/sources/components/SourcesRightSidebar.tsx:65`](../../app/dashboard/sources/components/SourcesRightSidebar.tsx#L65), [`app/dashboard/components/Topbar.tsx:130`](../../app/dashboard/components/Topbar.tsx#L130), [`app/dashboard/components/Topbar.tsx:270`](../../app/dashboard/components/Topbar.tsx#L270)

### UI-27 · Ask: no stop/regenerate, no source scoping, negative feedback captures no reason

**Severity:** Low · **Area:** Dashboard UI · **Type:** enterprise-ux

- **What the code does:** The streaming fetch has no AbortController, so a long answer cannot be stopped; there is no regenerate/edit question. Users cannot restrict a question to specific sources/tools (only project pages scope). Thumbs-down stores only 'negative' without a reason, limiting quality tuning.
- **What is required:** Stop and regenerate controls, a source filter chip row, and a short reason picker on negative feedback.
- **Required by:** FEATURE_2_STATEFUL_ASK.md sec 4 / MVP_PLAN.md Feature 2 (feedback)
- **Fix:** Add AbortController + Stop button, a sourceIds param to /api/ask, and a feedback reason popover.
- **Files:** [`app/dashboard/ask-corely/components/AskMain.tsx:553`](../../app/dashboard/ask-corely/components/AskMain.tsx#L553), [`app/dashboard/ask-corely/components/AskMain.tsx:927`](../../app/dashboard/ask-corely/components/AskMain.tsx#L927), [`app/dashboard/ask-corely/components/AskRightSidebar.tsx:128`](../../app/dashboard/ask-corely/components/AskRightSidebar.tsx#L128)

### UI-29 · Fixed-width popovers overflow on small phones

**Severity:** Low · **Area:** Dashboard UI · **Type:** responsive

- **What the code does:** Notification popover is inline width: 360 and account menu width: 240 with no max-width; at 320-360px viewports the notification panel overflows the screen. Insights/Memory tables rely on min-width 640-760px horizontal scroll.
- **What is required:** Popovers clamp to viewport (max-width: calc(100vw - 32px)); tables collapse to cards on mobile.
- **Required by:** Enterprise goal (responsive)
- **Fix:** Move inline widths to CSS with max-width clamps; add a mobile card layout for tables.
- **Files:** [`app/dashboard/components/Topbar.tsx:416`](../../app/dashboard/components/Topbar.tsx#L416), [`app/dashboard/components/Topbar.tsx:498`](../../app/dashboard/components/Topbar.tsx#L498), [`app/dashboard/insights/insights.css:87`](../../app/dashboard/insights/insights.css#L87), [`app/dashboard/memory/memory.css:88`](../../app/dashboard/memory/memory.css#L88)

### UI-30 · Inconsistent API response envelopes force defensive parsing in the UI

**Severity:** Low · **Area:** Dashboard UI · **Type:** api-mismatch

- **What the code does:** /api/notifications, /api/notifications/[id]/read and /api/context-stats return raw JSON while most routes use successResponse. UI code compensates with `json.data || json` and differing field paths (data.notifications vs data.data.sources), which hides shape regressions.
- **What is required:** All routes use the shared envelope; UI uses one typed client.
- **Required by:** CLAUDE.md API convention ({success,data,version})
- **Fix:** Migrate stragglers to successResponse and add a typed apiFetch helper.
- **Files:** [`app/api/notifications/route.ts:22`](../../app/api/notifications/route.ts#L22), [`app/api/context-stats/route.ts:17`](../../app/api/context-stats/route.ts#L17), [`app/dashboard/components/Topbar.tsx:259`](../../app/dashboard/components/Topbar.tsx#L259), [`app/dashboard/ask-corely/components/AskRightSidebar.tsx:61`](../../app/dashboard/ask-corely/components/AskRightSidebar.tsx#L61), [`app/dashboard/memory/page.tsx:65`](../../app/dashboard/memory/page.tsx#L65)
