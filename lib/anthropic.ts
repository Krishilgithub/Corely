import Anthropic from "@anthropic-ai/sdk";

// One shared Claude client. It reads ANTHROPIC_API_KEY from the environment.
const globalForAnthropic = globalThis as unknown as { anthropic: Anthropic | undefined };

export const anthropic = globalForAnthropic.anthropic ?? new Anthropic();

if (process.env.NODE_ENV !== "production") globalForAnthropic.anthropic = anthropic;

/**
 * True when a Claude credential is configured. Optional steps (query rewriting,
 * reranking) are skipped without one instead of failing the whole request.
 */
export function hasAnthropicKey(): boolean {
  return Boolean(process.env.ANTHROPIC_API_KEY || process.env.ANTHROPIC_AUTH_TOKEN);
}
