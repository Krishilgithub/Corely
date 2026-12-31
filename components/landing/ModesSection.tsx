"use client";

import { useRef, useState, type ReactNode } from "react";
import { AnimatePresence, motion, useMotionValueEvent, useScroll } from "framer-motion";
import { cn } from "@/lib/utils";
import {
  ActMock,
  AskMock,
  InsightsMock,
  MemoryMock,
  MiniApproval,
  MiniButtons,
  MiniChat,
  MiniCheckList,
  MiniCode,
  MiniRows,
  MiniRun,
  MiniSegment,
  MiniText,
  MiniTimeline,
  MockWindow,
  TintCard,
} from "./mocks";

type Side = { tone: string; title: string; body: ReactNode };

interface Mode {
  word: string;
  color: string;
  window: string;
  caption: string;
  main: ReactNode;
  /* Four floating cards: left top, left bottom, right top, right bottom. */
  sides: [Side, Side, Side, Side];
}

/* Each mode is something Noviant does today (Ask, Memory, Insights, Workflows). */
const MODES: Mode[] = [
  {
    word: "ask",
    color: "var(--lp-violet)",
    window: "Ask Noviant",
    caption: "Answers come from Claude, using only what the person asking can open, with numbered citations.",
    main: <AskMock />,
    sides: [
      { tone: "emerald", title: "In Slack", body: <MiniChat app="slack" prompt="/noviant who owns SSO?" note="Private answers only you see" /> },
      {
        tone: "amber",
        title: "Freshness on every source",
        body: (
          <MiniRows
            rows={[
              { label: "Security checklist", badge: "Fresh", tone: "success" },
              { label: "Contract template", badge: "Aged", tone: "warning" },
              { label: "#it-helpdesk", badge: "Stale", tone: "error" },
            ]}
          />
        ),
      },
      { tone: "indigo", title: "In Microsoft Teams", body: <MiniChat app="microsoft_teams" prompt="@Noviant where's the DPA?" note="Answers in the thread" /> },
      { tone: "slate", title: "Public API", body: <MiniCode /> },
    ],
  },
  {
    word: "remember",
    color: "var(--lp-sky)",
    window: "Memory",
    caption: "Decisions, commitments and risks are pulled from new content as it syncs, each linked to its source.",
    main: <MemoryMock />,
    sides: [
      {
        tone: "sky",
        title: "Decision history",
        body: (
          <MiniTimeline
            items={[
              { label: "Launch on March 3", sub: "Slack · Active", done: true },
              { label: "Launch on February 10", sub: "Notion · Superseded" },
            ]}
          />
        ),
      },
      { tone: "violet", title: "Admins stay in charge", body: <MiniButtons items={["Correct", "Forget", "History"]} /> },
      { tone: "teal", title: "Project memory", body: <MiniText>Each project keeps its own decisions, risks and owners from the folders, channels and repos linked to it.</MiniText> },
      { tone: "rose", title: "Supersede chains", body: <MiniText>A newer decision marks the older one superseded, so answers use the latest.</MiniText> },
    ],
  },
  {
    word: "notice",
    color: "var(--lp-amber)",
    window: "Insights",
    caption: "Stale documents, contradictions and blockers found in your content, with a daily or weekly digest.",
    main: <InsightsMock />,
    sides: [
      { tone: "orange", title: "Digest by email", body: <MiniSegment items={["Daily", "Weekly"]} active={1} /> },
      {
        tone: "emerald",
        title: "Workspace health",
        body: <MiniCheckList items={["Sources syncing", "Answers cite fresh content", "No open contradictions"]} />,
      },
      {
        tone: "rose",
        title: "Contradiction",
        body: <MiniText>Confluence and Notion list different on-call owners for the same week.</MiniText>,
      },
      { tone: "indigo", title: "Hide or resolve", body: <MiniButtons items={["Resolve", "Hide", "Open source"]} /> },
    ],
  },
  {
    word: "act",
    color: "var(--lp-emerald)",
    window: "Automations",
    caption: "Run steps on a schedule or when something changes. Anything that acts in another tool waits for approval.",
    main: <ActMock />,
    sides: [
      { tone: "amber", title: "Approvals inbox", body: <MiniApproval title="Create an issue in Linear" /> },
      { tone: "sky", title: "On a schedule", body: <MiniSegment items={["Daily", "Weekly", "On change"]} active={2} /> },
      {
        tone: "emerald",
        title: "Run history",
        body: (
          <MiniRows
            rows={[
              { label: "Mon 09:00", badge: "Succeeded", tone: "success" },
              { label: "Fri 16:12", badge: "Approved", tone: "accent" },
              { label: "Thu 11:40", badge: "Rejected", tone: "neutral" },
            ]}
          />
        ),
      },
      { tone: "violet", title: "Test before it runs", body: <MiniRun /> },
    ],
  },
];

const SLOTS = [
  "left-0 top-[6%] -rotate-[3deg]",
  "left-[3%] bottom-[4%] rotate-[2deg]",
  "right-0 top-[2%] rotate-[3deg]",
  "right-[3%] bottom-[8%] -rotate-[2deg]",
];

const ease = [0.22, 1, 0.36, 1] as const;

/*
 * "One place to ask, remember, notice and act": the section stays pinned while it scrolls, and each
 * step lights up the next word, swaps the window in the middle and the four cards around it.
 */
export default function ModesSection() {
  const ref = useRef<HTMLElement>(null);
  const [active, setActive] = useState(0);
  const { scrollYProgress } = useScroll({ target: ref, offset: ["start start", "end end"] });
  useMotionValueEvent(scrollYProgress, "change", (p) => {
    setActive(Math.min(MODES.length - 1, Math.max(0, Math.floor(p * MODES.length * 0.999))));
  });
  const mode = MODES[active];

  const jump = (i: number) => {
    const el = ref.current;
    if (!el) return;
    const top = el.getBoundingClientRect().top + window.scrollY;
    const span = el.offsetHeight - window.innerHeight;
    window.scrollTo({ top: top + ((i + 0.5) / MODES.length) * span, behavior: "smooth" });
  };

  return (
    <section id="modes" ref={ref} className="relative bg-canvas" style={{ height: `${MODES.length * 85 + 40}vh` }}>
      <div className="sticky top-0 flex h-[100svh] flex-col items-center justify-center overflow-hidden px-5 pt-20 pb-6">
        <div aria-hidden="true" className="lp-modes-glow" style={{ ["--glow" as string]: mode.color }} />

        <h2 className="lp-h2 relative max-w-4xl text-center">
          One place to{" "}
          {MODES.map((m, i) => (
            <span key={m.word}>
              {i === MODES.length - 1 && "and "}
              <span className="lp-word" data-on={i === active || undefined} style={{ ["--word" as string]: m.color }}>
                {m.word}
              </span>
              {i < MODES.length - 2 ? ", " : " "}
            </span>
          ))}
          <span className="lg:block">on what your company knows</span>
        </h2>

        <div className="relative mt-8 w-full max-w-[1240px] flex-1 max-h-[560px] min-h-0 lg:mt-10">
          {/* Floating cards around the window (wide screens) */}
          {mode.sides.map((s, slot) => (
            <div key={slot} className={cn("absolute z-10 hidden w-[230px] xl:block", SLOTS[slot])}>
              <AnimatePresence mode="wait" initial={false}>
                <motion.div
                  key={`${active}-${slot}`}
                  initial={{ opacity: 0, y: 24, scale: 0.94, filter: "blur(6px)" }}
                  animate={{ opacity: 1, y: 0, scale: 1, filter: "blur(0px)" }}
                  exit={{ opacity: 0, y: -16, scale: 0.96, filter: "blur(6px)" }}
                  transition={{ duration: 0.5, delay: 0.06 * slot, ease }}
                >
                  <div className="lp-float" style={{ animationDelay: `${slot * -1.7}s` }}>
                    <TintCard tone={s.tone} title={s.title}>
                      {s.body}
                    </TintCard>
                  </div>
                </motion.div>
              </AnimatePresence>
            </div>
          ))}

          {/* The window in the middle */}
          <div className="relative mx-auto h-full w-full max-w-[640px]">
            <AnimatePresence mode="popLayout" initial={false}>
              <motion.div
                key={active}
                className="absolute inset-0"
                initial={{ opacity: 0, y: 30, scale: 0.97 }}
                animate={{ opacity: 1, y: 0, scale: 1 }}
                exit={{ opacity: 0, y: -20, scale: 0.98 }}
                transition={{ duration: 0.55, ease }}
              >
                <MockWindow title={mode.window} className="h-full">
                  {mode.main}
                </MockWindow>
              </motion.div>
            </AnimatePresence>
          </div>
        </div>

        <div className="relative mt-6 flex w-full max-w-[640px] flex-col items-center gap-4">
          <AnimatePresence mode="wait" initial={false}>
            <motion.p
              key={active}
              initial={{ opacity: 0, y: 6 }}
              animate={{ opacity: 1, y: 0 }}
              exit={{ opacity: 0, y: -6 }}
              transition={{ duration: 0.3 }}
              className="min-h-[2.8em] text-center text-sm leading-relaxed text-text-secondary sm:text-[15px]"
            >
              {mode.caption}
            </motion.p>
          </AnimatePresence>
          <div className="flex items-center gap-2" role="tablist" aria-label="What Noviant does">
            {MODES.map((m, i) => (
              <button
                key={m.word}
                type="button"
                role="tab"
                aria-selected={i === active}
                aria-label={`${m.window}`}
                onClick={() => jump(i)}
                className="group flex h-8 items-center px-1"
              >
                <span
                  className={cn("block h-1 rounded-full transition-all duration-500", i === active ? "w-10" : "w-5 bg-border-strong group-hover:bg-text-tertiary")}
                  style={i === active ? { background: m.color } : undefined}
                />
              </button>
            ))}
          </div>
          <p className="text-[11px] text-text-tertiary">Illustrations of Noviant&apos;s screens. Names and content are examples.</p>
        </div>
      </div>
    </section>
  );
}
