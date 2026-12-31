"use client";

import { motion } from "framer-motion";
import { SourceLogo } from "@/components/ui/source-logo";
import { cn } from "@/lib/utils";

/* Example questions, by team. Illustrative: they show the kind of question Noviant answers from each set of tools. */
const TEAMS = [
  { team: "Product", tone: "violet", q: "What did we decide about the EU launch?", sources: ["slack", "notion", "linear"] },
  { team: "Engineering", tone: "indigo", q: "Why did we move search to Postgres?", sources: ["github", "notion", "slack"] },
  { team: "Support", tone: "rose", q: "Has this bug been reported before?", sources: ["zendesk", "jira", "intercom"] },
  { team: "Sales", tone: "emerald", q: "What did the customer ask for on the last call?", sources: ["salesforce", "gmail"] },
  { team: "People", tone: "amber", q: "What is our parental leave policy?", sources: ["google_drive", "notion"] },
  { team: "Legal", tone: "slate", q: "Where is the latest signed DPA?", sources: ["box", "gmail"] },
  { team: "IT", tone: "sky", q: "How do I request access to the VPN?", sources: ["confluence", "slack"] },
  { team: "Finance", tone: "teal", q: "Who approved the Q3 tooling budget?", sources: ["microsoft_outlook", "microsoft_onedrive"] },
  { team: "Marketing", tone: "orange", q: "What is the current launch messaging?", sources: ["google_drive", "asana"] },
  { team: "Operations", tone: "indigo", q: "Who is on call this weekend?", sources: ["microsoft_teams", "google_calendar"] },
  { team: "Customer success", tone: "emerald", q: "Which accounts raised renewal risks this month?", sources: ["hubspot", "intercom"] },
  { team: "Design", tone: "violet", q: "Where are the final onboarding specs?", sources: ["notion", "dropbox"] },
];

function TeamCard({ t }: { t: (typeof TEAMS)[number] }) {
  return (
    <div className={cn("lp-tint lp-tint--card w-[280px] shrink-0", `lp-tint--${t.tone}`)}>
      <span className="lp-tint__title">{t.team}</span>
      <div className="lp-tint__body flex h-[112px] flex-col justify-between">
        <p className="text-[14px] font-medium leading-snug text-text-primary">{t.q}</p>
        <span className="flex items-center justify-between gap-2">
          <span className="flex gap-1">
            {t.sources.map((s) => (
              <SourceLogo key={s} type={s} size={12} tileSize={22} />
            ))}
          </span>
          <span className="text-[11px] text-text-tertiary">
            {t.sources.length} {t.sources.length === 1 ? "source" : "sources"} cited
          </span>
        </span>
      </div>
    </div>
  );
}

function Row({ items, reverse, speed }: { items: typeof TEAMS; reverse?: boolean; speed: number }) {
  return (
    <div className="lp-marquee" data-reverse={reverse || undefined} style={{ ["--speed" as string]: `${speed}s` }}>
      <div className="lp-marquee__track">
        {[...items, ...items].map((t, i) => (
          <div key={`${t.team}-${i}`} aria-hidden={i >= items.length || undefined}>
            <TeamCard t={t} />
          </div>
        ))}
      </div>
    </div>
  );
}

/* "Every team asks something different": a tilted wall of example questions that drifts sideways. */
export default function TeamsWall() {
  return (
    <section id="teams" className="relative overflow-hidden bg-canvas py-24 lg:py-32">
      <motion.h2
        initial={{ opacity: 0, y: 24 }}
        whileInView={{ opacity: 1, y: 0 }}
        viewport={{ once: true, margin: "-80px" }}
        transition={{ duration: 0.8, ease: [0.22, 1, 0.36, 1] }}
        className="lp-h2 mx-auto max-w-3xl px-5 text-center"
      >
        Every team asks
        <br /> something different
      </motion.h2>
      <p className="mx-auto mt-5 max-w-xl px-5 text-center text-base leading-relaxed text-text-secondary sm:text-lg">
        One workspace answers all of them, from the tools each team already uses.
      </p>

      <div className="lp-wall mt-6 py-10 lg:mt-10 lg:py-16">
        <div className="lp-wall__plane flex flex-col gap-5">
          <Row items={TEAMS.slice(0, 6)} speed={60} />
          <Row items={TEAMS.slice(6)} speed={70} reverse />
        </div>
      </div>
      <p className="mt-10 px-5 text-center text-[11px] text-text-tertiary">Example questions.</p>
    </section>
  );
}
