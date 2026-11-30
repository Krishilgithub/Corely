"use client";

import { useCallback, useEffect, useState } from "react";
import { toast } from "sonner";
import { Globe } from "lucide-react";
import { apiFetch, errorMessage } from "@/lib/client-api";
import { ErrorState } from "@/components/ui/feedback";
import { useAuth } from "@/app/lib/auth-context";
import { FieldError, MANAGE_SETTINGS, ReadOnlyNote } from "./shared";

/** What GET /api/workflows/settings returns. */
interface AllowlistResponse {
  httpAllowedHosts: string[];
  envAllowedHosts: string[];
}

/** One host per line (commas and spaces also split), blanks dropped. */
export function parseHostLines(text: string): string[] {
  return [...new Set(text.split(/[\s,]+/).map((h) => h.trim()).filter(Boolean))];
}

/**
 * Settings → AI: the hosts a workflow's "HTTP request" step may call (AI-03). Reading needs the
 * workflows read permission (the API answers 403 otherwise and the card hides); saving needs
 * settings:manage, which the API enforces too. Hosts from WORKFLOW_HTTP_ALLOWED_HOSTS are set by the
 * deployment and shown read-only.
 */
export default function WorkflowHttpAllowlist() {
  const { hasPermission } = useAuth();
  const canRead = hasPermission("projects:read");
  const canManage = hasPermission(MANAGE_SETTINGS);

  const [state, setState] = useState<"loading" | "ready" | "error" | "hidden">("loading");
  const [loadError, setLoadError] = useState<string | null>(null);
  const [envHosts, setEnvHosts] = useState<string[]>([]);
  const [text, setText] = useState("");
  const [saved, setSaved] = useState("");
  const [saving, setSaving] = useState(false);
  const [fieldError, setFieldError] = useState<string | null>(null);

  const load = useCallback(async () => {
    setState("loading");
    setLoadError(null);
    try {
      const data = await apiFetch<AllowlistResponse>("/api/workflows/settings");
      const joined = (data.httpAllowedHosts ?? []).join("\n");
      setEnvHosts(data.envAllowedHosts ?? []);
      setText(joined);
      setSaved(joined);
      setState("ready");
    } catch (err) {
      if ((err as { status?: number })?.status === 403) {
        setState("hidden");
        return;
      }
      setLoadError(errorMessage(err));
      setState("error");
    }
  }, []);

  useEffect(() => {
    if (canRead) load();
    else setState("hidden");
  }, [canRead, load]);

  const save = async (e: React.FormEvent) => {
    e.preventDefault();
    const hosts = parseHostLines(text);
    if (hosts.length > 50) {
      setFieldError("Add at most 50 hosts.");
      return;
    }
    setFieldError(null);
    setSaving(true);
    try {
      const res = await apiFetch<{ httpAllowedHosts: string[] }>("/api/workflows/settings", {
        method: "PUT",
        json: { httpAllowedHosts: hosts },
      });
      const joined = res.httpAllowedHosts.join("\n");
      setText(joined);
      setSaved(joined);
      toast.success(res.httpAllowedHosts.length ? `Workflows can call ${res.httpAllowedHosts.length} host${res.httpAllowedHosts.length === 1 ? "" : "s"}` : "Workflow HTTP allow-list cleared");
    } catch (err) {
      setFieldError(errorMessage(err, "Couldn't save the allow-list. Try again."));
    } finally {
      setSaving(false);
    }
  };

  if (state === "hidden") return null;
  if (state === "error") return <ErrorState title="Couldn't load the workflow allow-list" message={loadError ?? ""} onRetry={load} />;

  return (
    <form className="ui-card settings-card" onSubmit={save} noValidate aria-busy={state === "loading"}>
      <div className="settings-row">
        <div className="settings-row-left">
          <div className="settings-row-icon" aria-hidden="true"><Globe size={16} /></div>
          <div>
            <label htmlFor="wf-http-hosts" className="settings-row-label">Workflow HTTP allow-list</label>
            <p className="settings-row-desc">
              The only hosts a workflow&apos;s HTTP request step may call, over HTTPS. One per line, for example
              api.example.com, or *.example.com for its subdomains. Private and internal addresses are always blocked.
            </p>
          </div>
        </div>
      </div>
      <div className="settings-card-body settings-card-body--tight">
        <div className="settings-field">
          <textarea
            id="wf-http-hosts"
            className="ui-input"
            rows={4}
            value={text}
            onChange={(e) => setText(e.target.value)}
            placeholder={state === "loading" ? "Loading…" : "No hosts yet"}
            disabled={!canManage || saving || state === "loading"}
            autoCapitalize="none"
            spellCheck={false}
            aria-invalid={fieldError ? true : undefined}
            aria-describedby={fieldError ? "wf-http-hosts-error" : undefined}
          />
          <FieldError id="wf-http-hosts-error" message={fieldError} />
        </div>
        {envHosts.length > 0 && (
          <p className="settings-row-desc">
            Also allowed by your deployment (WORKFLOW_HTTP_ALLOWED_HOSTS): {envHosts.join(", ")}
          </p>
        )}
      </div>
      <div className={`settings-card-footer${canManage ? "" : " settings-card-footer--start"}`}>
        {canManage ? (
          <button type="submit" className="ui-btn ui-btn--primary" disabled={saving || state === "loading" || text.trim() === saved.trim()}>
            {saving ? "Saving…" : "Save allow-list"}
          </button>
        ) : (
          <ReadOnlyNote>Only people who manage workspace settings can change the allow-list.</ReadOnlyNote>
        )}
      </div>
    </form>
  );
}
