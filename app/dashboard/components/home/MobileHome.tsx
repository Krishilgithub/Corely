"use client";

import { useEffect, useId, useState, useTransition, type FormEvent, type ReactNode } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { format } from "date-fns";
import {
  ArrowUp,
  Bell,
  Check,
  ChevronRight,
  FileText,
  FilePlus,
  FolderKanban,
  Info,
  Lock,
  MessageSquare,
  Plug,
  RefreshCw,
  Sparkles,
  UserPlus,
  Activity,
  AlertTriangle,
  CheckCircle2,
  Cpu,
  Database,
  type LucideIcon,
} from "lucide-react";
import { ListGroup, ListIcon, ListRow, type ListTone } from "@/components/ui/list-group";
import { SegmentedControl } from "@/components/ui/segmented-control";
import FirstRunNext from "./FirstRunNext";
import { SourceLogo } from "@/components/ui/source-logo";
import { StatusBadge, type StatusTone } from "@/components/ui/status-badge";
import { AnimatedNumber } from "@/components/ui/animated-number";
import { haptic } from "@/lib/mobile";
// Type-only import: dashboard-data.ts is server code.
import type { DashboardData, HomeInsight, HomeSource, HomeSuggestion, OnboardingStep } from "../../dashboard-data";
import { SIGNAL_ICONS, priorityTone } from "../InsightsPanel";
import { formatTimeAgo } from "../time-ago";
import HomeInsightsCard from "./HomeInsightsCard";
import "./mobile-home.css";

/*
 * Home on phones and small tablets (≤1024px). The desktop layout in DashboardClient stays as it is;
 * CSS shows one or the other (.db-home-desk / .db-home-phone), so there is no layout flash on load.
 * Same real data as desktop, laid out as an iPhone-style page: large greeting, a search-style
 * Ask field, a 2×2 grid of small KPI tiles and inset grouped lists with "See all" rows.
 */

const RANGES = [
  { value: "Today", label: "Today" },
  { value: "This Week", label: "Week" },
  { value: "This Month", label: "Month" },
  { value: "All Time", label: "All time" },
] as const;

const STEP_ICONS: Record<OnboardingStep["id"], LucideIcon> = {
  connect: Plug,
  sync: RefreshCw,
  ask: MessageSquare,
  project: FolderKanban,
  invite: UserPlus,
};

// Icon names come from Notification.iconType (lib/notifications.ts) and dashboard-data.ts.
const ACTIVITY_ICONS: Record<string, { icon: LucideIcon; tone: ListTone }> = {
  Bell: { icon: Bell, tone: "slate" },
  Sparkles: { icon: Sparkles, tone: "violet" },
  CheckCircle2: { icon: CheckCircle2, tone: "green" },
  AlertTriangle: { icon: AlertTriangle, tone: "red" },
  Cpu: { icon: Cpu, tone: "teal" },
  UserPlus: { icon: UserPlus, tone: "blue" },
  Database: { icon: Database, tone: "teal" },
};

function priorityTile(priority?: string): ListTone {
  const p = (priority || "").toLowerCase();
  if (p === "critical" || p === "high") return "red";
  if (p === "medium") return "amber";
  return "slate";
}

function sourceStatus(s: HomeSource): { label: string; tone: StatusTone } {
  if (s.status === "error") return { label: "Failed", tone: "error" };
  if (s.status === "syncing") return { label: "Syncing", tone: "warning" };
  if (!s.lastSyncedAt) return { label: "Not synced", tone: "neutral" };
  return { label: "Synced", tone: "success" };
}

/** A grouped-list row with room for two lines of detail and a meta line. */
function MultiRow({
  href,
  leading,
  title,
  detail,
  meta,
  trailing,
  clampTitle,
}: {
  href: string;
  leading: ReactNode;
  title: ReactNode;
  detail?: ReactNode;
  meta?: ReactNode;
  trailing?: ReactNode;
  clampTitle?: boolean;
}) {
  return (
    <Link href={href} className="ui-list-row ui-list-row--action press mh-row">
      <span className="mh-row-lead">{leading}</span>
      <span className="ui-list-row__main">
        <span className="ui-list-row__text">
          <span className={clampTitle ? "mh-row-title mh-clamp2" : "ui-list-row__label mh-row-label"}>{title}</span>
          {detail && <span className="mh-row-detail mh-clamp2">{detail}</span>}
          {meta && <span className="mh-row-meta">{meta}</span>}
        </span>
        {trailing}
        <ChevronRight className="ui-list-row__chevron" size={18} aria-hidden="true" />
      </span>
    </Link>
  );
}

function SeeAll({ href, children }: { href: string; children: ReactNode }) {
  return <ListRow href={href} label={children} className="mh-see-all" />;
}

// ── Header ────────────────────────────────────────────────────────────────────
function Header({ greeting, firstName, firstRun }: { greeting: string; firstName: string; firstRun: boolean }) {
  // The viewer's own date; set after mount so server and client markup match.
  const [today, setToday] = useState("");
  useEffect(() => setToday(format(new Date(), "EEEE, d MMMM")), []);
  return (
    <header className="mh-head">
      <p className="mh-date" aria-hidden={!today}>{today || " "}</p>
      <h1 className="mh-title">{firstRun ? <>Welcome, {firstName}</> : <>{greeting}, {firstName}</>}</h1>
      {firstRun && (
        <p className="mh-sub">Connect the tools your team already uses, sync them, and ask questions across all of them.</p>
      )}
    </header>
  );
}

// ── Ask field ─────────────────────────────────────────────────────────────────
function AskField({
  suggestions,
  disabled,
  hasIndexedContent,
  canConnectSources,
}: {
  suggestions: HomeSuggestion[];
  disabled: boolean;
  hasIndexedContent: boolean;
  canConnectSources: boolean;
}) {
  const router = useRouter();
  const [question, setQuestion] = useState("");
  const inputId = useId();

  const ask = (text: string) => {
    const q = text.trim();
    if (!q || disabled) return;
    haptic();
    router.push(`/dashboard/ask-corely?q=${encodeURIComponent(q)}`);
  };
  const onSubmit = (e: FormEvent) => {
    e.preventDefault();
    ask(question);
  };

  return (
    <section className="mh-ask" aria-label="Ask Corely">
      <form className="mh-ask-field" data-disabled={disabled ? "true" : "false"} onSubmit={onSubmit} role="search">
        <Sparkles className="mh-ask-icon" aria-hidden="true" />
        <label htmlFor={inputId} className="sr-only">Ask Corely a question</label>
        <input
          id={inputId}
          className="mh-ask-input"
          type="text"
          enterKeyHint="send"
          value={question}
          onChange={(e) => setQuestion(e.target.value)}
          placeholder={disabled ? "Connect a source to start asking" : "Ask Corely anything…"}
          disabled={disabled}
          maxLength={2000}
          autoComplete="off"
        />
        <button
          type="submit"
          className="mh-ask-send press"
          disabled={disabled || !question.trim()}
          aria-label="Ask"
        >
          <ArrowUp aria-hidden="true" />
        </button>
      </form>

      {disabled ? (
        <p className="mh-hint">
          <Info aria-hidden="true" />
          <span>
            Corely answers only from tools you connect.{" "}
            {canConnectSources ? (
              <Link href="/dashboard/sources?add=1" className="db-inline-link">Connect your first source</Link>
            ) : (
              "Ask a workspace admin to connect a source."
            )}
          </span>
        </p>
      ) : (
        <>
          {!hasIndexedContent && (
            <p className="mh-hint">
              <Info aria-hidden="true" />
              <span>
                Corely is still indexing your first source, so answers may be empty for a few minutes.{" "}
                <Link href="/dashboard/sources" className="db-inline-link">See progress</Link>
              </span>
            </p>
          )}
          {suggestions.length > 0 && (
            <div className="mh-chips" role="group" aria-label="Suggested questions">
              {suggestions.map((s) => (
                <button key={s.text} type="button" className="mh-chip press" onClick={() => ask(s.text)}>
                  {s.text}
                </button>
              ))}
            </div>
          )}
        </>
      )}
    </section>
  );
}

// ── KPI tiles ─────────────────────────────────────────────────────────────────
function Overview({ data, dateRange }: { data: DashboardData; dateRange: string }) {
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  // Show the new choice at once; the server page catches up in the transition.
  const [selected, setSelected] = useState(dateRange);
  useEffect(() => setSelected(dateRange), [dateRange]);

  const { stats, dateWindow } = data;
  const tiles: { icon: LucideIcon; tone: ListTone; value: number; label: string; caption: string; error?: boolean; href: string }[] = [
    { icon: FileText, tone: "accent", value: stats.documentsIndexed, label: "Indexed docs", caption: "All time", href: "/dashboard/sources" },
    { icon: FilePlus, tone: "blue", value: stats.documentsInRange, label: "New docs", caption: dateWindow, href: "/dashboard/sources" },
    {
      icon: MessageSquare,
      tone: "violet",
      value: stats.questionsInRange,
      label: "Questions",
      caption: `${stats.chatsInRange} chat${stats.chatsInRange === 1 ? "" : "s"} · ${dateWindow.toLowerCase()}`,
      href: "/dashboard/ask-corely",
    },
    {
      icon: Plug,
      tone: "green",
      value: stats.sourcesConnected,
      label: "Sources",
      caption: stats.sourcesWithErrors > 0 ? `${stats.sourcesWithErrors} with sync errors` : "No sync errors",
      error: stats.sourcesWithErrors > 0,
      href: "/dashboard/sources",
    },
  ];

  return (
    <section className="mh-section" aria-labelledby="mh-overview-title">
      <div className="mh-section-head">
        <h2 id="mh-overview-title" className="ui-list-group__title">Overview</h2>
      </div>
      <SegmentedControl
        label="Date range for new documents and questions"
        fullWidth
        segments={RANGES.map((r) => ({ value: r.value, label: r.label }))}
        value={selected}
        onChange={(v) => {
          setSelected(v);
          haptic();
          startTransition(() => router.replace(`/dashboard?dateRange=${encodeURIComponent(v)}`, { scroll: false }));
        }}
        className="mh-range"
      />
      <div className="mh-kpis" aria-busy={pending}>
        {tiles.map((t) => (
          <Link key={t.label} href={t.href} className="mh-kpi press">
            <span className="mh-kpi-top">
              <ListIcon icon={t.icon} tone={t.tone} />
              <span className="mh-kpi-label">{t.label}</span>
            </span>
            <span className="mh-kpi-value">
              <AnimatedNumber value={t.value} />
            </span>
            <span className="mh-kpi-caption" data-tone={t.error ? "error" : undefined}>{t.caption}</span>
          </Link>
        ))}
      </div>
    </section>
  );
}

// ── Getting started ───────────────────────────────────────────────────────────
function Checklist({ steps }: { steps: OnboardingStep[] }) {
  const done = steps.filter((s) => s.done).length;
  if (done === steps.length) return null;
  const currentId = steps.find((s) => !s.done)?.id;
  return (
    <ListGroup title={`Get started · ${done} of ${steps.length} done`} className="mh-group">
      <div
        className="mh-progress"
        role="progressbar"
        aria-valuemin={0}
        aria-valuemax={steps.length}
        aria-valuenow={done}
        aria-label="Getting started progress"
      >
        <span className="mh-progress-fill" style={{ width: `${Math.round((done / steps.length) * 100)}%` }} />
      </div>
      {steps.map((step) => {
        const current = step.id === currentId;
        const label = (
          <>
            {step.title}
            <span className="sr-only">{step.done ? " (done)" : " (not done)"}</span>
          </>
        );
        if (step.done) {
          return (
            <ListRow key={step.id} icon={Check} tone="green" label={label} value="Done" className="mh-step" />
          );
        }
        const icon = STEP_ICONS[step.id] || Check;
        if (!step.allowed) {
          return (
            <ListRow
              key={step.id}
              icon={icon}
              tone="slate"
              label={label}
              hint={step.desc}
              value={<span className="mh-locked"><Lock aria-hidden="true" />Admin</span>}
              className="mh-step"
            />
          );
        }
        return (
          <ListRow
            key={step.id}
            icon={icon}
            tone={current ? "accent" : "slate"}
            label={label}
            hint={step.desc}
            href={step.href}
            className="mh-step"
          />
        );
      })}
    </ListGroup>
  );
}

// ── Lists ─────────────────────────────────────────────────────────────────────
function Signals({ data, total }: { data: HomeInsight[]; total: number }) {
  return (
    <ListGroup title="Workspace signals" className="mh-group">
      {data.length === 0 ? (
        <ListRow icon={Check} tone="green" label="Nothing needs attention" hint="Checks run each time you open Home." />
      ) : (
        data.map((ins) => {
          const Icon = SIGNAL_ICONS[ins.iconType] || Activity;
          return (
            <MultiRow
              key={ins.id}
              href={ins.href}
              leading={
                ins.sourceType ? (
                  <SourceLogo type={ins.sourceType} size={17} tileSize={30} />
                ) : (
                  <ListIcon icon={Icon} tone={priorityTile(ins.priority)} />
                )
              }
              title={ins.title}
              clampTitle
              detail={ins.description}
              meta={
                <>
                  <StatusBadge tone={priorityTone(ins.priority)}>{ins.priority}</StatusBadge>
                  {ins.createdAt && <span>{formatTimeAgo(ins.createdAt)}</span>}
                  <span className="mh-row-action">{ins.actionLabel}</span>
                </>
              }
            />
          );
        })
      )}
      <SeeAll href="/dashboard/insights?view=health">{total > data.length ? `See all ${total} signals` : "See all signals"}</SeeAll>
    </ListGroup>
  );
}

function Questions({ data }: { data: DashboardData["recentQuestions"] }) {
  return (
    <ListGroup title="Recent questions" className="mh-group">
      {data.length === 0 ? (
        <ListRow icon={MessageSquare} tone="violet" label="No questions yet" hint="Ask one in the field above." />
      ) : (
        data.map((q) => (
          <MultiRow
            key={q.id}
            href={`/dashboard/ask-corely?session=${encodeURIComponent(q.sessionId)}`}
            leading={<ListIcon icon={MessageSquare} tone="violet" />}
            title={q.text}
            clampTitle
            meta={<span className="mh-ellipsis">{formatTimeAgo(q.createdAt)} · {q.chatTitle}</span>}
          />
        ))
      )}
      <SeeAll href="/dashboard/ask-corely">Open Ask Corely</SeeAll>
    </ListGroup>
  );
}

const MAX_SOURCES = 5;
function Sources({ data }: { data: HomeSource[] }) {
  const sorted = [...data].sort((a, b) => {
    const rank = (s: HomeSource) => (s.status === "error" ? 0 : !s.lastSyncedAt ? 1 : 2);
    const r = rank(a) - rank(b);
    if (r !== 0) return r;
    return (b.lastSyncedAt ? Date.parse(b.lastSyncedAt) : 0) - (a.lastSyncedAt ? Date.parse(a.lastSyncedAt) : 0);
  });
  const rows = sorted.slice(0, MAX_SOURCES);
  return (
    <ListGroup title="Sources" className="mh-group">
      {rows.map((s) => {
        const st = sourceStatus(s);
        return (
          <MultiRow
            key={s.id}
            href="/dashboard/sources"
            leading={<SourceLogo type={s.type} size={17} tileSize={30} />}
            title={s.name}
            meta={
              <span className="mh-ellipsis">
                {s.lastSyncedAt ? `Synced ${formatTimeAgo(s.lastSyncedAt)}` : "Never synced"} · {s.itemsIndexed.toLocaleString()} item
                {s.itemsIndexed === 1 ? "" : "s"}
              </span>
            }
            trailing={<StatusBadge tone={st.tone}>{st.label}</StatusBadge>}
          />
        );
      })}
      <SeeAll href="/dashboard/sources">
        {data.length > rows.length ? `See all ${data.length} sources` : "Manage sources"}
      </SeeAll>
    </ListGroup>
  );
}

function ActivityList({ data }: { data: DashboardData["activity"] }) {
  if (data.length === 0) return null;
  return (
    <ListGroup title="Recent activity" className="mh-group">
      {data.slice(0, 5).map((a) => {
        const ic = (a.iconType && ACTIVITY_ICONS[a.iconType]) || ACTIVITY_ICONS.Bell;
        return (
          <MultiRow
            key={a.id}
            href={a.href}
            leading={a.source ? <SourceLogo type={a.source} size={17} tileSize={30} /> : <ListIcon icon={ic.icon} tone={ic.tone} />}
            title={a.title}
            meta={<span className="mh-ellipsis">{formatTimeAgo(a.time)} · {a.desc}</span>}
          />
        );
      })}
    </ListGroup>
  );
}

// ── Page ──────────────────────────────────────────────────────────────────────
export default function MobileHome({
  data,
  dateRange,
  greeting,
  firstName,
}: {
  data: DashboardData;
  dateRange: string;
  greeting: string;
  firstName: string;
}) {
  const { stats, onboarding } = data;
  const firstRun = stats.sourcesConnected === 0;
  const syncStep = onboarding.find((s) => s.id === "sync");
  const connectStep = onboarding.find((s) => s.id === "connect");

  const guide = (
    <FirstRunNext
      steps={onboarding}
      sources={data.sources}
      suggestions={data.suggestedQuestions}
      fromContent={data.suggestionsFromContent}
    />
  );

  const ask = (
    <AskField
      suggestions={data.suggestedQuestions}
      disabled={firstRun}
      hasIndexedContent={Boolean(syncStep?.done)}
      canConnectSources={Boolean(connectStep?.allowed)}
    />
  );

  if (firstRun) {
    return (
      <div className="db-home-phone mh">
        <Header greeting={greeting} firstName={firstName} firstRun />
        <Checklist steps={onboarding} />
        {guide}
        {ask}
        <ActivityList data={data.activity} />
      </div>
    );
  }

  return (
    <div className="db-home-phone mh">
      <Header greeting={greeting} firstName={firstName} firstRun={false} />
      {/* Until the first sync finishes, the guided steps come first (everything else is still zero). */}
      {!syncStep?.done && <Checklist steps={onboarding} />}
      {!syncStep?.done && guide}
      {ask}
      <Overview data={data} dateRange={dateRange} />
      {syncStep?.done && <Checklist steps={onboarding} />}
      {syncStep?.done && guide}
      {data.insights && <HomeInsightsCard variant="list" />}
      {data.insights && <Signals data={data.insights} total={data.insightsTotal} />}
      <Questions data={data.recentQuestions} />
      {data.sources && data.sources.length > 0 && <Sources data={data.sources} />}
      <ActivityList data={data.activity} />
    </div>
  );
}
