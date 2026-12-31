import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  logger,
  redact,
  redactAttributes,
  redactText,
  serializeError,
  setLogContext,
  setLogSink,
  withRequestLogging,
} from "./logger";

let lines: Array<{ level: string; entry: Record<string, unknown> }> = [];

beforeEach(() => {
  lines = [];
  setLogSink((level, line) => lines.push({ level, entry: JSON.parse(line) }));
});
afterEach(() => {
  setLogSink(null);
  vi.unstubAllEnvs();
});

describe("redactText", () => {
  it("masks email addresses but keeps the domain", () => {
    expect(redactText("invite sent to jane.doe+x@acme.com ok")).toBe("invite sent to ***@acme.com ok");
  });

  it("removes bearer tokens, JWTs, provider tokens and Noviant ciphertexts", () => {
    const samples = [
      "Authorization: Bearer abc.def-123",
      "jwt eyJhbGciOiJ9.eyJ1c2VyIjoxfQ.sig_part-123",
      "gh ghp_1234567890abcdefghij",
      "slack xoxb-123456789012-abcdefABCDEF",
      "openai sk-proj-abc123def456ghi789",
      "anthropic sk-ant-api03-abc123def456",
      "google ya29.a0AfH6SMBx1234",
      "notion secret_abc123DEF456ghi789",
      "linear lin_oauth_abc123def456",
      "stored v2:k1:aGVsbG8:d29ybGQ:Zm9vYmFy",
      "legacy U2FsdGVkX1+abc123/xyz==",
    ];
    for (const s of samples) {
      const out = redactText(s);
      expect(out, s).toContain("[redacted]");
      expect(out, s).not.toMatch(/ghp_1234|xoxb-1234|sk-proj|sk-ant-api|ya29\.a0|secret_abc|lin_oauth_abc|aGVsbG8|U2FsdGVkX1\+|eyJhbGci|abc\.def-123/);
    }
  });

  it("redacts secret query parameters in URLs", () => {
    expect(redactText("GET /api/sources/github/callback?code=abc123&state=xyz&provider=github")).toBe(
      "GET /api/sources/github/callback?code=[redacted]&state=[redacted]&provider=github",
    );
    expect(redactText("/reset-password?token=deadbeef")).toBe("/reset-password?token=[redacted]");
  });

  it("leaves ordinary text and UUIDs alone", () => {
    const s = "synced 42 documents for source 3f2b8c1e-1a2b-4c3d-8e9f-0a1b2c3d4e5f in 120ms";
    expect(redactText(s)).toBe(s);
  });
});

describe("redact (structured fields)", () => {
  it("redacts secrets by key, including nested and snake_case", () => {
    const out = redact({
      password: "hunter2",
      accessToken: "abc",
      nested: { refresh_token: "r", client_secret: "c", apiKey: "k", headers: { authorization: "Bearer x", cookie: "corely_session=1" } },
      inputTokens: 120,
      tokenCount: 5,
      count: 3,
    }) as { password: unknown; accessToken: unknown; inputTokens: unknown; tokenCount: unknown; count: unknown; nested: Record<string, unknown> & { headers: Record<string, unknown> } };
    expect(out.password).toBe("[redacted]");
    expect(out.accessToken).toBe("[redacted]");
    expect(out.nested.refresh_token).toBe("[redacted]");
    expect(out.nested.client_secret).toBe("[redacted]");
    expect(out.nested.apiKey).toBe("[redacted]");
    expect(out.nested.headers.authorization).toBe("[redacted]");
    expect(out.nested.headers.cookie).toBe("[redacted]");
    expect(out.inputTokens).toBe(120);
    expect(out.tokenCount).toBe(5);
    expect(out.count).toBe(3);
  });

  it("replaces prompt and answer text with its length", () => {
    const out = redact({ question: "What is our Q3 revenue?", answer: "It was $4M", messages: [{ role: "user" }] }) as Record<string, unknown>;
    expect(out.question).toBe("[redacted:23 chars]");
    expect(out.answer).toBe("[redacted:10 chars]");
    expect(out.messages).toBe("[redacted:1 items]");
  });

  it("handles circular objects, dates and errors", () => {
    const a: Record<string, unknown> = { when: new Date("2026-01-01T00:00:00Z") };
    a.self = a;
    const out = redact(a) as Record<string, unknown>;
    expect(out.when).toBe("2026-01-01T00:00:00.000Z");
    expect(out.self).toBe("[circular]");
  });
});

describe("serializeError", () => {
  it("redacts the message and keeps the name and code", () => {
    const err = Object.assign(new Error("token exchange failed for a@b.com with xoxb-123456789012-abc"), { code: "E_OAUTH" });
    const out = serializeError(err);
    expect(out.name).toBe("Error");
    expect(out.code).toBe("E_OAUTH");
    expect(out.message).toBe("token exchange failed for ***@b.com with [redacted]");
  });

  it("omits stacks in production", () => {
    vi.stubEnv("NODE_ENV", "production");
    expect(serializeError(new Error("x")).stack).toBeUndefined();
  });
});

describe("redactAttributes (OpenTelemetry)", () => {
  it("drops prompt and answer attributes entirely", () => {
    const out = redactAttributes({
      "openinference.span.kind": "LLM",
      "input.value": "secret question",
      "output.value": "secret answer",
      "llm.input_messages.0.message.content": "hi",
      "gen_ai.prompt": "x",
      "gen_ai.completion.0.content": "y",
      "llm.model_name": "claude",
      "http.url": "https://app.test/cb?code=abc&x=1",
      "user.email": "a@b.com",
    });
    expect(out).toEqual({
      "openinference.span.kind": "LLM",
      "llm.model_name": "claude",
      "http.url": "https://app.test/cb?code=[redacted]&x=1",
      "user.email": "***@b.com",
    });
  });
});

describe("logger", () => {
  it("writes one JSON line with level, msg and fields, redacted", () => {
    logger.info("source connected for a@b.com", { workspaceId: "ws1", provider: "github", accessToken: "gho_x" });
    expect(lines).toHaveLength(1);
    const { level, entry } = lines[0];
    expect(level).toBe("info");
    expect(entry).toMatchObject({ level: "info", msg: "source connected for ***@b.com", workspaceId: "ws1", provider: "github", accessToken: "[redacted]" });
    expect(typeof entry.ts).toBe("string");
  });

  it("serialises errors under `error`", () => {
    logger.error("sync failed", { error: new Error("boom") });
    expect(lines[0].entry.error).toMatchObject({ name: "Error", message: "boom" });
    expect(lines[0].level).toBe("error");
  });

  it("respects LOG_LEVEL", () => {
    vi.stubEnv("LOG_LEVEL", "warn");
    logger.info("hidden");
    logger.warn("shown");
    expect(lines.map((l) => l.entry.msg)).toEqual(["shown"]);
  });

  it("child loggers carry bound fields", () => {
    logger.child({ jobId: "j1" }).info("done");
    expect(lines[0].entry.jobId).toBe("j1");
  });
});

describe("withRequestLogging", () => {
  it("adds request context, logs status and duration, and echoes x-request-id", async () => {
    const handler = withRequestLogging(async () => {
      setLogContext({ workspaceId: "ws-123" });
      logger.info("inside handler");
      return new Response(JSON.stringify({ ok: true }), { status: 201 });
    });
    const res = await handler(new Request("https://app.test/api/things?token=abc", { headers: { "x-request-id": "req-abcdef12" } }));
    expect(res.status).toBe(201);
    expect(res.headers.get("x-request-id")).toBe("req-abcdef12");

    const [inner, done] = lines.map((l) => l.entry);
    expect(inner).toMatchObject({ msg: "inside handler", requestId: "req-abcdef12", route: "/api/things", method: "GET", workspaceId: "ws-123" });
    expect(done).toMatchObject({ msg: "request completed", status: 201, requestId: "req-abcdef12", workspaceId: "ws-123" });
    expect(typeof done.durationMs).toBe("number");
    // The query string (which may carry tokens) is never logged.
    expect(JSON.stringify(lines)).not.toContain("token=abc");
  });

  it("generates a request id when the incoming one is missing or invalid", async () => {
    const handler = withRequestLogging(async () => new Response("ok"));
    const res = await handler(new Request("https://app.test/api/x", { headers: { "x-request-id": "bad id with spaces" } }));
    expect(res.headers.get("x-request-id")).toMatch(/^[0-9a-f-]{36}$/);
  });

  it("logs 4xx as warn and 5xx as error", async () => {
    await withRequestLogging(async () => new Response("", { status: 404 }))(new Request("https://app.test/a"));
    await withRequestLogging(async () => new Response("", { status: 503 }))(new Request("https://app.test/b"));
    expect(lines.map((l) => l.level)).toEqual(["warn", "error"]);
  });

  it("turns a thrown error into a generic 500 without leaking the message", async () => {
    const handler = withRequestLogging(async () => {
      throw new Error("db password is hunter2 for a@b.com");
    }, { route: "/api/fixed" });
    const res = await handler(new Request("https://app.test/api/whatever"));
    expect(res.status).toBe(500);
    const body = await res.json();
    expect(body).toMatchObject({ success: false, error: "Internal Server Error" });
    expect(JSON.stringify(body)).not.toContain("hunter2");
    expect(lines[0].entry).toMatchObject({ level: "error", route: "/api/fixed", status: 500 });
    expect(JSON.stringify(lines[0].entry)).not.toContain("a@b.com");
  });

  it("passes route params through", async () => {
    const handler = withRequestLogging(async (_req: Request, ctx: { params: Promise<{ id: string }> }) => {
      const { id } = await ctx.params;
      return new Response(id);
    });
    const res = await handler(new Request("https://app.test/api/p/1"), { params: Promise.resolve({ id: "p1" }) });
    expect(await res.text()).toBe("p1");
  });
});
