"use client";

import { useEffect, useId, useState } from "react";
import Link from "next/link";
import { Check, ChevronDown, ArrowRight, Lock } from "lucide-react";
import type { HomeSource, HomeSuggestion, OnboardingStep } from "../../dashboard-data";
import FirstRunNext from "./FirstRunNext";

/** What the guided part needs: sources to watch while indexing, and questions to try. */
export interface FirstRunGuide {
  sources: HomeSource[] | null;
  suggestions: HomeSuggestion[];
  fromContent: boolean;
}

const COLLAPSE_KEY = "corely.home.gettingStarted.collapsed";

// Getting-started checklist. Every "done" comes from real workspace rows
// (dashboard-data.ts), and the card disappears once all steps are done.
export default function GettingStarted({
  steps,
  collapsible = true,
  guide,
}: {
  steps: OnboardingStep[];
  collapsible?: boolean;
  guide?: FirstRunGuide;
}) {
  const [collapsed, setCollapsed] = useState(false);
  const listId = useId();

  // Remember a collapsed card per browser. Storage can be blocked, so guard it.
  useEffect(() => {
    if (!collapsible) return;
    try {
      setCollapsed(window.localStorage.getItem(COLLAPSE_KEY) === "1");
    } catch {
      /* storage unavailable: stay expanded */
    }
  }, [collapsible]);

  const toggle = () => {
    const next = !collapsed;
    setCollapsed(next);
    try {
      window.localStorage.setItem(COLLAPSE_KEY, next ? "1" : "0");
    } catch {
      /* ignore */
    }
  };

  const doneCount = steps.filter((s) => s.done).length;
  if (doneCount === steps.length) return null;

  const pct = Math.round((doneCount / steps.length) * 100);
  const currentId = steps.find((s) => !s.done)?.id;
  const open = !collapsible || !collapsed;

  return (
    <section className="db-start" aria-labelledby={`${listId}-title`}>
      <div className="db-start-head">
        <div className="db-start-heading">
          <h2 id={`${listId}-title`} className="type-heading">Get started with Noviant</h2>
          <span className="type-caption">
            {doneCount} of {steps.length} steps done
          </span>
        </div>
        <div className="db-start-progress">
          <div
            className="db-onboard-bar"
            role="progressbar"
            aria-valuemin={0}
            aria-valuemax={steps.length}
            aria-valuenow={doneCount}
            aria-label="Getting started progress"
          >
            <div className="db-onboard-fill" style={{ width: `${pct}%` }} />
          </div>
          {collapsible && (
            <button
              type="button"
              className="ui-btn ui-btn--ghost ui-btn--sm db-start-toggle"
              aria-expanded={open}
              aria-controls={listId}
              onClick={toggle}
            >
              {open ? "Hide steps" : "Show steps"}
              <ChevronDown data-open={open ? "true" : "false"} aria-hidden="true" />
            </button>
          )}
        </div>
      </div>

      {open && (
        <ol id={listId} className="db-start-list">
          {steps.map((step, i) => {
            const current = step.id === currentId;
            const marker = (
              <span className="db-start-marker" aria-hidden="true">
                {step.done ? <Check strokeWidth={2.5} /> : i + 1}
              </span>
            );
            const text = (
              <span className="db-start-text">
                <span className="db-start-title">
                  {step.title}
                  <span className="sr-only">{step.done ? " (done)" : " (not done)"}</span>
                </span>
                <span className="type-caption">{step.desc}</span>
              </span>
            );

            if (step.done) {
              return (
                <li key={step.id} className="db-start-step" data-done="true">
                  {marker}
                  {text}
                  <span className="db-start-status type-caption">Done</span>
                </li>
              );
            }

            if (!step.allowed) {
              return (
                <li key={step.id} className="db-start-step" data-current={current ? "true" : "false"}>
                  {marker}
                  {text}
                  <span className="db-start-status type-caption">
                    <Lock aria-hidden="true" />
                    Needs an admin
                  </span>
                </li>
              );
            }

            return (
              <li key={step.id} className="db-start-item">
                <Link href={step.href} className="db-start-step db-start-step--link" data-current={current ? "true" : "false"}>
                  {marker}
                  {text}
                  <ArrowRight className="db-start-arrow" aria-hidden="true" />
                </Link>
              </li>
            );
          })}
        </ol>
      )}
      {open && guide && <FirstRunNext steps={steps} {...guide} />}
    </section>
  );
}
