"use client";

import { useState } from "react";
import Link from "next/link";
import { ArrowUp, Loader2, ShieldCheck, Sparkles } from "lucide-react";

/** Example requests: each is something the catalogue can build, and shows a different trigger. */
const EXAMPLES = [
  "Every Monday at 8, post last week's decisions and risks to #leadership",
  "Each weekday, tell me which deals have gone quiet for a week",
  "When a source syncs new documents, send me a summary",
];

/**
 * "Describe an automation": one sentence in, a filled-in builder out (POST /api/workflows/draft).
 * Also carries the page's trust line: drafts start off, actions in other tools wait for approval.
 */
export function AutomationComposer({ canManage, compact, onDraft }: { canManage: boolean; compact: boolean; onDraft: (sentence: string) => Promise<boolean> }) {
  const [sentence, setSentence] = useState("");
  const [busy, setBusy] = useState(false);

  const submit = async (text = sentence) => {
    const value = text.trim();
    if (value.length < 8 || busy) return;
    setBusy(true);
    try {
      if (await onDraft(value)) setSentence("");
    } finally {
      setBusy(false);
    }
  };

  return (
    <section className="ui-card wfx-composer" aria-labelledby="wfx-composer-title">
      {canManage && (
        <>
          <div className="wfx-composer__head">
            <span className="wfx-composer__icon" aria-hidden="true">
              <Sparkles size={16} />
            </span>
            <div className="wf-min0">
              <h2 id="wfx-composer-title" className="wfx-composer__title">Describe an automation</h2>
              <p className="wfx-composer__sub">Say what should happen and when. Noviant drafts the steps from what it knows about your tools, and you check it before anything runs.</p>
            </div>
          </div>
          <form
            className="wfx-composer__form"
            onSubmit={(e) => {
              e.preventDefault();
              submit();
            }}
          >
            <label htmlFor="wfx-sentence" className="sr-only">Describe an automation</label>
            <textarea
              id="wfx-sentence"
              className="wfx-composer__input"
              rows={1}
              maxLength={1000}
              value={sentence}
              placeholder="e.g. Every Friday at 4pm, save the decisions we made this week to Memory"
              onChange={(e) => setSentence(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter" && !e.shiftKey) {
                  e.preventDefault();
                  submit();
                }
              }}
              disabled={busy}
            />
            <button type="submit" className="ui-btn ui-btn--secondary wfx-composer__go" disabled={busy || sentence.trim().length < 8}>
              {busy ? <Loader2 size={15} className="animate-spin" /> : <ArrowUp size={15} />}
              {busy ? "Drafting…" : "Draft it"}
            </button>
          </form>
          {!compact && (
            <div className="wfx-composer__examples" aria-label="Examples">
              {EXAMPLES.map((ex) => (
                <button key={ex} type="button" className="wfx-chip" disabled={busy} onClick={() => setSentence(ex)}>
                  {ex}
                </button>
              ))}
            </div>
          )}
        </>
      )}
      <p className={canManage ? "wfx-composer__trust" : "wfx-composer__trust wfx-composer__trust--solo"}>
        <ShieldCheck size={14} aria-hidden="true" />
        <span>
          Workflows run as their owner and only read what that person can. Posting, filing issues and sending email wait in{" "}
          <Link href="/dashboard/approvals">Approvals</Link> until someone approves.
        </span>
      </p>
    </section>
  );
}
