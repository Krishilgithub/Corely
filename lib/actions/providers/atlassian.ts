/**
 * Jira and Confluence actions (AI-03 / AI-18), sent with the ACTING person's own Atlassian
 * connection: Atlassian OAuth tokens act as the user who connected, so an issue, comment, transition
 * or page is always created as the person who approved/owns the workflow, with their Jira/Confluence
 * permissions. Every action needs an approval by default.
 *
 * Scopes, requested by /api/sources/{jira,confluence}/connect since Wave 3b:
 *   Jira        write:jira-work            (create issue, comment, transition)
 *   Confluence  write:page:confluence      (v2 create page; the granular successor of the classic
 *                                           write:confluence-content, which only covers the
 *                                           deprecated v1 content API)
 * Sources connected without them must reconnect; availability() says so.
 */
import { z } from "zod";
import { prisma } from "@/lib/db";
import { HttpError } from "@/lib/retry";
import {
  atlassianClientForSource,
  AtlassianAuthError,
  readAtlassianConfig,
  type AtlassianClient,
  type AtlassianProduct,
} from "@/modules/sources/connectors/atlassian-client";
import { textToAdf, textToStorage } from "@/modules/sources/connectors/atlassian-text";
import { defineAction, PermanentActionError, type ActionAvailability, type ActionContext, type AnyActionDefinition } from "../types";

export const JIRA_WRITE_SCOPES = ["write:jira-work"];
export const CONFLUENCE_WRITE_SCOPES = ["write:page:confluence"];
const WRITE_SCOPE: Record<AtlassianProduct, string> = { jira: "write:jira-work", confluence: "write:page:confluence" };
const NAME: Record<AtlassianProduct, string> = { jira: "Jira", confluence: "Confluence" };

const ISSUE_KEY = /^[A-Za-z][A-Za-z0-9_]*-\d+$/;
const PROJECT_KEY = /^[A-Za-z][A-Za-z0-9_]{0,49}$/;
const SPACE_KEY = /^~?[A-Za-z0-9][A-Za-z0-9_-]{0,254}$/;

function grantedScopes(config: unknown): string[] | null {
  const scope = readAtlassianConfig(config).scope;
  return typeof scope === "string" && scope.trim() ? scope.split(/[\s,]+/).filter(Boolean) : null;
}

function hostOf(url: string | undefined): string {
  try {
    return url ? new URL(url).host : "";
  } catch {
    return "";
  }
}

/** The actor's own source for this product (optionally a named site), and whether it can write. */
export async function findAtlassianSource(workspaceId: string, userId: string, product: AtlassianProduct, site?: string) {
  const sources = await prisma.source.findMany({
    where: { workspaceId, userId, type: product, accessToken: { not: null } },
    select: { id: true, config: true, name: true },
    orderBy: { createdAt: "asc" },
  });
  const wanted = site?.trim().toLowerCase();
  const matching = wanted
    ? sources.filter(s => {
        const c = readAtlassianConfig(s.config);
        return [c.siteName, c.siteUrl, s.name, hostOf(c.siteUrl)].some(v => typeof v === "string" && v.toLowerCase() === wanted);
      })
    : sources;
  const writable = matching.filter(s => {
    const scopes = grantedScopes(s.config);
    return !scopes || scopes.includes(WRITE_SCOPE[product]);
  });
  return { source: writable[0] ?? null, anyConnected: sources.length > 0, siteMatched: matching.length > 0 };
}

function availabilityFor(product: AtlassianProduct) {
  return async (workspaceId: string, actorId: string): Promise<ActionAvailability> => {
    const { source, anyConnected } = await findAtlassianSource(workspaceId, actorId, product);
    if (source) return { available: true };
    if (!anyConnected) return { available: false, reason: `Connect ${NAME[product]} first (your own account)`, href: "/dashboard/sources" };
    return { available: false, reason: `Reconnect ${NAME[product]} to allow Noviant to write (${WRITE_SCOPE[product]})`, href: "/dashboard/sources" };
  };
}

async function clientFor(ctx: ActionContext, product: AtlassianProduct, site?: string): Promise<AtlassianClient> {
  const { source, anyConnected, siteMatched } = await findAtlassianSource(ctx.workspaceId, ctx.actor.id, product, site);
  if (!source) {
    if (!anyConnected) throw new PermanentActionError(`Connect your ${NAME[product]} account from Sources first: Noviant acts as you.`);
    if (site && !siteMatched) throw new PermanentActionError(`You have no ${NAME[product]} connection for the site "${site}".`);
    throw new PermanentActionError(`Noviant can't write to ${NAME[product]} yet: reconnect it from Sources to grant ${WRITE_SCOPE[product]}.`);
  }
  try {
    return await atlassianClientForSource(source.id, ctx.fetch ? { fetch: ctx.fetch } : {});
  } catch (err) {
    if (err instanceof AtlassianAuthError) throw new PermanentActionError(err.message);
    throw err;
  }
}

/** Atlassian refusals become clear, permanent errors; outages stay retryable. */
async function guarded<T>(product: AtlassianProduct, fn: () => Promise<T>): Promise<T> {
  try {
    return await fn();
  } catch (err) {
    if (err instanceof AtlassianAuthError) throw new PermanentActionError(err.message);
    if (err instanceof HttpError && err.status >= 400 && err.status < 500 && err.status !== 429) {
      const detail = err.message.replace(/^Atlassian API HTTP \d+:?\s*/, "");
      if (err.status === 401 || err.status === 403) {
        throw new PermanentActionError(`${NAME[product]} refused: ${detail || "you don't have permission"}. Check your access, or reconnect ${NAME[product]} to grant ${WRITE_SCOPE[product]}.`);
      }
      throw new PermanentActionError(`${NAME[product]}: ${detail || `request rejected (HTTP ${err.status})`}`);
    }
    throw err;
  }
}

const siteField = z.string().trim().max(200).optional().meta({ title: "Site", description: "Only if you connected several sites, e.g. acme.atlassian.net" });
const browseUrl = (client: AtlassianClient, key: string) => (client.siteUrl ? `${client.siteUrl}/browse/${key}` : null);

const createIssue = defineAction({
  type: "jira.create_issue",
  provider: "jira",
  label: "Create a Jira issue",
  description: "Create an issue in a Jira project, as the acting person.",
  external: true,
  requiresApproval: true,
  askable: true,
  input: z.object({
    project: z.string().trim().min(1, "Pick a project.").regex(PROJECT_KEY, "Use the project key, e.g. ENG.").meta({ title: "Project", description: "Project key, e.g. ENG" }),
    issueType: z.string().trim().min(1).max(60).default("Task").meta({ title: "Issue type", description: "Task, Bug, Story…" }),
    summary: z.string().trim().min(1, "Give the issue a summary.").max(255).meta({ title: "Summary" }),
    description: z.string().trim().max(30_000).optional().meta({ title: "Description", widget: "textarea" }),
    labels: z
      .array(z.string().trim().min(1).max(255).regex(/^\S+$/, "Labels can't contain spaces."))
      .max(20)
      .optional()
      .meta({ title: "Labels" }),
    site: siteField,
  }),
  summarize: i => `Create a Jira ${i.issueType || "Task"} in ${i.project.toUpperCase()}: “${i.summary.slice(0, 140)}”`,
  availability: availabilityFor("jira"),
  run: async (ctx, i) =>
    guarded("jira", async () => {
      const client = await clientFor(ctx, "jira", i.site);
      const created = await client.json<{ id: string; key: string }>("/rest/api/3/issue", {
        method: "POST",
        body: jiraCreateIssueBody(i),
      });
      if (!created?.key) throw new PermanentActionError("Jira didn't create the issue.");
      return { issueId: created.id, key: created.key, url: browseUrl(client, created.key) };
    }),
});

/** The POST /rest/api/3/issue body (exported for tests). */
export function jiraCreateIssueBody(i: { project: string; issueType?: string; summary: string; description?: string; labels?: string[] }) {
  return {
    fields: {
      project: { key: i.project.toUpperCase() },
      issuetype: { name: i.issueType || "Task" },
      summary: i.summary,
      ...(i.description ? { description: textToAdf(i.description) } : {}),
      ...(i.labels?.length ? { labels: i.labels } : {}),
    },
  };
}

const addComment = defineAction({
  type: "jira.add_comment",
  provider: "jira",
  label: "Comment on a Jira issue",
  description: "Add a comment to a Jira issue, as the acting person.",
  external: true,
  requiresApproval: true,
  askable: true,
  input: z.object({
    issue: z.string().trim().min(1, "Pick an issue.").regex(ISSUE_KEY, "Use the issue key, e.g. ENG-123.").meta({ title: "Issue", description: "Key, e.g. ENG-123" }),
    body: z.string().trim().min(1, "Write the comment.").max(30_000).meta({ title: "Comment", widget: "textarea" }),
    site: siteField,
  }),
  summarize: i => `Comment on Jira issue ${i.issue.toUpperCase()}: “${i.body.slice(0, 140)}${i.body.length > 140 ? "…" : ""}”`,
  availability: availabilityFor("jira"),
  run: async (ctx, i) =>
    guarded("jira", async () => {
      const client = await clientFor(ctx, "jira", i.site);
      const key = i.issue.toUpperCase();
      const comment = await client.json<{ id: string }>(`/rest/api/3/issue/${encodeURIComponent(key)}/comment`, {
        method: "POST",
        body: { body: textToAdf(i.body) },
      });
      if (!comment?.id) throw new PermanentActionError("Jira didn't add the comment.");
      const url = browseUrl(client, key);
      return { commentId: comment.id, issue: key, url: url ? `${url}?focusedCommentId=${comment.id}` : null };
    }),
});

interface Transition {
  id: string;
  name: string;
  to?: { name?: string };
}

/** Find a transition by id, its name, or the status it leads to (case-insensitive). */
export function pickTransition(transitions: Transition[], wanted: string): Transition | null {
  const w = wanted.trim().toLowerCase();
  return (
    transitions.find(t => t.id === wanted.trim()) ??
    transitions.find(t => t.name?.toLowerCase() === w) ??
    transitions.find(t => t.to?.name?.toLowerCase() === w) ??
    null
  );
}

const transitionIssue = defineAction({
  type: "jira.transition_issue",
  provider: "jira",
  label: "Move a Jira issue",
  description: "Move a Jira issue through its workflow (e.g. to In Progress or Done), as the acting person.",
  external: true,
  requiresApproval: true,
  askable: true,
  input: z.object({
    issue: z.string().trim().min(1, "Pick an issue.").regex(ISSUE_KEY, "Use the issue key, e.g. ENG-123.").meta({ title: "Issue", description: "Key, e.g. ENG-123" }),
    transition: z.string().trim().min(1, "Say where to move it.").max(100).meta({ title: "Transition or status", description: "e.g. Done, In Progress" }),
    comment: z.string().trim().max(30_000).optional().meta({ title: "Comment (optional)", widget: "textarea" }),
    site: siteField,
  }),
  summarize: i => `Move Jira issue ${i.issue.toUpperCase()} to “${i.transition}”${i.comment ? " with a comment" : ""}`,
  availability: availabilityFor("jira"),
  run: async (ctx, i) =>
    guarded("jira", async () => {
      const client = await clientFor(ctx, "jira", i.site);
      const key = i.issue.toUpperCase();
      const list = await client.json<{ transitions?: Transition[] }>(`/rest/api/3/issue/${encodeURIComponent(key)}/transitions`);
      const transitions = list.transitions ?? [];
      const t = pickTransition(transitions, i.transition);
      if (!t) {
        const names = transitions.map(x => x.to?.name && x.to.name !== x.name ? `${x.name} (→ ${x.to.name})` : x.name).join(", ");
        throw new PermanentActionError(`${key} can't move to “${i.transition}” from its current status.${names ? ` Available: ${names}.` : ""}`);
      }
      await client.json(`/rest/api/3/issue/${encodeURIComponent(key)}/transitions`, { method: "POST", body: { transition: { id: t.id } } });
      let commentId: string | null = null;
      if (i.comment) {
        const c = await client.json<{ id: string }>(`/rest/api/3/issue/${encodeURIComponent(key)}/comment`, { method: "POST", body: { body: textToAdf(i.comment) } });
        commentId = c?.id ?? null;
      }
      return { issue: key, transition: t.name, status: t.to?.name ?? null, commentId, url: browseUrl(client, key) };
    }),
});

const createPage = defineAction({
  type: "confluence.create_page",
  provider: "confluence",
  label: "Create a Confluence page",
  description: "Create a page in a Confluence space, as the acting person.",
  external: true,
  requiresApproval: true,
  askable: true,
  input: z.object({
    space: z.string().trim().min(1, "Pick a space.").regex(SPACE_KEY, "Use the space key, e.g. ENG.").meta({ title: "Space", description: "Space key, e.g. ENG" }),
    title: z.string().trim().min(1, "Give the page a title.").max(255).meta({ title: "Title" }),
    body: z.string().trim().min(1, "Write the page.").max(200_000).meta({ title: "Content", widget: "textarea" }),
    parentId: z.string().trim().regex(/^\d+$/, "Use the parent page's numeric ID.").max(30).optional().meta({ title: "Parent page ID (optional)" }),
    site: siteField,
  }),
  summarize: i => `Create a Confluence page in ${i.space}: “${i.title.slice(0, 140)}”`,
  availability: availabilityFor("confluence"),
  run: async (ctx, i) =>
    guarded("confluence", async () => {
      const client = await clientFor(ctx, "confluence", i.site);
      const spaces = await client.json<{ results?: Array<{ id: string; key: string }> }>("/wiki/api/v2/spaces", { query: { keys: i.space, limit: 1 } });
      const space = spaces.results?.find(s => s.key.toLowerCase() === i.space.toLowerCase()) ?? spaces.results?.[0];
      if (!space) throw new PermanentActionError(`Confluence has no space with the key "${i.space}" that you can see.`);
      const page = await client.json<{ id: string; title: string; _links?: { webui?: string; base?: string } }>("/wiki/api/v2/pages", {
        method: "POST",
        body: confluenceCreatePageBody(space.id, i),
      });
      if (!page?.id) throw new PermanentActionError("Confluence didn't create the page.");
      const base = page._links?.base ?? (client.siteUrl ? `${client.siteUrl}/wiki` : "");
      return { pageId: page.id, title: page.title, url: base && page._links?.webui ? `${base}${page._links.webui}` : null };
    }),
});

/** The POST /wiki/api/v2/pages body (exported for tests). */
export function confluenceCreatePageBody(spaceId: string, i: { title: string; body: string; parentId?: string }) {
  return {
    spaceId,
    status: "current",
    title: i.title,
    ...(i.parentId ? { parentId: i.parentId } : {}),
    body: { representation: "storage", value: textToStorage(i.body) },
  };
}

export const atlassianActions: AnyActionDefinition[] = [createIssue, addComment, transitionIssue, createPage];
