"use client";

import { useEffect, useState, type ReactNode } from "react";
import { AnimatePresence, motion, useReducedMotion } from "framer-motion";
import { Check, Download, Eye, KeyRound, Lock, ScrollText, ShieldCheck, SlidersHorizontal } from "lucide-react";
import { SourceLogo } from "@/components/ui/source-logo";
import { cn } from "@/lib/utils";

/*
 * "Under your control": a dark section with three tabs. Each tab shows three tall coloured panels,
 * and each panel holds a small drawing of the setting it describes. Everything listed ships today
 * (learning/23, 24, 25, 35); the note underneath says what Noviant does not offer yet.
 */

function Panel({ children }: { children: ReactNode }) {
  return <div className="lp-ctl-mock">{children}</div>;
}

function Toggle({ on = true }: { on?: boolean }) {
  return (
    <span className={cn("relative inline-flex h-[18px] w-8 shrink-0 rounded-full transition-colors", on ? "bg-[#171717]" : "bg-[#D4D4D8]")}>
      <span className={cn("absolute top-[2px] size-[14px] rounded-full bg-white shadow", on ? "left-[16px]" : "left-[2px]")} />
    </span>
  );
}

const AUDIT = [
  { who: "Maya R.", what: "changed sharing on Finance Drive", when: "2m" },
  { who: "Leo K.", what: "signed in with SSO", when: "9m" },
  { who: "Ana P.", what: "approved “Create an issue”", when: "1h" },
  { who: "Sam T.", what: "exported the audit log", when: "3h" },
];

const TABS: { id: string; label: string; icon: ReactNode; panels: { title: string; body: string; tone: string; mock: ReactNode }[] }[] = [
  {
    id: "see",
    label: "See everything",
    icon: <Eye className="size-4" />,
    panels: [
      {
        title: "Audit log",
        tone: "violet",
        body: "Sign-ins, sharing changes and admin actions in a hash-chained log you can filter, verify and export.",
        mock: (
          <Panel>
            <div className="flex items-center justify-between pb-2">
              <span className="text-[12px] font-semibold">Audit log</span>
              <span className="inline-flex items-center gap-1 rounded-full bg-[#ECFDF5] px-2 py-0.5 text-[10px] font-medium text-[#047857]">
                <ShieldCheck className="size-3" /> Chain verified
              </span>
            </div>
            <ul className="divide-y divide-[#EFEFF2]">
              {AUDIT.map((a) => (
                <li key={a.what} className="flex items-center gap-2 py-1.5 text-[10.5px]">
                  <span className="size-5 shrink-0 rounded-full bg-[#ECE9FF] text-center text-[9px] font-semibold leading-5 text-[#6D28D9]">{a.who[0]}</span>
                  <span className="min-w-0 flex-1 truncate text-[#525252]">
                    <b className="font-medium text-[#171717]">{a.who}</b> {a.what}
                  </span>
                  <span className="text-[#A1A1AA]">{a.when}</span>
                </li>
              ))}
            </ul>
          </Panel>
        ),
      },
      {
        title: "Approvals",
        tone: "rose",
        body: "Anything a workflow would do in an outside tool waits in one inbox until a person approves it.",
        mock: (
          <Panel>
            <span className="text-[12px] font-semibold">Waiting for you</span>
            {[
              { app: "slack", t: "Post the weekly summary", s: "#eng-leads" },
              { app: "linear", t: "Create an issue", s: "Payments · Blocker" },
              { app: "gmail", t: "Send a follow-up email", s: "To the vendor" },
            ].map((r, i) => (
              <div key={r.t} className="mt-2 flex items-center gap-2 rounded-lg border border-[#EFEFF2] p-2">
                <SourceLogo type={r.app} size={11} tileSize={20} />
                <span className="flex min-w-0 flex-1 flex-col">
                  <span className="truncate text-[10.5px] font-medium text-[#171717]">{r.t}</span>
                  <span className="truncate text-[9.5px] text-[#A1A1AA]">{r.s}</span>
                </span>
                {i === 0 ? (
                  <span className="rounded-md bg-[#171717] px-2 py-1 text-[9.5px] font-medium text-white">Approve</span>
                ) : (
                  <span className="rounded-md border border-[#E7E7EA] px-2 py-1 text-[9.5px] text-[#525252]">Review</span>
                )}
              </div>
            ))}
          </Panel>
        ),
      },
      {
        title: "Memory governance",
        tone: "amber",
        body: "Admins can review, correct and forget anything Noviant remembered, with the history of every change.",
        mock: (
          <Panel>
            <span className="text-[12px] font-semibold">Decision</span>
            <p className="mt-1 text-[11px] leading-snug text-[#171717]">EU launch moves to March 3</p>
            <div className="mt-2 flex flex-wrap gap-1.5">
              <span className="rounded-md bg-[#171717] px-2 py-1 text-[9.5px] font-medium text-white">Correct</span>
              <span className="rounded-md border border-[#E7E7EA] px-2 py-1 text-[9.5px] text-[#525252]">Forget</span>
              <span className="rounded-md border border-[#E7E7EA] px-2 py-1 text-[9.5px] text-[#525252]">History</span>
            </div>
            <ol className="mt-3 space-y-1.5 border-l border-[#E7E7EA] pl-3 text-[10px] text-[#737373]">
              <li>Edited by an admin · today</li>
              <li>Superseded “February 10” · 2 days ago</li>
              <li>Found in #launch-eu · 2 days ago</li>
            </ol>
          </Panel>
        ),
      },
    ],
  },
  {
    id: "control",
    label: "Control everything",
    icon: <SlidersHorizontal className="size-4" />,
    panels: [
      {
        title: "Roles",
        tone: "indigo",
        body: "Roles decide who can connect tools, run workflows, manage members and read the audit log.",
        mock: (
          <Panel>
            <span className="text-[12px] font-semibold">Members</span>
            {[
              ["Maya R.", "Owner"],
              ["Leo K.", "Admin"],
              ["Ana P.", "Member"],
              ["Sam T.", "Member"],
            ].map(([n, r]) => (
              <div key={n} className="mt-1.5 flex items-center gap-2 text-[10.5px]">
                <span className="size-5 rounded-full bg-[#EFF8FF] text-center text-[9px] font-semibold leading-5 text-[#0079AD]">{n[0]}</span>
                <span className="flex-1 text-[#171717]">{n}</span>
                <span className="rounded-md border border-[#E7E7EA] px-2 py-0.5 text-[#525252]">{r} ▾</span>
              </div>
            ))}
          </Panel>
        ),
      },
      {
        title: "Who sees each source",
        tone: "teal",
        body: "Share a source with everyone, with chosen roles or with nobody else. Each tool's own restrictions still apply.",
        mock: (
          <Panel>
            <span className="text-[12px] font-semibold">Sources</span>
            {[
              { t: "google_drive", n: "Finance Drive", v: "Chosen roles" },
              { t: "slack", n: "Slack", v: "Everyone" },
              { t: "github", n: "GitHub", v: "Only me" },
            ].map((s) => (
              <div key={s.n} className="mt-2 flex items-center gap-2 text-[10.5px]">
                <SourceLogo type={s.t} size={11} tileSize={20} />
                <span className="flex-1 text-[#171717]">{s.n}</span>
                <span className="rounded-md bg-[#F4F4F5] px-2 py-0.5 text-[#525252]">{s.v}</span>
              </div>
            ))}
          </Panel>
        ),
      },
      {
        title: "Workflow guardrails",
        tone: "orange",
        body: "Steps that act in another tool wait for approval, and HTTP steps can only call the hosts you allow.",
        mock: (
          <Panel>
            <span className="text-[12px] font-semibold">Automations</span>
            {[
              ["Approval before outside actions", true],
              ["HTTP steps only to allowed hosts", true],
            ].map(([l, on]) => (
              <div key={l as string} className="mt-2 flex items-center justify-between gap-2 text-[10.5px] text-[#171717]">
                {l as string}
                <Toggle on={on as boolean} />
              </div>
            ))}
            <p className="mt-2 rounded-md bg-[#F4F4F5] px-2 py-1 font-mono text-[9.5px] text-[#525252]">api.yourcompany.com</p>
          </Panel>
        ),
      },
    ],
  },
  {
    id: "secure",
    label: "Secure by design",
    icon: <Lock className="size-4" />,
    panels: [
      {
        title: "Single sign-on and SCIM",
        tone: "sky",
        body: "SAML 2.0 or OIDC with Okta, Microsoft Entra ID or Google Workspace, and SCIM 2.0 provisioning.",
        mock: (
          <Panel>
            <span className="text-[12px] font-semibold">Single sign-on</span>
            {[
              ["Require SSO for your domains", true],
              ["SCIM provisioning", true],
              ["Allow password sign-in", false],
            ].map(([l, on]) => (
              <div key={l as string} className="mt-2 flex items-center justify-between gap-2 text-[10.5px] text-[#171717]">
                {l as string}
                <Toggle on={on as boolean} />
              </div>
            ))}
            <p className="mt-2 inline-flex items-center gap-1 text-[9.5px] text-[#047857]">
              <Check className="size-3" /> Domain verified
            </p>
          </Panel>
        ),
      },
      {
        title: "Two-factor sign-in",
        tone: "violet",
        body: "Authenticator-app codes with recovery codes, and a workspace setting to require them.",
        mock: (
          <Panel>
            <span className="flex items-center gap-1.5 text-[12px] font-semibold">
              <KeyRound className="size-3.5" /> Enter your code
            </span>
            <div className="mt-3 flex gap-1.5">
              {"482 913".split("").map((d, i) =>
                d === " " ? (
                  <span key={i} className="w-1" />
                ) : (
                  <span key={i} className="flex h-8 flex-1 items-center justify-center rounded-md border border-[#E7E7EA] text-[13px] font-semibold text-[#171717]">
                    {d}
                  </span>
                )
              )}
            </div>
            <div className="mt-3 flex items-center justify-between text-[10.5px] text-[#171717]">
              Require for everyone
              <Toggle />
            </div>
          </Panel>
        ),
      },
      {
        title: "Your data stays yours",
        tone: "emerald",
        body: "Encrypted credentials, retention you set, full export and erasure. Your content is never used to train models.",
        mock: (
          <Panel>
            <span className="flex items-center gap-1.5 text-[12px] font-semibold">
              <ScrollText className="size-3.5" /> Data and privacy
            </span>
            <div className="mt-2 flex items-center justify-between text-[10.5px] text-[#171717]">
              Keep chats for
              <span className="rounded-md border border-[#E7E7EA] px-2 py-0.5 text-[#525252]">1 year ▾</span>
            </div>
            <div className="mt-2 flex items-center justify-between text-[10.5px] text-[#171717]">
              Keep audit records for
              <span className="rounded-md border border-[#E7E7EA] px-2 py-0.5 text-[#525252]">Keep forever ▾</span>
            </div>
            <span className="mt-3 inline-flex items-center gap-1 rounded-md bg-[#171717] px-2 py-1 text-[9.5px] font-medium text-white">
              <Download className="size-3" /> Export workspace (ZIP)
            </span>
          </Panel>
        ),
      },
    ],
  },
];

const DURATION = 8000;

export default function ControlSection() {
  const [tab, setTab] = useState(0);
  const [paused, setPaused] = useState(false);
  const reduce = useReducedMotion();
  const auto = !reduce && !paused;

  useEffect(() => {
    if (!auto) return;
    const id = window.setTimeout(() => setTab((t) => (t + 1) % TABS.length), DURATION);
    return () => window.clearTimeout(id);
  }, [tab, auto]);

  const current = TABS[tab];

  return (
    <section
      id="security"
      data-nav-dark
      className="lp-control relative bg-[#050507] py-24 text-white lg:py-32 scroll-mt-16"
      onMouseEnter={() => setPaused(true)}
      onMouseLeave={() => setPaused(false)}
      onFocusCapture={() => setPaused(true)}
    >
      <div className="mx-auto max-w-[1320px] px-5">
        <motion.h2
          initial={{ opacity: 0, y: 24 }}
          whileInView={{ opacity: 1, y: 0 }}
          viewport={{ once: true, margin: "-80px" }}
          transition={{ duration: 0.8, ease: [0.22, 1, 0.36, 1] }}
          className="lp-h2 text-center text-white"
        >
          All under your control
        </motion.h2>
        <p className="mx-auto mt-5 max-w-xl text-center text-base leading-relaxed text-white/60 sm:text-lg">
          Built for IT teams who need to know exactly who can see what. These controls are on every plan.
        </p>

        <div className="mx-auto mt-12 grid max-w-2xl grid-cols-3 gap-3 sm:gap-6" role="tablist" aria-label="Security and controls">
          {TABS.map((t, i) => (
            <button
              key={t.id}
              type="button"
              role="tab"
              id={`ctl-tab-${t.id}`}
              aria-selected={i === tab}
              aria-controls="ctl-panel"
              onClick={() => setTab(i)}
              className={cn("group flex flex-col items-start gap-2 pb-3 text-left transition-colors", i === tab ? "text-white" : "text-white/45 hover:text-white/75")}
            >
              <span aria-hidden="true">{t.icon}</span>
              <span className="text-[13px] font-medium sm:text-base">{t.label}</span>
              <span className="relative h-0.5 w-full overflow-hidden rounded-full bg-white/15">
                {i === tab && (
                  <span
                    key={`${tab}-${auto}`}
                    className={cn("absolute inset-y-0 left-0 rounded-full bg-white", auto ? "lp-progress" : "w-full")}
                    style={{ animationDuration: `${DURATION}ms` }}
                  />
                )}
              </span>
            </button>
          ))}
        </div>

        <div id="ctl-panel" role="tabpanel" aria-labelledby={`ctl-tab-${current.id}`} className="relative mt-10 lg:mt-12">
          <AnimatePresence mode="wait" initial={false}>
            <motion.div
              key={current.id}
              initial={{ opacity: 0, y: 20 }}
              animate={{ opacity: 1, y: 0 }}
              exit={{ opacity: 0, y: -12 }}
              transition={{ duration: 0.45, ease: [0.22, 1, 0.36, 1] }}
              className="grid gap-3 md:grid-cols-3"
            >
              {current.panels.map((p, i) => (
                <motion.article
                  key={p.title}
                  initial={{ opacity: 0, y: 24 }}
                  animate={{ opacity: 1, y: 0 }}
                  transition={{ duration: 0.6, delay: 0.08 * i, ease: [0.22, 1, 0.36, 1] }}
                  className={cn("lp-ctl-panel", `lp-tint--${p.tone}`)}
                >
                  <div className="relative px-6 pt-8 text-center">
                    <h3 className="text-2xl font-medium tracking-[-0.02em] sm:text-[28px]">{p.title}</h3>
                    <p className="mx-auto mt-2 max-w-[30ch] text-[13.5px] leading-relaxed text-white/80">{p.body}</p>
                  </div>
                  <div className="relative mt-auto px-6 pt-8">{p.mock}</div>
                </motion.article>
              ))}
            </motion.div>
          </AnimatePresence>
        </div>

        <p className="mx-auto mt-8 max-w-3xl text-center text-[13px] leading-relaxed text-white/50">
          <span className="font-medium text-white/80">Not yet: </span>
          Noviant has not completed a SOC 2 audit, and does not yet offer a choice of data region or an on-premise deployment. Answers are
          generated by Anthropic&apos;s Claude and search embeddings by OpenAI, through their APIs.
        </p>
      </div>
    </section>
  );
}
