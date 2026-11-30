import { describe, expect, it, vi } from "vitest";
import {
  blockText,
  canReuseIndexed,
  collectDescendants,
  collectFiles,
  fetchBlockTree,
  incrementalThreshold,
  isFullRunDue,
  isOlderThan,
  laterIso,
  pageTitle,
  parentInfo,
  propertiesToText,
  renderBlocks,
  type ChildPage,
} from "./notion-blocks";
import { notionEventToPending } from "./notion-webhooks";

const rt = (text: string) => [{ type: "text", plain_text: text }];
const block = (id: string, type: string, content: Record<string, unknown>, hasChildren = false) => ({
  object: "block",
  id,
  type,
  has_children: hasChildren,
  [type]: content,
});

describe("Notion block tree → text", () => {
  // root page children, keyed by parent id
  const tree: Record<string, unknown[]> = {
    page: [
      block("h", "heading_1", { rich_text: rt("Launch plan") }),
      block("p", "paragraph", { rich_text: rt("We launch in Q3.") }),
      block("t", "toggle", { rich_text: rt("Risks") }, true),
      block("c", "callout", { rich_text: rt("Legal must sign off"), icon: { type: "emoji", emoji: "⚠️" } }),
      block("tbl", "table", { table_width: 2, has_column_header: true }, true),
      block("cp", "child_page", { title: "Appendix" }, true),
      block("sb", "synced_block", { synced_from: { type: "block_id", block_id: "orig" } }, true),
      block("f", "pdf", { type: "file", file: { url: "https://prod-files-secure.s3.us-west-2.amazonaws.com/x/spec.pdf?sig=1" }, caption: rt("Spec"), name: "spec.pdf" }),
      block("e", "file", { type: "external", external: { url: "https://example.com/a.docx" }, caption: [], name: "a.docx" }),
      block("todo", "to_do", { rich_text: rt("Book venue"), checked: true }),
      block("code", "code", { rich_text: rt("npm run launch"), language: "bash" }),
      block("x", "heading_4", { rich_text: rt("Newer heading type") }),
    ],
    t: [block("t1", "bulleted_list_item", { rich_text: rt("Supplier delay") })],
    tbl: [
      block("r1", "table_row", { cells: [rt("Owner"), rt("Task")] }),
      block("r2", "table_row", { cells: [rt("Ana"), rt("PR | press")] }),
    ],
    orig: [block("o1", "paragraph", { rich_text: rt("Synced content") })],
    cp: [block("never", "paragraph", { rich_text: rt("child page body is its own document") })],
  };

  const lister = vi.fn(async (id: string, cursor: string | undefined): Promise<ChildPage> => {
    const all = tree[id] ?? [];
    // two pages for the root, to exercise pagination
    if (id === "page" && !cursor) return { results: all.slice(0, 3), has_more: true, next_cursor: "c2" };
    if (id === "page") return { results: all.slice(3), has_more: false, next_cursor: null };
    return { results: all, has_more: false, next_cursor: null };
  });

  it("renders headings, toggles with children, callouts, tables, synced blocks, to-dos and code", async () => {
    const nodes = await fetchBlockTree(lister, "page");
    const text = renderBlocks(nodes);
    expect(text).toContain("# Launch plan");
    expect(text).toContain("We launch in Q3.");
    expect(text).toContain("▸ Risks\n  - Supplier delay");
    expect(text).toContain("⚠️ Legal must sign off");
    expect(text).toContain("| Owner | Task |\n| --- | --- |\n| Ana | PR \\| press |");
    expect(text).toContain("[Sub-page: Appendix]");
    expect(text).toContain("Synced content");
    expect(text).toContain("[PDF: spec.pdf] Spec");
    expect(text).toContain("- [x] Book venue");
    expect(text).toContain("```bash\nnpm run launch\n```");
    expect(text).toContain("### Newer heading type");
    expect(text).not.toContain("child page body");
    expect(lister).not.toHaveBeenCalledWith("cp", expect.anything());
    expect(lister).toHaveBeenCalledWith("orig", undefined);
  });

  it("collects file and PDF blocks with how they are hosted", async () => {
    const files = collectFiles(await fetchBlockTree(lister, "page"));
    expect(files.map(f => [f.name, f.hosting])).toEqual([
      ["spec.pdf", "file"],
      ["a.docx", "external"],
    ]);
  });

  it("skips a nested child list it may not read, but fails on the root", async () => {
    const failing = async (id: string): Promise<ChildPage> => {
      if (id === "orig") throw Object.assign(new Error("not shared"), { status: 404 });
      return { results: id === "root" ? [block("sb", "synced_block", { synced_from: { block_id: "orig" } }, true)] : [], has_more: false, next_cursor: null };
    };
    await expect(fetchBlockTree(failing, "root")).resolves.toHaveLength(1);
    await expect(fetchBlockTree(failing, "orig")).rejects.toThrow("not shared");
  });

  it("returns empty text for structural blocks", () => {
    expect(blockText(block("d", "column_list", {}))).toBe("");
    expect(blockText(block("d", "divider", {}))).toBe("---");
  });
});

describe("Notion pages and properties", () => {
  const row = {
    object: "page",
    id: "row-1",
    parent: { type: "data_source_id", data_source_id: "ds-1", database_id: "db-1" },
    properties: {
      Name: { type: "title", title: rt("Fix login") },
      Status: { type: "status", status: { name: "Done" } },
      Tags: { type: "multi_select", multi_select: [{ name: "auth" }, { name: "p1" }] },
      Due: { type: "date", date: { start: "2026-12-01", end: null } },
      Owner: { type: "people", people: [{ object: "user", name: "Ana" }] },
      Points: { type: "number", number: 3 },
      Done: { type: "checkbox", checkbox: true },
      Score: { type: "formula", formula: { type: "number", number: 42 } },
      Ticket: { type: "unique_id", unique_id: { prefix: "ENG", number: 12 } },
      Empty: { type: "rich_text", rich_text: [] },
      Related: { type: "relation", relation: [{ id: "a" }, { id: "b" }] },
    },
  };

  it("reads the title and renders non-empty properties", () => {
    expect(pageTitle(row)).toBe("Fix login");
    expect(pageTitle({ properties: {} })).toBe("Untitled");
    expect(propertiesToText(row).split("\n")).toEqual([
      "Status: Done",
      "Tags: auth, p1",
      "Due: 2026-12-01",
      "Owner: Ana",
      "Points: 3",
      "Done: Yes",
      "Score: 42",
      "Ticket: ENG-12",
      "Related: 2 linked pages",
    ]);
  });

  it("reads the parent of rows and pages", () => {
    expect(parentInfo(row)).toEqual({ type: "data_source_id", id: "ds-1", dataSourceId: "ds-1", databaseId: "db-1" });
    expect(parentInfo({ parent: { type: "workspace", workspace: true } })).toEqual({ type: "workspace", id: null, dataSourceId: null, databaseId: null });
  });
});

describe("Notion cursor rules", () => {
  it("overlaps incremental windows by the margin and stops at older pages", () => {
    const threshold = incrementalThreshold("2026-11-29T10:00:00.000Z")!;
    expect(threshold.toISOString()).toBe("2026-11-29T09:55:00.000Z");
    expect(isOlderThan("2026-11-29T09:56:00.000Z", threshold)).toBe(false);
    expect(isOlderThan("2026-11-29T09:54:00.000Z", threshold)).toBe(true);
    expect(incrementalThreshold(undefined)).toBeNull();
    expect(laterIso("2026-11-29T10:00:00.000Z", "2026-11-29T09:00:00.000Z")).toBe("2026-11-29T10:00:00.000Z");
    expect(laterIso(undefined, "2026-11-29T09:00:00.000Z")).toBe("2026-11-29T09:00:00.000Z");
  });

  it("runs a full listing on connect, when forced, the first time and when the last one is old", () => {
    const now = Date.parse("2026-11-29T10:00:00Z");
    const day = 24 * 3_600_000;
    expect(isFullRunDue({ trigger: "connect", lastFullAt: "2026-11-29T09:00:00Z", now, everyMs: day })).toBe(true);
    expect(isFullRunDue({ trigger: "schedule", lastFullAt: undefined, now, everyMs: day })).toBe(true);
    expect(isFullRunDue({ trigger: "schedule", lastFullAt: "2026-11-29T09:00:00Z", now, everyMs: day })).toBe(false);
    expect(isFullRunDue({ trigger: "schedule", lastFullAt: "2026-11-28T09:00:00Z", now, everyMs: day })).toBe(true);
    expect(isFullRunDue({ trigger: "schedule", lastFullAt: "2026-11-29T09:00:00Z", now, everyMs: day, force: true })).toBe(true);
  });

  it("reuses an indexed copy only when the edit time matches and it is recent", () => {
    const now = Date.parse("2026-11-29T10:00:00Z");
    const doc = { sourceUpdatedAt: new Date("2026-11-20T08:00:00Z"), indexedAt: new Date("2026-11-28T08:00:00Z") };
    expect(canReuseIndexed(doc, "2026-11-20T08:00:00.000Z", now, 7 * 86_400_000)).toBe(true);
    expect(canReuseIndexed(doc, "2026-11-21T08:00:00.000Z", now, 7 * 86_400_000)).toBe(false);
    expect(canReuseIndexed(doc, "2026-11-20T08:00:00.000Z", now, 3_600_000)).toBe(false);
    expect(canReuseIndexed(null, "2026-11-20T08:00:00.000Z", now, 7 * 86_400_000)).toBe(false);
    // No age limit (incremental overlap window): unchanged copies are reused.
    expect(canReuseIndexed(doc, "2026-11-20T08:00:00.000Z", now)).toBe(true);
    // Read within the edit minute: a later edit in the same minute keeps the same time, so re-read.
    const early = { sourceUpdatedAt: new Date("2026-11-20T08:00:00Z"), indexedAt: new Date("2026-11-20T08:00:30Z") };
    expect(canReuseIndexed(early, "2026-11-20T08:00:00.000Z", now)).toBe(false);
  });

  it("finds everything below deleted pages and databases", () => {
    const rows = [
      { externalId: "aaaa-1", parentId: null, containerIds: [] },
      { externalId: "bbbb-2", parentId: "aaaa1", containerIds: [] }, // dashes are ignored
      { externalId: "cccc-3", parentId: "bbbb-2", containerIds: [] },
      { externalId: "row-1", parentId: "zzzz", containerIds: ["ds-9", "db-9"] },
      { externalId: "other", parentId: null, containerIds: [] },
    ];
    expect(collectDescendants(rows, ["aaaa-1"]).sort()).toEqual(["bbbb-2", "cccc-3"]);
    expect(collectDescendants(rows, ["db-9"])).toEqual(["row-1"]);
  });
});

describe("Notion webhook events → work", () => {
  const id = "1f2e3d4c-0000-4000-8000-123456789abc";
  it("maps page updates, deletions and database changes", () => {
    expect(notionEventToPending({ type: "page.content_updated", entity: { id, type: "page" } })).toEqual({ items: [{ k: "page", id }], deleteNow: [] });
    expect(notionEventToPending({ type: "page.moved", entity: { id } }).items).toEqual([{ k: "page", id }]);
    expect(notionEventToPending({ type: "page.deleted", entity: { id } })).toEqual({ items: [{ k: "page_deleted", id }], deleteNow: [id] });
    expect(notionEventToPending({ type: "data_source.content_updated", timestamp: "2026-11-29T10:00:00.000Z", entity: { id } }).items).toEqual([
      { k: "data_source", id, t: "2026-11-29T10:00:00.000Z" },
    ]);
    expect(notionEventToPending({ type: "database.deleted", entity: { id } }).items).toEqual([{ k: "container_deleted", id }]);
  });

  it("ignores events with nothing to index and malformed ids", () => {
    for (const type of ["comment.created", "page.locked", "view.updated", "file_upload.completed"]) {
      expect(notionEventToPending({ type, entity: { id } }).items).toEqual([]);
    }
    expect(notionEventToPending({ type: "page.created", entity: { id: "../../etc" } }).items).toEqual([]);
    expect(notionEventToPending({ type: "page.created" }).items).toEqual([]);
  });
});
