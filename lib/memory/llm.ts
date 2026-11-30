/**
 * The one way memory, insights, digests and project matching talk to Claude.
 *
 *  - Structured output (messages.parse + a Zod schema), so the code never scrapes JSON out of prose.
 *  - Every call records an LlmUsage row (lib/usage.ts) under the caller's feature, so the monthly
 *    caps in ./budget.ts see it.
 *  - Callers check the budget BEFORE calling (aiAllowance in ./budget.ts); this helper never retries
 *    on its own (the SDK retries 429/5xx twice).
 *  - Document text must already be wrapped with `untrustedBlock` (lib/prompt-safety.ts).
 *
 * Two tiers: CLASSIFIER_MODEL (small, cheap: "is there anything worth extracting?", "does this
 * document belong to that project?", summaries) and MAIN_MODEL (the real extraction and insights).
 */
import { z } from "zod";
import { zodOutputFormat } from "@anthropic-ai/sdk/helpers/zod";
import { anthropic, hasAnthropicKey } from "@/lib/anthropic";
import { DEFAULT_ANSWER_MODEL, RETRIEVAL_MODEL } from "@/lib/llm-models";
import { recordLlmUsage, type UsageFeature } from "@/lib/usage";
import { neutraliseInstructions, sanitizeUntrustedText, UNTRUSTED_CONTENT_RULES } from "@/lib/prompt-safety";

export const CLASSIFIER_MODEL = process.env.CORELY_MEMORY_CLASSIFIER_MODEL || RETRIEVAL_MODEL;
export const MAIN_MODEL = process.env.CORELY_MEMORY_MODEL || DEFAULT_ANSWER_MODEL;

export class LlmUnavailableError extends Error {
  constructor(message = "ANTHROPIC_API_KEY is not set: memory extraction, insights and project summaries need it.") {
    super(message);
    this.name = "LlmUnavailableError";
  }
}

export interface StructuredCall<T extends z.ZodTypeAny> {
  workspaceId: string;
  userId?: string | null;
  feature: UsageFeature;
  model: string;
  system: string;
  user: string;
  schema: T;
  maxTokens?: number;
  effort?: "low" | "medium" | "high";
}

/** Runs one structured call. Returns null when the model refused or produced nothing parseable. */
export async function structuredCall<T extends z.ZodTypeAny>(call: StructuredCall<T>): Promise<z.infer<T> | null> {
  if (!hasAnthropicKey()) throw new LlmUnavailableError();
  const res = await anthropic.messages.parse({
    model: call.model,
    max_tokens: call.maxTokens ?? 8000,
    system: `${call.system}\n\n${UNTRUSTED_CONTENT_RULES}`,
    messages: [{ role: "user", content: call.user }],
    output_config: { effort: call.effort ?? "low", format: zodOutputFormat(call.schema) },
  });
  await recordLlmUsage({
    workspaceId: call.workspaceId,
    userId: call.userId ?? null,
    feature: call.feature,
    model: res.model || call.model,
    usage: res.usage,
  });
  if (res.stop_reason === "refusal" || res.parsed_output == null) return null;
  return res.parsed_output as z.infer<T>;
}

/** Hosts nothing: links inside untrusted content are reduced to "(external link to host)". */
const NO_HOSTS: ReadonlySet<string> = new Set();

function attr(value: string): string {
  return value.replace(/[\r\n\t]+/g, " ").replace(/[<>"&]/g, " ").slice(0, 200);
}

/**
 * Wraps third-party content (a document, a memory) for a prompt: instruction-like text is neutralised,
 * links and images are defused, and the delimiter tag cannot be closed from inside.
 */
export function untrustedBlock(tag: "document" | "memory" | "source", attrs: Record<string, string | number | null | undefined>, body: string): string {
  const head = Object.entries(attrs)
    .filter(([, v]) => v !== null && v !== undefined && v !== "")
    .map(([k, v]) => `${k}="${attr(neutraliseInstructions(String(v)).text)}"`)
    .join(" ");
  const clean = sanitizeUntrustedText(body, NO_HOSTS).text.trim();
  return `<${tag}${head ? ` ${head}` : ""}>\n${clean}\n</${tag}>`;
}
