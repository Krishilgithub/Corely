import { afterAll, beforeAll, beforeEach, expect, it, vi } from "vitest";

const embed = vi.fn();
vi.mock("@/lib/embeddings", async importOriginal => {
  const actual = await importOriginal<typeof import("@/lib/embeddings")>();
  return { ...actual, generateEmbeddings: (...args: unknown[]) => embed(...args) };
});

import { randomUUID } from "node:crypto";
import { describeDb } from "@/lib/test-utils";
import { prisma } from "@/lib/db";
import { createWorkspaceFixture, deleteWorkspaceFixture } from "@/lib/jobs/test-fixtures";
import { startSyncRun, finishSyncRun, type SyncTrigger } from "@/modules/sources/pipeline";
import { runNotionSync, type NotionApi, type NotionCursor } from "./notion";
import type { NotionObject } from "./notion-blocks";
import { appendPending, SyncBudget } from "./slack-notion-state";

const fakeVectors = async (texts: string[]) => texts.map(() => Array.from({ length: 1536 }, (_, j) => (j === 0 ? 1 : 0.001)));
const rt = (text: string) => [{ type: "text", plain_text: text }];
const para = (text: string) => ({ object: "block", id: randomUUID(), type: "paragraph", has_children: false, paragraph: { rich_text: rt(text) } });

class FakeNotion implements NotionApi {
  pages = new Map<string, NotionObject>();
  rows = new Map<string, NotionObject>();
  blocks = new Map<string, unknown[]>();
  listed: string[] = [];
  constructor(readonly dataSourceId: string, readonly databaseId: string, readonly databaseParent: string) {}

  async search({ filter, newestFirst }: { filter: "page" | "data_source"; newestFirst?: boolean }) {
    if (filter === "data_source") {
      return { results: [{ object: "data_source", id: this.dataSourceId, in_trash: false }], has_more: false, next_cursor: null };
    }
    const all = [...this.pages.values(), ...this.rows.values()];
    if (newestFirst) all.sort((a, b) => Date.parse(String(b.last_edited_time)) - Date.parse(String(a.last_edited_time)));
    // Two pages of results to exercise cursors.
    return { results: all, has_more: false, next_cursor: null };
  }
  async retrievePage(id: string) {
    return this.pages.get(id) ?? this.rows.get(id) ?? null;
  }
  async listChildren(blockId: string) {
    this.listed.push(blockId);
    return { results: this.blocks.get(blockId) ?? [], has_more: false, next_cursor: null };
  }
  async queryDataSource(id: string, { editedSince }: { startCursor?: string; editedSince?: string }) {
    const rows = id === this.dataSourceId ? [...this.rows.values()] : [];
    const results = editedSince ? rows.filter(r => Date.parse(String(r.last_edited_time)) >= Date.parse(editedSince)) : rows;
    return { results, has_more: false, next_cursor: null };
  }
  async retrieveDataSource(id: string) {
    if (id !== this.dataSourceId) return null;
    return {
      object: "data_source", id, title: rt("Tasks"),
      parent: { type: "database_id", database_id: this.databaseId },
      database_parent: { type: "page_id", page_id: this.databaseParent },
    };
  }
  async retrieveDatabase(id: string) {
    return id === this.databaseId ? { object: "database", id, data_sources: [{ id: this.dataSourceId, name: "Tasks" }] } : null;
  }
}

function page(id: string, title: string, edited: string, parent: NotionObject, extra: NotionObject = {}): NotionObject {
  return {
    object: "page", id, url: `https://www.notion.so/${id.replace(/-/g, "")}`, created_time: "2026-01-01T00:00:00.000Z",
    last_edited_time: edited, in_trash: false, archived: false, parent,
    properties: { title: { type: "title", title: rt(title) }, ...extra },
  };
}

describeDb("Notion connector (Postgres, Notion API and embeddings mocked)", () => {
  let fx: Awaited<ReturnType<typeof createWorkspaceFixture>>;
  const P1 = randomUUID(), P2 = randomUUID(), P3 = randomUUID(), R1 = randomUUID(), R2 = randomUUID();
  const DS = randomUUID(), DB = randomUUID();
  const notion = new FakeNotion(DS, DB, P1);
  const fileUrl = "https://prod-files-secure.s3.us-west-2.amazonaws.com/ws/notes.txt?X-Amz-Signature=abc";

  beforeAll(async () => {
    fx = await createWorkspaceFixture("notion");
    await prisma.source.update({ where: { id: fx.source.id }, data: { accessToken: "placeholder", config: { notionWorkspaceId: "nws-1", workspaceName: "Acme" } } });
    notion.pages.set(P1, page(P1, "Roadmap", "2026-11-01T10:00:00.000Z", { type: "workspace", workspace: true }));
    notion.pages.set(P2, page(P2, "Q3 launch", "2026-11-02T10:00:00.000Z", { type: "page_id", page_id: P1 }));
    notion.pages.set(P3, page(P3, "Empty", "2026-11-02T10:00:00.000Z", { type: "workspace", workspace: true }));
    const rowParent = { type: "data_source_id", data_source_id: DS, database_id: DB };
    notion.rows.set(R1, page(R1, "Fix login", "2026-11-03T10:00:00.000Z", rowParent, { Status: { type: "status", status: { name: "Done" } } }));
    notion.rows.set(R2, page(R2, "Write docs", "2026-11-03T10:00:00.000Z", rowParent, { Status: { type: "status", status: { name: "Todo" } } }));
    notion.blocks.set(P1, [
      para("Our plan for the year."),
      { object: "block", id: randomUUID(), type: "file", has_children: false, file: { type: "file", file: { url: fileUrl, expiry_time: "x" }, caption: [], name: "notes.txt" } },
    ]);
    notion.blocks.set(P2, [para("Launch on Sept 1.")]);
    notion.blocks.set(R1, [para("Root cause: expired cookie.")]);
    vi.stubGlobal("fetch", vi.fn(async (url: string | URL) =>
      String(url) === fileUrl ? new Response("Budget is 2M USD.", { status: 200, headers: { "content-type": "text/plain" } }) : new Response("", { status: 404 })
    ));
  });
  afterAll(async () => {
    vi.unstubAllGlobals();
    await deleteWorkspaceFixture(fx.workspace.id);
  });
  beforeEach(() => {
    embed.mockReset();
    embed.mockImplementation(fakeVectors);
    notion.listed = [];
  });

  async function run(trigger: SyncTrigger, hint?: unknown) {
    const syncRun = await startSyncRun({ sourceId: fx.source.id, trigger });
    const result = await runNotionSync(fx.source.id, { runId: syncRun.id, trigger, hint }, { api: notion, budget: new SyncBudget(10 * 60_000) });
    await finishSyncRun(syncRun.id, { status: "succeeded" });
    return result;
  }
  const docs = () => prisma.document.findMany({ where: { sourceId: fx.source.id }, orderBy: { title: "asc" } });

  it("full sync: pages, database rows (data sources API) with properties, file text, parents and edit times", async () => {
    expect(await run("connect")).toBeUndefined();
    const all = await docs();
    expect(all.map(d => d.title)).toEqual(["Fix login", "Q3 launch", "Roadmap", "Write docs"]); // the empty page is skipped

    const roadmap = all.find(d => d.externalId === P1)!;
    expect(roadmap.rawContent).toContain("Our plan for the year.");
    expect(roadmap.rawContent).toContain("## Attachment: notes.txt\n\nBudget is 2M USD.");
    expect(roadmap.sourceUpdatedAt?.toISOString()).toBe("2026-11-01T10:00:00.000Z");
    expect(roadmap.aclMode).toBe("source");
    expect(roadmap.metadata).toMatchObject({ provider: "notion", parentType: "workspace", notionWorkspaceId: "nws-1" });

    const row = all.find(d => d.externalId === R1)!;
    expect(row.rawContent).toContain("Status: Done");
    expect(row.rawContent).toContain("Root cause: expired cookie.");
    // Rows hang under the page the database sits on, so project page scopes include them.
    expect(row.metadata).toMatchObject({ parentId: P1, dataSourceId: DS, databaseId: DB, databaseTitle: "Tasks" });

    const cursor = (await prisma.source.findUniqueOrThrow({ where: { id: fx.source.id } })).syncCursor as NotionCursor;
    expect(cursor.lastFullAt).toBeTruthy();
    expect(cursor.lastEditedCursor).toBe("2026-11-03T10:00:00.000Z");
  });

  it("incremental sync re-reads only pages edited since the cursor", async () => {
    notion.pages.set(P2, { ...notion.pages.get(P2)!, last_edited_time: "2026-11-10T10:00:00.000Z" });
    notion.blocks.set(P2, [para("Launch moved to Oct 1.")]);
    await run("schedule");
    expect(notion.listed).toEqual([P2]);
    const p2 = await prisma.document.findUniqueOrThrow({ where: { sourceId_externalId: { sourceId: fx.source.id, externalId: P2 } } });
    expect(p2.rawContent).toContain("Oct 1");
    const cursor = (await prisma.source.findUniqueOrThrow({ where: { id: fx.source.id } })).syncCursor as NotionCursor;
    expect(cursor.lastEditedCursor).toBe("2026-11-10T10:00:00.000Z");
  });

  it("a full run skips unchanged pages and purges rows that were deleted or unshared", async () => {
    notion.rows.delete(R2);
    await run("manual", { full: true });
    // Nothing changed: no block fetches, except the title-only page (it has no stored copy to reuse).
    expect(notion.listed).toEqual([P3]);
    expect(embed).not.toHaveBeenCalled();
    expect((await docs()).map(d => d.externalId)).not.toContain(R2);
    expect((await docs())).toHaveLength(3);
  });

  it("webhook work: a deleted page removes it and everything below it", async () => {
    notion.pages.delete(P1);
    await appendPending([fx.source.id], [{ k: "page_deleted", id: P1 }]);
    await run("webhook");
    expect(await docs()).toHaveLength(0); // P2 (sub-page) and R1 (row of a database on P1) go too
  });

  it("webhook work: a page that comes back is re-read", async () => {
    notion.pages.set(P1, page(P1, "Roadmap", "2026-11-20T10:00:00.000Z", { type: "workspace", workspace: true }));
    await appendPending([fx.source.id], [{ k: "page", id: P1 }]);
    await run("webhook");
    expect((await docs()).map(d => d.externalId)).toEqual([P1]);
  });
});
