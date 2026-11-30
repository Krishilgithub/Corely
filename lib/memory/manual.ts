/**
 * Bookkeeping after a person saves or edits a memory: embed it so Ask can retrieve it, apply the
 * decision supersede rule, and emit memory.created for new ones. Embedding failures never fail the
 * save (the memory is still found by keyword search).
 */
import { prisma } from "@/lib/db";
import { emitEvent } from "@/lib/events";
import { generateEmbedding, isEmbeddingConfigured, toVectorLiteral } from "@/lib/embeddings";
import { applySupersede } from "./extract";

export async function afterMemorySaved(
  memory: { id: string; workspaceId: string; type: string | null; category: string; title: string; content: string; projectId: string | null },
  options: { created: boolean; userId?: string | null }
): Promise<void> {
  let vector: number[] | null = null;
  if (isEmbeddingConfigured()) {
    try {
      vector = await generateEmbedding(`${memory.type ?? memory.category}: ${memory.title}. ${memory.content}`, {
        workspaceId: memory.workspaceId,
        userId: options.userId ?? null,
        feature: "memory",
        retry: { retries: 1 },
      });
      await prisma.$executeRaw`UPDATE org_memories SET embedding = ${toVectorLiteral(vector)}::vector WHERE id = ${memory.id}::uuid`;
    } catch (err) {
      console.error("[memory] could not embed a saved memory:", err instanceof Error ? err.message : "error");
    }
  }
  if ((memory.type ?? memory.category) === "decision") {
    try {
      await applySupersede(memory.id, vector);
    } catch (err) {
      console.error("[memory] supersede check failed:", err instanceof Error ? err.message : "error");
    }
  }
  if (options.created) {
    await emitEvent("memory.created", { memoryId: memory.id, category: memory.category, projectId: memory.projectId }, { workspaceId: memory.workspaceId });
  }
}
