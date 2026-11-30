/** Fixtures for the jobs/pipeline DB tests (imported only by *.test.ts). */
import { randomUUID } from "node:crypto";
import { prisma } from "@/lib/db";

export async function createWorkspaceFixture(sourceType = "notion") {
  const tag = randomUUID().slice(0, 8);
  const workspace = await prisma.workspace.create({ data: { name: `A3 test ${tag}`, slug: `a3-test-${tag}` } });
  const user = await prisma.user.create({ data: { workspaceId: workspace.id, email: `a3-${tag}@jobs.test` } });
  const source = await prisma.source.create({
    data: { workspaceId: workspace.id, userId: user.id, type: sourceType, name: `Test ${sourceType}`, status: "idle" },
  });
  return { workspace, user, source, tag };
}

export async function deleteWorkspaceFixture(workspaceId: string) {
  // Sources first: sources.user_id restricts user deletion.
  await prisma.job.deleteMany({ where: { workspaceId } });
  await prisma.source.deleteMany({ where: { workspaceId } });
  await prisma.workspace.deleteMany({ where: { id: workspaceId } });
}
