/**
 * Guard test: every exported handler in app/api/**\/route.ts must check who is
 * calling before it does anything. It parses each route with the TypeScript
 * compiler (no server, no database) and looks, inside the handler and any helper
 * it calls (same file, or a function imported from a project module such as
 * "@/lib/oauth-state" or "./helpers", followed recursively), for one of:
 *   - a session check: auth(), requirePermission(), validateSession(), verifySessionToken()
 *   - a signed OAuth state check: verifyOAuthCallback(), consumeOAuthState(), or
 *     decrypt() imported from lib/auth-server (JWT verification)
 *   - an API-key check, a cron secret check (CRON_SECRET), or a webhook signature
 *     check (createHmac/timingSafeEqual/verify*Signature/constructEvent)
 *
 * Routes that are public on purpose go in PUBLIC_ROUTES with a reason.
 * Routes that should be guarded but are not yet go in KNOWN_OFFENDERS with the gap
 * that tracks them; they are reported, not failed, so this test can land before
 * every fix. A NEW unguarded route fails the test.
 */
import fs from "node:fs";
import path from "node:path";
import ts from "typescript";
import { describe, expect, it } from "vitest";

const ROOT = path.resolve(__dirname, "../..");
const API_DIR = path.join(ROOT, "app/api");
const METHODS = ["GET", "POST", "PUT", "PATCH", "DELETE", "HEAD", "OPTIONS"] as const;

/** Calls that prove the caller was authenticated or the request was verified. */
const GUARD_CALLS = new Set([
  // SCIM bearer token (lib/sso/scim.ts) and MFA-pending sessions (lib/auth-server.ts)
  "requireScimToken",
  // Bot Framework JWT (OpenID JWKS, issuer, app-id audience, channel endorsement, serviceurl claim)
  "verifyBotFrameworkRequest",
  "authAllowingMfaPending",
  // session
  "auth",
  "requirePermission",
  "requireAuth",
  "requireUser",
  "requireSession",
  "requireAdmin",
  "validateSession",
  "verifySessionToken",
  // signed OAuth state
  "verifyOAuthCallback",
  "consumeOAuthState",
  // API keys
  "authenticateApiKey",
  "verifyApiKey",
  "requireApiKey",
  // cron
  "verifyCronSecret",
  "requireCronSecret",
  "isCronAuthorized",
  "verifyCronRequest",
  // webhooks
  "verifyWebhookSignature",
  "verifySignature",
  "timingSafeEqual",
  "createHmac",
  "constructEvent", // stripe.webhooks.constructEvent
]);
const GUARD_CALL_RE = /^(verify\w*Signature|verify\w*Webhook\w*|requirePermission\w*)$/;
const GUARD_ENV = new Set(["CRON_SECRET"]);

/** Public on purpose. Key: "<route dir relative to app/api> <METHOD>". */
const PUBLIC_ROUTES: Record<string, string> = {
  "auth/login POST": "Sign-in: takes credentials, rate limited.",
  "auth/register POST": "Self sign-up creates a new workspace; rate limited.",
  "auth/forgot-password POST": "Sends a reset link; always answers the same way to prevent email enumeration.",
  "auth/reset-password POST": "Gated by the single-use reset token in the body.",
  "auth/logout POST": "Clears the caller's own cookie; harmless without a session.",
  "health GET": "Uptime probe: returns status, version and DB latency only, no data.",
  "v1/openapi.json GET": "Public API description (OpenAPI 3.1); no workspace data.",
  "webhooks/dropbox GET": "Dropbox verification challenge: echoes a short alphanumeric token as text/plain; touches no data.",
  "auth/sso/lookup POST": "Says whether an email domain uses SSO; rate limited; no account data.",
  "auth/sso/oidc/callback GET": "IdP redirect; guarded by the single-use browser-bound flow cookie (state/PKCE/nonce) and ID-token validation.",
  "auth/sso/saml/[connectionId]/acs POST": "SAML ACS; guarded by signature/issuer/audience/recipient/InResponseTo/replay validation.",
  "auth/sso/saml/[connectionId]/metadata GET": "SAML SP metadata; no secrets.",
};

/**
 * Should be guarded but are not yet. Reported (not failed) so CI is green while
 * the owning work lands; remove an entry as soon as its route is fixed.
 */
const KNOWN_OFFENDERS: Record<string, string> = {
  // "some/route METHOD": "GAP-ID: what fixes it",
};

// ── Analyzer ────────────────────────────────────────────────────────────

export interface HandlerReport {
  method: string;
  guarded: boolean;
  line: number;
}

type FnNode = ts.FunctionLikeDeclaration | ts.Expression;

function calleeName(expr: ts.LeftHandSideExpression): string | null {
  if (ts.isIdentifier(expr)) return expr.text;
  if (ts.isPropertyAccessExpression(expr)) return expr.name.text;
  return null;
}

function resolveModule(fromFile: string, spec: string): string | null {
  let base: string;
  if (spec.startsWith("@/")) base = path.join(ROOT, spec.slice(2));
  else if (spec.startsWith(".")) base = path.resolve(path.dirname(fromFile), spec);
  else return null;
  if (!base.startsWith(ROOT + path.sep) || base.includes(`${path.sep}node_modules${path.sep}`)) return null;
  for (const candidate of [`${base}.ts`, `${base}.tsx`, path.join(base, "index.ts")]) {
    if (fs.existsSync(candidate)) return candidate;
  }
  return null;
}

interface ParsedFile {
  file: string;
  sf: ts.SourceFile;
  locals: Map<string, FnNode>;
  imports: Map<string, { spec: string; imported: string }>;
}

const parseCache = new Map<string, ParsedFile>();

function parse(file: string, source?: string): ParsedFile {
  const cached = source === undefined ? parseCache.get(file) : undefined;
  if (cached) return cached;
  const text = source ?? fs.readFileSync(file, "utf8");
  const sf = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);
  const locals = new Map<string, FnNode>();
  const imports = new Map<string, { spec: string; imported: string }>();

  for (const stmt of sf.statements) {
    if (ts.isFunctionDeclaration(stmt) && stmt.name) locals.set(stmt.name.text, stmt);
    if (ts.isVariableStatement(stmt)) {
      for (const d of stmt.declarationList.declarations) {
        if (ts.isIdentifier(d.name) && d.initializer) locals.set(d.name.text, d.initializer);
      }
    }
    if (ts.isImportDeclaration(stmt) && ts.isStringLiteral(stmt.moduleSpecifier)) {
      const spec = stmt.moduleSpecifier.text;
      const named = stmt.importClause?.namedBindings;
      if (named && ts.isNamedImports(named)) {
        for (const el of named.elements) {
          imports.set(el.name.text, { spec, imported: (el.propertyName ?? el.name).text });
        }
      }
      if (stmt.importClause?.name) imports.set(stmt.importClause.name.text, { spec, imported: "default" });
    }
  }
  const parsed = { file, sf, locals, imports };
  if (source === undefined) parseCache.set(file, parsed);
  return parsed;
}

function isGuarded(node: ts.Node, pf: ParsedFile, seen: Set<ts.Node>): boolean {
  if (seen.has(node)) return false;
  seen.add(node);
  let found = false;

  const visit = (n: ts.Node): void => {
    if (found) return;
    if (ts.isCallExpression(n)) {
      const name = calleeName(n.expression);
      if (name) {
        const imp = pf.imports.get(name);
        if (GUARD_CALLS.has(name) || GUARD_CALL_RE.test(name)) {
          found = true;
          return;
        }
        // decrypt() from lib/auth-server verifies a signed JWT (OAuth state). lib/crypto's decrypt does not count.
        if (name === "decrypt" && imp && /lib\/auth-server$/.test(imp.spec)) {
          found = true;
          return;
        }
        if (ts.isIdentifier(n.expression)) {
          const local = pf.locals.get(name);
          if (local && isGuarded(local, pf, seen)) {
            found = true;
            return;
          }
          if (imp) {
            const target = resolveModule(pf.file, imp.spec);
            if (target) {
              const other = parse(target);
              const fn = other.locals.get(imp.imported);
              if (fn && isGuarded(fn, other, seen)) {
                found = true;
                return;
              }
            }
          }
        }
      }
    }
    if (ts.isPropertyAccessExpression(n) && GUARD_ENV.has(n.name.text)) {
      found = true;
      return;
    }
    if (ts.isElementAccessExpression(n) && ts.isStringLiteral(n.argumentExpression) && GUARD_ENV.has(n.argumentExpression.text)) {
      found = true;
      return;
    }
    // A reference (not a call) to a local guarded function, e.g. `export const GET = handler`.
    if (ts.isIdentifier(n) && !ts.isCallExpression(n.parent)) {
      const local = pf.locals.get(n.text);
      if (local && local !== node && isGuarded(local, pf, seen)) {
        found = true;
        return;
      }
    }
    ts.forEachChild(n, visit);
  };
  visit(node);
  return found;
}

function hasExport(mods: ts.NodeArray<ts.ModifierLike> | undefined): boolean {
  return !!mods?.some((m) => m.kind === ts.SyntaxKind.ExportKeyword);
}

/** Lists the HTTP handlers a route module exports and whether each one is guarded. */
export function analyzeRoute(file: string, source?: string): HandlerReport[] {
  const pf = parse(file, source);
  const out: HandlerReport[] = [];
  const lineOf = (n: ts.Node) => pf.sf.getLineAndCharacterOfPosition(n.getStart(pf.sf)).line + 1;
  const isMethod = (s: string) => (METHODS as readonly string[]).includes(s);

  for (const stmt of pf.sf.statements) {
    if (ts.isFunctionDeclaration(stmt) && stmt.name && hasExport(stmt.modifiers) && isMethod(stmt.name.text)) {
      out.push({ method: stmt.name.text, guarded: isGuarded(stmt, pf, new Set()), line: lineOf(stmt) });
    }
    if (ts.isVariableStatement(stmt) && hasExport(stmt.modifiers)) {
      for (const d of stmt.declarationList.declarations) {
        if (ts.isIdentifier(d.name) && isMethod(d.name.text) && d.initializer) {
          out.push({ method: d.name.text, guarded: isGuarded(d.initializer, pf, new Set()), line: lineOf(d) });
        }
      }
    }
    if (ts.isExportDeclaration(stmt) && stmt.exportClause && ts.isNamedExports(stmt.exportClause)) {
      for (const el of stmt.exportClause.elements) {
        if (!isMethod(el.name.text)) continue;
        const localName = (el.propertyName ?? el.name).text;
        let guarded = false;
        if (stmt.moduleSpecifier && ts.isStringLiteral(stmt.moduleSpecifier)) {
          const target = resolveModule(pf.file, stmt.moduleSpecifier.text);
          if (target) guarded = analyzeRoute(target).some((h) => h.method === localName && h.guarded);
        } else {
          const local = pf.locals.get(localName);
          guarded = !!local && isGuarded(local, pf, new Set());
        }
        out.push({ method: el.name.text, guarded, line: lineOf(el) });
      }
    }
  }
  return out;
}

function findRoutes(dir: string): string[] {
  const out: string[] = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) out.push(...findRoutes(full));
    else if (entry.name === "route.ts" || entry.name === "route.tsx") out.push(full);
  }
  return out.sort();
}

// ── Tests ───────────────────────────────────────────────────────────────

const routes = findRoutes(API_DIR).map((file) => ({
  file,
  route: path.relative(API_DIR, path.dirname(file)).split(path.sep).join("/"),
  handlers: analyzeRoute(file),
}));
const allKeys = new Set(routes.flatMap((r) => r.handlers.map((h) => `${r.route} ${h.method}`)));

describe("API route auth guard", () => {
  it("finds the API routes", () => {
    expect(routes.length).toBeGreaterThan(20);
  });

  const unguarded: string[] = [];
  const knownStillOpen: string[] = [];

  for (const r of routes) {
    for (const h of r.handlers) {
      const key = `${r.route} ${h.method}`;
      if (h.guarded || PUBLIC_ROUTES[key]) continue;
      if (KNOWN_OFFENDERS[key]) knownStillOpen.push(`${key} (${KNOWN_OFFENDERS[key]})`);
      else unguarded.push(`app/api/${r.route}/route.ts:${h.line} ${h.method}`);
    }
  }

  it("every handler checks auth, a signature or a secret (or is explicitly public)", () => {
    if (knownStillOpen.length) {
      console.warn(`[route-auth] Known unguarded handlers still open:\n  ${knownStillOpen.join("\n  ")}`);
    }
    expect(
      unguarded,
      "These handlers never call auth()/requirePermission()/a signature or secret check. " +
        "Guard them, or add them to PUBLIC_ROUTES with a reason.",
    ).toEqual([]);
  });

  it("PUBLIC_ROUTES only lists handlers that exist", () => {
    expect(Object.keys(PUBLIC_ROUTES).filter((k) => !allKeys.has(k))).toEqual([]);
  });

  it("reports known offenders that are now fixed so the list can shrink", () => {
    const fixed = Object.keys(KNOWN_OFFENDERS).filter((k) => {
      const [route, method] = k.split(" ");
      const h = routes.find((r) => r.route === route)?.handlers.find((x) => x.method === method);
      return !h || h.guarded;
    });
    if (fixed.length) console.warn(`[route-auth] Remove from KNOWN_OFFENDERS (now guarded or gone): ${fixed.join(", ")}`);
  });
});

describe("route analyzer", () => {
  const file = path.join(API_DIR, "__fixture__/route.ts");

  it("flags a handler with no guard", () => {
    const src = `export async function GET() { return Response.json(await db.findMany()); }`;
    expect(analyzeRoute(file, src)).toEqual([{ method: "GET", guarded: false, line: 1 }]);
  });

  it("accepts auth() and requirePermission()", () => {
    const src = `
      import { auth, requirePermission } from "@/lib/auth-server";
      export async function GET() { const { user } = await auth(); return Response.json(user); }
      export const POST = async () => { await requirePermission("x"); return new Response(); };`;
    expect(analyzeRoute(file, src).map((h) => h.guarded)).toEqual([true, true]);
  });

  it("follows local helpers and wrappers", () => {
    const src = `
      async function load() { return auth(); }
      const handler = async () => { await load(); return new Response(); };
      export const GET = withRequestLogging(async () => { await load(); return new Response(); });
      export { handler as POST };`;
    expect(analyzeRoute(file, src).map((h) => [h.method, h.guarded])).toEqual([["GET", true], ["POST", true]]);
  });

  it("only counts decrypt() from lib/auth-server (JWT), not lib/crypto", () => {
    const jwt = `import { decrypt } from "@/lib/auth-server"; export async function GET(r) { await decrypt(r.state); return new Response(); }`;
    const aes = `import { decrypt } from "@/lib/crypto"; export async function GET(r) { decrypt(r.state); return new Response(); }`;
    expect(analyzeRoute(file, jwt)[0].guarded).toBe(true);
    expect(analyzeRoute(file, aes)[0].guarded).toBe(false);
  });

  it("accepts cron secrets and webhook signatures", () => {
    const cron = `export async function GET(req) { if (req.headers.get("authorization") !== \`Bearer \${process.env.CRON_SECRET}\`) return new Response(null, { status: 401 }); }`;
    const hook = `import crypto from "crypto"; export async function POST(req) { const sig = crypto.createHmac("sha256", k).update(b).digest(); }`;
    expect(analyzeRoute(file, cron)[0].guarded).toBe(true);
    expect(analyzeRoute(file, hook)[0].guarded).toBe(true);
  });

  it("does not count a guard that is merely mentioned in a comment or string", () => {
    const src = `export async function GET() { /* auth() */ const s = "requirePermission()"; return new Response(s); }`;
    expect(analyzeRoute(file, src)[0].guarded).toBe(false);
  });
});
