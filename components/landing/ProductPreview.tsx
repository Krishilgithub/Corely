import { ArrowUp, BarChart2, Brain, CheckCircle2, Home, Link2, MessageSquare, Search, ShieldCheck, Workflow } from "lucide-react";
import CorelyLogo from "@/components/icons/corely-logo";
import { SourceLogo } from "@/components/ui/source-logo";
import { cn } from "@/lib/utils";
import { appUrl } from "@/lib/app-url";

const ADDRESS = appUrl("/dashboard/ask-corely").replace(/^https?:\/\//, "");

/*
 * Hero visual: the Ask Corely screen, drawn with the same pieces the app uses (sidebar items with the
 * soft brand tint, citation chips, source logos, freshness badges). Plain HTML and CSS, so it follows
 * the theme. Everything in it is an example and the caption under it says so.
 */

const NAV = [
  { icon: Home, label: "Home" },
  { icon: MessageSquare, label: "Ask Corely", active: true },
  { icon: Brain, label: "Memory" },
  { icon: BarChart2, label: "Insights" },
  { icon: Workflow, label: "Workflows" },
  { icon: CheckCircle2, label: "Approvals" },
  { icon: Link2, label: "Sources" },
];

const SOURCES = [
  { n: 1, type: "slack", title: "#launch-eu", meta: "Slack · 2 days ago" },
  { n: 2, type: "notion", title: "EU launch plan", meta: "Notion · 5 days ago" },
  { n: 3, type: "linear", title: "EU GA milestone", meta: "Linear · 1 week ago" },
];

function Cite({ n }: { n: number }) {
  return (
    <span className="inline-flex items-center justify-center min-w-[18px] h-[18px] px-1 ml-0.5 rounded-[5px] border border-accent-border bg-accent-soft text-accent-text text-[11px] font-bold leading-none align-[1px]">
      {n}
    </span>
  );
}

export default function ProductPreview() {
  return (
    <div className="landing-window" aria-hidden="true">
      {/* Window bar */}
      <div className="flex items-center gap-2 h-10 px-4 border-b border-hairline bg-surface-secondary">
        {[0, 1, 2].map((i) => (
          <span key={i} className="size-2.5 rounded-full bg-border-strong" />
        ))}
        <span className="mx-auto hidden sm:flex min-w-0 items-center gap-1.5 h-6 px-3 rounded-md bg-surface border border-hairline text-[11px] font-medium text-text-tertiary truncate">
          {ADDRESS}
        </span>
      </div>

      <div className="flex min-h-[420px] bg-canvas text-left">
        {/* Sidebar */}
        <aside className="hidden md:flex w-[188px] shrink-0 flex-col gap-0.5 border-r border-hairline bg-surface p-3">
          <div className="flex items-center gap-2 h-9 px-2 mb-2 text-text-primary">
            <CorelyLogo size={18} />
            <span className="text-sm font-bold tracking-tight">Corely</span>
          </div>
          <span className="px-2 pb-1 text-[10px] font-semibold uppercase tracking-[0.08em] text-text-tertiary">Workspace</span>
          {NAV.map(({ icon: Icon, label, active }) => (
            <div
              key={label}
              className={cn(
                "relative flex items-center gap-2 h-8 px-2 rounded-lg text-[12.5px] font-medium",
                active ? "bg-accent-soft text-text-primary" : "text-text-secondary"
              )}
            >
              {active && <span className="absolute left-0 top-1.5 bottom-1.5 w-[3px] rounded-full bg-accent-fill" />}
              <Icon className={cn("size-3.5", active ? "text-accent-text" : "text-icon-secondary")} />
              {label}
            </div>
          ))}
        </aside>

        {/* Conversation */}
        <div className="flex-1 min-w-0 flex flex-col p-4 sm:p-6 gap-4">
          <div className="flex items-center justify-between gap-3">
            <span className="text-sm font-semibold text-text-primary">Ask Corely</span>
            <span className="hidden sm:inline-flex items-center gap-1.5 h-7 px-2.5 rounded-lg border border-hairline bg-surface text-[11.5px] text-text-tertiary">
              <Search className="size-3" /> Search everything
            </span>
          </div>

          <div className="self-end max-w-[85%] rounded-2xl rounded-br-md bg-surface border border-hairline px-4 py-2.5 text-[13px] text-text-primary shadow-elev-xs">
            What did we decide about the EU launch date, and who signed off?
          </div>

          <div className="flex gap-3">
            <span className="mt-0.5 inline-flex items-center justify-center size-7 shrink-0 rounded-lg border border-accent-border bg-accent-soft">
              <CorelyLogo size={15} />
            </span>
            <div className="min-w-0 flex-1 flex flex-col gap-3">
              <p className="text-[13.5px] leading-[1.65] text-text-secondary">
                The EU launch moved to <strong className="font-semibold text-text-primary">March 3</strong> so the DPA review
                could finish first<Cite n={1} />. Legal signed off on the new date on Friday<Cite n={2} />, and the
                milestone in Linear was updated the same day<Cite n={3} />.
              </p>
              <div className="grid gap-2 sm:grid-cols-3">
                {SOURCES.map((s) => (
                  <div key={s.n} className="flex items-center gap-2.5 rounded-xl border border-hairline bg-surface p-2.5 min-w-0">
                    <SourceLogo type={s.type} size={14} tileSize={26} />
                    <span className="min-w-0 flex flex-col">
                      <span className="truncate text-[12px] font-semibold text-text-primary">
                        <span className="text-accent-text">[{s.n}]</span> {s.title}
                      </span>
                      <span className="truncate text-[11px] text-text-tertiary">{s.meta}</span>
                    </span>
                  </div>
                ))}
              </div>
              <div className="flex flex-wrap items-center gap-2 text-[11.5px] text-text-tertiary">
                <span className="ui-badge ui-badge--success">
                  <span className="ui-dot" />
                  Fresh sources
                </span>
                <span className="inline-flex items-center gap-1">
                  <ShieldCheck className="size-3.5" /> Only content you can open
                </span>
              </div>
            </div>
          </div>

          <div className="mt-auto flex items-center gap-2 h-11 pl-4 pr-1.5 rounded-xl border border-hairline bg-surface shadow-elev-xs">
            <span className="flex-1 truncate text-[13px] text-text-tertiary">Ask about anything your team has written…</span>
            <span className="inline-flex items-center justify-center size-8 rounded-lg bg-accent-fill text-accent-fg">
              <ArrowUp className="size-4" />
            </span>
          </div>
        </div>
      </div>
    </div>
  );
}
