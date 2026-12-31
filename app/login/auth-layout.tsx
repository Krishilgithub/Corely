"use client";

import type { ReactNode } from "react";
import Link from "next/link";
import { KeyRound, Quote, ShieldCheck } from "lucide-react";
import CorelyLogo from "@/components/icons/corely-logo";
import { SourceLogo } from "@/components/ui/source-logo";
import { AuroraBackground, GlowBorder, GradientText } from "@/components/ui/fx";
import { CONNECTOR_TYPES } from "@/app/dashboard/sources/components/catalog";

/*
 * Shared frame for /login (and its SSO and two-factor steps), /signup and /reset-password.
 * Desktop (≥1025px): a brand panel on the left (aurora + grid, headline, three value points that
 * are true today, an illustrative answer card and the tools Noviant connects to) and the form on
 * the right. Phones and tablets: only the form column, on a soft aurora canvas.
 * Every page keeps its own form, behaviour and CAPTCHA; this only lays them out.
 */

/* Connectors shown in the panel: tools with a real connector and a real brand mark in SourceLogo. */
const PANEL_SOURCES = ["slack", "notion", "google_drive", "gmail", "github", "linear", "google_calendar"] as const;

/* Connectable tools not shown as a logo above (the catalog is the single list of real connectors). */
const MORE_SOURCES = CONNECTOR_TYPES.filter((t) => !(PANEL_SOURCES as readonly string[]).includes(t)).length;

const POINTS = [
  {
    icon: Quote,
    title: "Answers you can check",
    body: "Every answer cites the doc, thread or ticket it came from, with how fresh it is.",
  },
  {
    icon: ShieldCheck,
    title: "Respects who can see what",
    body: "Noviant follows each tool's sharing, so people only get answers from content they can open.",
  },
  {
    icon: KeyRound,
    title: "Built for IT",
    body: "SAML or OIDC single sign-on, SCIM provisioning, two-factor and a tamper-evident audit log.",
  },
];

/* A small, clearly illustrative Ask Noviant answer: question, cited answer and two source chips. */
function AnswerPreview() {
  return (
    <GlowBorder radius={16} speed={9}>
      <div className="auth-preview" aria-hidden="true">
        <div className="auth-preview__q">
          <span className="auth-preview__avatar">JD</span>
          <span>What did we decide about the EU launch date?</span>
        </div>
        <div className="auth-preview__a">
          <span className="auth-preview__mark">
            <CorelyLogo size={14} />
          </span>
          <p>
            The launch moved to <strong>March 3</strong> so the DPA review can finish first
            <span className="auth-preview__cite">1</span>. Legal signed off on the new date on Friday
            <span className="auth-preview__cite">2</span>.
          </p>
        </div>
        <div className="auth-preview__sources">
          <span className="auth-preview__chip">
            <SourceLogo type="slack" size={11} tileSize={18} />
            #launch-eu
            <span className="auth-preview__fresh">2d</span>
          </span>
          <span className="auth-preview__chip">
            <SourceLogo type="notion" size={11} tileSize={18} />
            EU launch plan
            <span className="auth-preview__fresh">5d</span>
          </span>
        </div>
      </div>
    </GlowBorder>
  );
}

function BrandPanel() {
  return (
    <aside className="auth-panel" aria-label="About Noviant">
      <AuroraBackground variant="both" pattern="lines" intensity="vivid" focus="top-right" />
      <div className="auth-panel__inner">
        <Link href="/" className="auth-panel__brand">
          <CorelyLogo size={26} />
          <span>Noviant</span>
        </Link>

        <div className="auth-panel__body">
          <span className="auth-panel__eyebrow">Enterprise knowledge, answered</span>
          <h2 className="auth-panel__title">
            Every answer, <GradientText>traced to its source.</GradientText>
          </h2>
          <ul className="auth-points">
            {POINTS.map(({ icon: Icon, title, body }) => (
              <li key={title} className="auth-point">
                <span className="auth-point__icon" aria-hidden="true">
                  <Icon size={15} />
                </span>
                <span>
                  <span className="auth-point__title">{title}</span>
                  <span className="auth-point__body">{body}</span>
                </span>
              </li>
            ))}
          </ul>
          <AnswerPreview />
        </div>

        <div className="auth-panel__footer">
          <span className="auth-panel__label">Connects to the tools your team already uses</span>
          <div className="auth-panel__logos">
            {PANEL_SOURCES.map((type) => (
              <SourceLogo key={type} type={type} size={18} tileSize={36} className="auth-panel__logo" />
            ))}
            <Link href="/#integrations" className="auth-panel__more">
              +{MORE_SOURCES} more
            </Link>
          </div>
        </div>
      </div>
    </aside>
  );
}

/**
 * `back` is the small link (or button) at the top left of the form column, e.g. "Back to Home".
 */
export function AuthLayout({ back, children }: { back?: ReactNode; children: ReactNode }) {
  return (
    <div className="auth-page">
      <BrandPanel />
      <main className="auth-main">
        <AuroraBackground variant="both" pattern="dots" intensity="subtle" focus="top" className="auth-main__aurora" />
        {back}
        {children}
        <p className="auth-legal">
          <Link href="/privacy">Privacy</Link>
          <span aria-hidden="true">·</span>
          <Link href="/terms">Terms</Link>
          <span aria-hidden="true">·</span>
          <Link href="/contact">Contact</Link>
        </p>
      </main>
    </div>
  );
}
