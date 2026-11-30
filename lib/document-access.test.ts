import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { randomUUID } from "node:crypto";
import { NextRequest } from "next/server";
import { Prisma } from "@prisma/client";
import { describeDb } from "./test-utils";
import { derivePrincipals, emailDomain, normalizeEmail } from "./document-access";

vi.mock("@/lib/auth-server", async () => (await import("./test-access-fixtures")).authMock);

const DIM = 1536;
function vec(dims: number[], weights?: number[]): number[] {
  const v = new Array(DIM).fill(0);
  dims.forEach((d, i) => (v[d] = weights?.[i] ?? 1));
  const norm = Math.sqrt(v.reduce((s, x) => s + x * x, 0));
  return v.map((x) => x / norm);
}
vi.mock("@/lib/embeddings", () => ({
  EMBEDDING_MODEL: "text-embedding-3-small",
  generateEmbedding: vi.fn(async () => vec([0])),
}));

describe("derivePrincipals", () => {
  it("collects login email, verified emails, tool account emails, their domains and provider ids", () => {
    const p = derivePrincipals("u1", " Ana@Acme.COM ", [
      { provider: "email", externalId: "ana@Partner.io" },
      { provider: "Slack", externalId: "U123", email: "ana.slack@acme.com" },
      { provider: "github", externalId: "4242", email: null },
      { provider: "github", externalId: "4242" }, // duplicate
      { provider: "notion", externalId: "  " }, // empty id ignored
      { provider: "email", externalId: "not-an-email" }, // malformed ignored
    ]);
    expect(p.userId).toBe("u1");
    expect(p.emails.sort()).toEqual(["ana.slack@acme.com", "ana@acme.com", "ana@partner.io"]);
    expect(p.domains.sort()).toEqual(["acme.com", "partner.io"]);
    expect(p.externalUsers).toEqual([
      { provider: "slack", id: "U123" },
      { provider: "github", id: "4242" },
    ]);
  });

  it("a verified email is an email principal, not a provider account", () => {
    const p = derivePrincipals("u1", "a@x.com", [{ provider: "email", externalId: "b@y.com" }]);
    expect(p.externalUsers).toEqual([]);
    expect(p.emails).toContain("b@y.com");
  });

  it("lower-cases GitHub logins (connectors store them lower-cased) and skips SSO/SCIM directory ids", () => {
    const p = derivePrincipals("u1", "a@x.com", [
      { provider: "github", externalId: "OctoCat" },
      { provider: "linear", externalId: "Lin-ABC" },
      { provider: "sso:conn-1", externalId: "subject-1", email: "other@x.com" },
      { provider: "scim:ws-1", externalId: "ext-1" },
    ]);
    expect(p.externalUsers).toEqual([
      { provider: "github", id: "octocat" },
      { provider: "linear", id: "Lin-ABC" },
    ]);
    expect(p.emails).toEqual(["a@x.com"]);
  });

  it("handles a user with no email and no identities", () => {
    expect(derivePrincipals("u1", null, [])).toEqual({ userId: "u1", emails: [], domains: [], externalUsers: [] });
  });

  it("normalises emails and domains", () => {
    expect(normalizeEmail("  A@B.Co ")).toBe("a@b.co");
    expect(normalizeEmail("nope")).toBeNull();
    expect(emailDomain("a@Sub.Example.com")).toBe("sub.example.com");
    expect(emailDomain("a@localhost")).toBeNull();
  });
});

describeDb("document ACLs (DB)", async () => {
  const { prisma } = await import("./db");
  const { createAccessFixture, actAs } = await import("./test-access-fixtures");
  const { getDocumentAccessContext, documentAclSql, documentAclWhere, readableDocumentIds, getUserPrincipals } = await import("./document-access");
  const { hybridSearch, resolveRetrievalScope } = await import("./retrieval");

  let fx: Awaited<ReturnType<typeof createAccessFixture>>;
  const tag = randomUUID().slice(0, 8);
  const partnerDomain = `partner-${tag}.test`;
  const docs: Record<string, string> = {};
  const word = `zqx${tag.replace(/[^a-z]/g, "")}ledger`;
  const otherWorkspaceId = randomUUID();

  type Principal = { principalType: string; principalId: string; provider?: string };

  async function addDoc(key: string, sourceId: string, aclMode: string, principals: Principal[] = []) {
    const d = await prisma.document.create({
      data: {
        workspaceId: fx.workspace.id,
        sourceId,
        externalId: `acl-${key}-${tag}`,
        title: `ACL ${key}`,
        aclMode,
        access: { create: principals.map((p) => ({ ...p, provider: p.provider ?? "" })) },
      },
    });
    docs[key] = d.id;
    return d.id;
  }

  async function addChunk(docKey: string, sourceId: string, content: string, embedding: number[], model: string | null = "text-embedding-3-small", index = 0) {
    await prisma.$executeRaw`
      INSERT INTO document_chunks (id, workspace_id, document_id, source_id, content, chunk_index, metadata, embedding, embedding_model)
      VALUES (${randomUUID()}::uuid, ${fx.workspace.id}::uuid, ${docs[docKey]}::uuid, ${sourceId}::uuid, ${content}, ${index}, '{}'::jsonb,
              ${`[${embedding.join(",")}]`}::vector, ${model})`;
  }

  const userRow = (u: { id: string }) => prisma.user.findUniqueOrThrow({ where: { id: u.id }, include: { workspaceRole: true } });

  beforeAll(async () => {
    fx = await createAccessFixture();
    const slack = fx.sources.adminSlack.id; // admin owns it; everyone can see it
    const { dev, viewer, finance } = fx.users;

    await prisma.externalIdentity.createMany({
      data: [
        { userId: viewer.id, provider: "slack", externalId: `U-VIEWER-${tag}` },
        { userId: finance.id, provider: "email", externalId: `fin@${partnerDomain}`, email: `fin@${partnerDomain}` },
      ],
    });

    await addDoc("source", slack, "source");
    await addDoc("public", slack, "public");
    await addDoc("rEmail", slack, "restricted", [{ principalType: "email", principalId: dev.email.toLowerCase() }]);
    await addDoc("rDomain", slack, "restricted", [{ principalType: "domain", principalId: partnerDomain }]);
    await addDoc("rExt", slack, "restricted", [{ principalType: "external_user", principalId: `U-VIEWER-${tag}`, provider: "slack" }]);
    await addDoc("rExtOtherProvider", slack, "restricted", [{ principalType: "external_user", principalId: `U-VIEWER-${tag}`, provider: "github" }]);
    await addDoc("rGroup", slack, "restricted", [{ principalType: "external_group", principalId: `G-${tag}`, provider: "slack" }]);
    // Group-shared documents: external_group principals match through external_group_members.
    await addDoc("rGroupEmail", slack, "restricted", [{ principalType: "external_group", principalId: `eng-${tag}@${partnerDomain}`, provider: "google" }]);
    await addDoc("rGroupOtherWs", slack, "restricted", [{ principalType: "external_group", principalId: `G-OTHER-${tag}`, provider: "slack" }]);
    await addDoc("rGroupWrongProvider", slack, "restricted", [{ principalType: "external_group", principalId: `G-NOTION-${tag}`, provider: "notion" }]);
    await addDoc("rGroupEmpty", slack, "restricted", [{ principalType: "external_group", principalId: `G-EMPTY-${tag}`, provider: "slack" }]);
    await prisma.externalGroupMember.createMany({
      data: [
        // viewer's Slack account is in G-<tag>
        { workspaceId: fx.workspace.id, provider: "slack", groupId: `G-${tag}`, memberId: `U-VIEWER-${tag}`, memberType: "external_user" },
        // finance's verified alternate email is in a Google Group
        { workspaceId: fx.workspace.id, provider: "google", groupId: `eng-${tag}@${partnerDomain}`, memberId: `fin@${partnerDomain}`, memberType: "email" },
        // same group id and member, but recorded for another workspace: no match here
        { workspaceId: otherWorkspaceId, provider: "slack", groupId: `G-OTHER-${tag}`, memberId: `U-VIEWER-${tag}`, memberType: "external_user" },
        // a Notion group listing viewer's *Slack* id: provider accounts only match within their provider
        { workspaceId: fx.workspace.id, provider: "notion", groupId: `G-NOTION-${tag}`, memberId: `U-VIEWER-${tag}`, memberType: "external_user" },
        // an email-typed row holding an id is not an email match, and an id-typed row holding an email is not either
        { workspaceId: fx.workspace.id, provider: "slack", groupId: `G-EMPTY-${tag}`, memberId: dev.email.toLowerCase(), memberType: "external_user" },
      ],
    });
    await addDoc("rAnyone", slack, "restricted", [{ principalType: "anyone_in_workspace", principalId: "*" }]);
    await addDoc("rNone", slack, "restricted");
    // GitHub logins match case-insensitively (identity stored as "Viewer-Gh-…", principal lower-cased or not).
    await prisma.externalIdentity.create({ data: { userId: viewer.id, provider: "github", externalId: `Viewer-Gh-${tag}` } });
    await addDoc("rGithub", slack, "restricted", [{ principalType: "external_user", principalId: `VIEWER-GH-${tag}`, provider: "github" }]);
    // Matching principal, but the source itself is private to dev: viewer still can't read it.
    await addDoc("rPrivateSource", fx.sources.devNotionPrivate.id, "restricted", [{ principalType: "email", principalId: viewer.email.toLowerCase() }]);

    for (const key of Object.keys(docs)) {
      const sourceId = key === "rPrivateSource" ? fx.sources.devNotionPrivate.id : slack;
      await addChunk(key, sourceId, `${word} ${key} quarterly plan`, vec([0, 1], [1, 0.1]));
    }
  });

  afterAll(async () => {
    await prisma.externalGroupMember.deleteMany({ where: { workspaceId: { in: [fx?.workspace.id, otherWorkspaceId].filter(Boolean) as string[] } } });
    await prisma.externalIdentity.deleteMany({ where: { userId: { in: Object.values(fx?.users ?? {}).map((u) => u.id) } } });
    await fx?.cleanup();
  });

  const expected: Record<string, string[]> = {
    admin: ["source", "public", "rEmail", "rDomain", "rExt", "rExtOtherProvider", "rGroup", "rGroupEmail", "rGroupOtherWs", "rGroupWrongProvider", "rGroupEmpty", "rAnyone", "rNone", "rGithub"], // owner of the source
    dev: ["source", "public", "rEmail", "rAnyone", "rPrivateSource"], // owns the private source
    viewer: ["source", "public", "rExt", "rGroup", "rAnyone", "rGithub"],
    finance: ["source", "public", "rDomain", "rGroupEmail", "rAnyone"],
  };
  const names = (ids: Iterable<string>) => {
    const byId = new Map(Object.entries(docs).map(([k, v]) => [v, k]));
    return [...ids].map((id) => byId.get(id)).filter(Boolean).sort();
  };

  it("derives principals from the database (login email, verified email, provider accounts)", async () => {
    const p = await getUserPrincipals(fx.users.finance.id);
    expect(p.emails).toEqual(expect.arrayContaining([fx.users.finance.email.toLowerCase(), `fin@${partnerDomain}`]));
    expect(p.domains).toContain(partnerDomain);
    const v = await getUserPrincipals(fx.users.viewer.id);
    expect(v.externalUsers).toEqual(expect.arrayContaining([{ provider: "slack", id: `U-VIEWER-${tag}` }, { provider: "github", id: `viewer-gh-${tag}` }]));
  });

  it("lists the groups a user belongs to in this workspace only", async () => {
    const { getUserGroups } = await import("./document-access");
    expect(await getUserGroups(fx.workspace.id, await getUserPrincipals(fx.users.viewer.id))).toEqual(
      expect.arrayContaining([{ provider: "slack", id: `G-${tag}` }])
    );
    const viewerGroups = await getUserGroups(fx.workspace.id, await getUserPrincipals(fx.users.viewer.id));
    expect(viewerGroups.some((g) => g.id === `G-OTHER-${tag}` || g.provider === "notion")).toBe(false);
    expect(await getUserGroups(fx.workspace.id, await getUserPrincipals(fx.users.finance.id))).toEqual([{ provider: "google", id: `eng-${tag}@${partnerDomain}` }]);
    expect(await getUserGroups(fx.workspace.id, await getUserPrincipals(fx.users.dev.id))).toEqual([]);
    expect(await getUserGroups(fx.workspace.id, { userId: "x", emails: [], domains: [], externalUsers: [] })).toEqual([]);
  });

  it("removing a user from a group removes their access on the next query", async () => {
    const viewer = await userRow(fx.users.viewer);
    const key = { workspaceId: fx.workspace.id, provider: "slack", groupId: `G-${tag}`, memberId: `U-VIEWER-${tag}` };
    await prisma.externalGroupMember.delete({ where: { workspaceId_provider_groupId_memberId: key } });
    try {
      expect((await readableDocumentIds(viewer, [docs.rGroup])).has(docs.rGroup)).toBe(false);
      const ctx = await getDocumentAccessContext(viewer);
      const rows = await prisma.$queryRaw<{ id: string }[]>`
        SELECT d.id FROM documents d WHERE d.id = ${docs.rGroup}::uuid AND ${documentAclSql(ctx, Prisma.sql`d.id`)}`;
      expect(rows).toEqual([]);
    } finally {
      await prisma.externalGroupMember.create({ data: { ...key, memberType: "external_user" } });
    }
    expect((await readableDocumentIds(viewer, [docs.rGroup])).has(docs.rGroup)).toBe(true);
  });

  for (const who of Object.keys(expected) as Array<keyof typeof expected>) {
    it(`Prisma filter and readableDocumentIds agree for ${who}`, async () => {
      const user = await userRow(fx.users[who as keyof typeof fx.users]);
      const ctx = await getDocumentAccessContext(user);
      const rows = await prisma.document.findMany({
        where: { AND: [documentAclWhere(ctx), { id: { in: Object.values(docs) } }] },
        select: { id: true },
      });
      expect(names(rows.map((r) => r.id))).toEqual([...expected[who]].sort());
      expect(names(await readableDocumentIds(user, Object.values(docs)))).toEqual([...expected[who]].sort());
    });

    it(`SQL fragment over chunks agrees for ${who}`, async () => {
      const user = await userRow(fx.users[who as keyof typeof fx.users]);
      const ctx = await getDocumentAccessContext(user);
      const rows = await prisma.$queryRaw<{ document_id: string }[]>`
        SELECT DISTINCT dc.document_id FROM document_chunks dc
        WHERE dc.workspace_id = ${fx.workspace.id}::uuid
          AND dc.source_id = ANY(${ctx.sourceIds}::uuid[])
          AND ${documentAclSql(ctx, Prisma.sql`dc.document_id`)}`;
      expect(names(rows.map((r) => r.document_id))).toEqual([...expected[who]].sort());
    });

    it(`hybrid retrieval never returns chunks ${who} may not open`, async () => {
      const user = await userRow(fx.users[who as keyof typeof fx.users]);
      const scope = await resolveRetrievalScope(user);
      const r = await hybridSearch({
        workspaceId: fx.workspace.id,
        query: `${word} quarterly plan`,
        sourceIds: scope.sourceIds,
        access: scope,
        embedding: vec([0]),
        limit: 20,
        maxPerDocument: 1,
      });
      expect(names(new Set(r.chunks.map((c) => c.documentId)))).toEqual([...expected[who]].sort());
    });
  }

  it("filters before LIMIT: restricted matches that rank higher cannot crowd out readable ones", async () => {
    const slack = fx.sources.adminSlack.id;
    const crowd = `crowd${tag.replace(/[^a-z]/g, "")}`;
    for (let i = 0; i < 6; i++) {
      await addDoc(`crowd${i}`, slack, "restricted");
      await addChunk(`crowd${i}`, slack, `${crowd} ${crowd} ${crowd} budget budget forecast ${i}`, vec([7]));
    }
    await addDoc("crowdOpen", slack, "source");
    await addChunk("crowdOpen", slack, `${crowd} budget forecast`, vec([7, 8], [1, 0.4]));

    const viewer = await userRow(fx.users.viewer);
    const scope = await resolveRetrievalScope(viewer);
    const r = await hybridSearch({
      workspaceId: fx.workspace.id,
      query: `${crowd} budget forecast`,
      sourceIds: scope.sourceIds,
      access: scope,
      embedding: vec([7]),
      candidates: 3,
      limit: 3,
    });
    expect(r.chunks.map((c) => c.documentId)).toEqual([docs.crowdOpen]);
  });

  it("vector matches only use the current embedding model (or legacy rows without one)", async () => {
    const slack = fx.sources.adminSlack.id;
    await addDoc("oldModel", slack, "source");
    await addChunk("oldModel", slack, "unrelated words alpha", vec([42]), "text-embedding-ada-002");
    await addDoc("legacy", slack, "source");
    await addChunk("legacy", slack, "unrelated words beta", vec([42]), null);

    const admin = await userRow(fx.users.admin);
    const scope = await resolveRetrievalScope(admin);
    const r = await hybridSearch({
      workspaceId: fx.workspace.id,
      query: "nothing in common",
      sourceIds: scope.sourceIds,
      access: scope,
      embedding: vec([42]),
    });
    const got = new Set(r.chunks.map((c) => c.documentId));
    expect(got.has(docs.legacy)).toBe(true);
    expect(got.has(docs.oldModel)).toBe(false);
  });

  describe("routes", () => {
    it("GET /api/documents lists only readable documents, with an access summary", async () => {
      const { GET } = await import("@/app/api/documents/route");
      actAs(fx.users.viewer);
      const res = await GET(new NextRequest(`http://test/api/documents?sourceId=${fx.sources.adminSlack.id}&limit=500`));
      const body = await res.json();
      expect(res.status).toBe(200);
      const listed = body.data.documents as Array<{ id: string; access: { mode: string; principals: number }; aclMode?: string }>;
      const mine = listed.filter((d) => Object.values(docs).includes(d.id));
      expect(names(mine.map((d) => d.id))).toEqual(expect.arrayContaining(expected.viewer.sort()));
      expect(mine.some((d) => d.id === docs.rNone || d.id === docs.rEmail)).toBe(false);
      expect(mine.find((d) => d.id === docs.rExt)?.access).toEqual({ mode: "restricted", principals: 1 });
      expect(mine.find((d) => d.id === docs.source)?.access).toEqual({ mode: "source", principals: 0 });
      expect(mine.find((d) => d.id === docs.public)?.access).toEqual({ mode: "public", principals: 0 });
      expect(mine.every((d) => d.aclMode === undefined)).toBe(true);
    });

    it("GET /api/documents/:id hides a restricted document from non-principals (404) but not from the owner", async () => {
      const { GET } = await import("@/app/api/documents/[documentId]/route");
      const call = (id: string) =>
        GET(new NextRequest(`http://test/api/documents/${id}?content=true`), { params: Promise.resolve({ documentId: id }) });
      actAs(fx.users.dev);
      expect((await call(docs.rNone)).status).toBe(404);
      expect((await call(docs.rEmail)).status).toBe(200);
      actAs(fx.users.admin);
      const ok = await call(docs.rNone);
      expect(ok.status).toBe(200);
      expect((await ok.json()).data.document.access).toEqual({ mode: "restricted", principals: 0 });
    });

    it("POST /api/search never returns restricted chunks to non-principals", async () => {
      const { POST } = await import("@/app/api/search/route");
      actAs(fx.users.finance);
      const res = await POST(
        new NextRequest("http://test/api/search", {
          method: "POST",
          body: JSON.stringify({ query: `${word} quarterly plan`, limit: 20 }),
        })
      );
      expect(res.status).toBe(200);
      const ids = new Set(((await res.json()).data.results as Array<{ document_id: string }>).map((r) => r.document_id));
      for (const key of ["rEmail", "rExt", "rNone", "rGroup", "rExtOtherProvider", "rPrivateSource"]) expect(ids.has(docs[key])).toBe(false);
      expect(ids.has(docs.rDomain)).toBe(true);
    });
  });
});
