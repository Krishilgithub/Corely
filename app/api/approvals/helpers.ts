import type { Approval } from "@prisma/client";
import { prisma } from "@/lib/db";
import { canDecide, type Decider } from "@/lib/workflows/approvals";
import { serializeApproval } from "@/app/api/workflows/schema";

/** Approvals with workflow titles and people's names, in the shape the inbox uses. */
export async function serializeApprovals(rows: Approval[], user: Decider) {
  const runIds = [...new Set(rows.map((r) => r.runId).filter((x): x is string => Boolean(x)))];
  const userIds = [...new Set(rows.flatMap((r) => [r.requestedById, r.decidedById]).filter((x): x is string => Boolean(x)))];
  const [runs, people] = await Promise.all([
    runIds.length
      ? prisma.workflowRun.findMany({ where: { id: { in: runIds }, workspaceId: user.workspaceId }, select: { id: true, workflowId: true, workflow: { select: { title: true } } } })
      : Promise.resolve([]),
    userIds.length ? prisma.user.findMany({ where: { id: { in: userIds } }, select: { id: true, name: true, email: true } }) : Promise.resolve([]),
  ]);
  const runInfo = new Map(runs.map((r) => [r.id, r]));
  const name = new Map(people.map((p) => [p.id, p.name || p.email]));
  return rows.map((a) => {
    const run = a.runId ? runInfo.get(a.runId) : undefined;
    return serializeApproval(a, {
      workflowId: run?.workflowId ?? null,
      workflowTitle: run?.workflow.title ?? null,
      requestedByName: a.requestedById ? name.get(a.requestedById) ?? null : null,
      decidedByName: a.decidedById ? name.get(a.decidedById) ?? null : null,
      canDecide: a.status === "pending" && canDecide(user, a),
    });
  });
}
