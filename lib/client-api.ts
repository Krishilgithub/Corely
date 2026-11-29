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

export async function apiFetch<T = unknown>(url: string, init: ApiFetchInit = {}): Promise<T> {
  const { json, headers, ...rest } = init;
  let res: Response;
  try {
    res = await fetch(url, {
      ...rest,
      headers: json !== undefined ? { "Content-Type": "application/json", ...headers } : headers,
      body: json !== undefined ? JSON.stringify(json) : rest.body,
    });
  } catch {
    throw new ApiError("Couldn't reach Corely. Check your connection and try again.", 0);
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
