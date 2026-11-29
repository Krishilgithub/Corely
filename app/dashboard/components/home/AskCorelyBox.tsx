"use client";

import { useId, useState, type FormEvent } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { ArrowRight, MessageSquare, Info } from "lucide-react";

// Home's quick question box. Submitting opens Ask Corely with the question,
// which starts a new chat and sends it (see the /dashboard/ask-corely?q= contract).
export default function AskCorelyBox({
  suggestions,
  sourcesConnected,
  hasIndexedContent,
  canConnectSources,
}: {
  suggestions: string[];
  sourcesConnected: number;
  // True once any source has finished a sync or any document is indexed.
  hasIndexedContent: boolean;
  canConnectSources: boolean;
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
    <section className="db-ask" aria-labelledby={`${inputId}-title`} data-disabled={disabled ? "true" : "false"}>
      <div className="db-ask-head">
        <span className="ui-icon-well ui-icon-well--sm ui-icon-well--accent" aria-hidden="true">
          <MessageSquare />
        </span>
        <div className="db-ask-heading">
          <h2 id={`${inputId}-title`} className="type-heading">Ask Corely</h2>
          <p className="type-caption">Answers come from your connected sources, with links to where each fact came from.</p>
        </div>
      </div>

      <form className="db-ask-form" onSubmit={onSubmit}>
        <label htmlFor={inputId} className="sr-only">Your question</label>
        <input
          id={inputId}
          className="ui-input db-ask-input"
          type="text"
          value={question}
          onChange={(e) => setQuestion(e.target.value)}
          placeholder={disabled ? "Connect a source to start asking questions" : "Ask about a project, a decision or a document..."}
          disabled={disabled}
          aria-describedby={disabled || !hasIndexedContent ? hintId : undefined}
          maxLength={2000}
          autoComplete="off"
        />
        <button type="submit" className="ui-btn ui-btn--primary db-ask-submit" disabled={disabled || !question.trim()}>
          Ask
          <ArrowRight />
        </button>
      </form>

      {disabled ? (
        <p id={hintId} className="db-ask-hint">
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
            <p id={hintId} className="db-ask-hint">
              <Info aria-hidden="true" />
              <span>
                Nothing is indexed yet, so answers will be empty.{" "}
                <Link href="/dashboard/sources" className="db-inline-link">Run Sync now in Sources</Link> first.
              </span>
            </p>
          )}
          {suggestions.length > 0 && (
            <div className="db-ask-suggestions" role="group" aria-label="Suggested questions">
              {suggestions.map((s) => (
                <button key={s} type="button" className="db-ask-chip" onClick={() => ask(s)}>
                  {s}
                </button>
              ))}
            </div>
          )}
        </>
      )}
    </section>
  );
}
