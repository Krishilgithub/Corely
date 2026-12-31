/** One org memory row from GET /api/memory. */
export interface MemoryItem {
  id: string;
  /**
   * Saved by people: decision | discussion | knowledge | insight (older rows may say "document").
   * Extracted from documents (lib/memory/extract.ts): decision | fact | risk | commitment | milestone | question.
   */
  category: string;
  type: string | null;
  /** What the memory is about; decisions on the same topic supersede each other. */
  topic: string | null;
  /** active | superseded (a newer decision on the topic replaced it) | archived */
  status: string;
  supersededBy: string | null;
  /** workspace | private (only its author sees it) */
  visibility: string;
  /** The caller wrote it. */
  mine: boolean;
  /** Noviant extracted it from a document (not written by a person). */
  extracted: boolean;
  confidence: number | null;
  updatedAt: string | null;
  title: string;
  content: string;
  badges: string[];
  /** Who or what the memory came from: the author's name, "Noviant AI", or the source of a project document. */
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
  /** Items Noviant extracted from project documents. */
  extracted: number;
  byCategory: Record<string, number>;
  byStatus: Record<string, number>;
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
  topic: string;
  private: boolean;
}

/** GET /api/memory/:id/history */
export interface MemoryHistory {
  topic: string | null;
  hidden: number;
  entries: Array<{
    id: string;
    title: string;
    content: string;
    status: string;
    occurredAt: string;
    createdAt: string;
    supersededBy: string | null;
    sourceName: string;
    sourceDocument: { id: string; title: string; url: string | null } | null;
  }>;
}

export interface SnapshotSummary {
  id: string;
  title: string;
  summary: string | null;
  createdAt: string;
  count: number;
  hasContent: boolean;
}
