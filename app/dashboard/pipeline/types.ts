/** GET /api/pipeline (app/api/pipeline/route.ts). */
export interface PipelineData {
  workspace: { name: string; demo: boolean };
  stages: {
    connect: { sources: number; syncing: number; errors: number; types: string[] };
    sync: { runs30d: number; lastSyncedAt: string | null };
    index: { documents: number; indexed: number; pending: number; failed: number; chunks: number; withVectors: number };
    ask: { answers30d: number; answered: number };
    remember: { memories: number; superseded: number; openInsights: number };
    act: { automations: number; enabled: number; runs30d: number; succeeded: number; waiting: number; pendingApprovals: number; executed: number };
  };
  queue: { queued: number; oldestQueuedAt: string | null; lastFinishedAt: string | null };
  feed: Array<{ id: string; at: string; stage: "sync" | "index" | "act" | "approve"; text: string; status: string }>;
  questions: string[];
}
