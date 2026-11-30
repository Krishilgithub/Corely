import { afterAll, afterEach, beforeAll, expect, it } from "vitest";
import { randomBytes } from "node:crypto";
import { NextRequest } from "next/server";

process.env.ENCRYPTION_KEYS ||= `t1:${randomBytes(32).toString("base64")}`;

import { describeDb } from "@/lib/test-utils";
import { prisma } from "@/lib/db";
import { encrypt } from "@/lib/crypto";
import { createWorkspaceFixture, deleteWorkspaceFixture } from "@/lib/jobs/test-fixtures";
import { signGitHubPayload } from "@/modules/sources/connectors/github-webhooks";
import { POST } from "./route";

const SECRET = "per-source-secret-for-tests";

describeDb("POST /api/webhooks/github (Postgres)", () => {
  let fx: Awaited<ReturnType<typeof createWorkspaceFixture>>;
  const repository = { id: 9_000_001, full_name: "acme/core", default_branch: "main" };
  const original = process.env.GITHUB_WEBHOOK_SECRET;

  beforeAll(async () => {
    fx = await createWorkspaceFixture("github");
    await prisma.source.update({ where: { id: fx.source.id }, data: { config: { login: "octo", selectedRepos: [], webhookSecret: encrypt(SECRET) } } });
    delete process.env.GITHUB_WEBHOOK_SECRET;
  });
  afterEach(async () => {
    await prisma.job.deleteMany({ where: { workspaceId: fx.workspace.id } });
    await prisma.document.deleteMany({ where: { sourceId: fx.source.id } });
  });
  afterAll(async () => {
    process.env.GITHUB_WEBHOOK_SECRET = original;
    await deleteWorkspaceFixture(fx.workspace.id);
  });

  const req = (event: string, body: unknown, opts: { secret?: string; sid?: string | null } = {}) => {
    const raw = JSON.stringify(body);
    const sid = opts.sid === undefined ? fx.source.id : opts.sid;
    return new NextRequest(`http://test/api/webhooks/github${sid ? `?sid=${sid}` : ""}`, {
      method: "POST",
      body: raw,
      headers: { "x-github-event": event, "x-hub-signature-256": signGitHubPayload(raw, opts.secret ?? SECRET) },
    });
  };
  const addDoc = (externalId: string) =>
    prisma.document.create({ data: { workspaceId: fx.workspace.id, sourceId: fx.source.id, externalId, title: externalId } });
  const jobs = () => prisma.job.findMany({ where: { workspaceId: fx.workspace.id, type: "source.sync" } });

  it("rejects bad signatures, unknown sources and unconfigured shared secrets", async () => {
    const event = { action: "edited", repository, issue: { number: 1 } };
    expect((await POST(req("issues", event, { secret: "wrong" }))).status).toBe(401);
    expect((await POST(req("issues", event, { sid: "00000000-0000-4000-8000-000000000000" }))).status).toBe(401);
    expect((await POST(req("issues", event, { sid: "not-a-uuid" }))).status).toBe(401);
    expect((await POST(req("issues", event, { sid: null }))).status).toBe(503);
    expect(await jobs()).toHaveLength(0);
  });

  it("answers ping and deletes a deleted issue at once", async () => {
    expect((await POST(req("ping", { zen: "hi", repository }))).status).toBe(200);
    await addDoc("gh:9000001:issue:7");
    await addDoc("gh:9000001:issue:8");
    const res = await POST(req("issues", { action: "deleted", repository, issue: { number: 7 } }));
    expect((await res.json()).data.deleted).toBe(1);
    expect((await prisma.document.findMany({ where: { sourceId: fx.source.id } })).map(d => d.externalId)).toEqual(["gh:9000001:issue:8"]);
  });

  it("queues one debounced hinted sync and merges later hints into it", async () => {
    await POST(req("issues", { action: "edited", repository, issue: { number: 1 } }));
    await POST(req("pull_request", { action: "synchronize", repository, pull_request: { number: 2 } }));
    const queued = await jobs();
    expect(queued).toHaveLength(1);
    expect(queued[0].runAt.getTime()).toBeGreaterThan(Date.now());
    expect(queued[0].payload).toMatchObject({
      sourceId: fx.source.id,
      trigger: "webhook",
      hint: { provider: "github", repos: { "9000001": { issues: [1], prs: [2] } } },
    });
  });

  it("repository deleted removes all of its documents; repos outside the picker are ignored", async () => {
    await addDoc("gh:9000001:file:README.md");
    await addDoc("gh:9000001:pr:3");
    await addDoc("gh:42:issue:1");
    await POST(req("repository", { action: "deleted", repository }));
    expect((await prisma.document.findMany({ where: { sourceId: fx.source.id } })).map(d => d.externalId)).toEqual(["gh:42:issue:1"]);

    await prisma.source.update({ where: { id: fx.source.id }, data: { config: { login: "octo", selectedRepos: ["acme/other"], webhookSecret: encrypt(SECRET) } } });
    const res = await POST(req("issues", { action: "edited", repository, issue: { number: 1 } }));
    expect((await res.json()).data.sources).toBe(0);
    expect(await jobs()).toHaveLength(0);
    await prisma.source.update({ where: { id: fx.source.id }, data: { config: { login: "octo", selectedRepos: [], webhookSecret: encrypt(SECRET) } } });
  });

  it("shared-secret deliveries reach sources that synced the repository", async () => {
    process.env.GITHUB_WEBHOOK_SECRET = "shared-app-secret";
    try {
      await prisma.source.update({ where: { id: fx.source.id }, data: { syncCursor: { version: 2, repos: { "9000001": { fullName: "acme/core" } } } } });
      expect((await POST(req("issues", { action: "edited", repository, issue: { number: 4 } }, { sid: null, secret: "nope" }))).status).toBe(401);
      const res = await POST(req("issues", { action: "edited", repository, issue: { number: 4 } }, { sid: null, secret: "shared-app-secret" }));
      expect((await res.json()).data.sources).toBe(1);
      expect(await jobs()).toHaveLength(1);
    } finally {
      delete process.env.GITHUB_WEBHOOK_SECRET;
    }
  });
});
