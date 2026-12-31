/**
 * The action layer shared by Workflows (AI-03) and agentic Ask (AI-18).
 *
 * An action is a typed operation Noviant can perform: answer a question, post to Slack, create a
 * Linear issue, send an email… Each one declares a zod input schema (validated before every run and
 * used to build the builder's config form and Ask's tool schema), whether it acts outside Noviant, and
 * whether it needs a human approval by default. Providers live in lib/actions/providers/<provider>.ts;
 * adding a provider is one file plus one line in lib/actions/registry.ts.
 */
import type { z } from "zod";

/** The person an action runs as: the workflow owner, or the Ask user who confirmed a proposal. */
export interface ActionActor {
  id: string;
  workspaceId: string;
  email: string;
  name: string | null;
  roleId: string | null;
  workspaceRole: { permissions: unknown } | null;
}

export interface ActionContext {
  workspaceId: string;
  actor: ActionActor;
  /** Aborted when the step times out. */
  signal?: AbortSignal;
  runId?: string | null;
  workflowId?: string | null;
  /**
   * Stable across retries of the same workflow step or approved action (lib/actions/idempotency.ts).
   * Actions whose API accepts a client-generated id or an idempotency key pass it on, so a retry after
   * a crash can't act twice.
   */
  idempotencyKey?: string;
  /** Injected in tests. Defaults to global fetch. */
  fetch?: typeof fetch;
}

/** Whether an action can run in this workspace right now, and what to do if not. */
export interface ActionAvailability {
  available: boolean;
  /** e.g. "Connect Slack first" / "Reconnect Slack to allow posting". */
  reason?: string;
  /** Where to fix it, e.g. /dashboard/sources. */
  href?: string;
}

export interface ActionDefinition<I = Record<string, unknown>> {
  /** "<provider>.<verb>", e.g. "slack.post_message". */
  type: string;
  provider: string;
  label: string;
  description: string;
  input: z.ZodType<I>;
  /** Acts in a tool outside Noviant (needs write scopes; approval by default). */
  external: boolean;
  /** Default for a workflow step. External actions default to true. */
  requiresApproval: boolean;
  /**
   * Safe to run again after a crash mid-call: the provider dedupes `ctx.idempotencyKey` (Linear's
   * client-generated id, Outlook's transactionId) or the action only sets a value (a status, a stage).
   * Omitted/false: an external call that may have started is never repeated automatically; the step
   * waits for a person (needs_attention). A function decides per input (e.g. HTTP PUT vs POST).
   */
  idempotent?: boolean | ((input: I) => boolean);
  /** Offered to Ask Noviant as a proposal tool. */
  askable?: boolean;
  /** Plain-language sentence shown on approval cards: what will happen. */
  summarize(input: I): string;
  availability?(workspaceId: string, actorId: string): Promise<ActionAvailability>;
  run(ctx: ActionContext, input: I): Promise<Record<string, unknown>>;
}

/** The action failed and retrying cannot help (bad input, missing scope, not connected). */
export class PermanentActionError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "PermanentActionError";
  }
}

/** Typed helper so providers get inference on `input` in summarize/run. */
export function defineAction<I>(def: ActionDefinition<I>): ActionDefinition<I> {
  return def;
}

/** Any action, whatever its input type (the registry's element type). */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export type AnyActionDefinition = ActionDefinition<any>;
