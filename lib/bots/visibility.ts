/**
 * Who else can see an answer posted in a shared chat (Slack channel, Teams channel or group chat).
 *
 * Answers are always computed with the ASKER's access (lib/document-access, visible sources). A
 * reply that other people can read must not reveal content they could not open in Noviant, so the
 * bots use one rule, "workspace-public":
 *
 *   a document is workspace-public when its source is shared with everyone in the Noviant
 *   workspace (visibility "everyone") AND the document is not restricted to particular people
 *   (acl_mode <> 'restricted', or it is restricted but grants anyone_in_workspace).
 *
 * Slack: the answer is posted in the thread only when EVERY document given to the model (not just
 * the cited ones) is workspace-public and no earlier answer in the conversation used private
 * content; otherwise it is sent ephemerally to the asker (see lib/bots/slack/handler.ts).
 * Teams has no ephemeral messages, so channel/group answers search only workspace-public content
 * from the start (workspacePublicAccess below).
 */
import { prisma } from "@/lib/db";
import { resolveSourceVisibility } from "@/lib/source-visibility";
import type { DocumentAccessContext } from "@/lib/document-access";

/** Sources of the workspace shared with every member (visibility "everyone"). */
export async function workspacePublicSourceIds(workspaceId: string): Promise<string[]> {
  const sources = await prisma.source.findMany({ where: { workspaceId }, select: { id: true, type: true, config: true } });
  return sources.filter((s) => resolveSourceVisibility(s) === "everyone").map((s) => s.id);
}

/** The subset of `documentIds` that every member of the workspace may open. */
export async function workspacePublicDocumentIds(workspaceId: string, documentIds: string[]): Promise<Set<string>> {
  const ids = [...new Set(documentIds)];
  if (ids.length === 0) return new Set();
  const publicSources = await workspacePublicSourceIds(workspaceId);
  if (publicSources.length === 0) return new Set();
  const rows = await prisma.document.findMany({
    where: {
      id: { in: ids },
      workspaceId,
      sourceId: { in: publicSources },
      OR: [{ aclMode: { not: "restricted" } }, { access: { some: { principalType: "anyone_in_workspace" } } }],
    },
    select: { id: true },
  });
  return new Set(rows.map((r) => r.id));
}

/**
 * Narrows a reader's access to workspace-public content: only sources visible to everyone that the
 * reader can also see, and no personal grants (owned sources, emails, provider accounts), so
 * restricted documents only match through anyone_in_workspace.
 */
export async function workspacePublicAccess(access: DocumentAccessContext): Promise<DocumentAccessContext> {
  const publicSources = new Set(await workspacePublicSourceIds(access.workspaceId));
  return {
    userId: access.userId,
    workspaceId: access.workspaceId,
    sourceIds: access.sourceIds.filter((id) => publicSources.has(id)),
    ownedSourceIds: [],
    principals: { userId: access.userId, emails: [], domains: [], externalUsers: [] },
  };
}

/** Saved bot answers record `workspacePublic` per source; true when any earlier answer used private content. */
export function historyUsedPrivateContent(savedSources: unknown[]): boolean {
  for (const list of savedSources) {
    if (!Array.isArray(list)) continue;
    for (const s of list) {
      if (s && typeof s === "object" && (s as { workspacePublic?: unknown }).workspacePublic === false) return true;
    }
  }
  return false;
}
