import type { ReactNode } from "react";
import {
  AlertOctagon,
  ArrowUp,
  Check,
  CheckCircle2,
  Clock,
  GitBranch,
  Mail,
  MessageSquare,
  Play,
  ShieldCheck,
  Sparkles,
  X,
  Zap,
} from "lucide-react";
import CorelyLogo from "@/components/icons/corely-logo";
import { SourceLogo } from "@/components/ui/source-logo";
import { cn } from "@/lib/utils";

/*
 * Small drawings of Noviant's screens for the landing page. Plain HTML, so they follow the theme.
 * Every name, date and number in them is an example; the section captions say so.
 */

export function Cite({ n }: { n: number }) {
  return <span className="lp-cite">{n}</span>;
}

/* App window frame. */
export function MockWindow({ title, children, className }: { title: string; children: ReactNode; className?: string }) {
  return (
    <div className={cn("lp-window", className)}>
      <div className="lp-window__bar">
        <span className="lp-window__dots" aria-hidden="true">
          <i />
          <i />
          <i />
        </span>
        <span className="lp-window__title">{title}</span>
      </div>
      <div className="lp-window__body">{children}</div>
    </div>
  );
}

/* A card with a coloured, grainy header band and a plain panel inside (the floating cards). */
export function TintCard({ tone, title, children, className }: { tone: string; title: string; children: ReactNode; className?: string }) {
  return (
    <div className={cn("lp-tint", `lp-tint--${tone}`, className)}>
      <span className="lp-tint__title">{title}</span>
      <div className="lp-tint__body">{children}</div>
    </div>
  );
}

/* ── Main windows, one per mode ─────────────────────────────── */

const ASK_SOURCES = [
  { n: 1, type: "slack", title: "#launch-eu", meta: "Slack · 2 days ago" },
  { n: 2, type: "notion", title: "EU launch plan", meta: "Notion · 5 days ago" },
  { n: 3, type: "linear", title: "EU GA milestone", meta: "Linear · 1 week ago" },
];

export function AskMock() {
  return (
    <div className="flex h-full flex-col gap-3.5 p-4 sm:p-5">
      <div className="self-end max-w-[88%] rounded-2xl rounded-br-md border border-hairline bg-surface px-3.5 py-2 text-[12.5px] text-text-primary shadow-elev-xs">
        What did we decide about the EU launch date, and who signed off?
      </div>
      <div className="flex gap-2.5">
        <span className="mt-0.5 inline-flex size-6 shrink-0 items-center justify-center rounded-md border border-accent-border bg-accent-soft">
          <CorelyLogo size={13} />
        </span>
        <div className="flex min-w-0 flex-1 flex-col gap-2.5">
          <p className="text-[12.5px] leading-[1.65] text-text-secondary">
            The EU launch moved to <strong className="font-semibold text-text-primary">March 3</strong> so the DPA review could
            finish first<Cite n={1} />. Legal signed off on the new date on Friday<Cite n={2} />, and the Linear milestone was updated
            the same day<Cite n={3} />.
          </p>
          <div className="grid gap-1.5 sm:grid-cols-3">
            {ASK_SOURCES.map((s) => (
              <div key={s.n} className="flex min-w-0 items-center gap-2 rounded-lg border border-hairline bg-surface p-2">
                <SourceLogo type={s.type} size={12} tileSize={22} />
                <span className="flex min-w-0 flex-col">
                  <span className="truncate text-[11px] font-semibold text-text-primary">
                    <span className="text-accent-text">[{s.n}]</span> {s.title}
                  </span>
                  <span className="truncate text-[10px] text-text-tertiary">{s.meta}</span>
                </span>
              </div>
            ))}
          </div>
          <div className="flex flex-wrap items-center gap-2 text-[10.5px] text-text-tertiary">
            <span className="ui-badge ui-badge--success">
              <span className="ui-dot" />
              Fresh sources
            </span>
            <span className="inline-flex items-center gap-1">
              <ShieldCheck className="size-3" aria-hidden="true" /> Only content you can open
            </span>
          </div>
        </div>
      </div>
      <div className="mt-auto flex h-10 items-center gap-2 rounded-xl border border-hairline bg-surface pl-3.5 pr-1.5 shadow-elev-xs">
        <span className="flex-1 truncate text-[12px] text-text-tertiary">Ask about anything your team has written…</span>
        <span className="inline-flex size-7 items-center justify-center rounded-lg bg-accent-fill text-accent-fg">
          <ArrowUp className="size-3.5" aria-hidden="true" />
        </span>
      </div>
    </div>
  );
}

const MEMORY = [
  { kind: "Decision", text: "EU launch moves to March 3", source: "slack", meta: "#launch-eu · 2 days ago", state: "Active" },
  { kind: "Decision", text: "EU launch on February 10", source: "notion", meta: "EU launch plan · 3 weeks ago", state: "Superseded" },
  { kind: "Commitment", text: "Legal finishes the DPA review by Feb 28", source: "gmail", meta: "Re: DPA redlines · 4 days ago", state: "Open" },
  { kind: "Risk", text: "Vendor contract renews before the security review", source: "google_drive", meta: "Vendor tracker · 1 week ago", state: "Open" },
];

export function MemoryMock() {
  return (
    <div className="flex h-full flex-col gap-3 p-4 sm:p-5">
      <div className="flex flex-wrap gap-1.5">
        {["All", "Decisions", "Commitments", "Risks"].map((f, i) => (
          <span
            key={f}
            className={cn(
              "inline-flex h-6 items-center rounded-full border px-2.5 text-[10.5px] font-medium",
              i === 0 ? "border-transparent bg-text-primary text-canvas" : "border-hairline bg-surface text-text-secondary"
            )}
          >
            {f}
          </span>
        ))}
      </div>
      <ul className="flex flex-col divide-y divide-hairline-soft overflow-hidden rounded-xl border border-hairline bg-surface">
        {MEMORY.map((m) => (
          <li key={m.text} className="flex items-center gap-3 px-3 py-2.5">
            <SourceLogo type={m.source} size={12} tileSize={22} />
            <span className="flex min-w-0 flex-1 flex-col">
              <span className={cn("truncate text-[12px] font-medium text-text-primary", m.state === "Superseded" && "text-text-tertiary line-through")}>
                {m.text}
              </span>
              <span className="truncate text-[10.5px] text-text-tertiary">
                {m.kind} · {m.meta}
              </span>
            </span>
            <span
              className={cn(
                "ui-badge shrink-0",
                m.state === "Active" ? "ui-badge--success" : m.state === "Superseded" ? "ui-badge--neutral" : "ui-badge--warning"
              )}
            >
              <span className="ui-dot" />
              {m.state}
            </span>
          </li>
        ))}
      </ul>
      <p className="mt-auto flex items-center gap-1.5 text-[10.5px] text-text-tertiary">
        <Sparkles className="size-3" aria-hidden="true" /> Pulled from new content as each source syncs, with a link to where it was said.
      </p>
    </div>
  );
}

const INSIGHTS = [
  {
    icon: Clock,
    kind: "Stale knowledge",
    tone: "text-[var(--lp-amber)]",
    text: "The vendor contract template is 14 months old and answers still cite it.",
    source: "google_drive",
  },
  {
    icon: GitBranch,
    kind: "Contradiction",
    tone: "text-[var(--lp-rose)]",
    text: "Two pages give different on-call rotations for the payments team.",
    source: "confluence",
  },
  {
    icon: AlertOctagon,
    kind: "Blocker",
    tone: "text-[var(--lp-violet)]",
    text: "The SSO rollout is waiting on an identity provider app approval.",
    source: "jira",
  },
];

export function InsightsMock() {
  return (
    <div className="flex h-full flex-col gap-2.5 p-4 sm:p-5">
      {INSIGHTS.map(({ icon: Icon, ...i }) => (
        <div key={i.kind} className="flex gap-3 rounded-xl border border-hairline bg-surface p-3">
          <span className={cn("mt-0.5 inline-flex size-6 shrink-0 items-center justify-center rounded-md bg-surface-secondary", i.tone)}>
            <Icon className="size-3.5" aria-hidden="true" />
          </span>
          <span className="flex min-w-0 flex-1 flex-col gap-0.5">
            <span className="text-[10.5px] font-semibold uppercase tracking-[0.06em] text-text-tertiary">{i.kind}</span>
            <span className="text-[12px] leading-snug text-text-primary">{i.text}</span>
          </span>
          <SourceLogo type={i.source} size={12} tileSize={22} />
        </div>
      ))}
      <div className="mt-auto flex items-center justify-between gap-2 rounded-xl border border-dashed border-border-strong px-3 py-2 text-[11px] text-text-secondary">
        <span className="inline-flex items-center gap-1.5">
          <Mail className="size-3.5" aria-hidden="true" /> Weekly digest
        </span>
        <span className="text-text-tertiary">Mondays, 9:00</span>
      </div>
    </div>
  );
}

function FlowNode({ logo, icon, title, sub, className, accent }: { logo?: string; icon?: ReactNode; title: string; sub: string; className?: string; accent?: boolean }) {
  return (
    <div
      className={cn(
        "absolute flex items-center gap-2 rounded-xl border bg-surface px-2.5 py-2 shadow-elev-xs",
        accent ? "border-accent-border ring-4 ring-[var(--accent-wash)]" : "border-hairline",
        className
      )}
    >
      {logo ? <SourceLogo type={logo} size={12} tileSize={22} /> : icon}
      <span className="flex min-w-0 flex-col">
        <span className="truncate text-[11.5px] font-semibold text-text-primary">{title}</span>
        <span className="truncate text-[10px] text-text-tertiary">{sub}</span>
      </span>
    </div>
  );
}

export function ActMock() {
  return (
    <div className="flex h-full flex-col gap-3 p-4 sm:p-5">
      <div className="flex items-center justify-between gap-2">
        <span className="flex flex-col">
          <span className="text-[12.5px] font-semibold text-text-primary">Blocker follow-up</span>
          <span className="text-[10.5px] text-text-tertiary">Runs when a Jira issue is marked Blocker</span>
        </span>
        <span className="ui-badge ui-badge--success">
          <span className="ui-dot" />
          Last run succeeded
        </span>
      </div>
      {/* Phones: the same steps as a list */}
      <ol className="flex flex-col gap-1.5 sm:hidden">
        {[
          { logo: "jira", t: "Issue marked Blocker", s: "Trigger" },
          { logo: "", t: "Ask Noviant", s: "Summarise the context" },
          { logo: "slack", t: "Post to #eng-leads", s: "Slack" },
          { logo: "linear", t: "Create an issue", s: "Waits for approval" },
        ].map((n) => (
          <li key={n.t} className="flex items-center gap-2 rounded-lg border border-hairline bg-surface px-2.5 py-2">
            {n.logo ? (
              <SourceLogo type={n.logo} size={12} tileSize={22} />
            ) : (
              <span className="inline-flex size-[22px] items-center justify-center rounded-md border border-accent-border bg-accent-soft">
                <CorelyLogo size={12} />
              </span>
            )}
            <span className="flex-1 truncate text-[11.5px] font-semibold text-text-primary">{n.t}</span>
            <span className="truncate text-[10px] text-text-tertiary">{n.s}</span>
          </li>
        ))}
      </ol>
      <div className="relative hidden min-h-[190px] flex-1 rounded-xl border border-hairline sm:block bg-[radial-gradient(var(--hairline)_1px,transparent_1.2px)] [background-size:14px_14px]">
        <svg className="absolute inset-0 size-full" viewBox="0 0 100 100" preserveAspectRatio="none" aria-hidden="true">
          <path d="M31 50 H38" className="lp-flow-line" />
          <path d="M63 50 C 67 50, 66 26, 70 26" className="lp-flow-line" />
          <path d="M63 50 C 67 50, 66 74, 70 74" className="lp-flow-line" />
        </svg>
        <FlowNode logo="jira" title="Issue marked Blocker" sub="Trigger" className="left-[3%] top-1/2 w-[28%] -translate-y-1/2" />
        <FlowNode
          icon={
            <span className="inline-flex size-[22px] items-center justify-center rounded-md border border-accent-border bg-accent-soft">
              <CorelyLogo size={12} />
            </span>
          }
          title="Ask Noviant"
          sub="Summarise the context"
          accent
          className="left-[38%] top-1/2 w-[25%] -translate-y-1/2"
        />
        <FlowNode logo="slack" title="Post to #eng-leads" sub="Slack" className="left-[70%] top-[26%] w-[28%] -translate-y-1/2" />
        <FlowNode logo="linear" title="Create an issue" sub="Waits for approval" className="left-[70%] top-[74%] w-[28%] -translate-y-1/2" />
      </div>
      <div className="flex items-center gap-2 rounded-xl border border-hairline bg-surface px-3 py-2">
        <Zap className="size-3.5 text-[var(--lp-emerald)]" aria-hidden="true" />
        <span className="flex-1 truncate text-[11.5px] text-text-secondary">Steps that act in another tool wait for a person to approve them.</span>
      </div>
    </div>
  );
}

/* ── Small floating card contents ──────────────────────────── */

export function MiniChat({ app, prompt, note }: { app: string; prompt: string; note: string }) {
  return (
    <div className="flex flex-col gap-1.5">
      <div className="flex items-center gap-1.5">
        <SourceLogo type={app} size={11} tileSize={18} />
        <span className="truncate font-mono text-[10.5px] text-text-primary">{prompt}</span>
      </div>
      <span className="inline-flex items-center gap-1 text-[10px] text-text-tertiary">
        <MessageSquare className="size-3" aria-hidden="true" /> {note}
      </span>
    </div>
  );
}

export function MiniRows({ rows }: { rows: { label: string; badge: string; tone: "success" | "warning" | "error" | "neutral" | "accent" }[] }) {
  return (
    <ul className="flex flex-col gap-1.5">
      {rows.map((r) => (
        <li key={r.label} className="flex items-center justify-between gap-2">
          <span className="truncate text-[11px] text-text-primary">{r.label}</span>
          <span className={cn("ui-badge shrink-0", `ui-badge--${r.tone}`)}>
            <span className="ui-dot" />
            {r.badge}
          </span>
        </li>
      ))}
    </ul>
  );
}

export function MiniCode() {
  return (
    <pre className="overflow-hidden font-mono text-[10px] leading-relaxed text-text-secondary">
      <span className="text-accent-text">POST</span> /api/v1/ask{"\n"}
      {"{"} &quot;question&quot;: &quot;…&quot; {"}"}
    </pre>
  );
}

export function MiniApproval({ title }: { title: string }) {
  return (
    <div className="flex flex-col gap-2">
      <span className="flex items-center gap-1.5 text-[11px] font-medium text-text-primary">
        <SourceLogo type="linear" size={11} tileSize={18} />
        <span className="truncate">{title}</span>
      </span>
      <span className="flex gap-1.5">
        <span className="inline-flex h-6 flex-1 items-center justify-center gap-1 rounded-md bg-text-primary text-[10.5px] font-medium text-canvas">
          <Check className="size-3" aria-hidden="true" /> Approve
        </span>
        <span className="inline-flex h-6 flex-1 items-center justify-center gap-1 rounded-md border border-hairline text-[10.5px] font-medium text-text-secondary">
          <X className="size-3" aria-hidden="true" /> Reject
        </span>
      </span>
    </div>
  );
}

export function MiniTimeline({ items }: { items: { label: string; sub: string; done?: boolean }[] }) {
  return (
    <ol className="flex flex-col gap-2">
      {items.map((it) => (
        <li key={it.label} className="flex items-start gap-2">
          <span className={cn("mt-1 size-2 shrink-0 rounded-full", it.done ? "bg-[var(--lp-emerald)]" : "bg-border-strong")} />
          <span className="flex min-w-0 flex-col">
            <span className={cn("truncate text-[11px] text-text-primary", !it.done && "text-text-tertiary line-through")}>{it.label}</span>
            <span className="truncate text-[10px] text-text-tertiary">{it.sub}</span>
          </span>
        </li>
      ))}
    </ol>
  );
}

export function MiniButtons({ items }: { items: string[] }) {
  return (
    <span className="flex flex-wrap gap-1.5">
      {items.map((b, i) => (
        <span
          key={b}
          className={cn(
            "inline-flex h-6 items-center rounded-md px-2.5 text-[10.5px] font-medium",
            i === 0 ? "bg-text-primary text-canvas" : "border border-hairline text-text-secondary"
          )}
        >
          {b}
        </span>
      ))}
    </span>
  );
}

export function MiniSegment({ items, active = 0 }: { items: string[]; active?: number }) {
  return (
    <span className="flex rounded-lg bg-surface-secondary p-0.5">
      {items.map((s, i) => (
        <span
          key={s}
          className={cn(
            "flex-1 rounded-md py-1 text-center text-[10.5px] font-medium",
            i === active ? "bg-surface text-text-primary shadow-elev-xs" : "text-text-tertiary"
          )}
        >
          {s}
        </span>
      ))}
    </span>
  );
}

export function MiniText({ children }: { children: ReactNode }) {
  return <p className="text-[11px] leading-snug text-text-secondary">{children}</p>;
}

export function MiniRun() {
  return (
    <span className="flex items-center justify-between gap-2">
      <span className="text-[11px] text-text-secondary">Try it on sample data</span>
      <span className="inline-flex h-6 items-center gap-1 rounded-md bg-text-primary px-2 text-[10.5px] font-medium text-canvas">
        <Play className="size-3" aria-hidden="true" /> Test run
      </span>
    </span>
  );
}

export function MiniCheckList({ items }: { items: string[] }) {
  return (
    <ul className="flex flex-col gap-1.5">
      {items.map((t) => (
        <li key={t} className="flex items-center gap-1.5 text-[11px] text-text-primary">
          <CheckCircle2 className="size-3.5 text-[var(--lp-emerald)]" aria-hidden="true" />
          {t}
        </li>
      ))}
    </ul>
  );
}
