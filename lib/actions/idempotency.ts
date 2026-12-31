/**
 * At-most-once for external actions.
 *
 * A worker can crash (or a request can time out) after Noviant asked a tool to do something but before
 * it recorded the answer. Running the step again could post the Slack message twice or open two
 * tickets. So:
 *
 *   - Before calling the provider, the engine records an attempt on the step (`output.attempt`, with
 *     the step's idempotency key) and marks it `running`. A retry that finds a step still `running`
 *     knows the call may have started.
 *   - An action that declares `idempotent` (the provider dedupes a client-generated key Noviant passes in
 *     `ctx.idempotencyKey`, or the action just sets a value) is simply run again with the same key.
 *   - Anything else is not called again: the step becomes `needs_attention` and a person checks the
 *     tool, then marks it done or retries it (lib/workflows/engine.ts resolveStepAttention).
 *   - In-process retries follow the same rule: a non-idempotent external action is only retried when
 *     the error proves the tool did not act (rate limited, unavailable, connection never made).
 */
import { createHash } from "node:crypto";
import { errorStatus, isTransientError } from "@/lib/retry";
import { PermanentActionError, type AnyActionDefinition } from "./types";

/** True when running the action twice with the same idempotency key has the effect of running it once. */
export function isIdempotentFor(action: AnyActionDefinition, input: unknown): boolean {
  if (!action.external) return true;
  const declared = action.idempotent;
  if (typeof declared === "function") {
    try {
      return Boolean(declared((input ?? {}) as never));
    } catch {
      return false;
    }
  }
  return declared === true;
}

/** Stable key for one workflow step (same across worker retries) or one approved action. */
export function stepIdempotencyKey(stepId: string): string {
  return `corely-step-${stepId}`;
}
export function approvalIdempotencyKey(approvalId: string): string {
  return `corely-approval-${approvalId}`;
}

/**
 * A deterministic UUID (version-4 layout) derived from an idempotency key, for APIs that accept a
 * client-generated id (Linear's IssueCreateInput.id / CommentCreateInput.id).
 */
export function idempotencyUuid(key: string): string {
  const h = createHash("sha256").update(key).digest("hex").slice(0, 32).split("");
  h[12] = "4";
  h[16] = ((parseInt(h[16], 16) & 0x3) | 0x8).toString(16);
  const s = h.join("");
  return `${s.slice(0, 8)}-${s.slice(8, 12)}-${s.slice(12, 16)}-${s.slice(16, 20)}-${s.slice(20, 32)}`;
}

/** Errors raised before the connection was made: the request never reached the tool. */
const NOT_SENT_CODES = new Set(["ECONNREFUSED", "ENOTFOUND", "EAI_AGAIN", "ENETUNREACH", "UND_ERR_CONNECT_TIMEOUT", "ERR_INVALID_URL"]);

function errorCode(err: unknown): string | null {
  const e = err && typeof err === "object" ? (err as Record<string, unknown>) : null;
  if (!e) return null;
  if (typeof e.code === "string") return e.code;
  const cause = e.cause && typeof e.cause === "object" ? (e.cause as Record<string, unknown>) : null;
  return typeof cause?.code === "string" ? cause.code : null;
}

/** The tool certainly did not act: rate limited (429), unavailable (503) or never reached. */
export function provablyNotExecuted(err: unknown): boolean {
  const status = errorStatus(err);
  if (status === 429 || status === 503) return true;
  const code = errorCode(err);
  return code !== null && NOT_SENT_CODES.has(code);
}

function isTimeout(err: unknown): boolean {
  const name = err && typeof err === "object" ? (err as { name?: unknown }).name : null;
  return name === "StepTimeoutError" || name === "AbortError" || name === "TimeoutError";
}

/**
 * Could the tool have acted even though the call failed? True for timeouts, aborted calls, dropped
 * connections and server errors (500/502/504). False for refusals (4xx, PermanentActionError) and
 * the not-sent errors above.
 */
export function mayHaveExecuted(err: unknown): boolean {
  if (err instanceof PermanentActionError) return false;
  if (provablyNotExecuted(err)) return false;
  if (isTimeout(err)) return true;
  const status = errorStatus(err);
  if (status !== null) return status >= 500 || status === 408;
  return isTransientError(err);
}

/** Display name of the tool an action acts in, for "Check in <tool> whether this happened". */
const TOOL_NAMES: Record<string, string> = {
  slack: "Slack",
  linear: "Linear",
  email: "the recipients' inboxes",
  http: "the receiving service",
  jira: "Jira",
  confluence: "Confluence",
  hubspot: "HubSpot",
  salesforce: "Salesforce",
  outlook: "Outlook",
  teams: "Microsoft Teams",
  whatsapp: "WhatsApp",
  zendesk: "Zendesk",
  intercom: "Intercom",
  asana: "Asana",
};

export function toolNameFor(action: Pick<AnyActionDefinition, "provider" | "type">): string {
  const key = action.type.split(".")[0];
  return TOOL_NAMES[key] ?? TOOL_NAMES[action.provider] ?? action.provider.charAt(0).toUpperCase() + action.provider.slice(1);
}

/** The step message shown in run history when a call may have happened. */
export function needsAttentionMessage(action: Pick<AnyActionDefinition, "provider" | "type" | "label">, why: string): string {
  return `${why} Noviant may already have done “${action.label}”. Check in ${toolNameFor(action)} whether this happened, then mark the step as done or retry it.`;
}
