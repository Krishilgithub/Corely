/**
 * Minimal Slack Web API client for the connector (CON-09, CON-15).
 *
 * - Every call goes through fetchWithRetry (lib/retry.ts): HTTP 429 waits for Retry-After, 5xx and
 *   network errors back off with jitter.
 * - A client-side limiter keeps each method under its documented tier (per app, per workspace,
 *   per minute): Tier 2 = 20, Tier 3 = 50, Tier 4 = 100. Apps that are not Marketplace-approved and
 *   were created after 2025-05-29 get 1 request/minute on conversations.history/replies; set
 *   SLACK_HISTORY_REQUESTS_PER_MINUTE=1 for those (429s are handled either way).
 * - `ok:false` answers become SlackApiError with Slack's error code; revoked/expired tokens become a
 *   clear "reconnect Slack" message.
 * https://api.slack.com/apis/rate-limits
 */
import { fetchWithRetry, HttpError, type RetryOptions } from "@/lib/retry";

const SLACK_API = "https://slack.com/api/";

/**
 * Every bot scope Noviant's Slack app asks for, in one list (the connect route requests exactly this).
 * Existing installs keep the scopes they granted: adding one here means those workspaces must
 * reconnect Slack to get it (learning/34-integration-fixes-3a.md). App manifest:
 * learning/21-slack-notion.md.
 *
 * - Ingestion (read): channels, private channels, group DMs and DMs where the bot is a member, user
 *   profiles and emails (identity matching for ACLs), files shared in messages.
 * - Workflows and Ask proposals (write, always behind an Approval): chat:write
 *   (lib/actions/providers/slack.ts SLACK_WRITE_SCOPES).
 * - The Noviant bot (lib/bots/slack): slash command, @mentions and DMs to the bot.
 */
export const SLACK_BOT_SCOPES = [
  // Ingestion
  "channels:read",
  "channels:history",
  "groups:read",
  "groups:history",
  "mpim:read",
  "mpim:history",
  "im:read",
  "im:history",
  "users:read",
  "users:read.email",
  "files:read",
  // Workflow actions
  "chat:write",
  // Bot
  "commands",
  "app_mentions:read",
];


export type SlackTier = 1 | 2 | 3 | 4;

export const METHOD_TIERS: Record<string, SlackTier> = {
  "auth.test": 4,
  "conversations.list": 2,
  "conversations.history": 3,
  "conversations.replies": 3,
  "conversations.members": 4,
  "conversations.info": 3,
  "users.info": 4,
  "users.list": 2,
  "files.info": 4,
  "team.info": 3,
};

const TIER_PER_MINUTE: Record<SlackTier, number> = { 1: 1, 2: 20, 3: 50, 4: 100 };

const AUTH_ERRORS = new Set([
  "invalid_auth",
  "not_authed",
  "token_revoked",
  "token_expired",
  "account_inactive",
  "app_uninstalled",
  "team_access_not_granted",
  "no_permission",
]);

export class SlackApiError extends Error {
  readonly code: string;
  readonly method: string;
  constructor(method: string, code: string, message?: string) {
    super(message ?? `Slack ${method} failed: ${code}`);
    this.name = "SlackApiError";
    this.code = code;
    this.method = method;
  }
}

/** The token was revoked, expired or the app was removed: retrying cannot help. */
export class SlackAuthError extends SlackApiError {
  constructor(method: string, code: string) {
    super(method, code, `Slack access is no longer valid (${code}). Reconnect Slack from the Sources page.`);
    this.name = "SlackAuthError";
  }
}

export interface SlackFile {
  id: string;
  name?: string;
  title?: string;
  mimetype?: string;
  filetype?: string;
  size?: number;
  mode?: string; // hosted | snippet | external | tombstone | post | docs | …
  url_private?: string;
  url_private_download?: string;
  permalink?: string;
  created?: number;
  timestamp?: number;
  is_external?: boolean;
  file_access?: string; // "visible" | "check_file_info" (Slack Connect)
}

export interface SlackMessage {
  type?: string;
  subtype?: string;
  ts: string;
  thread_ts?: string;
  reply_count?: number;
  /** Who replied in this thread (thread roots in conversations.history/replies). */
  reply_users?: string[];
  latest_reply?: string;
  user?: string;
  bot_id?: string;
  /** The Slack app that posted a bot message. */
  app_id?: string;
  username?: string;
  bot_profile?: { name?: string; app_id?: string };
  text?: string;
  files?: SlackFile[];
  attachments?: Array<{ fallback?: string; text?: string; title?: string; pretext?: string }>;
  hidden?: boolean;
  edited?: { ts?: string };
}

export interface SlackChannel {
  id: string;
  name?: string;
  is_channel?: boolean;
  is_group?: boolean;
  is_im?: boolean;
  is_mpim?: boolean;
  is_private?: boolean;
  is_archived?: boolean;
  is_member?: boolean;
  is_ext_shared?: boolean;
  /** DM partner (ims only). */
  user?: string;
  topic?: { value?: string };
  purpose?: { value?: string };
}

export interface SlackUser {
  id: string;
  name?: string;
  real_name?: string;
  deleted?: boolean;
  is_bot?: boolean;
  is_app_user?: boolean;
  profile?: { display_name?: string; real_name?: string; email?: string };
}

export interface SlackClientOptions {
  token: string;
  /** Requests per minute per method, overriding the tier defaults. */
  perMinute?: Record<string, number>;
  /** Injected for tests. */
  sleep?: (ms: number) => Promise<void>;
  now?: () => number;
  retry?: RetryOptions;
}

type Params = Record<string, string | number | boolean | undefined>;

export class SlackClient {
  private readonly token: string;
  private readonly perMinute: Record<string, number>;
  private readonly sleep: (ms: number) => Promise<void>;
  private readonly now: () => number;
  private readonly retry: RetryOptions;
  private readonly windows = new Map<string, number[]>();

  constructor(options: SlackClientOptions) {
    this.token = options.token;
    const historyLimit = Number(process.env.SLACK_HISTORY_REQUESTS_PER_MINUTE) || 0;
    this.perMinute = {
      ...(historyLimit > 0 ? { "conversations.history": historyLimit, "conversations.replies": historyLimit } : {}),
      ...(options.perMinute ?? {}),
    };
    this.sleep = options.sleep ?? (ms => new Promise(resolve => setTimeout(resolve, ms)));
    this.now = options.now ?? Date.now;
    // Slack's Retry-After for history on restricted apps is ~60 s; allow a little more than the default.
    this.retry = { retries: 5, maxRetryAfterMs: 90_000, sleep: this.sleep, ...(options.retry ?? {}) };
  }

  limitFor(method: string): number {
    return this.perMinute[method] ?? TIER_PER_MINUTE[METHOD_TIERS[method] ?? 3];
  }

  /** Sliding one-minute window per method. */
  private async throttle(method: string): Promise<void> {
    const limit = Math.max(1, this.limitFor(method));
    const window = this.windows.get(method) ?? [];
    let now = this.now();
    while (window.length > 0 && window[0] <= now - 60_000) window.shift();
    if (window.length >= limit) {
      await this.sleep(Math.max(0, window[0] + 60_000 - now));
      now = this.now();
      while (window.length > 0 && window[0] <= now - 60_000) window.shift();
    }
    window.push(now);
    this.windows.set(method, window);
  }

  async call<T extends object>(method: string, params: Params = {}): Promise<T> {
    await this.throttle(method);
    const query = new URLSearchParams();
    for (const [key, value] of Object.entries(params)) {
      if (value !== undefined && value !== "") query.set(key, String(value));
    }
    const qs = query.toString();
    const url = `${SLACK_API}${method}${qs ? `?${qs}` : ""}`;
    const res = await fetchWithRetry(url, { headers: { Authorization: `Bearer ${this.token}` } }, this.retry);
    if (!res.ok) {
      const retryAfter = res.headers.get("retry-after");
      throw new HttpError(
        res.status === 429 ? `Slack rate limit on ${method}; the sync will retry later` : `Slack ${method} failed: HTTP ${res.status}`,
        res.status,
        retryAfter && /^\d+$/.test(retryAfter) ? Number(retryAfter) * 1000 : null
      );
    }
    const body = (await res.json()) as { ok?: boolean; error?: string; needed?: string } & T;
    if (!body.ok) {
      const code = body.error ?? "unknown_error";
      if (code === "ratelimited") throw new HttpError(`Slack rate limit on ${method}; the sync will retry later`, 429);
      if (AUTH_ERRORS.has(code)) throw new SlackAuthError(method, code);
      if (code === "missing_scope") {
        throw new SlackApiError(method, code, `Slack ${method} needs the "${body.needed ?? "?"}" scope. Reconnect Slack to grant it.`);
      }
      throw new SlackApiError(method, code);
    }
    return body;
  }

  /** Every page of a cursor-paginated method, yielding the array under `key`. */
  async *pages<T>(method: string, params: Params, key: string): AsyncGenerator<T[]> {
    let cursor: string | undefined;
    for (let page = 0; page < 100_000; page++) {
      const body = await this.call<Record<string, unknown> & { response_metadata?: { next_cursor?: string } }>(method, {
        limit: 200,
        ...params,
        cursor,
      });
      yield ((body[key] as T[] | undefined) ?? []);
      const next = body.response_metadata?.next_cursor;
      if (!next) return;
      cursor = next;
    }
  }

  async all<T>(method: string, params: Params, key: string): Promise<T[]> {
    const out: T[] = [];
    for await (const page of this.pages<T>(method, params, key)) out.push(...page);
    return out;
  }
}
