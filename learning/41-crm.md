# 41 · CRM connectors: HubSpot and Salesforce (CON-19)

## What we built

- **HubSpot** — OAuth with refresh ([connect](../app/api/sources/hubspot/connect/route.ts), [callback](../app/api/sources/hubspot/callback/route.ts), [client](../modules/sources/connectors/hubspot-client.ts)); sync of companies, contacts, deals, tickets, notes, emails, calls and meetings ([hubspot.ts](../modules/sources/connectors/hubspot.ts)), rendered as readable documents ([hubspot-render.ts](../modules/sources/connectors/hubspot-render.ts)): *"Deal: Acme renewal"* with pipeline, stage + probability, amount, close date, owner, last activity, next step, companies, contacts and the 10 latest related notes. Engagements say what they relate to. Webhooks with signature v3 ([route](../app/api/webhooks/hubspot/route.ts), [hubspot-webhooks.ts](../modules/sources/connectors/hubspot-webhooks.ts)).
- **Salesforce** — OAuth web server flow with PKCE, instance URL per org, refresh on `INVALID_SESSION_ID` ([connect](../app/api/sources/salesforce/connect/route.ts), [callback](../app/api/sources/salesforce/callback/route.ts), [client](../modules/sources/connectors/salesforce-client.ts)); SOQL sync of Accounts, Contacts, Opportunities, Cases, Leads, Tasks, Events, Notes, ContentNotes and published Knowledge articles ([salesforce.ts](../modules/sources/connectors/salesforce.ts), [salesforce-render.ts](../modules/sources/connectors/salesforce-render.ts)). Polls every 30 minutes.
- **Actions** (all `requiresApproval: true`): `hubspot.create_note`, `hubspot.create_task`, `hubspot.update_deal_stage` ([providers/hubspot.ts](../lib/actions/providers/hubspot.ts)); `salesforce.create_task`, `salesforce.log_call`, `salesforce.update_opportunity_stage` ([providers/salesforce.ts](../lib/actions/providers/salesforce.ts)).
- `crm.continue_sync` job ([register/crm.ts](../lib/jobs/register/crm.ts)): a run that hits its 200 s budget saves its cursor and is continued a minute later.
- Catalog entries in [catalog/crm.ts](../app/dashboard/sources/components/catalog/crm.ts).

## Decisions

- **HubSpot incremental = CRM search API**, sorted ascending by the last-modified property (`lastmodifieddate` for contacts, `hs_lastmodifieddate` for the rest), filtered `GTE since`. After every page `since` jumps to the last record's timestamp and `after` is dropped, so we never hit search's 10,000-result window and a paused run resumes exactly. `after` is used only when a whole page shares one timestamp (imports). Each run starts 5 minutes before `since` (search indexes a few seconds behind writes); re-read records are skipped because their stored `sourceUpdatedAt` matches. Offset paging over a set sorted by modification time can skip records that change mid-listing, which is why we re-query instead.
- **HubSpot deletions**: webhooks (deletion, privacyDeletion, merge) delete at once; once a day (and on manual sync) the `?archived=true` listing of each kind removes archived records, resumable across runs.
- **Salesforce incremental = `SystemModstamp >= since ORDER BY SystemModstamp, Id`** with queryMore (`batchSize=500`). `>=` instead of `>` plus floor-to-second: never misses a record at the boundary; duplicates are skipped as fresh. `since` is saved after each batch, so we never persist a `nextRecordsUrl` (they expire).
- **Salesforce deletions**: `getDeleted` per replicateable object since the last window end; if that is older than 29 days (Salesforce keeps ~30), or the object isn't replicateable (ContentNote, Knowledge), a reconcile lists ids (`SELECT Id FROM …`) and removes the rest (daily for the non-replicateable ones).
- **Fields from describe**: each run reads `sobjects` + each object's describe and selects only fields that exist (multi-currency, Knowledge, FLS-hidden fields). Knowledge bodies are the custom rich-text fields of `Knowledge__kav`; external id = `KnowledgeArticleId` so a new version replaces the old.
- **Action connections**: HubSpot tokens are an app install on the portal, so actions use the actor's own HubSpot source, else the workspace's (like Slack), and attribute notes/tasks to the actor's HubSpot owner (same email). Salesforce tokens act as the connecting user, so Salesforce actions use only the actor's own connection (like Linear): records are always written as the approver.
- **Token response checks (Salesforce)**: `signature` = base64 HMAC-SHA256(client secret, `id + issued_at`) is verified, and `instance_url` / identity `id` must be https on a Salesforce domain before we call them. The PKCE verifier is stored encrypted in the single-use OAuth state row.
- **Identities**: `ExternalIdentity` provider `hubspot` (HubSpot user id) and `salesforce` (`<orgId>:<userId>`; sandboxes copy user ids from production, so the org id is part of the key).

### Access mapping (CON-02), and why it is an approximation

| Tool | Record | Noviant access |
|---|---|---|
| HubSpot | has `hubspot_owner_id` and/or `hubspot_team_id` | `restricted` to the owner + every member of the owner's teams + the record's team (email + `external_user` hubspot user id) |
| HubSpot | no owner, no team | `source` |
| HubSpot | `Source.config.accessMode = "source"` | `source` for everything (admin opt-in, no UI yet) |
| Salesforce | OWD Read / Read-Write / Full | `source` |
| Salesforce | OWD Private or unknown | `restricted` to the owner (email + `external_user` `<org>:<user>`); queue-owned → only the source owner |
| Salesforce | Contact, controlled by parent | follows the Account OWD; restricted to contact owner + account owner |
| Salesforce | Task/Event | private event → owner; activity OWD Private → owner; else parent (What/Who/Account) public → `source`, otherwise owner + account owner |
| Salesforce | Note / ContentNote | private → owner; else the parent's (or every linked record's) OWD; restricted adds users the ContentNote is shared with |
| Salesforce | Knowledge | `source` |

HubSpot user permission sets ("Everything / Team only / Owned only") are not in the API, and Salesforce's role hierarchy, sharing rules, account/opportunity teams and territories can't be evaluated per user through REST. Both mappings err narrow: a manager or an "Everything" user sees **less** in Noviant than in the tool, never more. The person who connected always sees everything (source owner). When owners' teams (HubSpot) or the OWDs (Salesforce) change, access is re-applied to existing documents from stored metadata.

## Gotchas

- HubSpot signature v3 signs the **URL HubSpot called**, with only 12 percent-encodings decoded (`%3A %2F %3F %40 %21 %24 %27 %28 %29 %2A %2C %3B`). Behind Vercel `request.url` can differ from the public URL, so we verify against both `request.url` and `appUrl(path)`.
- HubSpot batch read answers **207** when some ids are missing; treat as success and diff the ids (missing → deleted).
- Salesforce returns datetimes as `+0000` (no colon); normalize before `Date.parse`.
- Salesforce access tokens carry no `expires_in`; refresh happens on 401 and the instance URL from the refresh response is persisted (orgs move pods).
- `REQUEST_LIMIT_EXCEEDED` (403) is the org's daily allowance: not retried, surfaced as the sync error.
- `tickets` and `sales-email-read` are **optional** HubSpot scopes so portals without Service Hub can install; missing kinds are skipped and listed in `syncCursor.skipped`.

## How to test it

```
npx vitest run modules/sources/connectors/hubspot-render.test.ts modules/sources/connectors/hubspot-webhooks.test.ts modules/sources/connectors/salesforce-render.test.ts
TEST_DATABASE_URL=postgresql://postgres@localhost:5433/corely_test DATABASE_URL=postgresql://postgres@localhost:5433/corely_test \
  npx vitest run modules/sources/connectors/hubspot.test.ts modules/sources/connectors/salesforce.test.ts \
  lib/actions/providers/crm.test.ts app/api/webhooks/hubspot/route.test.ts app/api/sources/salesforce/crm-oauth-routes.test.ts
```

Manual: set the env vars below, connect from Sources → Add a source → CRM, ask "What stage is the Acme renewal deal in?".

## Still open (owner)

**HubSpot public app** (developers.hubspot.com → Apps → Create app):
- Auth → Redirect URL `https://noviant.krishilagrawal.dev/api/sources/hubspot/callback`.
- Required scopes: `oauth crm.objects.companies.read crm.objects.contacts.read crm.objects.deals.read crm.objects.owners.read crm.objects.contacts.write crm.objects.deals.write`; optional: `tickets sales-email-read`.
- Webhooks → Target URL `https://noviant.krishilagrawal.dev/api/webhooks/hubspot`; subscriptions for contact, company, deal and ticket: `creation`, `deletion`, `merge`, `restore`, `associationChange`, plus `contact.privacyDeletion`, and `propertyChange` for the fields people ask about (deal: `dealname dealstage amount closedate hubspot_owner_id`; company: `name domain hubspot_owner_id`; contact: `firstname lastname email hubspot_owner_id`; ticket: `subject hs_pipeline_stage hubspot_owner_id`). Anything not subscribed still arrives with the next scheduled sync. Max concurrency default is fine.
- Env: `HUBSPOT_CLIENT_ID`, `HUBSPOT_CLIENT_SECRET` (the secret also verifies webhooks).

**Salesforce External Client App / Connected App** (Setup → App Manager → New Connected App):
- Enable OAuth; callback `https://noviant.krishilagrawal.dev/api/sources/salesforce/callback`; scopes **Manage user data via APIs (api)** and **Perform requests at any time (refresh_token, offline_access)**; **Require PKCE** on; **Require secret for Web Server Flow** on; refresh token policy "valid until revoked" (or the org's policy — expiry means reconnect).
- Env: `SALESFORCE_CLIENT_ID` (consumer key), `SALESFORCE_CLIENT_SECRET`; optional `SALESFORCE_LOGIN_URL` (a My Domain login host for orgs that block login.salesforce.com) and `SALESFORCE_API_VERSION` (default `v62.0`). Sandboxes: `/api/sources/salesforce/connect?environment=sandbox` (no UI toggle yet).
- Salesforce change push (Outbound Messages / Platform Events / CDC) is not wired; polling every 30 minutes is the contract.

Other areas: add `hubspot`/`salesforce` to the Sources UI `SYNCABLE_TYPES` and `FIRST_SYNC_ON_CONNECT`, a sandbox option in the connect dialog, an access-mode toggle (`config.accessMode`), and a row for this note in `learning/README.md`.
