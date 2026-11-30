/** Shapes of GET /api/admin/memory (lib/memory/admin.ts). Dates arrive as ISO strings. */
export interface PersonRef {
  id: string;
  name: string;
  avatarUrl: string | null;
}

export interface AdminMemory {
  id: string;
  /** The viewer can't open the source document: title/content/topic are null. */
  redacted: boolean;
  title: string | null;
  content: string | null;
  topic: string | null;
  badges: string[];
  category: string;
  type: string | null;
  status: string;
  supersededBy: string | null;
  visibility: string;
  origin: "manual" | "extracted";
  confidence: number | null;
  sourceName: string | null;
  source: { id: string; name: string; type: string; extractionOff: boolean } | null;
  document: { id: string; title: string | null; url: string | null; extractionOff: boolean } | null;
  author: PersonRef | null;
  editedBy: PersonRef | null;
  editedAt: string | null;
  createdAt: string;
  updatedAt: string | null;
  occurredAt: string | null;
  project: { id: string; name: string } | null;
  mine: boolean;
}

export interface SourceFacet {
  id: string;
  name: string;
  type: string;
  count: number;
  extractionOff: boolean;
  offDocuments: number;
}

export interface AdminMemoryList {
  memories: AdminMemory[];
  total: number;
  limit: number;
  offset: number;
  facets: {
    total: number;
    manual: number;
    extracted: number;
    edited: number;
    lowConfidence: number;
    hiddenPrivate: number;
    redacted: number;
    byStatus: Record<string, number>;
    byCategory: Record<string, number>;
    sources: SourceFacet[];
    authors: Array<PersonRef & { count: number }>;
    projects: Array<{ id: string; name: string }>;
  };
}

/** What "Forget everything learned from …" acts on. */
export type ForgetTarget =
  | { kind: "source"; id: string; name: string; type: string; count: number; extractionOff: boolean }
  | { kind: "document"; id: string; name: string | null; type: string | null; extractionOff: boolean };

/** Must match LOW_CONFIDENCE in lib/memory/admin.ts. */
export const LOW_CONFIDENCE = 0.7;
