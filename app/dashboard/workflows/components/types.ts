/** Shapes returned by /api/workflows/** (see app/api/workflows/schema.ts). */

export type TriggerType = "manual" | "schedule" | "event";

export interface TriggerFilter {
  field: string;
  operator: string;
  value?: string;
}

export type WorkflowTrigger =
  | { type: "manual" }
  | { type: "schedule"; cron: string; timezone: string }
  | { type: "event"; event: string; filters?: TriggerFilter[] };

export interface WorkflowStep {
  key: string;
  type: string;
  name?: string;
  config: Record<string, unknown>;
  requiresApproval?: boolean;
  when?: { step: string; equals: boolean };
  retries?: number;
  timeoutSeconds?: number;
  continueOnError?: boolean;
}

export interface WorkflowItem {
  id: string;
  title: string;
  desc: string;
  icon: string;
  enabled: boolean;
  status: string;
  trigger: WorkflowTrigger;
  triggerSummary: string;
  definition: { steps: WorkflowStep[]; minutesSaved?: number };
  /** Minutes one successful run saves (its own figure, else the estimate). */
  minutesPerRun: number;
  estimatedMinutesPerRun: number;
  /** Last runs, newest first. `error` is set on the newest one when it failed. */
  recentRuns: Array<{ id: string; status: string; at: string; error: string | null }>;
  /** Last 30 days. */
  stats: { runs: number; succeeded: number; failed: number; minutesSaved: number };
  nextRunAt: string | null;
  executions: number;
  ownerId: string | null;
  ownerName: string;
  owner: string;
  lastRunStatus: string | null;
  lastRunAt: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface RecentRun {
  id: string;
  workflowId: string;
  workflowTitle: string;
  status: RunStatus;
  trigger: string;
  createdAt: string;
  finishedAt: string | null;
}

/** needs_attention: paused because an outside call may or may not have happened (lib/actions/idempotency.ts). */
export type RunStatus = "queued" | "running" | "waiting_approval" | "needs_attention" | "succeeded" | "failed" | "canceled";
export type StepStatus = "pending" | "running" | "waiting_approval" | "needs_attention" | "succeeded" | "failed" | "skipped";

export interface RunStepItem {
  id: string;
  key: string;
  name: string | null;
  type: string;
  label: string;
  status: StepStatus;
  input: unknown;
  output: unknown;
  error: string | null;
  startedAt: string | null;
  finishedAt: string | null;
}

export interface RunItem {
  id: string;
  workflowId: string;
  status: RunStatus;
  trigger: string;
  triggerPayload: Record<string, unknown>;
  error: string | null;
  createdByName: string | null;
  createdAt: string;
  startedAt: string | null;
  finishedAt: string | null;
  steps: RunStepItem[];
  approvals: Array<{ id: string; stepId: string | null; status: string; summary: string }>;
}

/** JSON Schema subset produced by zod for action inputs. */
export interface JsonSchema {
  type?: string | string[];
  title?: string;
  description?: string;
  enum?: Array<string | number>;
  properties?: Record<string, JsonSchema>;
  required?: string[];
  items?: JsonSchema;
  default?: unknown;
  minimum?: number;
  maximum?: number;
  maxLength?: number;
  widget?: string;
  labels?: Record<string, string>;
  anyOf?: JsonSchema[];
  additionalProperties?: unknown;
}

export interface ActionInfo {
  type: string;
  provider: string;
  label: string;
  description: string;
  external: boolean;
  requiresApproval: boolean;
  askable: boolean;
  schema: JsonSchema;
  availability: { available: boolean; reason?: string; href?: string };
}

export interface EventInfo {
  value: string;
  label: string;
  fields: readonly string[];
}

export interface WorkflowPermissionsInfo {
  manage: boolean;
  run: boolean;
  approve: boolean;
  autoApprove: boolean;
}

/** What the builder edits. */
export interface WorkflowDraft {
  title: string;
  desc: string;
  icon: string;
  enabled: boolean;
  trigger: WorkflowTrigger;
  steps: WorkflowStep[];
  /** Minutes one run saves; undefined = estimate from the steps. */
  minutesSaved?: number;
}

/** The Automations impact strip (GET /api/workflows → impact). */
export interface WorkflowImpact {
  days: number;
  runs: number;
  succeeded: number;
  failed: number;
  actions: number;
  minutesSaved: number;
}

export const RUN_STATUS_LABEL: Record<RunStatus, string> = {
  queued: "Queued",
  running: "Running",
  waiting_approval: "Waiting for approval",
  needs_attention: "Needs a check",
  succeeded: "Succeeded",
  failed: "Failed",
  canceled: "Canceled",
};

export const RUN_STATUS_TONE: Record<RunStatus, "success" | "warning" | "error" | "neutral" | "info"> = {
  queued: "neutral",
  running: "info",
  waiting_approval: "warning",
  needs_attention: "warning",
  succeeded: "success",
  failed: "error",
  canceled: "neutral",
};

export const STEP_STATUS_LABEL: Record<StepStatus, string> = {
  pending: "Pending",
  running: "Running",
  waiting_approval: "Waiting for approval",
  needs_attention: "Needs a check",
  succeeded: "Done",
  failed: "Failed",
  skipped: "Skipped",
};

export const TRIGGER_LABEL: Record<TriggerType, string> = {
  manual: "By hand",
  schedule: "On a schedule",
  event: "When something happens",
};

export const TRIGGER_ICON: Record<TriggerType, string> = {
  manual: "PlayCircle",
  schedule: "Clock",
  event: "Zap",
};

export const PROVIDER_LABEL: Record<string, string> = {
  corely: "Noviant",
  slack: "Slack",
  linear: "Linear",
  email: "Email",
  http: "HTTP",
};

export const ACTIVE_RUN: RunStatus[] = ["queued", "running", "waiting_approval", "needs_attention"];

export const BLANK_DRAFT: WorkflowDraft = {
  title: "",
  desc: "",
  icon: "GitBranch",
  enabled: false,
  trigger: { type: "manual" },
  steps: [],
};
