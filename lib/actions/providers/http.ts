/**
 * `http.request`: POST/PUT/PATCH to an allow-listed https URL (webhooks into other systems).
 * Allowed hosts: env WORKFLOW_HTTP_ALLOWED_HOSTS (comma separated, "*.example.com" for subdomains)
 * plus the workspace's list (workspace.settings.workflowHttpAllowedHosts, edited by admins on the
 * Automations page). SSRF checks live in lib/actions/ssrf.ts.
 */
import { z } from "zod";
import { prisma } from "@/lib/db";
import { HttpError } from "@/lib/retry";
import { parseAllowedHosts, safeHttpRequest, SsrfBlockedError } from "../ssrf";
import { defineAction, PermanentActionError, type ActionAvailability, type AnyActionDefinition } from "../types";

export const HTTP_ALLOWLIST_SETTING = "workflowHttpAllowedHosts";
const FORBIDDEN_HEADERS = new Set(["host", "content-length", "connection", "transfer-encoding", "upgrade", "te", "trailer", "proxy-authorization", "proxy-connection", "keep-alive", "expect"]);

export async function allowedHostsFor(workspaceId: string): Promise<{ env: string[]; workspace: string[]; all: string[] }> {
  const ws = await prisma.workspace.findUnique({ where: { id: workspaceId }, select: { settings: true } });
  const raw = (ws?.settings as Record<string, unknown> | null)?.[HTTP_ALLOWLIST_SETTING];
  const env = parseAllowedHosts([process.env.WORKFLOW_HTTP_ALLOWED_HOSTS]);
  const workspace = parseAllowedHosts(Array.isArray(raw) ? raw.map(String) : []);
  return { env, workspace, all: [...new Set([...env, ...workspace])] };
}

export async function httpAvailability(workspaceId: string): Promise<ActionAvailability> {
  const { all } = await allowedHostsFor(workspaceId);
  return all.length > 0 ? { available: true } : { available: false, reason: "An admin must add hosts to the HTTP allow-list first" };
}

const request = defineAction({
  type: "http.request",
  provider: "http",
  label: "Send an HTTP request",
  description: "Send a request to an allow-listed https URL (e.g. a webhook). Redirects are not followed.",
  external: true,
  requiresApproval: true,
  // PUT is idempotent by HTTP semantics; POST and PATCH are not, so they are never repeated after a crash.
  idempotent: (i) => i.method === "PUT",
  input: z.object({
    url: z.string().trim().url("Enter a full https:// URL.").max(2000).meta({ title: "URL", description: "Must be https and on the allow-list" }),
    method: z.enum(["POST", "PUT", "PATCH"]).default("POST").meta({ title: "Method" }),
    body: z.string().max(100_000).default("").meta({ title: "Body", description: "Usually JSON; templates allowed", widget: "textarea" }),
    contentType: z.string().trim().max(100).default("application/json").meta({ title: "Content type" }),
    headers: z
      .record(z.string().regex(/^[A-Za-z0-9-]{1,64}$/), z.string().max(1000))
      .optional()
      .refine((h) => !h || Object.keys(h).length <= 10, "At most 10 headers.")
      .meta({ title: "Headers" }),
  }),
  summarize: (i) => {
    let host = i.url;
    try {
      host = new URL(i.url).host;
    } catch {}
    return `Send an HTTP ${i.method} to ${host} (${i.body.length.toLocaleString()} characters)`;
  },
  availability: (workspaceId) => httpAvailability(workspaceId),
  run: async (ctx, i) => {
    const { all } = await allowedHostsFor(ctx.workspaceId);
    const headers: Record<string, string> = { "content-type": i.contentType, "user-agent": "Noviant-Workflows/1.0" };
    for (const [k, v] of Object.entries(i.headers ?? {})) {
      if (FORBIDDEN_HEADERS.has(k.toLowerCase())) throw new PermanentActionError(`The ${k} header can't be set.`);
      if (/[\r\n]/.test(v)) throw new PermanentActionError(`The ${k} header value must be one line.`);
      headers[k.toLowerCase()] = v;
    }
    let res;
    try {
      res = await safeHttpRequest({ url: i.url, method: i.method, headers, body: i.body, allowedHosts: all, timeoutMs: 15_000, signal: ctx.signal });
    } catch (err) {
      if (err instanceof SsrfBlockedError) throw new PermanentActionError(err.message);
      throw err;
    }
    if (res.status >= 400) {
      // 429/5xx are retried by the step policy; other 4xx are permanent.
      if (res.status === 429 || res.status >= 500) throw new HttpError(`The server answered HTTP ${res.status}`, res.status);
      throw new PermanentActionError(`The server answered HTTP ${res.status}.`);
    }
    let json: unknown = null;
    if (/json/i.test(res.headers["content-type"] ?? "")) {
      try {
        json = JSON.parse(res.body);
      } catch {}
    }
    return { status: res.status, body: res.body.slice(0, 10_000), json, truncated: res.truncated || res.body.length > 10_000 };
  },
});

export const httpActions: AnyActionDefinition[] = [request];
