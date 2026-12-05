"use client";

import { useId, useState, type FormEvent } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { ArrowRight, Info, Sparkles, CornerDownLeft } from "lucide-react";
import { GlowBorder } from "@/components/ui/fx";
import { SourceLogo } from "@/components/ui/source-logo";
import { suggestionSource } from "./ask-suggestions";
import type { HomeSuggestion } from "../../dashboard-data";

// Home's quick question box (the hero). Submitting opens Ask Corely with the question,
// which starts a new chat and sends it (see the /dashboard/ask-corely?q= contract).
export default function AskCorelyBox({
  suggestions,
  sourcesConnected,
  hasIndexedContent,
  canConnectSources,
  fromContent = false,
}: {
  suggestions: HomeSuggestion[];
  sourcesConnected: number;
  // True once any source has finished a sync or any document is indexed.
  hasIndexedContent: boolean;
  canConnectSources: boolean;
  /** The first suggestions were written from the user's own recent documents. */
  fromContent?: boolean;
}) {
  const router = useRouter();
  const [question, setQuestion] = useState("");
  const inputId = useId();
  const hintId = useId();
  const disabled = sourcesConnected === 0;

  const ask = (text: string) => {
    const q = text.trim();
    if (!q || disabled) return;
    router.push(`/dashboard/ask-corely?q=${encodeURIComponent(q)}`);
  };

  const onSubmit = (e: FormEvent) => {
    e.preventDefault();
    ask(question);
  };

  return (
    <GlowBorder radius={18} still={disabled} className="hm-ask-glow">
      <section className="hm-ask" aria-labelledby={`${inputId}-title`} data-disabled={disabled ? "true" : "false"}>
        <div className="hm-ask-head">
          <h2 id={`${inputId}-title`} className="hm-ask-title">
            <span className="ui-icon-well ui-icon-well--sm ui-icon-well--accent" aria-hidden="true">
              <Sparkles />
            </span>
            Ask Corely
          </h2>
          <p className="hm-ask-caption">Answers come from your connected sources, with links to where each fact came from.</p>
        </div>

        <form className="hm-ask-form" onSubmit={onSubmit}>
          <label htmlFor={inputId} className="sr-only">Your question</label>
          <input
            id={inputId}
            className="hm-ask-input"
            type="text"
            value={question}
            onChange={(e) => setQuestion(e.target.value)}
            placeholder={disabled ? "Connect a source to start asking questions" : "Ask about a project, a decision or a document..."}
            disabled={disabled}
            aria-describedby={disabled || !hasIndexedContent ? hintId : undefined}
            maxLength={2000}
            autoComplete="off"
          />
          <button type="submit" className="ui-btn ui-btn--primary hm-ask-submit" disabled={disabled || !question.trim()}>
            Ask
            <ArrowRight aria-hidden="true" />
          </button>
        </form>

        {disabled ? (
          <p id={hintId} className="hm-ask-hint">
            <Info aria-hidden="true" />
            <span>
              Corely answers only from tools you connect.{" "}
              {canConnectSources ? (
                <Link href="/dashboard/sources" className="db-inline-link">Connect your first source</Link>
              ) : (
                "Ask a workspace admin to connect a source."
              )}
            </span>
          </p>
        ) : (
          <>
            {!hasIndexedContent && (
              <p id={hintId} className="hm-ask-hint">
                <Info aria-hidden="true" />
                <span>
                  Corely is still indexing your first source, so answers may be empty for a few minutes.{" "}
                  <Link href="/dashboard/sources" className="db-inline-link">See progress in Sources</Link>
                </span>
              </p>
            )}
            <div className="hm-ask-foot">
              {suggestions.length > 0 && (
                <div className="hm-ask-suggestions" role="group" aria-label={fromContent ? "Questions from your documents" : "Suggested questions"}>
                  {fromContent && <span className="hm-ask-from">From your documents</span>}
                  {suggestions.map((s) => {
                    const source = s.source ?? suggestionSource(s.text);
                    return (
                      <button key={s.text} type="button" className="hm-ask-chip" onClick={() => ask(s.text)}>
                        {source ? (
                          <SourceLogo type={source} size={12} tileSize={20} />
                        ) : (
                          <Sparkles className="hm-ask-chip-icon" aria-hidden="true" />
                        )}
                        <span>{s.text}</span>
                      </button>
                    );
                  })}
                </div>
              )}
              <span className="hm-ask-keys" aria-hidden="true">
                <kbd className="ui-kbd"><CornerDownLeft /></kbd> to ask
              </span>
            </div>
          </>
        )}
      </section>
    </GlowBorder>
  );
}
