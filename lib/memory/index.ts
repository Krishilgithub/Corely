/**
 * Organisational memory (AI-09). Entry points:
 *   searchMemories / formatMemoriesForPrompt  – retrieval for Ask (./search.ts)
 *   extractMemoriesForDocuments               – automatic extraction (./extract.ts)
 *   feedbackBoost                             – learning-loop multiplier for retrieval (./feedback.ts)
 *   memoryReadWhere / memoryScopeFor          – who may see a memory (./access.ts)
 */
export { searchMemories, formatMemoriesForPrompt, decisionHistory, type MemoryHit, type SearchMemoriesOptions } from "./search";
export { extractMemoriesForDocuments, applySupersede, type ExtractStats } from "./extract";
export { feedbackBoost, applyMessageFeedback } from "./feedback";
export { memoryReadWhere, memoryScopeFor, type MemoryScope } from "./access";
export { MEMORY_TYPES, type MemoryType } from "./types";
