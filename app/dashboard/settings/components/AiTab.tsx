"use client";

import { useCallback, useEffect, useState } from "react";
import { toast } from "sonner";
import { Sparkles, Wallet } from "lucide-react";
import { apiFetch, errorMessage } from "@/lib/client-api";
import { useRefreshHandler } from "@/lib/mobile";
import { ErrorState } from "@/components/ui/feedback";
import { Select } from "@/components/ui/select";
import { useAuth } from "@/app/lib/auth-context";
import { ANSWER_MODELS, normaliseAnswerModel } from "@/lib/llm-models";
import { MANAGE_MEMBERS, MANAGE_SETTINGS, FieldError, ReadOnlyNote, SettingsSectionHead, SettingsSkeleton } from "./shared";
import WorkflowHttpAllowlist from "./WorkflowHttpAllowlist";
import AnswerFeedbackReview from "./AnswerFeedbackReview";

// The Claude models /api/ask can run. Any other saved value (e.g. an old
// "gpt-4o") falls back to the default.
const LLM_OPTIONS = ANSWER_MODELS.map((m) => ({ value: m.value as string, label: m.label as string }));

/** What GET /api/billing/usage returns about AI spend (only for billing/settings managers). */
interface AiSpend {
  spentUsd: number;
  planAllowanceUsd: number | null;
  workspaceBudgetUsd: number | null;
}

const usd = (n: number) => `$${n.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

function readBudget(settings: { llmMonthlyBudgetUsd?: unknown } | undefined): string {
  const raw = settings?.llmMonthlyBudgetUsd;
  const n = typeof raw === "string" ? Number(raw) : raw;
  return typeof n === "number" && Number.isFinite(n) && n > 0 ? String(n) : "";
}

export default function AiTab() {
  const { hasPermission, isLoading: authLoading } = useAuth();
  const canManage = hasPermission(MANAGE_MEMBERS);
  // The monthly AI budget belongs to whoever manages billing or workspace settings (AI-08).
  const canManageBudget = hasPermission("billing:manage") || hasPermission("settings:manage");
  // Reviewing what people said about answers (thumbs and notes) is for settings managers.
  const canReviewFeedback = hasPermission(MANAGE_SETTINGS);

  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [model, setModel] = useState<string>("");
  const [saving, setSaving] = useState(false);
  const [budget, setBudget] = useState("");
  const [savedBudget, setSavedBudget] = useState("");
  const [budgetError, setBudgetError] = useState<string | null>(null);
  const [savingBudget, setSavingBudget] = useState(false);
  const [spend, setSpend] = useState<AiSpend | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    setLoadError(null);
    try {
      const data = await apiFetch<{ workspace: { settings?: { defaultLlm?: unknown; llmMonthlyBudgetUsd?: unknown } } }>("/api/settings");
      setModel(normaliseAnswerModel(data.workspace?.settings?.defaultLlm));
      const b = readBudget(data.workspace?.settings);
      setBudget(b);
      setSavedBudget(b);
      // Spend figures are optional: only billing/settings managers get them.
      const usage = await apiFetch<{ ai: AiSpend | null }>("/api/billing/usage").catch(() => null);
      setSpend(usage?.ai ?? null);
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
      toast.success(`Noviant now answers with ${label}`);
    } catch (err) {
      setModel(previous);
      toast.error(errorMessage(err, "Couldn't change the model. Try again."));
    } finally {
      setSaving(false);
    }
  };

  const saveBudget = async (e: React.FormEvent) => {
    e.preventDefault();
    const trimmed = budget.trim();
    const value = trimmed === "" ? null : Number(trimmed);
    if (value !== null && (!Number.isFinite(value) || value <= 0)) {
      setBudgetError("Enter an amount above $0, or leave it empty for no budget.");
      return;
    }
    setBudgetError(null);
    setSavingBudget(true);
    try {
      const res = await apiFetch<{ monthlyBudgetUsd: number | null }>("/api/billing/budget", {
        method: "PATCH",
        json: { monthlyBudgetUsd: value },
      });
      const next = res.monthlyBudgetUsd === null ? "" : String(res.monthlyBudgetUsd);
      setBudget(next);
      setSavedBudget(next);
      setSpend((s) => (s ? { ...s, workspaceBudgetUsd: res.monthlyBudgetUsd } : s));
      toast.success(res.monthlyBudgetUsd === null ? "Monthly AI budget removed" : `Monthly AI budget set to ${usd(res.monthlyBudgetUsd)}`);
    } catch (err) {
      setBudgetError(errorMessage(err, "Couldn't save the budget. Try again."));
    } finally {
      setSavingBudget(false);
    }
  };

  if (loading || authLoading) return <SettingsSkeleton rows={2} />;

  return (
    <div className="settings-stack">
      <SettingsSectionHead title="AI" description="Choose the model Noviant answers with, cap what it spends each month, and see what people say about its answers." />

      {loadError ? (
        <ErrorState title="Couldn't load AI settings" message={loadError} onRetry={load} />
      ) : (
        <>
          <div className="ui-card settings-card">
            <div className="settings-row">
              <div className="settings-row-left">
                <div className="settings-row-icon" aria-hidden="true"><Sparkles size={16} /></div>
                <div>
                  <p className="settings-row-label" id="ai-model-label">Answer model</p>
                  <p className="settings-row-desc">Used for every question asked in Ask Noviant. Changes apply to the next question.</p>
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

          <form className="ui-card settings-card" onSubmit={saveBudget} noValidate>
            <div className="settings-row">
              <div className="settings-row-left">
                <div className="settings-row-icon" aria-hidden="true"><Wallet size={16} /></div>
                <div>
                  <label htmlFor="ai-budget" className="settings-row-label">Monthly AI budget</label>
                  <p className="settings-row-desc">
                    Noviant stops answering once this month&apos;s AI spend reaches it and starts again on the 1st (UTC). Leave it
                    empty for no budget of your own.
                    {spend && (
                      <>
                        {" "}Spent this month: <strong>{usd(spend.spentUsd)}</strong>
                        {spend.planAllowanceUsd !== null && (
                          <>. Your plan includes <strong>{usd(spend.planAllowanceUsd)}</strong> a month; the lower limit applies</>
                        )}
                        .
                      </>
                    )}
                  </p>
                </div>
              </div>
              <div className="settings-row-control settings-row-control--field">
                <input
                  id="ai-budget"
                  type="number"
                  inputMode="decimal"
                  min={0}
                  step="0.01"
                  placeholder="No budget (USD)"
                  className="ui-input settings-control-input tabular-nums"
                  value={budget}
                  onChange={(e) => setBudget(e.target.value)}
                  disabled={!canManageBudget || savingBudget}
                  aria-invalid={budgetError ? true : undefined}
                  aria-describedby={budgetError ? "ai-budget-error" : undefined}
                />
                <FieldError id="ai-budget-error" message={budgetError} />
              </div>
            </div>
            <div className={`settings-card-footer${canManageBudget ? "" : " settings-card-footer--start"}`}>
              {canManageBudget ? (
                <button type="submit" className="ui-btn ui-btn--primary" disabled={savingBudget || budget.trim() === savedBudget}>
                  {savingBudget ? "Saving…" : "Save budget"}
                </button>
              ) : (
                <ReadOnlyNote>Only people who manage billing or workspace settings can change the AI budget.</ReadOnlyNote>
              )}
            </div>
          </form>

          {canReviewFeedback && <AnswerFeedbackReview />}

          <WorkflowHttpAllowlist />
        </>
      )}
    </div>
  );
}
