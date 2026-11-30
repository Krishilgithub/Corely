/**
 * Pure Notion helpers (no I/O except the injected child lister; unit-tested): block trees to text,
 * database-row properties to text, titles, file references, and the incremental-cursor rules.
 *
 * Objects are read loosely (`NotionObject`) instead of through the SDK's deep unions so new block
 * and property types (heading_4, tab, meeting_notes…) degrade to "use their rich_text" instead of
 * breaking the build or the sync.
 */

export type NotionObject = Record<string, unknown>;

export interface BlockNode {
  block: NotionObject;
  children: BlockNode[];
}

export interface NotionFileRef {
  blockId: string;
  name: string;
  url: string;
  /** "file" = hosted by Notion (downloadable); "external" = a link we never fetch. */
  hosting: "file" | "external" | "file_upload";
  blockType: string;
  caption: string;
}

const obj = (v: unknown): NotionObject | null => (v && typeof v === "object" && !Array.isArray(v) ? (v as NotionObject) : null);
const str = (v: unknown): string => (typeof v === "string" ? v : "");

/** Plain text of a rich_text array (mentions and equations included as Notion renders them). */
export function richText(value: unknown): string {
  if (!Array.isArray(value)) return "";
  return value.map(t => str(obj(t)?.plain_text)).join("");
}

function blockContent(block: NotionObject): NotionObject {
  return obj(block[str(block.type)]) ?? {};
}

/** Notion-hosted or external URL of a file/pdf/image block, and how it is hosted. */
function fileRef(block: NotionObject): NotionFileRef | null {
  const type = str(block.type);
  const c = blockContent(block);
  const hosting = str(c.type) as NotionFileRef["hosting"];
  const url = str(obj(c[hosting])?.url);
  if (!url && hosting !== "file_upload") return null;
  const name = str(c.name) || decodeURIComponent(url.split("?")[0].split("/").pop() ?? "") || "file";
  return { blockId: str(block.id), name, url, hosting, blockType: type, caption: richText(c.caption) };
}

/** Text for one block (without its children). Empty string when the block has no text. */
export function blockText(block: NotionObject): string {
  const type = str(block.type);
  const c = blockContent(block);
  const text = richText(c.rich_text);
  switch (type) {
    case "paragraph":
      return text;
    case "heading_1":
      return text ? `# ${text}` : "";
    case "heading_2":
      return text ? `## ${text}` : "";
    case "heading_3":
    case "heading_4":
      return text ? `### ${text}` : "";
    case "bulleted_list_item":
      return text ? `- ${text}` : "";
    case "numbered_list_item":
      return text ? `1. ${text}` : "";
    case "to_do":
      return `- [${c.checked ? "x" : " "}] ${text}`.trimEnd();
    case "toggle":
      return text ? `▸ ${text}` : "";
    case "quote":
      return text ? `> ${text}` : "";
    case "callout": {
      const icon = str(obj(c.icon)?.emoji);
      return text ? `${icon ? `${icon} ` : ""}${text}` : "";
    }
    case "code":
      return text ? `\`\`\`${str(c.language)}\n${text}\n\`\`\`` : "";
    case "equation":
      return str(c.expression);
    case "divider":
      return "---";
    case "child_page":
      return str(c.title) ? `[Sub-page: ${str(c.title)}]` : "";
    case "child_database":
      return str(c.title) ? `[Database: ${str(c.title)}]` : "";
    case "bookmark":
    case "embed":
    case "link_preview": {
      const caption = richText(c.caption);
      const url = str(c.url);
      return [caption, url].filter(Boolean).join(" — ");
    }
    case "image":
    case "video":
    case "audio":
    case "file":
    case "pdf": {
      const ref = fileRef(block);
      const label = type === "file" || type === "pdf" ? `[${type === "pdf" ? "PDF" : "File"}: ${ref?.name ?? "attachment"}]` : "";
      return [label, ref?.caption ?? ""].filter(Boolean).join(" ");
    }
    case "link_to_page":
      return "";
    case "table_row":
      return Array.isArray(c.cells) ? `| ${(c.cells as unknown[]).map(cell => richText(cell).replace(/\|/g, "\\|")).join(" | ")} |` : "";
    case "table":
    case "column_list":
    case "column":
    case "synced_block":
    case "table_of_contents":
    case "breadcrumb":
    case "template":
    case "unsupported":
      return "";
    default:
      // Newer block types: use their rich_text or title if they have one.
      return text || str(c.title);
  }
}

const INDENTED = new Set(["bulleted_list_item", "numbered_list_item", "to_do", "toggle", "quote", "callout"]);

/** Render a fetched block tree as Markdown-ish plain text. */
export function renderBlocks(nodes: BlockNode[], indent = ""): string {
  const lines: string[] = [];
  for (const node of nodes) {
    const type = str(node.block.type);
    if (type === "table") {
      const header = Boolean(blockContent(node.block).has_column_header);
      node.children.forEach((row, i) => {
        const line = blockText(row.block);
        if (!line) return;
        lines.push(`${indent}${line}`);
        if (i === 0 && header) {
          const cols = Array.isArray(blockContent(row.block).cells) ? (blockContent(row.block).cells as unknown[]).length : 1;
          lines.push(`${indent}|${" --- |".repeat(cols)}`);
        }
      });
      continue;
    }
    const text = blockText(node.block);
    if (text) lines.push(text.split("\n").map(l => `${indent}${l}`).join("\n"));
    if (node.children.length > 0) {
      const childIndent = INDENTED.has(type) ? `${indent}  ` : indent;
      const inner = renderBlocks(node.children, childIndent);
      if (inner) lines.push(inner);
    }
  }
  return lines.join("\n");
}

/** Every file/PDF block in a tree (images, audio and video are not parsed). */
export function collectFiles(nodes: BlockNode[]): NotionFileRef[] {
  const out: NotionFileRef[] = [];
  const walk = (list: BlockNode[]) => {
    for (const node of list) {
      const type = str(node.block.type);
      if (type === "file" || type === "pdf") {
        const ref = fileRef(node.block);
        if (ref) out.push(ref);
      }
      walk(node.children);
    }
  };
  walk(nodes);
  return out;
}

export interface ChildPage {
  results: unknown[];
  has_more: boolean;
  next_cursor: string | null;
}

export type ListChildren = (blockId: string, cursor: string | undefined) => Promise<ChildPage>;

export interface FetchTreeOptions {
  maxDepth?: number;
  maxBlocks?: number;
}

/**
 * Fetch a page's block tree. Children of child pages and child databases are not followed (those are
 * their own documents). Synced-block copies read their original's children. A child list that fails
 * with 404/403 (e.g. a synced original that is not shared) is skipped.
 */
export async function fetchBlockTree(listChildren: ListChildren, rootId: string, options: FetchTreeOptions = {}): Promise<BlockNode[]> {
  const maxDepth = options.maxDepth ?? 12;
  const maxBlocks = options.maxBlocks ?? 10_000;
  let count = 0;

  const fetchLevel = async (blockId: string, depth: number): Promise<BlockNode[]> => {
    const nodes: BlockNode[] = [];
    let cursor: string | undefined;
    do {
      let page: ChildPage;
      try {
        page = await listChildren(blockId, cursor);
      } catch (err) {
        const status = (err as { status?: number })?.status;
        if (depth > 0 && (status === 404 || status === 403)) return nodes;
        throw err;
      }
      for (const raw of page.results) {
        const block = obj(raw);
        if (!block || !("type" in block)) continue;
        if (++count > maxBlocks) return nodes;
        const type = str(block.type);
        let children: BlockNode[] = [];
        if (block.has_children && depth < maxDepth && type !== "child_page" && type !== "child_database") {
          const syncedFrom = type === "synced_block" ? str(obj(obj(blockContent(block))?.synced_from)?.block_id) : "";
          children = await fetchLevel(syncedFrom || str(block.id), depth + 1);
        }
        nodes.push({ block, children });
      }
      cursor = page.has_more ? page.next_cursor ?? undefined : undefined;
    } while (cursor);
    return nodes;
  };

  return fetchLevel(rootId, 0);
}

// ── Pages and properties ─────────────────────────────────────────────────────

/** The title property's text, or "Untitled". */
export function pageTitle(page: NotionObject): string {
  const props = obj(page.properties) ?? {};
  for (const value of Object.values(props)) {
    const p = obj(value);
    if (p && p.type === "title") {
      const t = richText(p.title).trim();
      if (t) return t;
    }
  }
  return "Untitled";
}

function dateText(v: unknown): string {
  const d = obj(v);
  if (!d) return "";
  const start = str(d.start);
  const end = str(d.end);
  return end ? `${start} → ${end}` : start;
}

function userName(v: unknown): string {
  const u = obj(v);
  if (!u) return "";
  return str(u.name) || str(obj(u.person)?.email) || "";
}

/** Text of one property value ("" when empty). */
export function propertyText(prop: NotionObject): string {
  const type = str(prop.type);
  const v = prop[type];
  switch (type) {
    case "title":
    case "rich_text":
      return richText(v);
    case "number":
      return typeof v === "number" ? String(v) : "";
    case "select":
    case "status":
      return str(obj(v)?.name);
    case "multi_select":
      return Array.isArray(v) ? v.map(o => str(obj(o)?.name)).filter(Boolean).join(", ") : "";
    case "date":
      return dateText(v);
    case "people":
      return Array.isArray(v) ? v.map(userName).filter(Boolean).join(", ") : "";
    case "created_by":
    case "last_edited_by":
      return userName(v);
    case "files":
      return Array.isArray(v) ? v.map(f => str(obj(f)?.name)).filter(Boolean).join(", ") : "";
    case "checkbox":
      return v === true ? "Yes" : v === false ? "No" : "";
    case "url":
    case "email":
    case "phone_number":
    case "created_time":
    case "last_edited_time":
      return str(v);
    case "formula": {
      const f = obj(v);
      if (!f) return "";
      const ft = str(f.type);
      const fv = f[ft];
      if (ft === "date") return dateText(fv);
      if (ft === "boolean") return fv === true ? "Yes" : fv === false ? "No" : "";
      return fv == null ? "" : String(fv);
    }
    case "rollup": {
      const r = obj(v);
      if (!r) return "";
      const rt = str(r.type);
      if (rt === "number") return typeof r.number === "number" ? String(r.number) : "";
      if (rt === "date") return dateText(r.date);
      if (rt === "array" && Array.isArray(r.array)) {
        return r.array.map(item => propertyText(obj(item) ?? {})).filter(Boolean).join(", ");
      }
      return "";
    }
    case "relation":
      return Array.isArray(v) && v.length > 0 ? `${v.length} linked page${v.length === 1 ? "" : "s"}` : "";
    case "unique_id": {
      const u = obj(v);
      if (!u || u.number == null) return "";
      return `${str(u.prefix) ? `${str(u.prefix)}-` : ""}${u.number}`;
    }
    case "verification":
      return str(obj(v)?.state);
    default:
      return "";
  }
}

/** "Name: value" lines for every non-empty, non-title property (database rows). */
export function propertiesToText(page: NotionObject): string {
  const props = obj(page.properties) ?? {};
  const lines: string[] = [];
  for (const [name, value] of Object.entries(props)) {
    const p = obj(value);
    if (!p || p.type === "title" || p.type === "button") continue;
    const text = propertyText(p).trim();
    if (text) lines.push(`${name}: ${text}`);
  }
  return lines.join("\n");
}

export interface NotionParentInfo {
  type: string;
  /** The page/database/data source/block id of the parent, null for workspace-level pages. */
  id: string | null;
  dataSourceId: string | null;
  databaseId: string | null;
}

export function parentInfo(page: NotionObject): NotionParentInfo {
  const parent = obj(page.parent) ?? {};
  const type = str(parent.type) || "workspace";
  const dataSourceId = str(parent.data_source_id) || null;
  const databaseId = str(parent.database_id) || null;
  const id = str(parent.page_id) || dataSourceId || databaseId || str(parent.block_id) || null;
  return { type, id, dataSourceId, databaseId };
}

// ── Cursor rules ─────────────────────────────────────────────────────────────

/** Notion rounds last_edited_time to the minute, so incremental windows overlap by this much. */
export const NOTION_CURSOR_MARGIN_MS = 5 * 60_000;

/** Pages edited at or after this time are re-read by an incremental run. */
export function incrementalThreshold(cursor: string | null | undefined, marginMs = NOTION_CURSOR_MARGIN_MS): Date | null {
  if (!cursor) return null;
  const t = Date.parse(cursor);
  return Number.isNaN(t) ? null : new Date(t - marginMs);
}

/** Search results come newest-first; stop paging at the first one older than the threshold. */
export function isOlderThan(lastEdited: string | null | undefined, threshold: Date | null): boolean {
  if (!threshold || !lastEdited) return false;
  const t = Date.parse(lastEdited);
  return !Number.isNaN(t) && t < threshold.getTime();
}

export function laterIso(a: string | null | undefined, b: string | null | undefined): string | undefined {
  if (!a) return b ?? undefined;
  if (!b) return a;
  return Date.parse(b) > Date.parse(a) ? b : a;
}

/** Full listing (with purge) on connect, when forced, or when the last one is older than `everyMs`. */
export function isFullRunDue(input: { trigger: string; lastFullAt?: string | null; now: number; everyMs: number; force?: boolean }): boolean {
  if (input.force || input.trigger === "connect" || !input.lastFullAt) return true;
  const last = Date.parse(input.lastFullAt);
  return Number.isNaN(last) || input.now - last >= input.everyMs;
}

/**
 * Notion keeps last_edited_time at minute precision, so an indexed copy is only known to include
 * every edit with that timestamp if it was read at least a minute after it.
 */
export const NOTION_EDIT_PRECISION_MS = 60_000;

/**
 * Can the indexed copy stand in for the page (no block fetch)? Its edit time must equal the page's,
 * it must have been read after that minute was over, and, when `maxAgeMs` is given (full runs),
 * it must be younger than that so pages are still re-read now and then (synced blocks, files).
 */
export function canReuseIndexed(
  doc: { sourceUpdatedAt: Date | null; indexedAt: Date | null } | null,
  lastEdited: string,
  now: number,
  maxAgeMs?: number
): boolean {
  if (!doc?.sourceUpdatedAt || !doc.indexedAt) return false;
  const edited = Date.parse(lastEdited);
  if (Number.isNaN(edited) || doc.sourceUpdatedAt.getTime() !== edited) return false;
  if (doc.indexedAt.getTime() < edited + NOTION_EDIT_PRECISION_MS) return false;
  return maxAgeMs === undefined || now - doc.indexedAt.getTime() < maxAgeMs;
}

/** Ids of documents below `roots` in the parent chain (rows of a deleted database, sub-pages of a deleted page). */
export function collectDescendants(
  rows: Array<{ externalId: string; parentId: string | null; containerIds: string[] }>,
  roots: string[]
): string[] {
  const norm = (v: string) => v.replace(/-/g, "").toLowerCase();
  const gone = new Set(roots.map(norm));
  const out = new Set<string>();
  let changed = true;
  while (changed) {
    changed = false;
    for (const row of rows) {
      const id = norm(row.externalId);
      if (gone.has(id)) continue;
      const parents = [row.parentId, ...row.containerIds].filter((p): p is string => Boolean(p)).map(norm);
      if (parents.some(p => gone.has(p))) {
        gone.add(id);
        out.add(row.externalId);
        changed = true;
      }
    }
  }
  return [...out];
}
