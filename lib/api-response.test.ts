import { describe, expect, it } from "vitest";
import { errorResponse, successResponse } from "./api-response";

describe("api-response", () => {
  it("wraps data in the standard envelope", async () => {
    const res = successResponse({ ok: 1 }, 201);
    expect(res.status).toBe(201);
    expect(await res.json()).toEqual({ success: true, data: { ok: 1 }, version: "v1" });
  });
  it("returns errors with success=false", async () => {
    const res = errorResponse("Nope", 403);
    expect(res.status).toBe(403);
    expect(await res.json()).toMatchObject({ success: false, error: "Nope" });
  });
});
