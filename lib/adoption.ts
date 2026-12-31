import { prisma } from "@/lib/db";
import { getDocumentAccessContext } from "@/lib/document-access";
import type { AccessUser } from "@/lib/source-access";
import { activeMemberWhere } from "@/app/api/workspace/members/helpers";

/**
 * Adoption for admins (Settings → Adoption): who asks Noviant questions, by team; which questions it
 * couldn't answer; which words keep coming up in those; and which sources answers draw on.
 *
 * Privacy: question text is only shown from conversations shared with the workspace. Questions in
 * private chats are counted, never quoted, and never feed the knowledge-gap words. Sources are limited
 * to the ones the viewing admin can read themselves.
 */

/** Start of the answer Ask Noviant saves when it finds nothing (app/api/ask NO_KNOWLEDGE_RESPONSE). */
const ASK_NO_KNOWLEDGE = "I don't have enough information about that in the connected knowledge base.";
/** Start of the bots' equivalent (lib/bots/answer.ts BOT_NO_KNOWLEDGE). */
const BOT_NO_KNOWLEDGE = "I couldn't find anything about that in the knowledge you can access in Noviant.";

const STOPWORDS = new Set(
  (
    "a an and are as at be been but by can could did do does for from had has have how i if in into is it its " +
    "me my of on or our please should so tell than that the their them there these they this to us was we were " +
    "what when where which who whom why will with would you your about any all also get give list show summarize " +
    "summary find know latest recent recently new last week month today happened happening going status update " +
    "updates explain describe anything something there's what's who's"
  ).split(" ")
);

/** Lower-case, collapse spaces, drop trailing punctuation: so "Pricing?" and "pricing" group together. */
export function normalizeQuestion(text: string): string {
  return text.toLowerCase().replace(/\s+/g, " ").trim().replace(/[\s?.!]+$/, "");
}

/** The words that recur across unanswered questions (at least twice), most frequent first. */
export function gapTerms(questions: string[], limit = 8): { term: string; count: number }[] {
  const counts = new Map<string, number>();
  for (const q of questions) {
    const words = new Set(
      q
        .toLowerCase()
        .replace(/[“”"'`]/g, " ")
        .split(/[^\p{L}\p{N}-]+/u)
        .map((w) => w.replace(/^-+|-+$/g, ""))
        .filter((w) => w.length >= 3 && !STOPWORDS.has(w) && !/^\d+$/.test(w))
    );
    for (const w of words) counts.set(w, (counts.get(w) ?? 0) + 1);
  }
  return [...counts.entries()]
    .filter(([, n]) => n >= 2)
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    .slice(0, limit)
    .map(([term, count]) => ({ term, count }));
}

export interface TeamUsage {
  id: string | null;
  name: string;
  members: number;
  /** Members who asked at least one question in the window. */
  active: number;
  questions: number;
  lastAskedAt: string | null;
}

/** Groups people into their teams (a person in two teams counts in both; nobody's dropped). */
export function summarizeTeams(
  people: { id: string; teams: { id: string; name: string }[] }[],
  asked: Map<string, { questions: number; last: Date }>
): TeamUsage[] {
  const rows = new Map<string, TeamUsage & { lastAt: number }>();
  const add = (key: string, id: string | null, name: string, personId: string) => {
    const row = rows.get(key) ?? { id, name, members: 0, active: 0, questions: 0, lastAskedAt: null, lastAt: 0 };
    row.members += 1;
    const a = asked.get(personId);
    if (a && a.questions > 0) {
      row.active += 1;
      row.questions += a.questions;
      if (a.last.getTime() > row.lastAt) row.lastAt = a.last.getTime();
    }
    rows.set(key, row);
  };
  for (const p of people) {
    if (p.teams.length === 0) add("", null, "No team", p.id);
    for (const t of p.teams) add(t.id, t.id, t.name, p.id);
  }
  return [...rows.values()]
    .map(({ lastAt, ...r }) => ({ ...r, lastAskedAt: lastAt ? new Date(lastAt).toISOString() : null }))
    .sort((a, b) => (a.id === null ? 1 : b.id === null ? -1 : b.questions - a.questions || a.name.localeCompare(b.name)));
}

export interface AdoptionSummary {
  days: number;
  members: number;
  activePeople: number;
  questions: number;
  /** Share of questions that got an answer (not "nothing found"). */
  answeredRate: number | null;
  teams: TeamUsage[];
  unanswered: {
    total: number;
    /** Unanswered questions in private chats: counted, never shown. */
    privateCount: number;
    /** From shared conversations, grouped by wording. */
    top: { text: string; times: number; lastAskedAt: string }[];
    gaps: { term: string; count: number }[];
  };
  sources: { id: string; name: string; type: string; answers: number }[];
}

const round = (v: number) => Math.round(v * 1000) / 1000;

export async function workspaceAdoption(user: AccessUser & { workspaceId: string }, days: number, now = new Date()): Promise<AdoptionSummary> {
  const workspaceId = user.workspaceId;
  const since = new Date(now.getTime() - days * 86_400_000);

  const [people, askedRows, unansweredRows, sourceRows, ctx] = await Promise.all([
    prisma.user.findMany({
      where: activeMemberWhere(workspaceId),
      select: { id: true, teams: { where: { workspaceId }, select: { id: true, name: true } } },
    }),
    prisma.$queryRaw<{ user_id: string; questions: number; last: Date }[]>`
      SELECT cs.user_id, count(*)::int AS questions, max(cm.created_at) AS last
      FROM chat_messages cm JOIN chat_sessions cs ON cs.id = cm.session_id
      WHERE cs.workspace_id = ${workspaceId}::uuid AND cm.sender = 'user' AND cm.created_at >= ${since}
      GROUP BY cs.user_id`,
    // Each "nothing found" answer with the question asked just before it in the same conversation.
    prisma.$queryRaw<{ visibility: string; question: string | null; asked_at: Date }[]>`
      SELECT cs.visibility, q.text AS question, cm.created_at AS asked_at
      FROM chat_messages cm
      JOIN chat_sessions cs ON cs.id = cm.session_id
      LEFT JOIN LATERAL (
        SELECT u.text FROM chat_messages u
        WHERE u.session_id = cm.session_id AND u.sender = 'user' AND u.created_at <= cm.created_at
        ORDER BY u.created_at DESC LIMIT 1
      ) q ON true
      WHERE cs.workspace_id = ${workspaceId}::uuid AND cm.sender = 'corely' AND cm.created_at >= ${since}
        AND (starts_with(cm.text, ${ASK_NO_KNOWLEDGE}) OR starts_with(cm.text, ${BOT_NO_KNOWLEDGE}))
      ORDER BY cm.created_at DESC
      LIMIT 5000`,
    // Answers that drew on each source (a source counts once per answer).
    prisma.$queryRaw<{ source_id: string; answers: number }[]>`
      SELECT s.value->>'sourceId' AS source_id, count(DISTINCT cm.id)::int AS answers
      FROM chat_messages cm
      JOIN chat_sessions cs ON cs.id = cm.session_id
      CROSS JOIN LATERAL jsonb_array_elements(CASE WHEN jsonb_typeof(cm.sources) = 'array' THEN cm.sources ELSE '[]'::jsonb END) s
      WHERE cs.workspace_id = ${workspaceId}::uuid AND cm.sender = 'corely' AND cm.created_at >= ${since}
        AND s.value ? 'sourceId'
      GROUP BY 1`,
    getDocumentAccessContext(user),
  ]);

  const asked = new Map(askedRows.map((r) => [r.user_id, { questions: r.questions, last: r.last }]));
  const memberIds = new Set(people.map((p) => p.id));
  const questions = askedRows.reduce((n, r) => n + r.questions, 0);
  const activePeople = askedRows.filter((r) => memberIds.has(r.user_id) && r.questions > 0).length;

  const shared = unansweredRows.filter((r) => r.visibility === "workspace" && r.question);
  const grouped = new Map<string, { text: string; times: number; last: Date }>();
  for (const r of shared) {
    const key = normalizeQuestion(r.question!);
    const g = grouped.get(key);
    if (g) {
      g.times += 1;
      if (r.asked_at > g.last) g.last = r.asked_at;
    } else grouped.set(key, { text: r.question!.trim().slice(0, 300), times: 1, last: r.asked_at });
  }

  const readable = ctx.sourceIds;
  const sourceInfo = readable.length
    ? await prisma.source.findMany({ where: { id: { in: readable }, workspaceId }, select: { id: true, name: true, type: true } })
    : [];
  const answersBySource = new Map(sourceRows.map((r) => [r.source_id, r.answers]));

  return {
    days,
    members: people.length,
    activePeople,
    questions,
    answeredRate: questions > 0 ? round(Math.max(0, questions - unansweredRows.length) / questions) : null,
    teams: summarizeTeams(people, asked),
    unanswered: {
      total: unansweredRows.length,
      privateCount: unansweredRows.length - unansweredRows.filter((r) => r.visibility === "workspace").length,
      top: [...grouped.values()]
        .sort((a, b) => b.times - a.times || b.last.getTime() - a.last.getTime())
        .slice(0, 10)
        .map((g) => ({ text: g.text, times: g.times, lastAskedAt: g.last.toISOString() })),
      gaps: gapTerms(shared.map((r) => r.question!)),
    },
    sources: sourceInfo
      .map((s) => ({ ...s, answers: answersBySource.get(s.id) ?? 0 }))
      .sort((a, b) => b.answers - a.answers || a.name.localeCompare(b.name)),
  };
}
