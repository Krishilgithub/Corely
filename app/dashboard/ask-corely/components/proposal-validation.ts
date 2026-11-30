/**
 * Client-side check of an edited Ask proposal against its action's input schema, before confirming.
 *
 * The schema comes from the actions catalog (GET /api/workflows/actions), which is the action's zod
 * schema exported as JSON Schema on the server; z.fromJSONSchema turns it back into a zod schema here.
 * The server validates the edited payload again with the real zod schema (lib/workflows/approvals.ts
 * decideApproval), so this is for fast, per-field feedback, not a security boundary.
 */
import { z } from "zod";

export interface ProposalValidation {
  ok: boolean;
  /** First message per top-level field. */
  fieldErrors: Record<string, string>;
  /** Errors not tied to one field (e.g. "The end must be after the start" on the whole object). */
  formErrors: string[];
}

const cache = new WeakMap<object, z.ZodType | null>();

function zodFor(schema: object): z.ZodType | null {
  if (cache.has(schema)) return cache.get(schema) ?? null;
  let built: z.ZodType | null = null;
  try {
    built = z.fromJSONSchema(schema as Parameters<typeof z.fromJSONSchema>[0]);
  } catch {
    built = null; // Unsupported schema: the server's check still applies.
  }
  cache.set(schema, built);
  return built;
}

export function validateProposalInput(schema: unknown, value: Record<string, unknown>): ProposalValidation {
  if (!schema || typeof schema !== "object") return { ok: true, fieldErrors: {}, formErrors: [] };
  const zod = zodFor(schema);
  if (!zod) return { ok: true, fieldErrors: {}, formErrors: [] };
  const parsed = zod.safeParse(value);
  if (parsed.success) return { ok: true, fieldErrors: {}, formErrors: [] };
  const fieldErrors: Record<string, string> = {};
  const formErrors: string[] = [];
  for (const issue of parsed.error.issues) {
    const field = issue.path[0];
    if (typeof field === "string" && field) {
      fieldErrors[field] ??= plainMessage(issue);
    } else {
      formErrors.push(plainMessage(issue));
    }
  }
  return { ok: false, fieldErrors, formErrors };
}

type Issue = z.core.$ZodIssue;

/** JSON Schema carries no custom messages, so say what's wrong in plain words. */
export function plainMessage(issue: Issue): string {
  const i = issue as Issue & { origin?: string; minimum?: number | bigint; maximum?: number | bigint; format?: string; input?: unknown; expected?: string };
  switch (i.code) {
    case "too_small":
      if (i.origin === "string") return Number(i.minimum) <= 1 ? "This field is required." : `Use at least ${i.minimum} characters.`;
      if (i.origin === "array") return `Add at least ${i.minimum}.`;
      return `Must be ${i.minimum} or more.`;
    case "too_big":
      if (i.origin === "string") return `Use at most ${i.maximum} characters.`;
      if (i.origin === "array") return `At most ${i.maximum}.`;
      return `Must be ${i.maximum} or less.`;
    case "invalid_format":
      if (i.format === "email") return "Use a valid email address.";
      if (i.format === "url") return "Enter a full URL.";
      return "This isn't in the expected format.";
    case "invalid_type":
      return i.input === undefined ? "This field is required." : `Expected ${i.expected === "number" || i.expected === "int" ? "a number" : i.expected === "array" ? "a list" : `a ${i.expected}`}.`;
    case "invalid_value":
      return "Pick one of the options.";
    default:
      return issue.message;
  }
}

/** Did the person change anything (so the edited payload is sent)? */
export function payloadChanged(before: Record<string, unknown>, after: Record<string, unknown>): boolean {
  return JSON.stringify(sortKeys(before)) !== JSON.stringify(sortKeys(after));
}

function sortKeys(v: unknown): unknown {
  if (Array.isArray(v)) return v.map(sortKeys);
  if (v && typeof v === "object") return Object.fromEntries(Object.keys(v as object).sort().map((k) => [k, sortKeys((v as Record<string, unknown>)[k])]));
  return v;
}
