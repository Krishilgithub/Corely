"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { CheckCircle2, ChevronRight, CloudOff, Lightbulb, Mail } from "lucide-react";
import { ListGroup, ListIcon, ListRow } from "@/components/ui/list-group";
import { StatusBadge } from "@/components/ui/status-badge";
import { apiFetch } from "@/lib/client-api";
import { KIND_META, severityTone, type ContentInsight } from "../../insights/components/ContentInsights";
import "./home-insights.css";
import PanelEmpty from "./PanelEmpty";

/**
 * Home: the top open content insights (AI-05) with their evidence, plus a pointer to the personal
 * digest. Fetches on its own so the server-rendered home page stays fast. Renders nothing for people
 * without insights:read (the API answers 403).
 *
 *   <HomeInsightsCard variant="panel" />   desktop grid (db-panel)
 *   <HomeInsightsCard variant="list" />    phone home (inset grouped list)
 */
export default function HomeInsightsCard({ variant }: { variant: "panel" | "list" }) {
  const [items, setItems] = useState<ContentInsight[] | null>(null);
  const [hidden, setHidden] = useState(false);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    let alive = true;
    apiFetch<{ insights: ContentInsight[] }>("/api/insights/content?limit=20")
      .then((d) => alive && setItems(d.insights))
      .catch((err: { status?: number }) => {
        if (!alive) return;
        if (err?.status === 403) setHidden(true);
        else setFailed(true);
      });
    return () => {
      alive = false;
    };
  }, []);

  if (hidden) return null;
  const top = (items ?? []).slice(0, 3);
  const total = items?.length ?? 0;
  const evidenceLine = (i: ContentInsight) =>
    `${i.evidence[0]?.title ?? ""}${i.evidence.length > 1 ? ` and ${i.evidence.length - 1} more` : ""}`;

  if (variant === "list") {
    return (
      <ListGroup title="Found in your content" className="mh-group">
        {failed ? (
          <ListRow icon={Lightbulb} tone="slate" label="Couldn't load insights" hint="Pull down to try again." />
        ) : items === null ? (
          <div className="ui-list-row"><div className="ui-skeleton db-hic-skel" /></div>
        ) : top.length === 0 ? (
          <ListRow icon={Lightbulb} tone="green" label="No open blockers or risks" hint="Noviant checks after each sync and every night." />
        ) : (
          top.map((i) => {
            const meta = KIND_META[i.kind] ?? { label: i.kind, icon: Lightbulb };
            return (
              <Link key={i.id} href={`/dashboard/insights?insight=${i.id}`} className="ui-list-row ui-list-row--action press mh-row">
                <span className="mh-row-lead"><ListIcon icon={meta.icon} tone={severityTone(i.severity) === "error" ? "red" : "amber"} /></span>
                <span className="ui-list-row__main">
                  <span className="ui-list-row__text">
                    <span className="mh-row-title mh-clamp2">{i.title}</span>
                    <span className="mh-row-detail mh-clamp2">{evidenceLine(i)}</span>
                    <span className="mh-row-meta">
                      <StatusBadge tone={severityTone(i.severity)}>{i.severity.charAt(0).toUpperCase() + i.severity.slice(1)}</StatusBadge>
                      <span>{meta.label}</span>
                    </span>
                  </span>
                  <ChevronRight className="ui-list-row__chevron" size={18} aria-hidden="true" />
                </span>
              </Link>
            );
          })
        )}
        <ListRow href="/dashboard/insights" label={total > top.length ? `See all ${total} insights` : "See all insights"} className="mh-see-all" />
        <ListRow icon={Mail} tone="blue" href="/dashboard/profile?tab=general#digest" label="Your digest" hint="Weekly or daily email of what changed" />
      </ListGroup>
    );
  }

  return (
    <section className="db-panel" aria-labelledby="db-content-insights-title">
      <div className="db-panel-header">
        <h2 id="db-content-insights-title" className="db-panel-title type-heading">
          <Lightbulb aria-hidden="true" />
          Found in your content
        </h2>
        <Link href="/dashboard/insights" className="db-panel-link">
          {total > top.length ? `View all ${total}` : "View all"}
          <ChevronRight aria-hidden="true" />
        </Link>
      </div>
      <div className="db-panel-body db-panel-body--flush">
        {failed ? (
          <PanelEmpty icon={CloudOff} title="Couldn't load insights" hint="Refresh the page to try again." />
        ) : items === null ? (
          <div className="hm-skel-rows" role="status" aria-label="Loading insights">
            <div className="ui-skeleton db-hic-skel" />
            <div className="ui-skeleton db-hic-skel" />
          </div>
        ) : top.length === 0 ? (
          <PanelEmpty
            icon={CheckCircle2}
            tone="success"
            title="No open blockers or risks"
            hint="No stale knowledge either. Noviant checks after each sync and every night."
          />
        ) : (
          <ul className="db-feed-list">
            {top.map((i) => {
              const meta = KIND_META[i.kind] ?? { label: i.kind, icon: Lightbulb };
              const Icon = meta.icon;
              return (
                <li key={i.id}>
                  <Link href={`/dashboard/insights?insight=${i.id}`} className="db-insight-card db-row-link">
                    <span className="db-insight-icon db-row-icon" aria-hidden="true"><Icon strokeWidth={2} /></span>
                    <span className="db-insight-body">
                      <span className="db-insight-title">{i.title}</span>
                      <span className="db-insight-desc">From {evidenceLine(i)}</span>
                      <span className="db-insight-meta type-caption">
                        <StatusBadge tone={severityTone(i.severity)}>{i.severity.charAt(0).toUpperCase() + i.severity.slice(1)}</StatusBadge>
                        <span>{meta.label}</span>
                      </span>
                    </span>
                  </Link>
                </li>
              );
            })}
          </ul>
        )}
        <Link href="/dashboard/profile?tab=general#digest" className="db-insight-card db-row-link db-hic-digest">
          <span className="db-insight-icon db-row-icon" aria-hidden="true"><Mail strokeWidth={2} /></span>
          <span className="db-insight-body">
            <span className="db-insight-title">Your digest</span>
            <span className="db-insight-desc">Get new decisions, open risks and stale documents by email, weekly or daily.</span>
          </span>
        </Link>
      </div>
    </section>
  );
}
