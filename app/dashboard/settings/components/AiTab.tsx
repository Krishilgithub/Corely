"use client";

import { useCallback, useEffect, useState } from "react";
import { toast } from "sonner";
import { Sparkles } from "lucide-react";
import { apiFetch, errorMessage } from "@/lib/client-api";
import { useRefreshHandler } from "@/lib/mobile";
import { ErrorState } from "@/components/ui/feedback";
import { Select } from "@/components/ui/select";
import { useAuth } from "@/app/lib/auth-context";
import { ANSWER_MODELS, normaliseAnswerModel } from "@/lib/llm-models";
import { MANAGE_MEMBERS, ReadOnlyNote, SettingsSectionHead, SettingsSkeleton } from "./shared";

// The Claude models /api/ask can run. Any other saved value (e.g. an old
// "gpt-4o") falls back to the default.
const LLM_OPTIONS = ANSWER_MODELS.map((m) => ({ value: m.value as string, label: m.label as string }));

export default function AiTab() {
  const { hasPermission, isLoading: authLoading } = useAuth();
  const canManage = hasPermission(MANAGE_MEMBERS);

  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [model, setModel] = useState<string>("");
  const [saving, setSaving] = useState(false);

  const load = useCallback(async () => {
    setLoading(true);
    setLoadError(null);
    try {
      const data = await apiFetch<{ workspace: { settings?: { defaultLlm?: unknown } } }>("/api/settings");
      setModel(normaliseAnswerModel(data.workspace?.settings?.defaultLlm));
    } catch (err) {
      setLoadError(errorMessage(err));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    load();
  }, [load]);

  useRefreshHandler(load);

  const change = async (next: string) => {
    const previous = model;
    setModel(next);
    setSaving(true);
    try {
      await apiFetch("/api/settings", { method: "PATCH", json: { workspaceSettings: { defaultLlm: next } } });
      const label = LLM_OPTIONS.find((o) => o.value === next)?.label ?? next;
      toast.success(`Corely now answers with ${label}`);
    } catch (err) {
      setModel(previous);
      toast.error(errorMessage(err, "Couldn't change the model. Try again."));
    } finally {
      setSaving(false);
    }
  };

  if (loading || authLoading) return <SettingsSkeleton rows={1} />;

  return (
    <div className="settings-stack">
      <SettingsSectionHead title="AI" description="Choose the model Corely uses to answer questions in this workspace." />

      {loadError ? (
        <ErrorState title="Couldn't load AI settings" message={loadError} onRetry={load} />
      ) : (
        <div className="ui-card settings-card">
          <div className="settings-row">
            <div className="settings-row-left">
              <div className="settings-row-icon" aria-hidden="true"><Sparkles size={16} /></div>
              <div>
                <p className="settings-row-label" id="ai-model-label">Answer model</p>
                <p className="settings-row-desc">Used for every question asked in Ask Corely. Changes apply to the next question.</p>
              </div>
            </div>
            <div className="settings-row-control">
              <Select
                className="settings-select"
                aria-label="Answer model"
                value={model}
                onChange={change}
                disabled={!canManage || saving}
                options={LLM_OPTIONS}
              />
            </div>
          </div>
          {!canManage && (
            <div className="settings-card-footer settings-card-footer--start">
              <ReadOnlyNote>Only workspace admins can change the answer model.</ReadOnlyNote>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
