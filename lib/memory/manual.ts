/**
 * Bookkeeping after a person saves or edits a memory: embed it so Ask can retrieve it, apply the
 * decision supersede rule, and emit memory.created for new ones. Embedding failures never fail the
 * save (the memory is still found by keyword search); after an edit the old vector is cleared then.
 */
import { prisma } from "@/lib/db";
import { emitEvent } from "@/lib/events";
import { generateEmbedding, isEmbeddingConfigured, toVectorLiteral } from "@/lib/embeddings";
import { applySupersede } from "./extract";
import { TOPIC_PREFIX } from "./types";

export async function afterMemorySaved(
  memory: { id: string; workspaceId: string; type: string | null; category: string; title: string; content: string; projectId: string | null },
  options: { created: boolean; userId?: string | null; /** false: re-embed only (admin corrections set status themselves). */ supersede?: boolean }
): Promise<{ embedded: boolean }> {
  // Manual saves and edits (app/api/memory) write the topic as a badge; keep the topic column, which
  // supersede and decision history use, in step with it (no topic badge = no topic).
  await prisma.$executeRaw`
    UPDATE org_memories SET topic = (
      SELECT substring(b FROM ${TOPIC_PREFIX.length + 1}::int)
      FROM jsonb_array_elements_text(CASE WHEN jsonb_typeof(org_memories.badges) = 'array' THEN org_memories.badges ELSE '[]'::jsonb END) AS b
      WHERE b LIKE ${`${TOPIC_PREFIX}%`}
      LIMIT 1
    )
    WHERE id = ${memory.id}::uuid`;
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
      vector = null;
      console.error("[memory] could not embed a saved memory:", err instanceof Error ? err.message : "error");
    }
  }
  // An edit whose new text couldn't be embedded must not keep the vector of the old text: a corrected
  // memory would otherwise still be found by what it used to say. Keyword search still finds it.
  if (!vector && !options.created) {
    await prisma.$executeRaw`UPDATE org_memories SET embedding = NULL WHERE id = ${memory.id}::uuid`;
  }
  if (options.supersede !== false && (memory.type ?? memory.category) === "decision") {
    try {
      await applySupersede(memory.id, vector);
    } catch (err) {
      console.error("[memory] supersede check failed:", err instanceof Error ? err.message : "error");
    }
  }
  if (options.created) {
    await emitEvent("memory.created", { memoryId: memory.id, category: memory.category, projectId: memory.projectId }, { workspaceId: memory.workspaceId });
  }
  return { embedded: vector !== null };
}
