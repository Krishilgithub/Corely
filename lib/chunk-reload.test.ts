import { describe, expect, it, vi } from "vitest";
import { CHUNK_RELOAD_SCRIPT } from "./chunk-reload";

/** Runs the inline script against a fake window and returns its listeners and a reload spy. */
function load(now = 1_000_000) {
  const listeners: Record<string, (e: unknown) => void> = {};
  const store = new Map<string, string>();
  const reload = vi.fn();
  const win = { addEventListener: (type: string, fn: (e: unknown) => void) => (listeners[type] = fn) };
  const sessionStorage = { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => store.set(k, v) };
  const date = { now: () => now };
  new Function("window", "sessionStorage", "location", "Date", CHUNK_RELOAD_SCRIPT)(win, sessionStorage, { reload }, date);
  return { listeners, reload, store };
}

describe("reload after a deploy", () => {
  it("reloads when a Next.js chunk fails to load", () => {
    const { listeners, reload } = load();
    listeners.error({ message: "Uncaught ChunkLoadError: Loading chunk 1954 failed." });
    expect(reload).toHaveBeenCalledTimes(1);
  });

  it("reloads when a /_next/static script returns an error", () => {
    const { listeners, reload } = load();
    listeners.error({ target: { tagName: "SCRIPT", src: "https://corely.example/_next/static/chunks/app/dashboard/layout-abc.js" } });
    expect(reload).toHaveBeenCalledTimes(1);
  });

  it("reloads on a rejected dynamic import", () => {
    const { listeners, reload } = load();
    listeners.unhandledrejection({ reason: { name: "ChunkLoadError", message: "Loading chunk 77 failed." } });
    expect(reload).toHaveBeenCalledTimes(1);
  });

  it("ignores other errors and other scripts", () => {
    const { listeners, reload } = load();
    listeners.error({ message: "TypeError: x is undefined" });
    listeners.error({ target: { tagName: "SCRIPT", src: "https://static.cloudflareinsights.com/beacon.min.js" } });
    listeners.unhandledrejection({ reason: new Error("network down") });
    expect(reload).not.toHaveBeenCalled();
  });

  it("reloads at most once in 30 seconds, so a really missing file still shows the error", () => {
    const first = load(1_000_000);
    first.listeners.error({ message: "ChunkLoadError" });
    first.listeners.error({ message: "ChunkLoadError" });
    expect(first.reload).toHaveBeenCalledTimes(1);
  });
});
