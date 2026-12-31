/**
 * Linear actions, sent with the ACTING person's own Linear connection (Linear OAuth tokens act as the
 * user who connected), so an issue is always created as the person who approved/owns the workflow.
 * Needs the scopes issues:create and comments:create (requested by app/api/sources/linear/connect
 * since Wave 3). Linear sources connected with only "read" must reconnect.
 * https://linear.app/developers/graphql
 */
import { z } from "zod";
import { prisma } from "@/lib/db";
import { linearClientForSource, LinearAuthError, type LinearClient } from "@/modules/sources/connectors/linear-client";
import { defineAction, PermanentActionError, type ActionAvailability, type ActionContext, type AnyActionDefinition } from "../types";
import { idempotencyUuid } from "../idempotency";

export const LINEAR_WRITE_SCOPES = ["issues:create", "comments:create"];
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const SCOPE_MESSAGE = "Noviant can't write to Linear yet: reconnect Linear from Sources to grant issue and comment access.";

async function findLinearSource(workspaceId: string, userId: string) {
  return prisma.source.findFirst({
    where: { workspaceId, userId, type: "linear", accessToken: { not: null } },
    select: { id: true },
    orderBy: { createdAt: "asc" },
  });
}

export async function linearAvailability(workspaceId: string, actorId: string): Promise<ActionAvailability> {
  const source = await findLinearSource(workspaceId, actorId);
  return source ? { available: true } : { available: false, reason: "Connect Linear first (your own account)", href: "/dashboard/sources" };
}

async function clientFor(ctx: ActionContext): Promise<LinearClient> {
  const source = await findLinearSource(ctx.workspaceId, ctx.actor.id);
  if (!source) throw new PermanentActionError("Connect your Linear account from Sources first: issues are created as you.");
  try {
    return await linearClientForSource(source.id, ctx.fetch ? { fetch: ctx.fetch } : {});
  } catch (err) {
    if (err instanceof LinearAuthError) throw new PermanentActionError(err.message);
    throw err;
  }
}

/** Map Linear's auth/scope errors to a clear, permanent message. */
async function guarded<T>(fn: () => Promise<T>): Promise<T> {
  try {
    return await fn();
  } catch (err) {
    if (err instanceof LinearAuthError) throw new PermanentActionError(err.message);
    const message = err instanceof Error ? err.message : "";
    if (/scope|forbidden|not authori[sz]ed|permission/i.test(message)) throw new PermanentActionError(SCOPE_MESSAGE);
    if (/GraphQL error/i.test(message)) throw new PermanentActionError(message.replace(/^Linear GraphQL error:\s*/i, "Linear: "));
    throw err;
  }
}

async function resolveTeamId(client: LinearClient, team: string): Promise<string> {
  if (UUID.test(team)) return team;
  const data = await client.query<{ teams: { nodes: Array<{ id: string; key: string; name: string }> } }>(
    `query Teams($key: String!) { teams(filter: { key: { eqIgnoreCase: $key } }, first: 1) { nodes { id key name } } }`,
    { key: team }
  );
  const found = data.teams?.nodes?.[0];
  if (!found) throw new PermanentActionError(`Linear has no team with the key "${team}".`);
  return found.id;
}

const PRIORITY_LABEL = ["No priority", "Urgent", "High", "Medium", "Low"];

const createIssue = defineAction({
  type: "linear.create_issue",
  provider: "linear",
  label: "Create a Linear issue",
  description: "Create an issue in a Linear team, as the acting person.",
  external: true,
  requiresApproval: true,
  // The issue id is derived from ctx.idempotencyKey: a retry finds the issue it already created.
  idempotent: true,
  askable: true,
  input: z.object({
    team: z
      .string()
      .trim()
      .min(1, "Pick a team.")
      .max(64)
      .regex(/^[\w-]+$/, "Use the team key (e.g. ENG) or ID.")
      .meta({ title: "Team", description: "Team key, e.g. ENG" }),
    title: z.string().trim().min(1, "Give the issue a title.").max(250).meta({ title: "Title" }),
    description: z.string().trim().max(20_000).optional().meta({ title: "Description (Markdown)", widget: "textarea" }),
    priority: z.coerce.number().int().min(0).max(4).optional().meta({ title: "Priority", description: "0 none, 1 urgent, 2 high, 3 medium, 4 low" }),
  }),
  summarize: (i) =>
    `Create a Linear issue in ${i.team.toUpperCase()}: “${i.title.slice(0, 140)}”${i.priority ? ` (${PRIORITY_LABEL[i.priority]} priority)` : ""}`,
  availability: linearAvailability,
  run: async (ctx, i) =>
    guarded(async () => {
      const client = await clientFor(ctx);
      const id = ctx.idempotencyKey ? idempotencyUuid(ctx.idempotencyKey) : undefined;
      if (id) {
        const existing = await client.query<{ issues: { nodes: Array<{ id: string; identifier: string; url: string; title: string }> } }>(
          `query Existing($id: ID!) { issues(filter: { id: { eq: $id } }, first: 1) { nodes { id identifier url title } } }`,
          { id }
        );
        const found = existing.issues?.nodes?.[0];
        if (found) return { issueId: found.id, identifier: found.identifier, url: found.url, title: found.title, alreadyCreated: true };
      }
      const teamId = await resolveTeamId(client, i.team);
      const data = await client.query<{ issueCreate: { success: boolean; issue: { id: string; identifier: string; url: string; title: string } | null } }>(
        `mutation Create($input: IssueCreateInput!) { issueCreate(input: $input) { success issue { id identifier url title } } }`,
        { input: { ...(id ? { id } : {}), teamId, title: i.title, ...(i.description ? { description: i.description } : {}), ...(i.priority !== undefined ? { priority: i.priority } : {}) } }
      );
      if (!data.issueCreate?.success || !data.issueCreate.issue) throw new PermanentActionError("Linear didn't create the issue.");
      const issue = data.issueCreate.issue;
      return { issueId: issue.id, identifier: issue.identifier, url: issue.url, title: issue.title };
    }),
});

const addComment = defineAction({
  type: "linear.add_comment",
  provider: "linear",
  label: "Comment on a Linear issue",
  description: "Add a comment to a Linear issue, as the acting person.",
  external: true,
  requiresApproval: true,
  // The comment id is derived from ctx.idempotencyKey: a retry finds the comment it already added.
  idempotent: true,
  askable: true,
  input: z.object({
    issue: z
      .string()
      .trim()
      .min(1, "Pick an issue.")
      .max(64)
      .regex(/^([A-Za-z][\w]*-\d+|[0-9a-f-]{36})$/, "Use the issue identifier, e.g. ENG-123.")
      .meta({ title: "Issue", description: "Identifier, e.g. ENG-123" }),
    body: z.string().trim().min(1, "Write the comment.").max(20_000).meta({ title: "Comment (Markdown)", widget: "textarea" }),
  }),
  summarize: (i) => `Comment on Linear issue ${i.issue.toUpperCase()}: “${i.body.slice(0, 140)}${i.body.length > 140 ? "…" : ""}”`,
  availability: linearAvailability,
  run: async (ctx, i) =>
    guarded(async () => {
      const client = await clientFor(ctx);
      const found = await client.query<{ issue: { id: string; identifier: string; url: string } | null }>(
        `query Issue($id: String!) { issue(id: $id) { id identifier url } }`,
        { id: i.issue }
      );
      if (!found.issue) throw new PermanentActionError(`Linear has no issue ${i.issue}.`);
      const id = ctx.idempotencyKey ? idempotencyUuid(ctx.idempotencyKey) : undefined;
      if (id) {
        const existing = await client.query<{ comments: { nodes: Array<{ id: string; url: string }> } }>(
          `query Existing($id: ID!) { comments(filter: { id: { eq: $id } }, first: 1) { nodes { id url } } }`,
          { id }
        );
        const done = existing.comments?.nodes?.[0];
        if (done) return { commentId: done.id, url: done.url, issue: found.issue.identifier, alreadyCreated: true };
      }
      const data = await client.query<{ commentCreate: { success: boolean; comment: { id: string; url: string } | null } }>(
        `mutation Comment($input: CommentCreateInput!) { commentCreate(input: $input) { success comment { id url } } }`,
        { input: { ...(id ? { id } : {}), issueId: found.issue.id, body: i.body } }
      );
      if (!data.commentCreate?.success || !data.commentCreate.comment) throw new PermanentActionError("Linear didn't add the comment.");
      return { commentId: data.commentCreate.comment.id, url: data.commentCreate.comment.url, issue: found.issue.identifier };
    }),
});

export const linearActions: AnyActionDefinition[] = [createIssue, addComment];
