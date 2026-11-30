import { getVisibleSourceIds } from "@/lib/source-access";
import { getDocumentAccessContext, type DocumentAccessContext } from "@/lib/document-access";

type AccessUser = Parameters<typeof getVisibleSourceIds>[0];

/**
 * The sources a retrieval may read: what the user can see (lib/source-access.ts),
 * narrowed by an optional filter from the request. A filter can only narrow,
 * never widen: ids the user cannot see are ignored.
 */
export async function resolveSourceScope(user: AccessUser, requested?: string[] | null): Promise<string[]> {
  const visible = await getVisibleSourceIds(user);
  if (!requested || requested.length === 0) return visible;
  const wanted = new Set(requested);
  return visible.filter((id) => wanted.has(id));
}

/**
 * Everything hybridSearch needs to stay permission-aware: the readable sources (narrowed by
 * `requested`) plus the reader's own sources and principals for document ACLs (CON-02).
 * Pass the result as `sourceIds: scope.sourceIds, access: scope`.
 */
export async function resolveRetrievalScope(user: AccessUser, requested?: string[] | null): Promise<DocumentAccessContext> {
  return getDocumentAccessContext(user, requested);
}
