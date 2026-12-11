"use client";

import { useState } from "react";
import { Bot, User, Workflow } from "lucide-react";
import { toast } from "sonner";
import { useAuth } from "@/app/lib/auth-context";
import { Switch } from "@/components/ui/feedback";
import { TagInput } from "@/components/ui/tag-input";
import { StatusBadge } from "@/components/ui/status-badge";
import { minsAgoToIso } from "@/lib/preview/agents";
import { GUARDRAIL_SHORT, SAMPLE_ALLOWED_DOMAINS, SAMPLE_BLOCKS, SAMPLE_GUARDRAILS, type Guardrail } from "@/lib/preview/controls";
import { formatTimeAgo } from "../../components/time-ago";
import { PREVIEW_NOT_SAVED, PreviewNote } from "../../agents/components/PreviewNote";
import { MANAGE_SETTINGS, ReadOnlyNote, SettingsSectionHead } from "./shared";
import "../../agents/agents.css";
import "./controls.css";

const ACTOR_ICON = { agent: Bot, automation: Workflow, person: User } as const;

/** Settings → Guardrails: rules set once that apply to every answer, agent and automation. */
export default function GuardrailsTab() {
  const { hasPermission } = useAuth();
  const canEdit = hasPermission(MANAGE_SETTINGS);
  const [rules, setRules] = useState<Guardrail[]>(SAMPLE_GUARDRAILS);
  const [domains, setDomains] = useState<string[]>(SAMPLE_ALLOWED_DOMAINS);
  const [dirty, setDirty] = useState(false);

  const setRule = (id: Guardrail["id"], on: boolean) => {
    setRules((list) => list.map((r) => (r.id === id ? { ...r, on } : r)));
    setDirty(true);
  };
  const allOff = rules.every((r) => !r.on);

  return (
    <div className="settings-stack">
      <SettingsSectionHead
        title="Guardrails"
        description="Rules you set once. They apply to every answer, agent and automation in the workspace, whatever each one's own settings say."
      />
      <PreviewNote>These rules and the blocks below are samples. Changes aren&apos;t saved yet.</PreviewNote>
      {!canEdit && <ReadOnlyNote>Only people who manage workspace settings can change guardrails.</ReadOnlyNote>}

      <section className="ui-card settings-card grd-card" aria-label="Rules">
        {allOff && <p className="grd-hint">All guardrails are off. Hiding personal data and blocking outside domains are a good start.</p>}
        <ul className="grd-rules">
          {rules.map((r) => (
            <li key={r.id} className="grd-rule">
              <div className="grd-rule__text">
                <p className="settings-row-label" id={`grd-${r.id}`}>
                  {r.title}
                </p>
                <p className="settings-row-desc">{r.description}</p>
                {r.id === "outside_email" && r.on && (
                  <div className="grd-domains">
                    <span className="agx-muted">Also allowed</span>
                    <TagInput
                      value={domains}
                      onChange={(next) => {
                        setDomains(next);
                        setDirty(true);
                      }}
                      placeholder="partner.com"
                    />
                  </div>
                )}
              </div>
              <span className="grd-rule__count">
                {r.on ? (
                  <>
                    <span className="tabular">{r.blocks30d}</span> {r.blocks30d === 1 ? "block" : "blocks"}, 30 days
                  </>
                ) : (
                  "Off"
                )}
              </span>
              <Switch checked={r.on} onCheckedChange={(on) => setRule(r.id, on)} disabled={!canEdit} label={r.title} />
            </li>
          ))}
        </ul>
        <footer className="grd-foot">
          <span className="agx-muted">{dirty ? "You have unsaved changes." : "Rules apply within a minute of saving."}</span>
          <button
            type="button"
            className="ui-btn ui-btn--primary ui-btn--sm"
            disabled={!dirty || !canEdit}
            onClick={() => {
              setDirty(false);
              toast.success("Guardrails saved", { description: PREVIEW_NOT_SAVED });
            }}
          >
            Save changes
          </button>
        </footer>
      </section>

      <section className="ui-card settings-card grd-card" aria-labelledby="grd-blocks-title">
        <header className="bud-card__head">
          <div>
            <p id="grd-blocks-title" className="settings-row-label">
              Recent blocks
            </p>
            <p className="settings-row-desc">Every block is also in the Audit log.</p>
          </div>
        </header>
        <div className="settings-table-scroll">
          <table className="ui-table settings-table grd-table">
            <thead>
              <tr>
                <th scope="col">When</th>
                <th scope="col">By</th>
                <th scope="col">What happened</th>
                <th scope="col">Rule</th>
              </tr>
            </thead>
            <tbody>
              {SAMPLE_BLOCKS.map((b) => {
                const Icon = ACTOR_ICON[b.actorKind];
                return (
                  <tr key={b.id}>
                    <td className="tabular grd-when">{formatTimeAgo(minsAgoToIso(b.minsAgo))}</td>
                    <td>
                      <span className="grd-actor">
                        <Icon size={14} aria-hidden="true" />
                        {b.actor}
                      </span>
                    </td>
                    <td>{b.what}</td>
                    <td>
                      <StatusBadge tone="neutral">{GUARDRAIL_SHORT[b.rule]}</StatusBadge>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </section>
    </div>
  );
}
