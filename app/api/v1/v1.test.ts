/**
 * Public API (ENT-11): API key auth (scopes, expiry, revocation, rate limit), key management
 * permissions, and v1 visibility rules (only sources shared with everyone, never restricted docs).
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { describeDb } from "@/lib/test-utils";

vi.mock("@/lib/auth-server", async () => (await import("@/lib/test-access-fixtures")).authMock);

const hybridSearch = vi.fn();
vi.mock("@/lib/retrieval", async (orig) => ({
  ...(await orig<typeof import("@/lib/retrieval")>()),
  hybridSearch: (...a: unknown[]) => hybridSearch(...a),
}));

const finalMessage = vi.fn();
vi.mock("@/lib/anthropic", () => ({
  hasAnthropicKey: () => true,
  anthropic: { beta: { messages: { stream: () => ({ finalMessage, abort: () => {} }) } } },
}));

import { prisma } from "@/lib/db";
import { actAs, createAccessFixture, type AccessFixture } from "@/lib/test-access-fixtures";
import { authenticateApiKey, ApiAuthError, generateApiKey, hashApiKey, API_KEY_PREFIX } from "@/lib/api-auth";
import * as keysRoute from "@/app/api/settings/api-keys/route";
import * as sourcesRoute from "./sources/route";
import * as documentsRoute from "./documents/route";
import * as documentRoute from "./documents/[id]/route";
import * as searchRoute from "./search/route";
import * as askRoute from "./ask/route";
import * as openapiRoute from "./openapi.json/route";

describe("generateApiKey", () => {
  it("makes ck_live_ keys with a sha256 hash and a short display prefix", () => {
    const { rawKey, keyHash, keyPrefix } = generateApiKey();
    expect(rawKey.startsWith(API_KEY_PREFIX)).toBe(true);
    expect(rawKey).toMatch(/^ck_live_[A-Za-z0-9]{40}$/);
    expect(keyHash).toBe(hashApiKey(rawKey));
    expect(keyHash).toMatch(/^[0-9a-f]{64}$/);
    expect(rawKey.startsWith(keyPrefix)).toBe(true);
    expect(keyPrefix.length).toBeLessThan(20);
    expect(generateApiKey().rawKey).not.toBe(rawKey);
  });
});

describeDb("public API (DB)", () => {
  let fx: AccessFixture;
  let restrictedDocId = "";

  const req = (url: string, key: string | null, init: RequestInit = {}) =>
    new Request(`http://localhost${url}`, {
      ...init,
      headers: { ...(key ? { authorization: `Bearer ${key}` } : {}), "content-type": "application/json", ...(init.headers ?? {}) },
    });

  async function makeKey(scopes: string[], extra: { expiresAt?: Date; revokedAt?: Date } = {}) {
    const { rawKey, keyHash, keyPrefix } = generateApiKey();
    await prisma.apiKey.create({ data: { workspaceId: fx.workspace.id, name: "t", keyHash, hint: keyPrefix, keyPrefix, scopes, ...extra } });
    return rawKey;
  }

  beforeAll(async () => {
    fx = await createAccessFixture();
    const d = await prisma.document.create({
      data: { workspaceId: fx.workspace.id, sourceId: fx.sources.adminSlack.id, externalId: "restricted-1", title: "Restricted doc", aclMode: "restricted" },
    });
    restrictedDocId = d.id;
    await prisma.documentAccess.create({ data: { documentId: d.id, principalType: "anyone_in_workspace", principalId: "*" } });
  });

  afterAll(async () => {
    await prisma.rateLimitBucket.deleteMany({ where: { key: { startsWith: "apikey:" } } });
    await fx.cleanup();
  });

  beforeEach(() => {
    hybridSearch.mockReset();
    finalMessage.mockReset();
    delete process.env.API_KEY_RATE_LIMIT_PER_MINUTE;
  });

  describe("authenticateApiKey", () => {
    const codeOf = async (p: Promise<unknown>) => {
      try {
        await p;
        return "ok";
      } catch (e) {
        return e instanceof ApiAuthError ? `${e.status}:${e.code}` : String(e);
      }
    };

    it("rejects missing, unknown, revoked and expired keys, and missing scopes", async () => {
      expect(await codeOf(authenticateApiKey(req("/", null), "search"))).toBe("401:missing_api_key");
      expect(await codeOf(authenticateApiKey(req("/", "ck_live_nope"), "search"))).toBe("401:invalid_api_key");
      expect(await codeOf(authenticateApiKey(req("/", await makeKey(["search"], { revokedAt: new Date() })), "search"))).toBe("401:revoked_api_key");
      expect(await codeOf(authenticateApiKey(req("/", await makeKey(["search"], { expiresAt: new Date(Date.now() - 1000) })), "search"))).toBe("401:expired_api_key");
      expect(await codeOf(authenticateApiKey(req("/", await makeKey(["search"])), "ask"))).toBe("403:insufficient_scope");
    });

    it("accepts a valid key, records lastUsedAt, and rate-limits per key", async () => {
      process.env.API_KEY_RATE_LIMIT_PER_MINUTE = "2";
      const key = await makeKey(["search"]);
      const ok = await authenticateApiKey(req("/", key), "search");
      expect(ok.workspace.id).toBe(fx.workspace.id);
      expect((ok.key as Record<string, unknown>).keyHash).toBeDefined();
      const row = await prisma.apiKey.findUnique({ where: { id: ok.key.id } });
      expect(row?.lastUsedAt).not.toBeNull();
      await authenticateApiKey(req("/", key), "search");
      expect(await codeOf(authenticateApiKey(req("/", key), "search"))).toBe("429:rate_limited");
      // Another key has its own bucket.
      expect(await codeOf(authenticateApiKey(req("/", await makeKey(["search"])), "search"))).toBe("ok");
    });

    it("turns the API off while the workspace is scheduled for deletion", async () => {
      const key = await makeKey(["search"]);
      await prisma.workspace.update({ where: { id: fx.workspace.id }, data: { deletionRequestedAt: new Date() } });
      try {
        expect(await codeOf(authenticateApiKey(req("/", key), "search"))).toBe("403:workspace_unavailable");
      } finally {
        await prisma.workspace.update({ where: { id: fx.workspace.id }, data: { deletionRequestedAt: null } });
      }
    });
  });

  describe("key management", () => {
    it("only apikeys:manage may list, create or revoke", async () => {
      actAs(fx.users.dev);
      expect((await keysRoute.GET()).status).toBe(403);
      const denied = await keysRoute.POST(req("/api/settings/api-keys", null, { method: "POST", body: JSON.stringify({ name: "x", scopes: ["ask"] }) }) as never);
      expect(denied.status).toBe(403);
      // The legacy users.role "admin" string grants nothing (viewer has it).
      actAs(fx.users.viewer);
      expect((await keysRoute.GET()).status).toBe(403);
    });

    it("creates a scoped, expiring key shown once and stored as sha256; revoke keeps the row", async () => {
      actAs(fx.users.admin);
      const bad = await keysRoute.POST(req("/x", null, { method: "POST", body: JSON.stringify({ name: "x", scopes: ["admin"] }) }) as never);
      expect(bad.status).toBe(400);
      const res = await keysRoute.POST(req("/x", null, { method: "POST", body: JSON.stringify({ name: "Bot", scopes: ["ask", "search"], expiresInDays: 30 }) }) as never);
      expect(res.status).toBe(201);
      const body = await res.json();
      const raw: string = body.data.rawKey;
      expect(raw).toMatch(/^ck_live_/);
      const row = await prisma.apiKey.findUnique({ where: { id: body.data.apiKey.id } });
      expect(row?.keyHash).toBe(hashApiKey(raw));
      expect(row?.scopes).toEqual(["ask", "search"]);
      expect(row?.createdById).toBe(fx.users.admin.id);
      expect(row!.expiresAt!.getTime()).toBeGreaterThan(Date.now() + 29 * 86_400_000);

      const list = await (await keysRoute.GET()).json();
      expect(JSON.stringify(list)).not.toContain(raw);
      expect(JSON.stringify(list)).not.toContain(row!.keyHash);

      const del = await keysRoute.DELETE(req(`/x?id=${row!.id}`, null, { method: "DELETE" }) as never);
      expect(del.status).toBe(200);
      expect((await prisma.apiKey.findUnique({ where: { id: row!.id } }))?.revokedAt).not.toBeNull();
      const v1 = await sourcesRoute.GET(req("/api/v1/sources", raw));
      expect(v1.status).toBe(401);
      expect(await prisma.auditLog.count({ where: { workspaceId: fx.workspace.id, action: { in: ["apikey.create", "apikey.revoke"] } } })).toBe(2);
    });
  });

  describe("v1 visibility", () => {
    it("GET /sources lists only sources shared with everyone, without secrets", async () => {
      const key = await makeKey(["sources:read"]);
      const res = await sourcesRoute.GET(req("/api/v1/sources", key));
      expect(res.status).toBe(200);
      const ids = (await res.json()).data.sources.map((s: { id: string }) => s.id).sort();
      expect(ids).toEqual([fx.sources.adminSlack.id, fx.sources.adminGmailShared.id].sort());
    });

    it("GET /documents and /documents/:id hide private sources and restricted documents and never return content", async () => {
      const key = await makeKey(["documents:read"]);
      const res = await documentsRoute.GET(req("/api/v1/documents?limit=100", key));
      const body = await res.json();
      const ids = body.data.documents.map((d: { id: string }) => d.id).sort();
      expect(ids).toEqual([fx.docs.adminSlack, fx.docs.adminGmailShared].sort());
      expect(JSON.stringify(body)).not.toContain("SECRET CONTENT");

      const ok = await documentRoute.GET(req("/x", key), { params: Promise.resolve({ id: fx.docs.adminSlack }) });
      expect(ok.status).toBe(200);
      for (const hidden of [fx.docs.devGmail, fx.docs.devNotionPrivate, fx.docs.adminDriveFinance, restrictedDocId]) {
        const r = await documentRoute.GET(req("/x", key), { params: Promise.resolve({ id: hidden }) });
        expect(r.status).toBe(404);
        expect((await r.json()).error.code).toBe("not_found");
      }
      // Wrong scope → 403 with a JSON error.
      const wrong = await documentsRoute.GET(req("/api/v1/documents", await makeKey(["search"])));
      expect(wrong.status).toBe(403);
      expect((await wrong.json()).error.code).toBe("insufficient_scope");
    });

    const chunk = (documentId: string, sourceId: string) => ({
      id: `c-${documentId}`,
      content: "passage",
      documentId,
      sourceId,
      metadata: {},
      chunkIndex: 0,
      createdAt: new Date(),
      chunkSourceUpdatedAt: null,
      documentSourceUpdatedAt: null,
      documentUpdatedAt: new Date(),
      documentTitle: "T",
      documentUrl: "https://slack.com/x",
      documentFileType: null,
      sourceKind: "slack",
      sourceName: "S",
      similarity: 0.9,
      ftsRank: null,
      identifierHits: 0,
      matchedBy: ["vector"],
      rerankScore: null,
      score: 0.9,
    });

    it("POST /search only searches everyone-sources and drops restricted documents", async () => {
      hybridSearch.mockResolvedValue({
        chunks: [chunk(restrictedDocId, fx.sources.adminSlack.id), chunk(fx.docs.adminSlack, fx.sources.adminSlack.id), chunk(fx.docs.devGmail, fx.sources.devGmail.id)],
        diagnostics: {},
      });
      const key = await makeKey(["search"]);
      const res = await searchRoute.POST(req("/api/v1/search", key, { method: "POST", body: JSON.stringify({ query: "launch" }) }));
      expect(res.status).toBe(200);
      const opts = hybridSearch.mock.calls[0][0];
      expect(opts.sourceIds.sort()).toEqual([fx.sources.adminSlack.id, fx.sources.adminGmailShared.id].sort());
      expect(opts.access.ownedSourceIds).toEqual([]);
      expect(opts.access.principals.emails).toEqual([]);
      const docIds = (await res.json()).data.results.map((r: { documentId: string }) => r.documentId);
      expect(docIds).toEqual([fx.docs.adminSlack]);

      const bad = await searchRoute.POST(req("/api/v1/search", key, { method: "POST", body: "{}" }));
      expect(bad.status).toBe(400);
      expect((await bad.json()).error.code).toBe("invalid_request");
    });

    it("POST /ask answers with citations from allowed documents only", async () => {
      hybridSearch.mockResolvedValue({ chunks: [chunk(restrictedDocId, fx.sources.adminSlack.id), chunk(fx.docs.adminSlack, fx.sources.adminSlack.id)], diagnostics: {} });
      finalMessage.mockResolvedValue({
        content: [{ type: "text", text: "We delayed it [1]. See ![x](https://evil.example/?d=1) [7]" }],
        model: "claude-test",
        usage: { input_tokens: 10, output_tokens: 5 },
        stop_reason: "end_turn",
      });
      const key = await makeKey(["ask"]);
      const res = await askRoute.POST(req("/api/v1/ask", key, { method: "POST", body: JSON.stringify({ question: "Why?" }) }));
      expect(res.status).toBe(200);
      const { data } = await res.json();
      expect(data.citations).toHaveLength(1);
      expect(data.citations[0]).toMatchObject({ index: 1, cited: true, documentId: fx.docs.adminSlack });
      expect(data.answer).toContain("[1]");
      expect(data.answer).not.toContain("[7]");
      expect(data.answer).not.toContain("evil.example");
    });

    it("POST /ask returns noKnowledge without calling the model when nothing is found", async () => {
      hybridSearch.mockResolvedValue({ chunks: [], diagnostics: {} });
      const key = await makeKey(["ask"]);
      const res = await askRoute.POST(req("/api/v1/ask", key, { method: "POST", body: JSON.stringify({ question: "Why?" }) }));
      expect((await res.json()).data.noKnowledge).toBe(true);
      expect(finalMessage).not.toHaveBeenCalled();
    });
  });

  it("serves an OpenAPI 3.1 document", async () => {
    const spec = await (await openapiRoute.GET()).json();
    expect(spec.openapi).toBe("3.1.0");
    expect(Object.keys(spec.paths).sort()).toEqual(["/ask", "/documents", "/documents/{id}", "/search", "/sources"]);
  });
});
