/** A saved workflow definition. Corely does not execute workflows yet. */
export interface WorkflowItem {
  id: string;
  icon: string;
  title: string;
  desc: string;
  triggerType: TriggerType;
  triggerIcon: string;
  triggerDesc: string;
  lastRun: string;
  lastRunTime: string;
  /** Manual runs people logged. Nothing was executed by Corely. */
  executions: number;
  status: WorkflowStatus;
  owner: string;
  ownerName: string;
  createdAt?: string;
  updatedAt?: string;
}

export type TriggerType = "Schedule" | "Event" | "Condition";
export type WorkflowStatus = "Active" | "Draft" | "Inactive";

export interface ActivityItem {
  id: string;
  workflowId: string;
  workflowTitle: string;
  /** "recorded" = a person logged a manual run. Older rows say "success" for the same thing. */
  status: "success" | "running" | "failed" | "recorded";
  timestamp: string;
}

/** Values the create/edit form sends to the API. */
export interface WorkflowDraft {
  title: string;
  desc: string;
  icon: string;
  triggerType: TriggerType;
  triggerDesc: string;
  status: WorkflowStatus;
  owner?: string;
  ownerName?: string;
}

/**
 * Stored status values stay as they are; the labels say what they mean while
 * nothing runs: "Active" means the definition is agreed and ready.
 */
export const STATUS_LABEL: Record<WorkflowStatus, string> = {
  Draft: "Draft",
  Active: "Ready",
  Inactive: "Paused",
};

export const STATUS_HINT: Record<WorkflowStatus, string> = {
  Draft: "Still being planned",
  Active: "Agreed and ready to run once Corely supports it",
  Inactive: "Kept for reference, not in use",
};

export const STATUS_TONE: Record<WorkflowStatus, "success" | "neutral" | "warning"> = {
  Draft: "neutral",
  Active: "success",
  Inactive: "warning",
};

export const TRIGGER_LABEL: Record<TriggerType, string> = {
  Schedule: "On a schedule",
  Event: "When something happens",
  Condition: "When a condition is met",
};

/** Two-letter initials, e.g. "Jane Doe" → "JD". */
export const ownerInitials = (name?: string | null, email?: string | null) => {
  const words = (name || "").trim().split(/\s+/).filter(Boolean);
  if (words.length >= 2) return (words[0][0] + words[1][0]).toUpperCase();
  if (words.length === 1) return words[0].slice(0, 2).toUpperCase();
  return (email || "U").slice(0, 2).toUpperCase();
};
