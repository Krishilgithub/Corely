/**
 * Provider clean-up when a source is disconnected (DELETE /api/sources/:id): tell the tool to stop
 * sending Noviant events for it. Runs before the source row is deleted (it needs the tokens).
 *
 *   google_drive        stop the changes.watch push channel
 *   gmail               users.stop (the Pub/Sub watch)
 *   github              delete the repository webhooks Noviant created
 *   microsoft_*         delete the Graph change-notification subscriptions
 *   jira                delete the dynamic webhooks registered for the source's projects
 *   zendesk             delete the ticket trigger and the webhooks Noviant created
 *   asana / box         delete the webhooks Noviant created
 *
 * Best effort and time-boxed (CLEANUP_TIMEOUT_MS in total): a failure or timeout is reported in the
 * result (logged and written into the audit row by the caller) and never blocks the disconnect.
 */
import type { Source } from "@prisma/client";

/** Longest the provider clean-up may hold up a disconnect. */
export const CLEANUP_TIMEOUT_MS = 8_000;

export type CleanupResult = Record<string, unknown>;

/** Outcome values that mean "something was left behind". */
const FAILED = new Set(["failed", "timed_out"]);

async function removeJiraWebhooks(source: Source): Promise<"removed" | "none" | "failed"> {
  const config = (source.config ?? {}) as { jiraWebhooks?: { ids?: unknown }; jiraWebhookIds?: unknown };
  const raw = Array.isArray(config.jiraWebhooks?.ids) ? config.jiraWebhooks!.ids : config.jiraWebhookIds;
  const ids = (Array.isArray(raw) ? raw : []).map(Number).filter((n) => Number.isSafeInteger(n) && n > 0);
  if (ids.length === 0) return "none";
  try {
    const [{ atlassianClientForSource }, { deleteJiraWebhooks }] = await Promise.all([
      import("@/modules/sources/connectors/atlassian-client"),
      import("@/modules/sources/connectors/atlassian-webhooks"),
    ]);
    await deleteJiraWebhooks(await atlassianClientForSource(source.id), ids);
    return "removed";
  } catch (err) {
    console.warn("[Jira] Webhook clean-up failed:", err instanceof Error ? err.message : err);
    return "failed";
  }
}

/** The clean-up for one source type, or null when the tool has nothing to stop. Never rejects. */
function cleanupWork(source: Source): Promise<CleanupResult> | null {
  const wrap = (key: string, work: () => Promise<unknown>) =>
    work()
      .then((outcome) => ({ [key]: outcome }))
      .catch(() => ({ [key]: "failed" }));

  switch (source.type) {
    case "google_drive":
      return wrap("pushChannel", async () => (await import("@/modules/sources/connectors/google-drive")).stopDriveWatch(source));
    case "gmail":
      return wrap("gmailWatch", async () => (await import("@/modules/sources/connectors/gmail-push")).stopGmailWatch(source));
    case "github":
      return wrap("webhooks", async () => (await import("@/modules/sources/connectors/github-webhooks")).removeCreatedRepoHooks(source));
    case "microsoft_outlook":
    case "microsoft_onedrive":
    case "microsoft_teams":
    case "microsoft_calendar":
      return wrap("subscriptions", async () => (await import("@/modules/sources/connectors/microsoft-subscriptions")).deleteGraphSubscriptions(source));
    case "jira":
      return wrap("webhooks", () => removeJiraWebhooks(source));
    case "zendesk":
      return wrap("webhooks", async () => (await import("@/modules/sources/connectors/zendesk-webhooks")).removeZendeskWebhooks(source));
    case "asana":
      return wrap("webhooks", async () => (await import("@/modules/sources/connectors/asana-webhooks")).removeAsanaWebhooks(source));
    case "box":
      return wrap("webhooks", async () => (await import("@/modules/sources/connectors/box-webhooks")).removeBoxWebhooks(source));
    default:
      return null;
  }
}

/** Run the source's clean-up within the time limit. Null when the tool needs none. */
export async function cleanUpProvider(source: Source, timeoutMs = CLEANUP_TIMEOUT_MS): Promise<CleanupResult | null> {
  const work = cleanupWork(source);
  if (!work) return null;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<CleanupResult>((resolve) => {
    timer = setTimeout(() => resolve({ cleanup: "timed_out" }), timeoutMs);
  });
  try {
    return await Promise.race([work, timeout]);
  } finally {
    clearTimeout(timer);
  }
}

/** True when the clean-up left something behind (logged as a warning; the delete still happens). */
export function cleanupIncomplete(result: CleanupResult | null): boolean {
  if (!result) return false;
  return Object.values(result).some(
    (v) => (typeof v === "string" && FAILED.has(v)) || ((v as { failed?: number } | null)?.failed ?? 0) > 0
  );
}
