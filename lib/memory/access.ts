/**
 * Who may see a memory (AI-09).
 *
 * A memory is readable when BOTH hold:
 *   1. it is not private, or the reader wrote it (visibility "private" = only its author);
 *   2. it has no source document, or the reader may open that document (source visibility AND the
 *      document's own ACL, lib/document-access.ts).
 * Extracted memories are deleted with their document (trigger in prisma/sql/080_memory.sql), so a
 * memory from a restricted document can never turn into an unattributed, everyone-visible one.
 *
 * `memoryReadWhere` is for Prisma queries, `memoryAclSql` for raw SQL (vector search).
 */
import { Prisma } from "@prisma/client";
import { documentAclSql, documentAclWhere, getDocumentAccessContext, type DocumentAccessContext } from "@/lib/document-access";
import type { AccessUser } from "@/lib/source-access";
import { prisma } from "@/lib/db";
import { resolveSourceVisibility } from "@/lib/source-visibility";

export type MemoryScope = DocumentAccessContext;

export const MEMORY_STATUSES = ["active", "superseded", "archived"] as const;
export type MemoryStatus = (typeof MEMORY_STATUSES)[number];

/** The reader's scope (sources, owned sources, principals). */
export function memoryScopeFor(user: AccessUser): Promise<MemoryScope> {
  return getDocumentAccessContext(user);
}

export function memoryReadWhere(scope: MemoryScope): Prisma.OrgMemoryWhereInput {
  return {
    workspaceId: scope.workspaceId,
    AND: [
      { OR: [{ visibility: { not: "private" } }, { authorId: scope.userId }] },
      { OR: [{ sourceDocumentId: null }, { sourceDocument: documentAclWhere(scope) }] },
    ],
  };
}

/** Raw-SQL version for queries over `org_memories m` (alias must be `m`). */
export function memoryAclSql(scope: MemoryScope): Prisma.Sql {
  return Prisma.sql`m.workspace_id = ${scope.workspaceId}::uuid
    AND (m.visibility <> 'private' OR m.author_id = ${scope.userId}::uuid)
    AND (
      m.source_document_id IS NULL
      OR EXISTS (
        SELECT 1 FROM documents md
        WHERE md.id = m.source_document_id
          AND md.workspace_id = ${scope.workspaceId}::uuid
          AND md.source_id = ANY(${scope.sourceIds}::uuid[])
          AND ${documentAclSql(scope, Prisma.sql`md.id`)}
      )
    )`;
}

/**
 * Content that background jobs may use when the result is shown to everyone in the workspace
 * (insights, project summaries): documents whose source is shared with everyone and that are not
 * restricted in their tool (or are restricted but list "anyone in the workspace"), plus memories
 * that are not private and come from such documents or were written by a person.
 */
export const EVERYONE_VISIBLE_DOCUMENT_SQL = Prisma.sql`(
  d.acl_mode <> 'restricted'
  OR EXISTS (SELECT 1 FROM document_access a WHERE a.document_id = d.id AND a.principal_type = 'anyone_in_workspace')
)`;

/** Sources every member of the workspace may read (visibility "everyone"). */
export async function everyoneSourceIds(workspaceId: string): Promise<string[]> {
  const sources = await prisma.source.findMany({ where: { workspaceId }, select: { id: true, type: true, config: true } });
  return sources.filter((s) => resolveSourceVisibility(s) === "everyone").map((s) => s.id);
}

/** Prisma filter for documents everyone in the workspace may open (see EVERYONE_VISIBLE_DOCUMENT_SQL). */
export function everyoneDocumentWhere(workspaceId: string, sourceIds: string[]): Prisma.DocumentWhereInput {
  return {
    workspaceId,
    sourceId: { in: sourceIds },
    OR: [{ aclMode: { not: "restricted" } }, { access: { some: { principalType: "anyone_in_workspace" } } }],
  };
}

/** Prisma filter for memories that may feed workspace-wide output (insights, project summaries). */
export function everyoneMemoryWhere(workspaceId: string, sourceIds: string[]): Prisma.OrgMemoryWhereInput {
  return {
    workspaceId,
    visibility: { not: "private" },
    OR: [{ sourceDocumentId: null }, { sourceDocument: everyoneDocumentWhere(workspaceId, sourceIds) }],
  };
}
