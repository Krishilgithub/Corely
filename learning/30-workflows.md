# 30 · Workflows, actions, approvals and agentic Ask (AI-03, AI-18)

## What we built

- **Engine** ([lib/workflows/engine.ts](../lib/workflows/engine.ts)). A workflow is a trigger plus ordered steps. A run is a `WorkflowRun` with one `WorkflowRunStep` per step, executed by the `workflows.run` job. Each run keeps a copy of the steps it started with (`run.input.steps`). Step configs are rendered with `{{ }}` ([template.ts](../lib/workflows/template.ts)) and then validated against the action's zod schema. A step that needs approval pauses the run (`waiting_approval`). Other steps run with a timeout and retry transient errors twice in process; if the error persists, the step goes back to `pending` and the queue retries the job with backoff. Completed steps never run twice. A workspace may have at most 25 active runs and 500 runs per 24 h (`WORKFLOW_MAX_ACTIVE_RUNS`, `WORKFLOW_MAX_RUNS_PER_DAY`). Cancel takes effect between steps.
- **Triggers** ([triggers.ts](../lib/workflows/triggers.ts), [cron.ts](../lib/workflows/cron.ts)).
  - Manual.
  - Schedule: cron plus an IANA time zone, using our own 5-field parser and `Intl` for DST. `nextRunAt` sits on the workflow, and the self-rescheduling `workflows.schedule` job starts due runs.
  - Event, from `lib/events.ts`: `source.synced`, `memory.created`, `insight.created`, `approval.decided`, `workflow.completed`, with simple field filters.
- **Actions** ([lib/actions](../lib/actions)). Typed definitions: zod input, `external`, `requiresApproval`, `askable`, `summarize()`, `availability()` and `run()`. Each provider has its own file in `providers/`:
  - `corely`: ask, summarize, create_memory, notify, start_workflow, and the `condition` step.
  - `email`: send.
  - `slack`: post_message, using `chat.postMessage` with the bot token.
  - `linear`: create_issue and add_comment, using GraphQL with the **actor's own** token.
  - `http`: request, through the SSRF guard in [ssrf.ts](../lib/actions/ssrf.ts).

  The full list is in [registry.ts](../lib/actions/registry.ts).
- **Approvals** ([lib/workflows/approvals.ts](../lib/workflows/approvals.ts)). The API lives in `app/api/approvals/**`, and the inbox is at `/dashboard/approvals`, with a nav badge through `use-pending-approvals.ts`.
- **Builder UI** ([app/dashboard/workflows](../app/dashboard/workflows)). It covers:
  - picking a trigger, with a next-run preview for schedules;
  - adding, reordering and removing steps;
  - config forms generated from each action's JSON Schema (`GET /api/workflows/actions`);
  - an approval toggle that only admins can change;
  - "Run only if <condition>" on steps;
  - a test run and run history with each step's input, output and error;
  - "Connect Slack first" states for tools that aren't connected.
- **Agentic Ask** ([lib/actions/ask-tools.ts](../lib/actions/ask-tools.ts), [app/api/ask/route.ts](../app/api/ask/route.ts)). Claude gets `list_recent_documents`, a read-only tool that uses the caller's ACLs, plus one `propose_<action>` tool per askable action. The route loops for up to 4 tool rounds. A proposal creates an Approval for the asker and sends an `action_proposal` SSE event, which [ActionProposalCard](../app/dashboard/ask-corely/components/ActionProposalCard.tsx) renders. The action only runs when the asker clicks Confirm, which calls `POST /api/approvals/:id/decide`.

- **Ask memory**: `/api/ask` adds workspace memories (`searchMemories` + `formatMemoriesForPrompt` from lib/memory, which apply memory visibility and document ACLs) instead of project-only memory. It reuses one query embedding for documents and memories, and answers from memory alone when no document matches.

## Decisions

- **A workflow runs as its owner.** Retrieval uses `resolveRetrievalScope(owner)`, and Linear uses the owner's Linear account. Whoever changes the **trigger or steps** becomes the owner (`changesBehaviour` in [save.ts](../lib/workflows/save.ts)). Without that rule, anyone with `workflows:manage` could change a colleague's workflow to read that colleague's private mail and post it to Slack. Renaming a workflow or switching it on or off keeps the owner. Only the owner may start a run with input values.
- **Who approves.** The owner, plus anyone with `workflows:approve`, can decide workflow approvals. An Ask proposal can only be decided by the person who asked (`approverIds = [asker]`); not even admins see it, because it came from their private chat.
- **Auto-approval** (`requiresApproval: false` on an external step) needs `settings:manage`. A non-admin may keep an auto-approved step that an admin saved, but only if it is byte-for-byte unchanged.
- **Permissions.** `workflows:manage|run|approve` live in `FeaturePermissions`, not `Permissions`. The legacy check "holds every permission = admin" (`legacyRoleFor`, used by the SSO break-glass login) must not start failing for admin roles saved before these permissions existed. Default roles get them as follows: Admin all three, Developer and PM manage and run. Stored roles get them from [070_workflow_permissions.sql](../prisma/sql/070_workflow_permissions.sql). Viewing workflows still needs `projects:read`.
- **Scheduler.** It is a self-rescheduling job with per-minute dedupe keys, not a scheduler-tick hook, because `lib/jobs/scheduler.ts` belongs to another area. The job always re-queues itself for the earliest `nextRunAt`, at most an hour away. Saving a workflow queues it, and so does `register()` when a runner starts. Slots are claimed with a compare-and-set on `nextRunAt`, so two runners never start the same slot.
- **DST.** A wall time skipped in spring (02:30) runs once, at the shifted time (03:30). An ambiguous wall time in autumn runs once, at its first occurrence. An hourly cron therefore skips the repeated hour.
- **Loop protection.** A workflow never reacts to its own runs, chains stop at depth 3, and a retried event dispatch can't start a second run. Runs are de-duplicated by `eventKey`, a hash of the event type, `emittedAt` and the payload.
- **Retries.** Timeouts are retried only for internal actions, so we never risk double-posting to Slack. Slack retries only HTTP 429 in place; a 5xx goes to the step policy.
- **Ask.** If retrieval finds nothing, Ask still answers "no knowledge" without calling Claude, unless the question looks like a tool request ("create…", "list recent…"). Tools are offered only if their provider is available. Unavailable ones are named in the system prompt, so Claude can say "Connect Slack first".

## Gotchas

- `prisma.workflow.updateMany` can't take a typed zod object for a JSON column. We round-trip it through `boundJson()`, which also caps stored outputs at 50 kB.
- Event payloads carry `_workflow` for loop protection. Strip it before filters and templating, or `{{ trigger._workflow }}` leaks run ids.
- The template engine walks own properties only and never evaluates code. `__proto__`, `constructor` and `prototype` never resolve.
- SSRF: we check every resolved address, then connect to the address we checked (a custom `lookup` on `https.request`). That defeats DNS rebinding. IPv4-mapped, NAT64 and 6to4 IPv6 forms are unwrapped before checking.
- The shared dev server can hold a stale Prisma client after a schema change (`prisma.insight` undefined). Restart `next dev` after `db:sync` or `prisma generate`.

## How to test it

- Unit tests: `npx vitest run lib/workflows/template.test.ts lib/workflows/cron.test.ts lib/actions/ssrf.test.ts lib/actions/providers.test.ts`.
- DB tests: run `TEST_DATABASE_URL=postgresql://postgres@localhost:5433/corely_test DATABASE_URL=$TEST_DATABASE_URL npx vitest run lib/workflows lib/actions app/api/workflows app/api/ask`. They cover the engine (run, resume, retry, cancel, expiry, caps), approvals, the scheduler, event triggers, routes and Ask proposals with a mocked Claude.
- By hand:
  1. Open Automations and pick the template "Summarise new documents after a sync". Save it.
  2. In Run history, click **Test run**. For a Slack step, it waits in Approvals; approve it there.
  3. In Ask, try "Create a Linear issue in ENG to fix the login bug". A card appears; nothing happens until you click Confirm.

## Still open

- **Owner: reconnect Slack and Linear.**
  - Slack: the connect URL now asks for `chat:write`. Add `chat:write` to the Slack app's bot scopes, then reconnect each Slack source.
  - Linear: the connect URL now asks for `read,issues:create,comments:create`. Each person reconnects Linear. Until they do, Linear actions fail with "reconnect Linear".
- **Env vars** (all optional):
  - `WORKFLOW_HTTP_ALLOWED_HOSTS`: extra hosts the HTTP step may call. Admins can also manage a workspace list through `PUT /api/workflows/settings`. The builder doesn't edit it yet; that needs a small settings UI.
  - `WORKFLOW_MAX_ACTIVE_RUNS` and `WORKFLOW_MAX_RUNS_PER_DAY`: run caps per workspace.
  - `WORKFLOW_APPROVAL_TTL_HOURS`: how long approvals stay open (default 72 h).
- The Ask agent can only propose; it can't edit a proposal in the card yet. The API accepts `payload` on `decide`, so an edit form is a UI-only follow-up.
- Wave 3b connectors add their actions as `lib/actions/providers/<x>.ts` plus one line in the registry.
- A step that crashes mid-execution (worker killed) is re-run when the job retries. For external actions, that could post twice in a rare crash. Idempotency keys per provider would remove this.
