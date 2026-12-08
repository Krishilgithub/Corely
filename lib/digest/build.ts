/**
 * Builds one person's digest for one workspace, using ONLY what that person may see:
 * memories through memoryReadWhere, insights through listInsightsFor (evidence re-checked), stale
 * documents from sources they connected, and questions from their own chats.
 *
 * Sections (each can be turned off in Profile → Digest):
 *   decisions  new active decisions since the last digest
 *   risks      open risks from memory (last 30 days) + open blocker/risk/contradiction insights
 *   staleDocs  documents in sources the person connected, cited by answers in the last 30 days,
 *              unchanged for the workspace's stale threshold (default 90 days)
 *   questions  open questions from memory + the person's own questions that found no sources
 *   automations  workflows the person owns: time saved since the last digest, and any that failed
 */
import { prisma } from "@/lib/db";
import { getDocumentAccessContext, type DocumentAccessContext } from "@/lib/document-access";
import { memoryReadWhere } from "@/lib/memory/access";
import { citationCounts, staleDaysFor } from "@/lib/insights/generate";
import { listInsightsFor } from "@/lib/insights/store";
import type { AccessUser } from "@/lib/source-access";
import { readDefinition } from "@/lib/workflows/definition";
import { formatMinutes, minutesPerRun } from "@/lib/workflows/impact";
import type { DigestPreferences, DigestSection } from "./prefs";

const DAY = 86_400_000;
const PER_SECTION = 8;

export interface DigestLink {
  title: string;
  detail?: string | null;
  /** In-app path (rendered with appUrl) or an external http(s) URL of the source document. */
  href?: string | null;
  meta?: string | null;
}

export interface Digest {
  userId: string;
  workspaceId: string;
  workspaceName: string;
  recipient: { email: string; name: string | null };
  since: Date;
  until: Date;
  sections: Partial<Record<DigestSection, DigestLink[]>>;
  /** Total items across sections. */
  total: number;
}

/** The person as seen inside the workspace (membership role), or null when not an active member. */
export async function accessUserFor(userId: string, workspaceId: string): Promise<(AccessUser & { email: string; name: string | null }) | null> {
  const user = await prisma.user.findUnique({
    where: { id: userId },
    select: { id: true, email: true, name: true, status: true, workspaceId: true, roleId: true, workspaceRole: { select: { permissions: true } }, memberships: { include: { role: { select: { permissions: true } } } } },
  });
  if (!user || user.status === "deactivated") return null;
  const m = user.memberships.find((x) => x.workspaceId === workspaceId);
  if (m) {
    if (m.status !== "active") return null;
    return { id: user.id, email: user.email, name: user.name, workspaceId, roleId: m.roleId, workspaceRole: m.role };
  }
  if (user.memberships.length > 0 || user.workspaceId !== workspaceId) return null;
  return { id: user.id, email: user.email, name: user.name, workspaceId, roleId: user.roleId, workspaceRole: user.workspaceRole };
}

function memoryLink(m: { id: string; title: string; content: string; sourceName: string; occurredAt: Date | null; createdAt: Date }): DigestLink {
  return {
    title: m.title,
    detail: m.content !== m.title ? m.content.slice(0, 240) : null,
    href: `/dashboard/memory?memory=${m.id}`,
    meta: `${m.sourceName} · ${(m.occurredAt ?? m.createdAt).toISOString().slice(0, 10)}`,
  };
}

async function decisions(ctx: DocumentAccessContext, since: Date): Promise<DigestLink[]> {
  const rows = await prisma.orgMemory.findMany({
    where: { AND: [memoryReadWhere(ctx), { type: "decision", status: "active", createdAt: { gte: since } }] },
    orderBy: { createdAt: "desc" },
    take: PER_SECTION,
    select: { id: true, title: true, content: true, sourceName: true, occurredAt: true, createdAt: true },
  });
  return rows.map(memoryLink);
}

async function risks(ctx: DocumentAccessContext, now: Date): Promise<DigestLink[]> {
  const [mem, insights] = await Promise.all([
    prisma.orgMemory.findMany({
      where: { AND: [memoryReadWhere(ctx), { type: "risk", status: "active", createdAt: { gte: new Date(now.getTime() - 30 * DAY) } }] },
      orderBy: { createdAt: "desc" },
      take: PER_SECTION,
      select: { id: true, title: true, content: true, sourceName: true, occurredAt: true, createdAt: true },
    }),
    listInsightsFor(ctx, { status: "open", limit: 50, now }),
  ]);
  const fromInsights = insights
    .filter((i) => ["blocker", "risk", "contradiction"].includes(i.kind))
    .slice(0, PER_SECTION)
    .map((i) => ({ title: i.title, detail: i.body.slice(0, 240), href: `/dashboard/insights?insight=${i.id}`, meta: `${i.severity} ${i.kind}` }));
  return [...fromInsights, ...mem.map(memoryLink)].slice(0, PER_SECTION);
}

async function staleDocs(ctx: DocumentAccessContext, now: Date): Promise<DigestLink[]> {
  if (ctx.ownedSourceIds.length === 0) return [];
  const ws = await prisma.workspace.findUnique({ where: { id: ctx.workspaceId }, select: { settings: true } });
  const cutoff = new Date(now.getTime() - staleDaysFor(ws?.settings) * DAY);
  const cites = await citationCounts(ctx.workspaceId, new Date(now.getTime() - 30 * DAY));
  if (cites.size === 0) return [];
  const docs = await prisma.document.findMany({
    where: { workspaceId: ctx.workspaceId, sourceId: { in: ctx.ownedSourceIds }, id: { in: [...cites.keys()] } },
    select: { id: true, title: true, url: true, sourceUpdatedAt: true, indexedAt: true, updatedAt: true, source: { select: { name: true } } },
  });
  return docs
    .map((d) => ({ d, changed: d.sourceUpdatedAt ?? d.indexedAt ?? d.updatedAt }))
    .filter(({ changed }) => changed < cutoff)
    .sort((a, b) => (cites.get(b.d.id) ?? 0) - (cites.get(a.d.id) ?? 0))
    .slice(0, PER_SECTION)
    .map(({ d, changed }) => ({
      title: d.title,
      detail: `Cited ${cites.get(d.id)} times in the last 30 days, last changed ${changed.toISOString().slice(0, 10)}.`,
      href: d.url,
      meta: d.source.name,
    }));
}

async function questions(ctx: DocumentAccessContext, since: Date, now: Date): Promise<DigestLink[]> {
  const [mem, unanswered] = await Promise.all([
    prisma.orgMemory.findMany({
      where: { AND: [memoryReadWhere(ctx), { type: "question", status: "active", createdAt: { gte: new Date(now.getTime() - 30 * DAY) } }] },
      orderBy: { createdAt: "desc" },
      take: PER_SECTION,
      select: { id: true, title: true, content: true, sourceName: true, occurredAt: true, createdAt: true },
    }),
    // The person's own questions that found nothing (Ask saves an empty source list for those).
    prisma.chatMessage.findMany({
      where: { sender: "corely", sources: { equals: [] }, createdAt: { gte: since }, session: { workspaceId: ctx.workspaceId, userId: ctx.userId } },
      orderBy: { createdAt: "desc" },
      take: PER_SECTION,
      select: { sessionId: true, createdAt: true, session: { select: { title: true } } },
    }),
  ]);
  const asked = unanswered.map((m) => ({
    title: m.session.title,
    detail: "Corely found nothing in your sources for this. Connect or sync the tool that has the answer, or save it to memory.",
    href: `/dashboard/ask-corely?session=${m.sessionId}`,
    meta: m.createdAt.toISOString().slice(0, 10),
  }));
  return [...mem.map(memoryLink), ...asked].slice(0, PER_SECTION);
}

/** The person's own workflows: what they saved since the last digest, failures first. Empty when none ran. */
async function automations(userId: string, workspaceId: string, since: Date): Promise<DigestLink[]> {
  const workflows = await prisma.workflow.findMany({ where: { workspaceId, createdById: userId }, select: { id: true, title: true, definition: true } });
  if (workflows.length === 0) return [];
  const counts = await prisma.workflowRun.groupBy({
    by: ["workflowId", "status"],
    where: { workspaceId, workflowId: { in: workflows.map((w) => w.id) }, createdAt: { gte: since } },
    _count: { _all: true },
  });
  const per = workflows
    .map((w) => {
      const rows = counts.filter((c) => c.workflowId === w.id);
      const runs = rows.reduce((n, c) => n + c._count._all, 0);
      const succeeded = rows.find((c) => c.status === "succeeded")?._count._all ?? 0;
      const failed = rows.find((c) => c.status === "failed")?._count._all ?? 0;
      return { w, runs, failed, minutes: succeeded * minutesPerRun(readDefinition(w.definition)) };
    })
    .filter((x) => x.runs > 0);
  if (per.length === 0) return [];
  const total = per.reduce((n, x) => n + x.minutes, 0);
  const runs = per.reduce((n, x) => n + x.runs, 0);
  const failed = per.reduce((n, x) => n + x.failed, 0);
  const headline: DigestLink = {
    title: total > 0 ? `Your automations saved about ${formatMinutes(total)}` : `Your automations ran ${runs} time${runs === 1 ? "" : "s"}`,
    detail: `${runs} run${runs === 1 ? "" : "s"}${failed ? `, ${failed} failed` : ", none failed"}. Estimated from the time each run saves.`,
    href: "/dashboard/workflows",
  };
  const href = (id: string) => `/dashboard/workflows?workflow=${encodeURIComponent(id)}`;
  const failing = per
    .filter((x) => x.failed > 0)
    .sort((a, b) => b.failed - a.failed)
    .map((x) => ({ title: x.w.title, detail: `Failed ${x.failed} of ${x.runs} runs. Open its run history to see why.`, href: href(x.w.id), meta: "Needs a look" }));
  const savers = per
    .filter((x) => x.failed === 0 && x.minutes > 0)
    .sort((a, b) => b.minutes - a.minutes)
    .map((x) => ({ title: x.w.title, detail: `${x.runs} run${x.runs === 1 ? "" : "s"}, saved about ${formatMinutes(x.minutes)}.`, href: href(x.w.id) }));
  return [headline, ...failing, ...savers].slice(0, PER_SECTION);
}

/** Builds the digest. `since` defaults to the last digest, or 7 days (weekly) / 1 day (daily). */
export async function buildDigest(userId: string, workspaceId: string, prefs: DigestPreferences, options: { now?: Date; since?: Date } = {}): Promise<Digest | null> {
  const now = options.now ?? new Date();
  const person = await accessUserFor(userId, workspaceId);
  if (!person) return null;
  const workspace = await prisma.workspace.findUnique({ where: { id: workspaceId }, select: { name: true } });
  const fallback = new Date(now.getTime() - (prefs.frequency === "daily" ? 1 : 7) * DAY);
  const last = prefs.lastSent[workspaceId] ? new Date(prefs.lastSent[workspaceId]) : null;
  const since = options.since ?? (last && last > new Date(now.getTime() - 31 * DAY) ? last : fallback);
  const ctx = await getDocumentAccessContext(person);

  const sections: Digest["sections"] = {};
  if (prefs.sections.decisions) sections.decisions = await decisions(ctx, since);
  if (prefs.sections.risks) sections.risks = await risks(ctx, now);
  if (prefs.sections.staleDocs) sections.staleDocs = await staleDocs(ctx, now);
  if (prefs.sections.questions) sections.questions = await questions(ctx, since, now);
  if (prefs.sections.automations) sections.automations = await automations(userId, workspaceId, since);
  const total = Object.values(sections).reduce((n, list) => n + (list?.length ?? 0), 0);
  return {
    userId,
    workspaceId,
    workspaceName: workspace?.name ?? "your workspace",
    recipient: { email: person.email, name: person.name },
    since,
    until: now,
    sections,
    total,
  };
}
