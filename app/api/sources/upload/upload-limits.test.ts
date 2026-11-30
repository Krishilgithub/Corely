import { afterAll, beforeAll, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import { describeDb } from "@/lib/test-utils";
import { actAs, createAccessFixture, type AccessFixture } from "@/lib/test-access-fixtures";
import { prisma } from "@/lib/db";

vi.mock("@/lib/auth-server", async () => (await import("@/lib/test-access-fixtures")).authMock);
const pipeline = vi.hoisted(() => ({ upsertDocument: vi.fn(), deleteDocumentById: vi.fn() }));
vi.mock("@/modules/sources/pipeline", () => pipeline);

const { POST: upload } = await import("./route");

const form = (text = "quarterly plan text") => {
  const f = new FormData();
  f.set("file", new File([text], "plan.txt", { type: "text/plain" }));
  return new NextRequest("http://test/api/sources/upload", { method: "POST", body: f });
};

describeDb("POST /api/sources/upload plan limits (ENT-26, DB)", () => {
  let fx: AccessFixture;
  const saved = process.env.BILLING_ENFORCEMENT;

  beforeAll(async () => {
    process.env.BILLING_ENFORCEMENT = "on";
    fx = await createAccessFixture(); // a Free workspace that already has 6 sources (Free allows 5)
  });
  afterAll(async () => {
    process.env.BILLING_ENFORCEMENT = saved;
    await fx?.cleanup();
  });

  it("answers 402 with the plan message when the upload bucket would be a source over the limit", async () => {
    actAs(fx.users.dev);
    const res = await upload(form());
    expect(res.status).toBe(402);
    expect(((await res.json()) as { error: string }).error).toMatch(/connected sources/);
    expect(pipeline.upsertDocument).not.toHaveBeenCalled();
    expect(await prisma.source.count({ where: { workspaceId: fx.workspace.id, type: "manual_upload" } })).toBe(0);
  });

  it("uploads normally on a plan with room", async () => {
    await prisma.workspace.update({ where: { id: fx.workspace.id }, data: { plan: "business", seatLimit: 5 } });
    pipeline.upsertDocument.mockResolvedValueOnce({ documentId: crypto.randomUUID(), status: "indexed" });
    actAs(fx.users.dev);
    expect((await upload(form())).status).toBe(200);
  });
});
