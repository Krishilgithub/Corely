/**
 * Client-side fetch helper for the dashboard.
 *
 * API routes answer in a few shapes: the standard envelope from lib/api-response.ts
 * ({ success, data, error }), a bare { data }, or a raw object/array. apiFetch hides
 * that: it returns the payload, and throws ApiError with a readable message when the
 * request fails, so callers can show an ErrorState or a toast instead of guessing.
 *
 *   const { sources } = await apiFetch<{ sources: Source[] }>("/api/sources");
 *   await apiFetch(`/api/sources/${id}`, { method: "DELETE" });
 *   await apiFetch("/api/projects", { method: "POST", json: { name } });
 *
 * Caching (browser only): identical GET requests that are in flight at the same time share one network
 * call, and a successful GET is reused for GET_REUSE_MS (2 s) — enough to collapse the duplicate reads a
 * page makes while it mounts, short enough that every poller (3 s and slower) and refresh button still
 * hits the server. Any other method (POST, PATCH, DELETE…) clears the cache, so a change is never shown
 * stale. Pass `cache: "no-store"` to always go to the network; `invalidateApiCache()` clears it by hand.
 * Callers get their own copy (structuredClone), so sorting or editing a result can't leak between them.
 */
export class ApiError extends Error {
  status: number;
  constructor(message: string, status: number) {
    super(message);
    this.name = "ApiError";
    this.status = status;
  }
}

export interface ApiFetchInit extends Omit<RequestInit, "body"> {
  /** Serialized as JSON with the right Content-Type. */
  json?: unknown;
  body?: BodyInit | null;
}

function messageFor(status: number): string {
  if (status === 401) return "Your session has ended. Sign in again to continue.";
  if (status === 403) return "You don't have permission to do that. Ask a workspace admin.";
  if (status === 404) return "That item no longer exists. It may have been deleted.";
  if (status === 429) return "Too many requests. Wait a moment and try again.";
  if (status >= 500) return "The server ran into a problem. Try again in a moment.";
  return "The request failed. Check your input and try again.";
}

const GET_REUSE_MS = 2000;
const recent = new Map<string, { at: number; value: unknown }>();
const inflight = new Map<string, Promise<unknown>>();

/** Forget cached GET results (all of them, or those whose URL starts with `prefix`). */
export function invalidateApiCache(prefix?: string): void {
  for (const key of [...recent.keys()]) if (!prefix || key.startsWith(prefix)) recent.delete(key);
}

const copy = <T,>(value: T): T => (value === null || typeof value !== "object" ? value : structuredClone(value));

export async function apiFetch<T = unknown>(url: string, init: ApiFetchInit = {}): Promise<T> {
  const method = (init.method ?? "GET").toUpperCase();
  const cacheable =
    typeof window !== "undefined" && method === "GET" && init.json === undefined && init.body == null && init.cache !== "no-store" && init.cache !== "reload" && !init.signal;
  if (method !== "GET" && method !== "HEAD") {
    // A change: whatever was read before may now be out of date.
    recent.clear();
    inflight.clear();
  }
  if (!cacheable) return request<T>(url, init);

  const hit = recent.get(url);
  if (hit && Date.now() - hit.at < GET_REUSE_MS) return copy(hit.value as T);
  const pending = inflight.get(url);
  if (pending) return copy((await pending) as T);

  const promise = request<T>(url, init);
  inflight.set(url, promise);
  try {
    const value = await promise;
    // Only keep it if no change happened while it was loading.
    if (inflight.get(url) === promise) recent.set(url, { at: Date.now(), value });
    return copy(value);
  } finally {
    if (inflight.get(url) === promise) inflight.delete(url);
  }
}

async function request<T>(url: string, init: ApiFetchInit): Promise<T> {
  const { json, headers, ...rest } = init;
  let res: Response;
  try {
    res = await fetch(url, {
      ...rest,
      headers: json !== undefined ? { "Content-Type": "application/json", ...headers } : headers,
      body: json !== undefined ? JSON.stringify(json) : rest.body,
    });
  } catch {
    throw new ApiError("Couldn't reach Noviant. Check your connection and try again.", 0);
  }

  let payload: unknown = null;
  const text = await res.text();
  if (text) {
    try {
      payload = JSON.parse(text);
    } catch {
      payload = text;
    }
  }

  const obj = payload && typeof payload === "object" && !Array.isArray(payload) ? (payload as Record<string, unknown>) : null;

  if (!res.ok || obj?.success === false) {
    const serverMsg = typeof obj?.error === "string" ? obj.error : typeof obj?.message === "string" ? obj.message : null;
    // Server messages like "Unauthorized" or "Internal Server Error" aren't useful to people.
    const generic = !serverMsg || /^(unauthorized|forbidden|internal server error|not found)$/i.test(serverMsg);
    throw new ApiError(generic ? messageFor(res.status || 500) : serverMsg!, res.status);
  }

  if (obj && "data" in obj && (obj.success === true || Object.keys(obj).every((k) => ["data", "success", "version", "meta"].includes(k)))) {
    return obj.data as T;
  }
  return payload as T;
}

/** Readable message from anything thrown, for toasts and ErrorState. */
export function errorMessage(err: unknown, fallback = "Something went wrong. Try again."): string {
  if (err instanceof ApiError) return err.message;
  if (err instanceof Error && err.message) return err.message;
  return fallback;
}
