"use client";

import { useCallback, useEffect, useState } from "react";
import { Database, HelpCircle, MessageSquareText, SearchX, Users } from "lucide-react";
import { apiFetch, errorMessage } from "@/lib/client-api";
import { useAuth } from "@/app/lib/auth-context";
import { ErrorState } from "@/components/ui/feedback";
import { EmptyState } from "@/components/ui/empty-state";
import { SegmentedControl } from "@/components/ui/segmented-control";
import { SourceLogo } from "@/components/ui/source-logo";
import { StatTile } from "@/components/ui/stat-tile";
import type { AdoptionSummary } from "@/lib/adoption";
import { formatTimeAgo } from "../../components/time-ago";
import { MANAGE_SETTINGS, ReadOnlyNote, SettingsSectionHead, SettingsSkeleton } from "./shared";

type Days = "7" | "30" | "90";

const pct = (v: number | null) => (v === null ? "–" : `${Math.round(v * 100)}%`);
const plural = (n: number, one: string, many = `${one}s`) => `${n.toLocaleString()} ${n === 1 ? one : many}`;

/**
 * Settings → Adoption (GET /api/adoption): who uses Ask Noviant by team, the questions it couldn't
 * answer, the words that keep coming up in them, and which sources answers draw on.
 */
export default function AdoptionTab() {
  const { hasPermission } = useAuth();
  const canView = hasPermission(MANAGE_SETTINGS);
  const [days, setDays] = useState<Days>("30");
  const [data, setData] = useState<AdoptionSummary | null>(null);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    setError(null);
    try {
      setData(await apiFetch<AdoptionSummary>(`/api/adoption?days=${days}`, { cache: "no-store" }));
    } catch (err) {
      setError(errorMessage(err, "Couldn't load adoption."));
    }
  }, [days]);

  useEffect(() => {
    if (canView) void load();
  }, [canView, load]);

  const head = (
    <SettingsSectionHead
      title="Adoption"
      description="Who asks Noviant questions, what it couldn't answer, and which sources the answers come from."
    />
  );

  if (!canView) {
    return (
      <div className="settings-stack">
        {head}
        <ReadOnlyNote>Only people who manage workspace settings can see adoption.</ReadOnlyNote>
      </div>
    );
  }
  if (error) {
    return (
      <div className="settings-stack">
        {head}
        <ErrorState title="Couldn't load adoption" message={error} onRetry={() => void load()} />
      </div>
    );
  }
  if (!data) return <SettingsSkeleton rows={3} />;

  const usedSources = data.sources.filter((s) => s.answers > 0).length;
  const maxAnswers = Math.max(1, ...data.sources.map((s) => s.answers));
  const perPerson = data.activePeople ? data.questions / data.activePeople : 0;

  return (
    <div className="settings-stack">
      {head}
      <div className="aq-toolbar">
        <SegmentedControl
          label="Time range"
          size="sm"
          value={days}
          onChange={setDays}
          segments={[
            { value: "7", label: "7 days" },
            { value: "30", label: "30 days" },
            { value: "90", label: "90 days" },
          ]}
        />
      </div>

      <div className="db-stats-grid">
        <StatTile
          icon={<Users />}
          label="People asking"
          value={data.activePeople}
          note={`of ${plural(data.members, "member")}`}
        />
        <StatTile
          icon={<MessageSquareText />}
          well="neutral"
          label="Questions"
          value={data.questions}
          note={data.activePeople ? `${perPerson.toFixed(1)} per person asking` : `Last ${data.days} days`}
        />
        <StatTile
          icon={<SearchX />}
          well={data.answeredRate !== null && data.answeredRate < 0.8 ? "warning" : "success"}
          label="Answered"
          value={pct(data.answeredRate)}
          note={data.unanswered.total ? `${plural(data.unanswered.total, "question")} found nothing` : "Every question found something"}
          noteTone={data.unanswered.total ? "warning" : "success"}
        />
        <StatTile
          icon={<Database />}
          well="neutral"
          label="Sources in answers"
          value={usedSources}
          note={`of ${plural(data.sources.length, "source")} you can see`}
        />
      </div>

      <div className="ui-card settings-card">
        <div className="settings-card-heading aq-card-head">
          <p className="settings-row-label">Use by team</p>
          <p className="settings-row-desc">People in more than one team count in each. Teams come from Teams and from SSO groups.</p>
        </div>
        <div className="settings-table-scroll" tabIndex={0} role="region" aria-label="Use by team">
          <table className="ui-table settings-table ad-table">
            <thead>
              <tr>
                <th scope="col">Team</th>
                <th scope="col">Asking</th>
                <th scope="col">Questions</th>
                <th scope="col">Last question</th>
              </tr>
            </thead>
            <tbody>
              {data.teams.map((t) => {
                const share = t.members ? t.active / t.members : 0;
                return (
                  <tr key={t.id ?? "none"}>
                    <td className="settings-table-strong">{t.name}</td>
                    <td>
                      <span className="ad-share">
                        <span className="ad-bar" aria-hidden="true"><span style={{ width: `${Math.round(share * 100)}%` }} /></span>
                        <span className="tabular">{t.active} of {t.members}</span>
                      </span>
                    </td>
                    <td className="tabular">{t.questions.toLocaleString()}</td>
                    <td className="settings-table-muted">{t.lastAskedAt ? formatTimeAgo(t.lastAskedAt) : "No questions yet"}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </div>

      <div className="ad-grid">
        <div className="ui-card settings-card">
          <div className="settings-card-heading aq-card-head">
            <p className="settings-row-label">Questions Noviant couldn&apos;t answer</p>
            <p className="settings-row-desc">From conversations shared with the workspace. Private chats are counted, never shown.</p>
          </div>
          {data.unanswered.top.length === 0 ? (
            <EmptyState
              compact
              icon={<HelpCircle />}
              title={data.unanswered.total ? "None in shared conversations" : "Nothing unanswered"}
              description={
                data.unanswered.total
                  ? `${plural(data.unanswered.privateCount, "question")} in private chats found nothing.`
                  : `Every question in the last ${data.days} days found something.`
              }
            />
          ) : (
            <>
              <ul className="ad-list">
                {data.unanswered.top.map((q) => (
                  <li key={q.text} className="ad-list-row">
                    <span className="ad-q">{q.text}</span>
                    <span className="ad-meta type-caption">
                      {q.times > 1 && <span className="ui-badge ui-badge--warning">{q.times}×</span>}
                      {formatTimeAgo(q.lastAskedAt)}
                    </span>
                  </li>
                ))}
              </ul>
              {data.unanswered.privateCount > 0 && (
                <p className="aq-insight aq-insight--muted">
                  Plus {plural(data.unanswered.privateCount, "question")} in private chats.
                </p>
              )}
            </>
          )}
        </div>

        <div className="ad-col">
          <div className="ui-card settings-card">
            <div className="settings-card-heading aq-card-head">
              <p className="settings-row-label">Knowledge gaps</p>
              <p className="settings-row-desc">Words that keep coming up in unanswered questions. Connect or sync the sources that cover them.</p>
            </div>
            {data.unanswered.gaps.length === 0 ? (
              <p className="aq-insight aq-insight--muted">Words appear here once they come up in two or more unanswered questions.</p>
            ) : (
              <div className="ad-gaps">
                {data.unanswered.gaps.map((g) => (
                  <span key={g.term} className="ad-gap">
                    {g.term} <span className="ad-gap-n tabular">{g.count}</span>
                  </span>
                ))}
              </div>
            )}
          </div>

          <div className="ui-card settings-card">
            <div className="settings-card-heading aq-card-head">
              <p className="settings-row-label">Sources in answers</p>
              <p className="settings-row-desc">How many answers drew on each source. A source that&apos;s never used may be out of date or hold little people ask about.</p>
            </div>
            {data.sources.length === 0 ? (
              <p className="aq-insight aq-insight--muted">No sources you can see yet.</p>
            ) : (
              <ul className="ad-list">
                {data.sources.slice(0, 8).map((s) => (
                  <li key={s.id} className="ad-list-row ad-source">
                    <SourceLogo type={s.type} size={14} tileSize={24} />
                    <span className="ad-source-name">{s.name}</span>
                    <span className="ad-bar ad-bar--wide" aria-hidden="true">
                      <span style={{ width: `${Math.round((s.answers / maxAnswers) * 100)}%` }} />
                    </span>
                    <span className={`ad-source-n tabular${s.answers === 0 ? " ad-muted" : ""}`}>
                      {s.answers === 0 ? "Not used" : plural(s.answers, "answer")}
                    </span>
                  </li>
                ))}
              </ul>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
