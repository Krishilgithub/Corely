/**
 * Generated project summaries (AI-15): Project.summary / summaryAt.
 *
 * Built from the project's active memory (decisions, risks, commitments, milestones, open
 * questions) and its recently changed documents, by the small model. Refreshed by the
 * `projects.summary` job when the project's documents change (queued by the memory pipeline,
 * debounced per project) or on demand from the project page.
 *
 * Everyone who can open the project sees the summary, so it is built ONLY from content everyone in
 * the workspace may read (./access.ts everyone*Where): a private mailbox or restricted document in
 * the project never shapes it.
 */
import { z } from "zod";
import { prisma } from "@/lib/db";
import { aiAllowance } from "./budget";
import { everyoneDocumentWhere, everyoneMemoryWhere, everyoneSourceIds } from "./access";
import { CLASSIFIER_MODEL, structuredCall, untrustedBlock } from "./llm";

const SummarySchema = z.object({ summary: z.string() });
const MAX_SUMMARY = 1200;

export type SummaryResult = { status: "updated" | "skipped"; reason?: string; summary?: string };

export async function generateProjectSummary(projectId: string): Promise<SummaryResult> {
  const project = await prisma.project.findUnique({
    where: { id: projectId },
    select: { id: true, workspaceId: true, name: true, key: true, description: true, status: true, phase: true, targetDate: true },
  });
  if (!project) return { status: "skipped", reason: "project not found" };
  const allowance = await aiAllowance(project.workspaceId, "memory");
  if (!allowance.allowed) return { status: "skipped", reason: allowance.reason ?? "budget" };

  const sources = await everyoneSourceIds(project.workspaceId);
  const [memories, docs] = await Promise.all([
    prisma.orgMemory.findMany({
      where: { AND: [everyoneMemoryWhere(project.workspaceId, sources), { projectId, status: "active" }] },
      orderBy: [{ occurredAt: "desc" }, { createdAt: "desc" }],
      take: 40,
      select: { type: true, category: true, title: true, content: true, occurredAt: true, createdAt: true },
    }),
    prisma.document.findMany({
      where: { AND: [everyoneDocumentWhere(project.workspaceId, sources), { projects: { some: { projectId, status: "confirmed" } } }] },
      orderBy: { updatedAt: "desc" },
      take: 10,
      select: { title: true, updatedAt: true, source: { select: { type: true } } },
    }),
  ]);
  if (memories.length === 0 && docs.length === 0) return { status: "skipped", reason: "nothing to summarise yet" };

  const memoryText = memories
    .map((m) =>
      untrustedBlock("memory", { type: m.type ?? m.category, date: (m.occurredAt ?? m.createdAt).toISOString().slice(0, 10) }, `${m.title}: ${m.content}`)
    )
    .join("\n");
  const docText = docs.map((d) => `- ${d.title.replace(/\s+/g, " ").slice(0, 160)} (${d.source.type}, updated ${d.updatedAt.toISOString().slice(0, 10)})`).join("\n");

  const res = await structuredCall({
    workspaceId: project.workspaceId,
    feature: "memory",
    model: CLASSIFIER_MODEL,
    system: `You write the status summary of one project for its team, from the project's recorded memory.
Write 3-5 short sentences of plain text (no markdown, no lists): where the project stands, the latest key decisions, open risks or blockers, and what is due next.
Only state what the memory items say. If they conflict, prefer the most recent. Do not invent dates or owners.
Project: ${JSON.stringify({ name: project.name, key: project.key, status: project.status, phase: project.phase, targetDate: project.targetDate?.toISOString().slice(0, 10) ?? null, description: project.description?.slice(0, 600) ?? null })}`,
    user: `Project memory (newest first):\n${memoryText || "(none)"}\n\nRecently changed documents:\n${docText || "(none)"}`,
    schema: SummarySchema,
    maxTokens: 1500,
  });
  const summary = res?.summary?.replace(/\s+/g, " ").trim().slice(0, MAX_SUMMARY);
  if (!summary) return { status: "skipped", reason: "the model returned no summary" };
  await prisma.project.update({ where: { id: projectId }, data: { summary, summaryAt: new Date() } });
  return { status: "updated", summary };
}
