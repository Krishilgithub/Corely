/** One org memory row from GET /api/memory. */
export interface MemoryItem {
  id: string;
  /**
   * Saved by people: decision | discussion | knowledge | insight (older rows may say "document").
   * Extracted from project documents (lib/project-memory.ts): decision | risk | milestone | question | fact.
   */
  category: string;
  title: string;
  content: string;
  badges: string[];
  /** Who or what the memory came from: the author's name, "Corely AI", or the source of a project document. */
  sourceName: string;
  avatarUrl: string | null;
  createdAt: string;
  occurredAt: string | null;
  project: { id: string; name: string } | null;
  sourceDocument: { id: string; title: string; url: string | null; type: string } | null;
}

export interface MemoryStats {
  total: number;
  addedThisMonth: number;
  /** Items Corely extracted from project documents. */
  extracted: number;
  byCategory: Record<string, number>;
  bySource: Array<{ name: string; count: number }>;
}

export interface MemoryListResponse {
  memories: MemoryItem[];
  total: number;
  limit: number;
  offset: number;
  stats: MemoryStats;
}

export interface SourceChartData {
  name: string;
  count: number;
  color: string;
  dash: string;
  offset: number;
}

/** Values the add/edit form saves. */
export interface MemoryDraft {
  category: string;
  title: string;
  content: string;
  tags: string[];
}
