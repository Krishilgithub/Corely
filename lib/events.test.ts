import { describe, expect, it } from "vitest";
import { dispatchEvent, registerEventHandler } from "./events";

describe("dispatchEvent", () => {
  it("runs every handler for the type and survives one failing", async () => {
    const seen: string[] = [];
    registerEventHandler("test.event", "a", async p => void seen.push(`a:${p.x}`));
    registerEventHandler("test.event", "b", async () => { throw new Error("boom"); });
    await dispatchEvent({ workspaceId: "ws1", payload: { type: "test.event", payload: { x: 1 } } });
    expect(seen).toEqual(["a:1"]);
  });
  it("fails the job when every handler fails, so it is retried", async () => {
    registerEventHandler("test.allfail", "only", async () => { throw new Error("nope"); });
    await expect(dispatchEvent({ workspaceId: "ws1", payload: { type: "test.allfail", payload: {} } })).rejects.toThrow(/All handlers failed/);
  });
  it("ignores events without handlers or workspace", async () => {
    await dispatchEvent({ workspaceId: null, payload: { type: "test.event", payload: {} } });
    await dispatchEvent({ workspaceId: "ws1", payload: { type: "nobody.listens", payload: {} } });
  });
});
