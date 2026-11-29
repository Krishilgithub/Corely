import { getVisibleSourceIds } from "@/lib/source-access";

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
