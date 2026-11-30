/**
 * Notion webhook events → connector work (CON-05). Pure; used by app/api/webhooks/notion.
 * https://developers.notion.com/reference/webhooks-events-delivery
 *
 *  page.created / content_updated / properties_updated / moved / undeleted → re-read that page
 *  page.deleted                                                            → delete it (and pages below it)
 *  database.* / data_source.* (created, content_updated, moved, undeleted,
 *                              schema_updated)                             → re-read rows edited since the event
 *  database.deleted / data_source.deleted                                  → delete its rows
 *  comment.*, view.*, file_upload.*, page.locked/unlocked                  → nothing to index
 */
import type { PendingItem } from "./slack-notion-state";

export interface NotionWebhookEvent {
  id?: string;
  type?: string;
  timestamp?: string;
  workspace_id?: string;
  entity?: { id?: string; type?: string };
  data?: { parent?: { id?: string; type?: string } };
}

const PAGE_UPDATES = new Set(["page.created", "page.content_updated", "page.properties_updated", "page.moved", "page.undeleted"]);
const CONTAINER_UPDATES = new Set(["created", "content_updated", "moved", "undeleted", "schema_updated"]);

export interface NotionEventWork {
  items: PendingItem[];
  /** Page/container ids whose documents can be removed immediately. */
  deleteNow: string[];
}

export function notionEventToPending(event: NotionWebhookEvent): NotionEventWork {
  const type = event.type ?? "";
  const id = event.entity?.id;
  if (!id || !/^[A-Za-z0-9-]{1,64}$/.test(id)) return { items: [], deleteNow: [] };
  const t = event.timestamp && !Number.isNaN(Date.parse(event.timestamp)) ? event.timestamp : undefined;

  if (PAGE_UPDATES.has(type)) return { items: [{ k: "page", id }], deleteNow: [] };
  if (type === "page.deleted") return { items: [{ k: "page_deleted", id }], deleteNow: [id] };

  const [kind, action] = type.split(".");
  if (kind === "database" || kind === "data_source") {
    if (action === "deleted") return { items: [{ k: "container_deleted", id }], deleteNow: [] };
    if (CONTAINER_UPDATES.has(action)) return { items: [{ k: kind, id, t }], deleteNow: [] };
  }
  return { items: [], deleteNow: [] };
}
