"use client";

import StatsCards from "./components/StatsCards";
import ActivityFeedPanel from "./components/ActivityFeedPanel";
import InsightsPanel from "./components/InsightsPanel";
import AskCorelyBox from "./components/home/AskCorelyBox";
import GettingStarted from "./components/home/GettingStarted";
import RecentQuestionsPanel from "./components/home/RecentQuestionsPanel";
import { IngestionChartPanel, SourceHealthPanel } from "./components/home/HomeCharts";
import HomeInsightsCard from "./components/home/HomeInsightsCard";
import MobileHome from "./components/home/MobileHome";
import { useRefreshHandler } from "@/lib/mobile";
import { Calendar, ChevronDown, Check } from "lucide-react";
import { useEffect, useRef, useState, useTransition, type ReactNode } from "react";
import { useRouter } from "next/navigation";
import { motion, AnimatePresence } from "framer-motion";
import { PageHeader } from "@/components/ui/page-header";
import { ErrorState } from "@/components/ui/feedback";
import { AuroraBackground, GradientText } from "@/components/ui/fx";
import BlurText from "@/components/ui/reactbits/BlurText";
import { formatHomeDate } from "./components/home/ask-suggestions";
import "./components/home/home.css";
// Type-only import: dashboard-data.ts is server code (it imports Prisma).
import type { DashboardData } from "./dashboard-data";

// Same list as DATE_RANGES in dashboard-data.ts.
const DATE_RANGES = ["Today", "This Week", "This Month", "All Time"] as const;

// The date filter in a few words, for tile labels ("Questions today").
const WINDOW_SHORT: Record<string, string> = {
  "Today": "today",
  "This Week": "this week",
  "This Month": "this month",
  "All Time": "all time",
};

function getTimeGreeting(): string {
  const hour = new Date().getHours();
  if (hour >= 5 && hour < 12) return "Good morning";
  if (hour >= 12 && hour < 17) return "Good afternoon";
  if (hour >= 17 && hour < 21) return "Good evening";
  return "Good night";
}

// Greeting depends on the viewer's clock, so render it after mount to avoid a
// server/client mismatch.
function useGreeting() {
  const [greeting, setGreeting] = useState("Welcome");
  useEffect(() => setGreeting(getTimeGreeting()), []);
  return greeting;
}

// Today's date for the hero eyebrow, also after mount (the viewer's clock and locale).
function useToday() {
  const [today, setToday] = useState<string | null>(null);
  useEffect(() => setToday(formatHomeDate(new Date())), []);
  return today;
}

// Desktop hero: date, greeting with the name in the brand gradient, one line, the date range
// menu, then the Ask Noviant box, over a soft aurora.
function HomeHero({
  title,
  name,
  subtitle,
  actions,
  children,
}: {
  title: string;
  name: string;
  subtitle: string;
  actions?: ReactNode;
  children: ReactNode;
}) {
  const today = useToday();
  return (
    <section className="hm-hero">
      <AuroraBackground variant="both" focus="top-right" />
      <PageHeader
        className="hm-hero-header"
        eyebrow={<span className="hm-date">{today ?? "\u00a0"}</span>}
        title={
          // The greeting sharpens in word by word (React Bits BlurText). Keyed on the text so it plays
          // once the viewer's own greeting replaces the server's "Welcome".
          <span>
            <BlurText key={title} as="span" text={title} trigger="load" delay={80} blur={8} distance={14} className="inline-flex" />{" "}
            <GradientText>{name}</GradientText>
          </span>
        }
        subtitle={subtitle}
        actions={actions}
      />
      {children}
    </section>
  );
}

// Date range menu in the page header. It filters the two tiles that say so.
function DateRangeMenu({ dateRange }: { dateRange: string }) {
  const [open, setOpen] = useState(false);
  const [pending, startTransition] = useTransition();
  const router = useRouter();
  const ref = useRef<HTMLDivElement>(null);

  // Close on outside click or Escape.
  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => {
      if (ref.current && !ref.current.contains(e.target as Node)) setOpen(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setOpen(false);
    };
    document.addEventListener("mousedown", onDown);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("mousedown", onDown);
      document.removeEventListener("keydown", onKey);
    };
  }, [open]);

  return (
    <div className="db-popover-anchor" ref={ref}>
      <button
        type="button"
        className="db-date-btn ui-btn ui-btn--secondary"
        aria-label={`Date range: ${dateRange}. Filters the documents indexed and questions asked tiles.`}
        aria-expanded={open}
        aria-haspopup="menu"
        aria-busy={pending}
        onClick={() => setOpen((o) => !o)}
      >
        <Calendar aria-hidden="true" />
        <span>{dateRange}</span>
        <ChevronDown aria-hidden="true" />
      </button>
      <AnimatePresence>
        {open && (
          <motion.div
            role="menu"
            aria-label="Date range"
            className="db-date-menu ui-popover"
            initial={{ opacity: 0, y: -6 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0, y: -6 }}
            transition={{ duration: 0.15, ease: "easeOut" }}
          >
            {DATE_RANGES.map((option) => (
              <button
                key={option}
                type="button"
                role="menuitemradio"
                aria-checked={dateRange === option}
                className="ui-menu-item db-date-option"
                data-active={dateRange === option ? "true" : "false"}
                onClick={() => {
                  setOpen(false);
                  startTransition(() => router.push(`/dashboard?dateRange=${encodeURIComponent(option)}`));
                }}
              >
                {option}
                {dateRange === option && <Check className="db-date-check" aria-hidden="true" />}
              </button>
            ))}
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  );
}

// ── Dashboard Client ──────────────────────────────────────────────────────────
export default function DashboardClient({
  initialData,
  dateRange,
  userName,
}: {
  // Null when the server couldn't load the data; we then show an error with a retry.
  initialData: DashboardData | null;
  dateRange: string;
  userName: string | null;
}) {
  const router = useRouter();
  const [retrying, startRetry] = useTransition();
  const greeting = useGreeting();
  const firstName = (initialData?.user.name || userName || "").split(" ")[0] || "there";

  // Pull to refresh on phones: re-run the server page and wait until the new data is in.
  const [refreshing, startRefresh] = useTransition();
  const settleRefresh = useRef<(() => void) | null>(null);
  useEffect(() => {
    if (!refreshing && settleRefresh.current) {
      settleRefresh.current();
      settleRefresh.current = null;
    }
  }, [refreshing]);
  useRefreshHandler(
    () =>
      new Promise<void>((resolve) => {
        settleRefresh.current?.();
        settleRefresh.current = resolve;
        startRefresh(() => router.refresh());
        // Never leave the spinner up if the transition is dropped.
        window.setTimeout(resolve, 10000);
      })
  );

  if (!initialData) {
    return (
      <main className="db-content">
        <PageHeader title={<>{greeting}, {firstName}</>} />
        <ErrorState
          title="We couldn't load your home page"
          message={retrying ? "Trying again…" : "Something went wrong while counting your documents, sources and questions. Check your connection and try again."}
          onRetry={() => startRetry(() => router.refresh())}
        />
      </main>
    );
  }

  const { stats, onboarding } = initialData;
  const noSources = stats.sourcesConnected === 0;
  const syncStep = onboarding.find((s) => s.id === "sync");
  const connectStep = onboarding.find((s) => s.id === "connect");

  // On wide screens the questions to try are already in the Ask box, so the guide doesn't repeat them.
  const guide = { sources: initialData.sources, suggestions: [], fromContent: initialData.suggestionsFromContent };

  const askBox = (
    <AskCorelyBox
      suggestions={initialData.suggestedQuestions}
      sourcesConnected={stats.sourcesConnected}
      hasIndexedContent={Boolean(syncStep?.done)}
      canConnectSources={Boolean(connectStep?.allowed)}
      fromContent={initialData.suggestionsFromContent}
    />
  );

  const phone = <MobileHome data={initialData} dateRange={dateRange} greeting={greeting} firstName={firstName} />;

  // First run: nothing is connected or indexed yet, so lead with the guided checklist and keep the
  // rest (all zeros so far) out of the way. Phones get their own layout (MobileHome); CSS shows one
  // or the other at 1024px.
  if (noSources || !syncStep?.done) {
    return (
      <main className="db-content">
        <div className="db-home-desk hm-desk">
          <HomeHero
            title="Welcome to Noviant,"
            name={firstName}
            subtitle={
              noSources
                ? "Connect the tools your team already uses, sync them, and ask questions across all of them."
                : "Noviant is reading your first source. Your first questions will be ready in a few minutes."
            }
          >
            <GettingStarted steps={onboarding} collapsible={false} guide={guide} />
          </HomeHero>
          {askBox}
          {initialData.activity.length > 0 && <ActivityFeedPanel data={initialData.activity} />}
        </div>
        {phone}
      </main>
    );
  }

  return (
    <main className="db-content">
      <div className="db-home-desk hm-desk">
        <HomeHero
          title={`${greeting},`}
          name={firstName}
          subtitle="Ask a question, check your sources, and see what changed across your workspace."
          actions={<DateRangeMenu dateRange={dateRange} />}
        >
          {askBox}
        </HomeHero>

        <GettingStarted steps={onboarding} guide={guide} />

        {/* Vyapar-style home: a row of five KPI tiles, then pairs of cards on a 12-column grid
            (a chart beside a list, a breakdown beside what needs attention). */}
        <StatsCards data={stats} windowShort={WINDOW_SHORT[dateRange] ?? dateRange.toLowerCase()} />

        <div className="hm-grid">
          <div className="hm-cell hm-span-7"><IngestionChartPanel /></div>
          <div className="hm-cell hm-span-5"><RecentQuestionsPanel data={initialData.recentQuestions} /></div>
          {initialData.sources && (
            <div className="hm-cell hm-span-5"><SourceHealthPanel data={initialData.sources} /></div>
          )}
          {initialData.insights && (
            <div className="hm-cell hm-span-7"><InsightsPanel data={initialData.insights} total={initialData.insightsTotal} /></div>
          )}
          <div className={`hm-cell ${initialData.insights ? "hm-span-7" : "hm-span-12"}`}><ActivityFeedPanel data={initialData.activity} /></div>
          {initialData.insights && (
            <div className="hm-cell hm-span-5"><HomeInsightsCard variant="panel" /></div>
          )}
        </div>
      </div>
      {phone}
    </main>
  );
}
