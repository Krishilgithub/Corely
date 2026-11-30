"use client";

/** The exact values an action will send, as a readable list (long text kept as written). */
export function ApprovalPayload({ payload }: { payload: Record<string, unknown> }) {
  const entries = Object.entries(payload ?? {}).filter(([, v]) => v !== undefined && v !== null && v !== "");
  if (entries.length === 0) return <p className="type-caption">No values.</p>;
  return (
    <dl className="apv-payload">
      {entries.map(([key, value]) => (
        <div key={key} className="apv-payload__row">
          <dt>{key}</dt>
          <dd>{typeof value === "string" ? value : Array.isArray(value) && value.every((v) => typeof v === "string") ? value.join(", ") : JSON.stringify(value, null, 2)}</dd>
        </div>
      ))}
    </dl>
  );
}

/** A link from an action's result (e.g. the Linear issue), when it has a safe one. */
export function resultLink(result: Record<string, unknown> | null | undefined): { href: string; label: string } | null {
  const url = typeof result?.url === "string" ? result.url : null;
  if (!url || !/^https:\/\//.test(url)) return null;
  const label = typeof result?.identifier === "string" ? `Open ${result.identifier}` : "Open result";
  return { href: url, label };
}
