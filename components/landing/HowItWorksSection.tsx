"use client";

import { motion } from "framer-motion";
import { MessageSquareQuote, Plug, Sparkles } from "lucide-react";
import { SectionHeader, revealProps } from "./primitives";

/* Three steps, each describing what the product does today. */
const STEPS = [
  {
    icon: <Plug />,
    title: "Connect",
    body: "An admin signs in to each tool and picks the folders, repositories or sites to include. The first sync starts on its own; after that sources stay current on a schedule or through webhooks.",
  },
  {
    icon: <MessageSquareQuote />,
    title: "Ask",
    body: "Ask in Corely, in Slack or Teams, or through the API. Answers come from Claude using only the content the asker may open, with numbered citations.",
  },
  {
    icon: <Sparkles />,
    title: "Keep up",
    body: "Memory, insights and digests surface what changed and what was decided. Workflows turn it into follow-ups, with approvals before anything leaves Corely.",
  },
];

export default function HowItWorksSection() {
  return (
    <section id="how-it-works" className="relative py-24 lg:py-32 max-sm:py-16 border-t border-hairline bg-surface scroll-mt-24">
      <div className="max-w-6xl mx-auto px-6">
        <SectionHeader eyebrow="How it works" title="From scattered tools to one answer." className="mb-14 lg:mb-16" />
        <ol className="relative grid gap-4 md:grid-cols-3">
          {/* Connecting line behind the step numbers (desktop) */}
          <span className="hidden md:block absolute top-[34px] left-[16%] right-[16%] h-px bg-[linear-gradient(90deg,transparent,var(--accent-border),transparent)]" aria-hidden="true" />
          {STEPS.map((s, i) => (
            <motion.li
              key={s.title}
              {...revealProps}
              transition={{ ...revealProps.transition, delay: i * 0.08 }}
              className="relative flex flex-col items-center text-center px-4"
            >
              <span className="relative landing-step">
                <span className="landing-icon-well landing-icon-well--lg">{s.icon}</span>
                <span className="landing-step__n">{i + 1}</span>
              </span>
              <h3 className="mt-6 text-lg font-semibold tracking-tight text-text-primary">{s.title}</h3>
              <p className="mt-2 max-w-sm text-sm leading-relaxed text-text-secondary">{s.body}</p>
            </motion.li>
          ))}
        </ol>
      </div>
    </section>
  );
}
