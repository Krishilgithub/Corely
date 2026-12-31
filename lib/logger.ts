/**
 * Structured JSON logging with redaction.
 *
 * Every line is one JSON object: { ts, level, msg, requestId, workspaceId, userId,
 * route, method, status, durationMs, error, ...fields }. Vercel, Docker and most log
 * pipelines parse that directly.
 *
 * Redaction policy (applied to every field, nested objects and error messages):
 *   - secrets by key: password, secret, token, authorization, cookie, api key, …  → "[redacted]"
 *   - user content by key: prompt, question, answer, messages, content, body, …   → "[redacted:<n> chars]"
 *   - inside any string: email addresses → "***@domain", bearer/JWT/provider tokens
 *     and Noviant ciphertexts → "[redacted]", secret query parameters → "[redacted]".
 * So `logger.info("…", { question })` is safe, but prefer not to pass user content at all.
 *
 * Usage:
 *   import { logger, withRequestLogging, setLogContext } from "@/lib/logger";
 *   export const GET = withRequestLogging(async (req) => {
 *     const { user } = await auth();
 *     setLogContext({ workspaceId: user.workspaceId, userId: user.id });
 *     logger.info("listed sources", { count });
 *     return successResponse(...);
 *   });
 *
 * LOG_LEVEL = debug | info | warn | error (default: debug in development, info otherwise).
 */
import { AsyncLocalStorage } from "node:async_hooks";

export type LogLevel = "debug" | "info" | "warn" | "error";

export interface LogContext {
  requestId?: string;
  workspaceId?: string;
  userId?: string;
  route?: string;
  method?: string;
}

export type LogFields = Record<string, unknown> & {
  requestId?: string;
  workspaceId?: string;
  route?: string;
  durationMs?: number;
  error?: unknown;
};

const LEVELS: Record<LogLevel, number> = { debug: 10, info: 20, warn: 30, error: 40 };

// ── Redaction ────────────────────────────────────────────────────────────

const SECRET_KEY_RE =
  /pass(word|wd|phrase)?$|secret|token|authorization|cookie|api[-_]?key|private[-_]?key|credential|signature|^otp$|totp|mfa[-_]?code|recovery[-_]?code|^code$|^state$/i;
/** Non-secret keys that would otherwise match SECRET_KEY_RE. */
const SAFE_KEYS = new Set(["inputTokens", "outputTokens", "tokenCount", "token_count", "tokenExpiry", "maxTokens", "max_tokens"]);
const CONTENT_KEY_RE =
  /^(prompt|prompts|system|question|answer|completion|query|q|text|content|rawContent|raw_content|body|html|input|output|messages|input\.value|output\.value|llm\.input_messages.*|llm\.output_messages.*|llm\.prompts.*|gen_ai\.(prompt|completion|input|output).*)$/i;

const EMAIL_RE = /\b[A-Za-z0-9._%+-]+@([A-Za-z0-9.-]+\.[A-Za-z]{2,})\b/g;
const TOKEN_PATTERNS: RegExp[] = [
  /\bBearer\s+[A-Za-z0-9._~+/=-]+/gi,
  /\beyJ[A-Za-z0-9_-]{5,}\.[A-Za-z0-9_-]{5,}\.[A-Za-z0-9_-]*/g, // JWT
  /\bv2:[A-Za-z0-9_-]{1,32}:[A-Za-z0-9_-]+:[A-Za-z0-9_-]+:[A-Za-z0-9_-]*/g, // Noviant ciphertext
  /\bU2FsdGVkX1[A-Za-z0-9+/=]+/g, // legacy crypto-js ciphertext
  /\b(sk-ant-|sk-|rk_live_|sk_live_|sk_test_|whsec_|re_|ghp_|gho_|ghu_|ghs_|ghr_|github_pat_|xox[abprse]-|xapp-|lin_api_|lin_oauth_|secret_|ntn_|ya29\.|1\/\/|AIza|AKIA|ck_)(?=[A-Za-z0-9._/+=-]*\d)[A-Za-z0-9._/+=-]{8,}/g,
  /\b(?=[A-Za-z0-9_-]*\d)(?=[A-Za-z0-9_-]*[A-Za-z])[A-Za-z0-9_-]{40,}\b/g, // long high-entropy strings
];
const SECRET_QUERY_RE =
  /([?&](?:code|state|token|access_token|refresh_token|id_token|key|api_key|apikey|signature|sig|password|secret|client_secret)=)[^&#\s"']*/gi;

/** Redacts secrets and personal data inside a free-text string. */
export function redactText(input: string): string {
  let out = input.replace(SECRET_QUERY_RE, "$1[redacted]");
  for (const re of TOKEN_PATTERNS) out = out.replace(re, "[redacted]");
  return out.replace(EMAIL_RE, "***@$1");
}

function contentPlaceholder(value: unknown): string {
  if (typeof value === "string") return `[redacted:${value.length} chars]`;
  if (Array.isArray(value)) return `[redacted:${value.length} items]`;
  return "[redacted]";
}

/** Deep-copies a value with the redaction policy applied. */
export function redact(value: unknown, depth = 0, seen = new WeakSet<object>()): unknown {
  if (value == null || typeof value === "number" || typeof value === "boolean") return value;
  if (typeof value === "string") return redactText(value);
  if (typeof value === "bigint") return value.toString();
  if (typeof value === "function" || typeof value === "symbol") return undefined;
  if (value instanceof Date) return value.toISOString();
  if (value instanceof Error) return serializeError(value);
  if (depth > 6) return "[truncated]";
  if (typeof value !== "object") return String(value);
  if (seen.has(value)) return "[circular]";
  seen.add(value);
  if (Array.isArray(value)) return value.slice(0, 50).map((v) => redact(v, depth + 1, seen));
  if (value instanceof Map) return redact(Object.fromEntries(value), depth, seen);
  if (typeof Headers !== "undefined" && value instanceof Headers) return redact(Object.fromEntries(value.entries()), depth, seen);

  const out: Record<string, unknown> = {};
  for (const [key, v] of Object.entries(value as Record<string, unknown>)) {
    if (v === undefined) continue;
    if (!SAFE_KEYS.has(key) && SECRET_KEY_RE.test(key)) out[key] = v === null || v === "" ? v : "[redacted]";
    else if (CONTENT_KEY_RE.test(key)) out[key] = contentPlaceholder(v);
    else out[key] = redact(v, depth + 1, seen);
  }
  return out;
}

/**
 * Applies the policy to OpenTelemetry-style flat attributes. Content keys
 * (input.value, output.value, llm.* messages, gen_ai.* prompts) are dropped
 * entirely rather than replaced, so prompt/answer text never leaves the process.
 */
export function redactAttributes<T extends Record<string, unknown>>(attrs: T): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [key, v] of Object.entries(attrs)) {
    if (CONTENT_KEY_RE.test(key) || /(^|\.)(prompt|completion|messages|query\.text|statement)(\.|$)/i.test(key)) continue;
    if (!SAFE_KEYS.has(key) && SECRET_KEY_RE.test(key)) {
      out[key] = "[redacted]";
      continue;
    }
    if (typeof v === "string") out[key] = redactText(v);
    else if (Array.isArray(v)) out[key] = v.map((x) => (typeof x === "string" ? redactText(x) : x));
    else out[key] = v;
  }
  return out;
}

export function serializeError(err: unknown): Record<string, unknown> {
  if (err instanceof Error) {
    const e = err as Error & { code?: unknown; status?: unknown };
    const out: Record<string, unknown> = { name: e.name, message: redactText(e.message) };
    if (typeof e.code === "string" || typeof e.code === "number") out.code = e.code;
    if (typeof e.status === "number") out.status = e.status;
    if (e.stack && process.env.NODE_ENV !== "production") out.stack = redactText(e.stack.split("\n").slice(0, 8).join("\n"));
    if (e.cause !== undefined) out.cause = e.cause instanceof Error ? serializeError(e.cause) : redact(e.cause);
    return out;
  }
  return { message: redactText(typeof err === "string" ? err : safeStringify(err)) };
}

function safeStringify(v: unknown): string {
  try {
    return JSON.stringify(redact(v)) ?? String(v);
  } catch {
    return String(v);
  }
}

// ── Context and output ──────────────────────────────────────────────────

const storage = new AsyncLocalStorage<LogContext>();

/** Runs `fn` with log context; every log line inside carries it. */
export function runWithLogContext<T>(ctx: LogContext, fn: () => T): T {
  return storage.run({ ...storage.getStore(), ...ctx }, fn);
}

/** Adds fields (e.g. workspaceId after auth) to the current request's log context. */
export function setLogContext(ctx: Partial<LogContext>): void {
  const store = storage.getStore();
  if (store) Object.assign(store, ctx);
}

export function getLogContext(): LogContext {
  return { ...storage.getStore() };
}

type Sink = (level: LogLevel, line: string) => void;

const defaultSink: Sink = (level, line) => {
  if (level === "error") console.error(line);
  else if (level === "warn") console.warn(line);
  else console.log(line);
};
let sink: Sink = defaultSink;

/** Test hook: capture log lines. Pass null to restore stdout/stderr. */
export function setLogSink(next: Sink | null): void {
  sink = next ?? defaultSink;
}

function minLevel(): number {
  const env = process.env.LOG_LEVEL?.toLowerCase() as LogLevel | undefined;
  if (env && env in LEVELS) return LEVELS[env];
  return process.env.NODE_ENV === "development" ? LEVELS.debug : LEVELS.info;
}

function write(level: LogLevel, msg: string, fields: LogFields | undefined, bound: Record<string, unknown>): void {
  if (LEVELS[level] < minLevel()) return;
  const { error, ...rest } = fields ?? {};
  const entry: Record<string, unknown> = {
    ts: new Date().toISOString(),
    level,
    msg: redactText(msg),
    ...(redact({ ...getLogContext(), ...bound, ...rest }) as Record<string, unknown>),
  };
  if (error !== undefined) entry.error = serializeError(error);
  let line: string;
  try {
    line = JSON.stringify(entry);
  } catch {
    line = JSON.stringify({ ts: entry.ts, level, msg: entry.msg, note: "unserialisable fields dropped" });
  }
  sink(level, line);
}

export interface Logger {
  debug(msg: string, fields?: LogFields): void;
  info(msg: string, fields?: LogFields): void;
  warn(msg: string, fields?: LogFields): void;
  error(msg: string, fields?: LogFields): void;
  /** A logger that adds `fields` to every line. */
  child(fields: Record<string, unknown>): Logger;
}

function makeLogger(bound: Record<string, unknown>): Logger {
  return {
    debug: (m, f) => write("debug", m, f, bound),
    info: (m, f) => write("info", m, f, bound),
    warn: (m, f) => write("warn", m, f, bound),
    error: (m, f) => write("error", m, f, bound),
    child: (fields) => makeLogger({ ...bound, ...fields }),
  };
}

export const logger: Logger = makeLogger({});

// ── Route handler wrapper ───────────────────────────────────────────────

const REQUEST_ID_RE = /^[A-Za-z0-9._:-]{8,128}$/;

function requestIdFrom(req: Request): string {
  const incoming = req.headers.get("x-request-id") || req.headers.get("x-vercel-id");
  return incoming && REQUEST_ID_RE.test(incoming) ? incoming : globalThis.crypto.randomUUID();
}

/**
 * Wraps a Next.js route handler: assigns a request id (reusing a valid incoming
 * `x-request-id` / `x-vercel-id`), logs one line per request with status and
 * duration, echoes `x-request-id` on the response, and turns an uncaught error
 * into a logged, generic 500 (no stack or message leaks to the client).
 */
export function withRequestLogging<Req extends Request, Rest extends unknown[]>(
  handler: (req: Req, ...rest: Rest) => Response | Promise<Response>,
  options: { route?: string } = {},
): (req: Req, ...rest: Rest) => Promise<Response> {
  return async (req: Req, ...rest: Rest) => {
    const requestId = requestIdFrom(req);
    let route = options.route;
    if (!route) {
      try {
        route = new URL(req.url).pathname;
      } catch {
        route = "unknown";
      }
    }
    const start = performance.now();
    return runWithLogContext({ requestId, route, method: req.method }, async () => {
      let res: Response;
      try {
        res = await handler(req, ...rest);
      } catch (error) {
        const durationMs = Math.round(performance.now() - start);
        logger.error("unhandled error in route handler", { status: 500, durationMs, error });
        return new Response(
          JSON.stringify({ success: false, error: "Internal Server Error", requestId, version: "v1" }),
          { status: 500, headers: { "content-type": "application/json", "x-request-id": requestId } },
        );
      }
      const durationMs = Math.round(performance.now() - start);
      const status = res.status;
      const level: LogLevel = status >= 500 ? "error" : status >= 400 ? "warn" : "info";
      logger[level]("request completed", { status, durationMs });
      try {
        res.headers.set("x-request-id", requestId);
      } catch {
        // Some responses (e.g. Response.redirect) have immutable headers.
      }
      return res;
    });
  };
}
