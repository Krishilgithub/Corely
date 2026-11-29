/**
 * Plan limits (ENT-26). Wave 2 agent B7 implements the real checks against the workspace's plan;
 * until then everything is allowed. Call sites (connect routes, uploads, invites, /api/ask) use this
 * contract and must not change it:
 *
 *   await assertWithinLimit(workspaceId, "sources");   // throws LimitExceededError when over the plan
 *
 * Routes map LimitExceededError to HTTP 402 with `err.message` (written for people) and `err.limit`.
 */
export type LimitedResource = "seats" | "sources" | "documents" | "questions" | "storage";

export class LimitExceededError extends Error {
  readonly resource: LimitedResource;
  readonly limit: number;
  constructor(resource: LimitedResource, limit: number, message: string) {
    super(message);
    this.name = "LimitExceededError";
    this.resource = resource;
    this.limit = limit;
  }
}

/** Throws LimitExceededError if adding `amount` of `resource` would exceed the workspace's plan. */
export async function assertWithinLimit(_workspaceId: string, _resource: LimitedResource, _amount = 1): Promise<void> {
  // B7 replaces this with the plan lookup.
}
