/**
 * Slack Web API calls the bot makes (chat.postMessage, chat.postEphemeral, conversations.info,
 * users.info) and replies through a slash command's response_url.
 * The bot token is the one stored on the workspace's Slack source (encrypted, lib/crypto).
 */
import { fetchWithRetry, HttpError } from "@/lib/retry";
import { SlackApiError, SlackAuthError, SlackClient } from "@/modules/sources/connectors/slack-api";
import type { SlackMessage } from "./format";

const SLACK_API = "https://slack.com/api/";

const AUTH_ERRORS = new Set(["invalid_auth", "not_authed", "token_revoked", "token_expired", "account_inactive", "app_uninstalled"]);

/** POST a Web API method with a JSON body. Throws SlackApiError on ok:false. */
export async function slackApi<T extends object = Record<string, unknown>>(
  token: string,
  method: string,
  body: Record<string, unknown>
): Promise<T & { ok: true }> {
  const res = await fetchWithRetry(
    `${SLACK_API}${method}`,
    {
      method: "POST",
      headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json; charset=utf-8" },
      body: JSON.stringify(body),
    },
    { retries: 2, maxRetryAfterMs: 10_000 }
  );
  if (!res.ok) throw new HttpError(`Slack ${method} failed: HTTP ${res.status}`, res.status);
  const json = (await res.json()) as { ok?: boolean; error?: string; needed?: string } & T;
  if (!json.ok) {
    const code = json.error ?? "unknown_error";
    if (AUTH_ERRORS.has(code)) throw new SlackAuthError(method, code);
    if (code === "missing_scope") throw new SlackApiError(method, code, `Slack ${method} needs the "${json.needed ?? "?"}" scope. Reconnect Slack to grant it.`);
    throw new SlackApiError(method, code);
  }
  return json as T & { ok: true };
}

export async function slackPostMessage(
  token: string,
  input: { channel: string; threadTs?: string | null; message: SlackMessage; unfurl?: boolean }
): Promise<{ ts: string; channel: string }> {
  const res = await slackApi<{ ts: string; channel: string }>(token, "chat.postMessage", {
    channel: input.channel,
    ...(input.threadTs ? { thread_ts: input.threadTs } : {}),
    text: input.message.text,
    blocks: input.message.blocks,
    unfurl_links: input.unfurl ?? false,
    unfurl_media: false,
  });
  return { ts: res.ts, channel: res.channel };
}

export async function slackPostEphemeral(
  token: string,
  input: { channel: string; user: string; threadTs?: string | null; message: SlackMessage }
): Promise<void> {
  await slackApi(token, "chat.postEphemeral", {
    channel: input.channel,
    user: input.user,
    ...(input.threadTs ? { thread_ts: input.threadTs } : {}),
    text: input.message.text,
    blocks: input.message.blocks,
  });
}

export interface SlackChannelInfo {
  id: string;
  is_im?: boolean;
  is_mpim?: boolean;
  is_private?: boolean;
  is_ext_shared?: boolean;
  is_pending_ext_shared?: boolean;
  is_shared?: boolean;
}

export async function slackChannelInfo(token: string, channel: string): Promise<SlackChannelInfo> {
  // Read methods take query/form parameters, not JSON bodies.
  const res = await new SlackClient({ token, retry: { retries: 2 } }).call<{ channel: SlackChannelInfo }>("conversations.info", { channel });
  return res.channel;
}

export interface SlackUserInfo {
  id: string;
  name?: string;
  real_name?: string;
  is_bot?: boolean;
  is_restricted?: boolean;
  is_ultra_restricted?: boolean;
  deleted?: boolean;
  profile?: { email?: string; display_name?: string; real_name?: string };
}

export async function slackUserInfo(token: string, user: string): Promise<SlackUserInfo> {
  const res = await new SlackClient({ token, retry: { retries: 2 } }).call<{ user: SlackUserInfo }>("users.info", { user });
  return res.user;
}

/** True for a response_url Slack issued (https on hooks.slack.com / *.slack.com). */
export function isSlackResponseUrl(value: unknown): value is string {
  if (typeof value !== "string" || value.length > 2048) return false;
  try {
    const u = new URL(value);
    const host = u.hostname.toLowerCase();
    return u.protocol === "https:" && (host === "hooks.slack.com" || host.endsWith(".slack.com")) && !u.username && !u.password;
  } catch {
    return false;
  }
}

/**
 * Reply through a slash command / interaction response_url (valid 30 minutes, 5 uses).
 * `responseType` "ephemeral" shows it only to the person who ran the command.
 */
export async function postToResponseUrl(
  responseUrl: string,
  message: SlackMessage,
  options: { responseType?: "ephemeral" | "in_channel"; replaceOriginal?: boolean } = {}
): Promise<void> {
  if (!isSlackResponseUrl(responseUrl)) throw new Error("Not a Slack response_url");
  const res = await fetchWithRetry(
    responseUrl,
    {
      method: "POST",
      headers: { "Content-Type": "application/json; charset=utf-8" },
      body: JSON.stringify({
        response_type: options.responseType ?? "ephemeral",
        replace_original: options.replaceOriginal ?? false,
        text: message.text,
        blocks: message.blocks,
      }),
    },
    { retries: 2, maxRetryAfterMs: 10_000 }
  );
  if (!res.ok) throw new HttpError(`Slack response_url failed: HTTP ${res.status}`, res.status);
}
