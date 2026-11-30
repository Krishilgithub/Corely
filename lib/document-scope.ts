import { prisma } from "./db";
import { Prisma } from "@prisma/client";

/**
 * Where a document lives inside its tool. Projects link to these scopes
 * (for example "Slack channel #atlas" or "GitHub repo acme/atlas"), and every
 * document inside a linked scope belongs to that project.
 */
export type ScopeType =
  | "channel"          // Slack channel
  | "page"             // Notion page (the page itself; parents are walked at match time)
  | "folder"           // Google Drive folder (immediate parent folders)
  | "repo"             // GitHub repository (owner/name)
  | "linear_team"      // Linear team
  | "linear_project"   // Linear project
  | "asana_project"    // Asana project (metadata.projectGids)
  | "jira_project"     // Jira project (metadata.projectId)
  | "confluence_space" // Confluence space (metadata.spaceId)
  | "source";          // a whole source (every document in it); used for links only

/**
 * Scopes read from a document's own metadata keys instead of `metadata.scopes`. The Wave 3b
 * connectors (Asana, Jira, Confluence) store the project or space on every document they write;
 * the overview document (`overviewFileType`) gives the scope its name.
 */
export const METADATA_SCOPES = {
  asana_project: { sourceType: "asana", key: "projectGids", array: true, overviewFileType: "asana_project", namePrefix: "Project: ", label: "Project" },
  jira_project: { sourceType: "jira", key: "projectId", array: false, overviewFileType: "jira_project", namePrefix: "Jira project: ", label: "Project" },
  confluence_space: { sourceType: "confluence", key: "spaceId", array: false, overviewFileType: "confluence_space", namePrefix: "Confluence space: ", label: "Space" },
} as const;

export type MetadataScopeType = keyof typeof METADATA_SCOPES;

export function isMetadataScope(type: string): type is MetadataScopeType {
  return Object.prototype.hasOwnProperty.call(METADATA_SCOPES, type);
}

/** Every scope type a project may link to (POST /api/projects/:id/links validates against it). */
export const LINKABLE_SCOPE_TYPES: readonly string[] = [
  "source",
  "channel",
  "page",
  "folder",
  "repo",
  "linear_team",
  "linear_project",
  ...Object.keys(METADATA_SCOPES),
];

/**
 * SQL condition (on `documents`, unaliased) for "this document is inside the metadata scope", or
 * null for scopes kept in `metadata.scopes`. Ids are compared as text, so a numeric id written by an
 * older API version still matches.
 */
export function metadataScopeCondition(type: string, id: string): Prisma.Sql | null {
  if (!isMetadataScope(type)) return null;
  const scope = METADATA_SCOPES[type];
  if (scope.array) {
    return Prisma.sql`(jsonb_typeof(metadata->${scope.key}::text) = 'array' AND metadata->${scope.key}::text @> jsonb_build_array(${id}::text))`;
  }
  return Prisma.sql`(metadata->>${scope.key}::text) = ${id}`;
}

export type DocumentScope = { type: ScopeType; id: string; name?: string };

export type DocumentMetadata = {
  provider: string;
  scopes: DocumentScope[];
  /** Notion only: the parent page or database id, used to find ancestors. */
  parentId?: string | null;
};

export function scopeMetadata(
  provider: string,
  scopes: Array<DocumentScope | null | undefined | false>,
  extra: Partial<DocumentMetadata> = {}
): DocumentMetadata {
  return { provider, scopes: scopes.filter(Boolean) as DocumentScope[], ...extra };
}

/**
 * Connectors skip documents whose content has not changed. Documents synced
 * before scopes existed would then never get them, so this writes the
 * metadata on its own. It keeps the original updatedAt, so the freshness
 * score of the document does not change.
 */
export async function ensureDocumentMetadata(documentId: string, metadata: DocumentMetadata) {
  const current = await prisma.document.findUnique({
    where: { id: documentId },
    select: { metadata: true, updatedAt: true },
  });
  if (!current) return;
  if (JSON.stringify(current.metadata) === JSON.stringify(metadata)) return;
  await prisma.document.update({
    where: { id: documentId },
    data: { metadata: metadata as unknown as Prisma.InputJsonValue, updatedAt: current.updatedAt },
  });
}
