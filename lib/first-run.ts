/**
 * Guided first run on Home: questions written from the workspace's own documents, so a new team's
 * first question is about something they recognise. Pure functions (no database), shared by
 * dashboard-data.ts and its tests.
 */

export interface FirstRunDocument {
  title: string;
  /** Source type of the document's source (notion, slack, github…). */
  sourceType: string;
  fileType?: string | null;
}

export interface HomeSuggestion {
  text: string;
  /** Source type for the chip's logo, or null for a general question. */
  source: string | null;
}

const TRACKERS = new Set(["linear", "jira", "github", "asana"]);
const CHATS = new Set(["slack", "microsoft_teams", "whatsapp"]);
const MAIL = new Set(["gmail", "microsoft_outlook"]);
const CALENDARS = new Set(["google_calendar", "microsoft_calendar"]);
const TICKETS = new Set(["zendesk", "intercom"]);
const CRM = new Set(["hubspot", "salesforce"]);

/** Longest title we quote in a question; longer ones are cut at a word. */
const MAX_TITLE = 60;

/**
 * A document title as people would say it: no " (v2)" revision suffix, no file extension, no
 * surrounding quotes, cut at a word when long. Empty when nothing readable is left.
 */
export function cleanTitle(raw: string): string {
  let t = raw.replace(/\s+/g, " ").trim();
  t = t.replace(/\s*\(v\d+\)$/i, "");
  t = t.replace(/\.(docx?|pdf|xlsx?|pptx?|txt|md|csv|rtf|odt|key|pages)$/i, "");
  t = t.replace(/^["'“‘]+|["'”’]+$/g, "").trim();
  if (t.length > MAX_TITLE) {
    const cut = t.slice(0, MAX_TITLE);
    const space = cut.lastIndexOf(" ");
    t = `${(space > 30 ? cut.slice(0, space) : cut).replace(/[\s,;:–-]+$/, "")}…`;
  }
  // A title that is only an id or punctuation ("123", "—") makes a poor question.
  return /[a-z]{3,}/i.test(t) ? t : "";
}

/** One question about a document, worded for the kind of tool it came from. */
export function questionFor(doc: FirstRunDocument): string | null {
  const title = cleanTitle(doc.title);
  if (!title) return null;
  const q = `“${title}”`;
  const lower = title.toLowerCase();
  if (TRACKERS.has(doc.sourceType)) return `What's the latest on ${q}?`;
  if (CHATS.has(doc.sourceType)) return `What was discussed in ${q} recently?`;
  if (MAIL.has(doc.sourceType)) return `Summarize the email ${q}`;
  if (CALENDARS.has(doc.sourceType)) return `What was the meeting ${q} about?`;
  if (TICKETS.has(doc.sourceType)) return `What is the customer asking in ${q}?`;
  if (CRM.has(doc.sourceType)) return `Where do things stand with ${q}?`;
  if (/\bdecision|\bdecided\b/.test(lower)) return `What was decided in ${q}?`;
  if (/\b(incident|outage|postmortem|post-mortem)\b/.test(lower)) return `What went wrong in ${q} and what was done about it?`;
  if (/\b(roadmap|plan|planning|strategy|okrs?)\b/.test(lower)) return `What are the main goals in ${q}?`;
  if (/\b(guide|handbook|onboarding|how to|playbook|runbook)\b/.test(lower)) return `What are the key steps in ${q}?`;
  return `Summarize ${q}`;
}

/**
 * Up to `limit` questions from recent documents (newest first), taking turns between sources so one
 * busy tool doesn't fill the list, and skipping repeats of the same title.
 */
export function questionsFromDocuments(docs: FirstRunDocument[], limit = 4): HomeSuggestion[] {
  const bySource = new Map<string, FirstRunDocument[]>();
  for (const d of docs) {
    const list = bySource.get(d.sourceType) ?? [];
    list.push(d);
    bySource.set(d.sourceType, list);
  }
  const queues = [...bySource.values()];
  const seen = new Set<string>();
  const out: HomeSuggestion[] = [];
  while (out.length < limit && queues.some((q) => q.length > 0)) {
    for (const queue of queues) {
      if (out.length >= limit) break;
      while (queue.length > 0) {
        const doc = queue.shift()!;
        const key = cleanTitle(doc.title).toLowerCase();
        if (!key || seen.has(key)) continue;
        const text = questionFor(doc);
        if (!text) continue;
        seen.add(key);
        out.push({ text, source: doc.sourceType });
        break;
      }
    }
  }
  return out;
}
