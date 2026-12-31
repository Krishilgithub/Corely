/**
 * Every action Noviant can run (AI-03 / AI-18). To add a provider (Jira, HubSpot, Salesforce,
 * Microsoft, WhatsApp, Zendesk, Asana…): create lib/actions/providers/<provider>.ts exporting an
 * array of defineAction(...) definitions, and add ONE line to PROVIDERS below.
 */
import { z } from "zod";
import { corelyActions } from "./providers/corely";
import { emailActions } from "./providers/email";
import { slackActions } from "./providers/slack";
import { linearActions } from "./providers/linear";
import { httpActions } from "./providers/http";
import { atlassianActions } from "./providers/atlassian";
import { hubspotActions } from "./providers/hubspot";
import { salesforceActions } from "./providers/salesforce";
import { microsoftActions } from "./providers/microsoft";
import { whatsappActions } from "./providers/whatsapp";
import { zendeskActions } from "./providers/zendesk";
import { intercomActions } from "./providers/intercom";
import { asanaActions } from "./providers/asana";
import type { ActionAvailability, AnyActionDefinition } from "./types";
import { actionModeFor } from "@/lib/connector-policy-server";
import { isDemoWorkspace } from "@/lib/demo/actions";

const PROVIDERS: AnyActionDefinition[][] = [
  corelyActions,
  emailActions,
  slackActions,
  linearActions,
  httpActions,
  atlassianActions,
  hubspotActions,
  salesforceActions,
  microsoftActions,
  whatsappActions,
  zendeskActions,
  intercomActions,
  asanaActions,
];

const REGISTRY = new Map<string, AnyActionDefinition>();
for (const list of PROVIDERS) {
  for (const action of list) {
    if (REGISTRY.has(action.type)) throw new Error(`Duplicate action type ${action.type}`);
    REGISTRY.set(action.type, action);
  }
}

export function getAction(type: string): AnyActionDefinition | undefined {
  return REGISTRY.get(type);
}

export function listActions(): AnyActionDefinition[] {
  return [...REGISTRY.values()];
}

export type ValidationResult<T = Record<string, unknown>> =
  | { ok: true; value: T }
  | { ok: false; error: string; issues: Array<{ path: string; message: string }> };

/** Validate an action's input (after templating). */
export function validateActionInput(type: string, input: unknown): ValidationResult {
  const action = getAction(type);
  if (!action) return { ok: false, error: `Unknown action "${type}".`, issues: [] };
  const parsed = action.input.safeParse(input ?? {});
  if (parsed.success) return { ok: true, value: parsed.data as Record<string, unknown> };
  const issues = parsed.error.issues.map((i) => ({ path: i.path.join("."), message: i.message }));
  const first = issues[0];
  return { ok: false, error: first ? `${first.path ? `${first.path}: ` : ""}${first.message}` : "Invalid input.", issues };
}

/** The JSON Schema of an action's input, for the builder's forms and Ask tool definitions. */
export function actionJsonSchema(action: AnyActionDefinition): Record<string, unknown> {
  try {
    return z.toJSONSchema(action.input, { io: "input", unrepresentable: "any" }) as Record<string, unknown>;
  } catch {
    return { type: "object" };
  }
}

export async function actionAvailability(action: AnyActionDefinition, workspaceId: string, actorId: string): Promise<ActionAvailability> {
  // An admin can make a connected tool read only for Noviant (lib/connector-policy.ts).
  if ((await actionModeFor(workspaceId, action.provider)) === "read_only") {
    return { available: false, reason: "An admin made this tool read only for Noviant" };
  }
  // Demo workspaces (lib/demo) simulate every outside action, so none needs a real connection.
  if (action.external && (await isDemoWorkspace(workspaceId))) return { available: true };
  if (!action.availability) return { available: true };
  try {
    return await action.availability(workspaceId, actorId);
  } catch {
    return { available: false, reason: "Couldn't check the connection" };
  }
}

/** Public description of every action, for GET /api/workflows/actions. */
export async function describeActions(workspaceId: string, actorId: string) {
  return Promise.all(
    listActions().map(async (a) => ({
      type: a.type,
      provider: a.provider,
      label: a.label,
      description: a.description,
      external: a.external,
      requiresApproval: a.requiresApproval,
      askable: Boolean(a.askable),
      schema: actionJsonSchema(a),
      availability: await actionAvailability(a, workspaceId, actorId),
    }))
  );
}
