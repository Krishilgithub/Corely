"use client";

import React from "react";
import { motion } from "framer-motion";
import { Bell, Brain, Code2, Lock, MessageSquareQuote, MessagesSquare, Workflow } from "lucide-react";
import { SpotlightCard } from "@/components/ui/fx";
import { SourceLogo } from "@/components/ui/source-logo";
import { cn } from "@/lib/utils";
import { Highlighter } from "@/components/ui/uibrik/highlighter";
import { SectionHeader, revealProps } from "./primitives";

/* Each card describes something the product does today (see learning/ for the implementation notes). */

function FreshnessVisual() {
  const rows = [
    { type: "notion", title: "Security review checklist", badge: "Fresh", tone: "ui-badge--success" },
    { type: "google_drive", title: "Vendor contract template", badge: "Aged", tone: "ui-badge--warning" },
    { type: "slack", title: "#it-helpdesk thread", badge: "Stale", tone: "ui-badge--error" },
  ];
  return (
    <div className="mt-6 flex flex-col gap-2" aria-hidden="true">
      {rows.map((r, i) => (
        <div key={r.title} className="flex items-center gap-3 rounded-xl border border-hairline bg-surface-secondary px-3 py-2.5">
          <span className="text-[11px] font-bold text-accent-text w-5">[{i + 1}]</span>
          <SourceLogo type={r.type} size={13} tileSize={24} />
          <span className="truncate text-[13px] font-medium text-text-primary">{r.title}</span>
          <span className={cn("ui-badge ml-auto shrink-0", r.tone)}>
            <span className="ui-dot" />
            {r.badge}
          </span>
        </div>
      ))}
    </div>
  );
}

function ApiVisual() {
  return (
    <pre
      className="mt-6 overflow-x-auto rounded-xl border border-hairline bg-surface-secondary p-4 text-[12px] leading-relaxed font-mono text-text-secondary"
      aria-hidden="true"
    >
      <span className="text-accent-text">POST</span> /api/v1/ask{"\n"}
      Authorization: Bearer ck_live_••••{"\n"}
      {"{"} &quot;question&quot;: &quot;Who owns the SSO rollout?&quot; {"}"}
    </pre>
  );
}

interface Feature {
  title: string;
  body: string;
  icon: React.ReactElement;
  className?: string;
  visual?: React.ReactNode;
}

const FEATURES: Feature[] = [
  {
    title: "Answers with citations you can check",
    body: "Ask in plain language. Every answer lists numbered sources with a link to the original and a freshness label, so old information stands out. When nothing relevant is connected, Corely says it doesn't know.",
    icon: <MessageSquareQuote />,
    className: "lg:col-span-2",
    visual: <FreshnessVisual />,
  },
  {
    title: "Permission-aware by design",
    body: "Corely keeps each tool's sharing. A restricted Drive file or private repo is only used in answers for people who can open it in that tool.",
    icon: <Lock />,
  },
  {
    title: "Memory that keeps up",
    body: "Decisions, risks, commitments and milestones are pulled from new content as it syncs, each linked to its source. A newer decision marks the older one superseded.",
    icon: <Brain />,
  },
  {
    title: "Insights and digests",
    body: "Spot stale documents that answers still cite, superseded decisions, blockers and contradictions, with daily or weekly digests.",
    icon: <Bell />,
  },
  {
    title: "Workflows with approvals",
    body: "Run steps on a schedule or when something changes. Anything that acts in an outside tool waits for a person's approval unless an admin allows it.",
    icon: <Workflow />,
  },
  {
    title: "In Slack and Microsoft Teams",
    body: "Ask with /corely or a mention. Answers that draw on private content are shown only to the person who asked.",
    icon: <MessagesSquare />,
  },
  {
    title: "A public API",
    body: "Ask, search and read documents from your own tools with scoped, expiring API keys and an OpenAPI description.",
    icon: <Code2 />,
    className: "lg:col-span-2",
    visual: <ApiVisual />,
  },
];

export default function FeaturesSection() {
  return (
    <section id="features" className="relative py-24 lg:py-32 max-sm:py-16 border-t border-hairline bg-canvas scroll-mt-24">
      <div className="max-w-6xl mx-auto px-6">
        <SectionHeader
          eyebrow="The product"
          title={
            <>
              One place to ask.{" "}
              <span className="sm:block">
                {/* A marker sweeps behind the key phrase as it scrolls in (uibrik Highlighter). */}
                Every answer <Highlighter>traced to the source.</Highlighter>
              </span>
            </>
          }
          description="Corely indexes what your team writes across its tools, answers with citations, and keeps track of what was decided."
          className="mb-14 lg:mb-16"
        />

        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4">
          {FEATURES.map((f, i) => (
            <motion.div
              key={f.title}
              {...revealProps}
              transition={{ ...revealProps.transition, delay: (i % 3) * 0.06 }}
              className={cn("flex min-w-0", f.className, f.className && "sm:col-span-2")}
            >
              <SpotlightCard className="flex-1 min-w-0 p-6 lg:p-7 flex flex-col">
                <span className="landing-icon-well" aria-hidden="true">
                  {f.icon}
                </span>
                <h3 className="mt-5 text-[17px] font-semibold tracking-tight text-text-primary">{f.title}</h3>
                <p className="mt-2 text-sm leading-relaxed text-text-secondary max-w-xl">{f.body}</p>
                {f.visual}
              </SpotlightCard>
            </motion.div>
          ))}
        </div>
      </div>
    </section>
  );
}
