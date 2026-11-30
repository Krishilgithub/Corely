/**
 * Scope pickers: the Drive folder list covers Shared Drives and every page; the GitHub repo list
 * goes past 100 repositories and filters on the server. Auth and source access are mocked here
 * (their rules are tested in lib/source-access and the route DB tests).
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

const state = vi.hoisted(() => ({
  source: null as Record<string, unknown> | null,
  canManage: true,
  drive: null as unknown,
  githubFetch: null as null | typeof fetch,
}));

vi.mock("@/lib/auth-server", () => ({
  requirePermission: vi.fn(async () => ({ id: "u1", workspaceId: "w1", roleId: null, workspaceRole: { permissions: [] } })),
}));
vi.mock("@/lib/source-access", () => ({
  getSourceForUser: vi.fn(async () => (state.source ? { source: state.source, canRead: true, canManage: state.canManage } : null)),
}));
vi.mock("@/lib/crypto", () => ({ decrypt: (s: string) => s, encrypt: (s: string) => s }));
vi.mock("@/modules/sources/connectors/google-auth", () => ({
  authorizedGoogleClient: vi.fn(async () => ({})),
  GoogleReconnectError: class GoogleReconnectError extends Error {},
}));
vi.mock("googleapis", () => ({ google: { drive: () => state.drive } }));
vi.mock("@/modules/sources/connectors/github-client", async (importOriginal) => {
  const real = await importOriginal<typeof import("@/modules/sources/connectors/github-client")>();
  return {
    ...real,
    createGitHubClient: (token: string) => real.createGitHubClient(token, { fetch: state.githubFetch!, sleep: async () => {} }),
  };
});

const { GET: listFolders } = await import("./folders/route");
const { GET: listRepos } = await import("./github/repos/route");

const ctx = { params: Promise.resolve({ sourceId: "11111111-1111-4111-8111-111111111111" }) };
const req = (url = "http://test/x") => new NextRequest(url);

describe("Drive folder picker", () => {
  beforeEach(() => {
    state.source = { id: "s1", type: "google_drive", refreshToken: "r", accessToken: "a" };
    state.canManage = true;
  });

  it("lists every page from all drives, plus the Shared Drives themselves", async () => {
    const filesList = vi.fn(async (params: { pageToken?: string }) =>
      params.pageToken
        ? { data: { files: [{ id: "f3", name: "Contracts", parents: ["sd1"], driveId: "sd1" }] } }
        : { data: { files: [{ id: "f1", name: "Specs", parents: ["root"] }, { id: "f2", name: "Design", parents: ["f1"] }], nextPageToken: "p2" } }
    );
    const drivesList = vi.fn(async () => ({ data: { drives: [{ id: "sd1", name: "Legal" }] } }));
    state.drive = { files: { list: filesList }, drives: { list: drivesList } };

    const res = await listFolders(req(), ctx);
    expect(res.status).toBe(200);
    const { data } = await res.json();
    expect(data.folders.map((f: { id: string }) => f.id)).toEqual(["sd1", "f1", "f2", "f3"]);
    expect(data.folders[0]).toMatchObject({ name: "Legal (Shared drive)", kind: "shared_drive" });
    expect(data.folders[3]).toMatchObject({ name: "Contracts", driveId: "sd1", kind: "folder" });
    expect(data.truncated).toBe(false);
    expect(filesList).toHaveBeenCalledTimes(2);
    for (const [params] of filesList.mock.calls as unknown as Array<[Record<string, unknown>]>) {
      expect(params).toMatchObject({ corpora: "allDrives", supportsAllDrives: true, includeItemsFromAllDrives: true });
    }
  });

  it("refuses people who can't manage the source, and non-Drive sources", async () => {
    state.canManage = false;
    expect((await listFolders(req(), ctx)).status).toBe(403);
    state.canManage = true;
    state.source = { id: "s1", type: "gmail", refreshToken: "r" };
    expect((await listFolders(req(), ctx)).status).toBe(400);
    state.source = null;
    expect((await listFolders(req(), ctx)).status).toBe(404);
  });
});

describe("GitHub repository picker", () => {
  const repo = (n: number) => ({ id: n, name: `repo-${n}`, full_name: `acme/repo-${n}`, private: n % 2 === 0, updated_at: "2026-11-01T00:00:00Z" });

  beforeEach(() => {
    state.source = { id: "s2", type: "github", accessToken: "gho_x" };
    state.canManage = true;
    // 250 repositories over three pages.
    state.githubFetch = vi.fn(async (url: string | URL | Request) => {
      const u = new URL(String(url));
      const page = Number(u.searchParams.get("page") ?? "1");
      const start = (page - 1) * 100;
      const items = Array.from({ length: Math.min(100, 250 - start) }, (_, i) => repo(start + i + 1));
      const headers: Record<string, string> = { "content-type": "application/json" };
      if (page < 3) headers.link = `<https://api.github.com/user/repos?per_page=100&sort=updated&page=${page + 1}>; rel="next"`;
      return new Response(JSON.stringify(items), { status: 200, headers });
    }) as unknown as typeof fetch;
  });

  it("returns every repository, not just the first 100", async () => {
    const res = await listRepos(req("http://test/x"), ctx);
    expect(res.status).toBe(200);
    const { data } = await res.json();
    expect(data).toHaveLength(250);
    expect(data[249]).toMatchObject({ fullName: "acme/repo-250", private: true });
    expect(res.headers.get("X-Repos-Truncated")).toBeNull();
  });

  it("filters by name on the server", async () => {
    const res = await listRepos(req("http://test/x?q=REPO-24"), ctx);
    const { data } = await res.json();
    expect(data.map((r: { fullName: string }) => r.fullName)).toEqual(["acme/repo-24", ...Array.from({ length: 10 }, (_, i) => `acme/repo-${240 + i}`)]);
  });

  it("maps a refused token to 409 and other GitHub failures to 502", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    state.githubFetch = vi.fn(async () => new Response(JSON.stringify({ message: "Bad credentials" }), { status: 401, headers: { "content-type": "application/json" } })) as unknown as typeof fetch;
    expect((await listRepos(req(), ctx)).status).toBe(409);
    state.githubFetch = vi.fn(async () => new Response("{}", { status: 422, headers: { "content-type": "application/json" } })) as unknown as typeof fetch;
    expect((await listRepos(req(), ctx)).status).toBe(502);
  });

  it("only for people who can manage the source", async () => {
    state.canManage = false;
    expect((await listRepos(req(), ctx)).status).toBe(403);
  });
});
