"use client";

import { useMemo, useState } from "react";
import Link from "next/link";
import { Bot, Clock3 } from "lucide-react";
import { SourceLogo } from "@/components/ui/source-logo";
import { SegmentedControl } from "@/components/ui/segmented-control";
import { AGENT_TEMPLATES, agentTemplateHref, draftAgentFromSentence } from "@/lib/preview/agents";
import { formatMinutes } from "@/lib/workflows/impact";
import { TEAM_LABEL, TEMPLATES, templateMinutesPerWeek, type TemplateTeam, type WorkflowTemplate } from "@/lib/workflows/templates";
import { WorkflowIcon } from "./icons";
import { PROVIDER_LABEL, type ActionInfo } from "./types";

type TeamFilter = "all" | TemplateTeam;
type Kind = "automations" | "agents";
const TEAMS = Object.keys(TEAM_LABEL) as TemplateTeam[];

/** First step of a template whose tool isn't connected for the viewer, if any. */
function missingTool(t: WorkflowTemplate, actions: Map<string, ActionInfo>): ActionInfo | null {
  for (const s of t.draft.steps) {
    const a = actions.get(s.type);
    if (a && !a.availability.available) return a;
  }
  return null;
}

/**
 * Templates grouped by the team that gets the time back. Each card says what it gives back
 * ("about 1 h a week") and whether it can run today or needs a tool connected first.
 */
export function TemplateGallery({ actions, onUse }: { actions: ActionInfo[]; onUse: (t: WorkflowTemplate) => void }) {
  const [team, setTeam] = useState<TeamFilter>("all");
  const [kind, setKind] = useState<Kind>("automations");
  const byType = useMemo(() => new Map(actions.map((a) => [a.type, a])), [actions]);
  const shown = team === "all" ? TEMPLATES : TEMPLATES.filter((t) => t.team === team);
  const agents = team === "all" ? AGENT_TEMPLATES : AGENT_TEMPLATES.filter((t) => t.team === team);

  return (
    <section className="ui-card wfx-gallery" aria-labelledby="wfx-gallery-title">
      <div className="wfx-gallery__head">
        <div className="wf-min0">
          <h2 id="wfx-gallery-title" className="type-heading wf-side-title">Templates</h2>
          <p className="type-caption">
            {kind === "automations"
              ? "Proven automations built on what Corely knows. Each opens turned off, so you can check it first."
              : "Agents decide each step for themselves, within the tools and budget you give them. Each opens as a draft to check and test."}
          </p>
        </div>
        <SegmentedControl
          label="Template type"
          size="sm"
          value={kind}
          onChange={(v) => setKind(v as Kind)}
          segments={[
            { value: "automations", label: "Automations" },
            { value: "agents", label: "Agents" },
          ]}
        />
        <div className="wfx-teams" role="group" aria-label="Team">
          {(["all", ...TEAMS] as TeamFilter[]).map((t) => (
            <button key={t} type="button" className="wfx-chip" data-active={team === t || undefined} aria-pressed={team === t} onClick={() => setTeam(t)}>
              {t === "all" ? "All" : TEAM_LABEL[t]}
            </button>
          ))}
        </div>
      </div>
      {kind === "agents" ? (
        <ul className="wfx-gallery__grid">
          {agents.map((t) => {
            const draft = draftAgentFromSentence(t.sentence);
            return (
              <li key={t.id} className="wfx-tpl">
                <div className="wfx-tpl__top">
                  <span className="wf-icon-box" aria-hidden="true">
                    <Bot size={18} />
                  </span>
                  <span className="wfx-tpl__team">{TEAM_LABEL[t.team]} · Agent</span>
                </div>
                <div className="wfx-tpl__title">{t.title}</div>
                <p className="wfx-tpl__desc">{t.sentence}</p>
                <div className="wfx-tpl__meta">
                  <span className="wfx-tpl__tools">
                    {draft.sources.map((tool) => (
                      <SourceLogo key={tool} type={tool} size={12} tileSize={20} />
                    ))}
                  </span>
                </div>
                <div className="wfx-tpl__foot">
                  <span className="wfx-tpl__ready">Preview</span>
                  <Link href={agentTemplateHref(t)} className="ui-btn ui-btn--secondary ui-btn--sm" aria-label={`Use agent template: ${t.title}`}>
                    Use
                  </Link>
                </div>
              </li>
            );
          })}
        </ul>
      ) : (
      <ul className="wfx-gallery__grid">
        {shown.map((t) => {
          const missing = missingTool(t, byType);
          const perWeek = templateMinutesPerWeek(t);
          return (
            <li key={t.id} className="wfx-tpl">
              <div className="wfx-tpl__top">
                <span className="wf-icon-box" aria-hidden="true">
                  <WorkflowIcon name={t.icon} size={18} />
                </span>
                <span className="wfx-tpl__team">{TEAM_LABEL[t.team]}</span>
              </div>
              <div className="wfx-tpl__title">{t.title}</div>
              <p className="wfx-tpl__desc">{t.desc}</p>
              <div className="wfx-tpl__meta">
                <span className="wfx-tpl__tools">
                  {t.tools.map((tool) => (
                    <SourceLogo key={tool} type={tool} size={12} tileSize={20} />
                  ))}
                </span>
                {perWeek > 0 && (
                  <span className="wfx-tpl__saves" title="Estimated time it saves someone, at its default schedule">
                    <Clock3 size={12} aria-hidden="true" />
                    Saves about {formatMinutes(perWeek)} a week
                  </span>
                )}
              </div>
              <div className="wfx-tpl__foot">
                {missing ? (
                  <Link href={missing.availability.href ?? "/dashboard/sources"} className="wfx-tpl__ready wfx-tpl__ready--todo">
                    Connect {PROVIDER_LABEL[missing.provider] ?? missing.provider} first
                  </Link>
                ) : (
                  <span className="wfx-tpl__ready">Ready to use</span>
                )}
                <button type="button" className="ui-btn ui-btn--secondary ui-btn--sm" onClick={() => onUse(t)} aria-label={`Use template: ${t.title}`}>
                  Use
                </button>
              </div>
            </li>
          );
        })}
      </ul>
      )}
    </section>
  );
}
