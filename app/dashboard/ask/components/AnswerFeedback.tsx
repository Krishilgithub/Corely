"use client";

import { useEffect, useId, useRef, useState } from "react";
import { toast } from "sonner";
import { Pencil, ThumbsDown, ThumbsUp } from "lucide-react";
import { apiFetch, errorMessage } from "@/lib/client-api";

export type AnswerRating = "positive" | "negative";

/** Longest note the server keeps (see the feedback route). */
export const FEEDBACK_NOTE_MAX = 500;

/**
 * Thumbs up / down under an answer, plus an optional note on what to improve.
 *
 * Picking a thumb saves the rating straight away and opens a small note box; the note is
 * optional ("Not now" keeps the rating). Picking the same thumb again removes the rating
 * and its note. Changing thumbs starts a new note, since the old one was about the other rating.
 * Renders two flex items for the answer footer: the thumbs, and the note row (full width).
 */
export default function AnswerFeedback({
  sessionId,
  messageId,
  feedback,
  note,
  onChange,
}: {
  sessionId: string;
  messageId: string;
  feedback: AnswerRating | null;
  note: string | null;
  onChange: (feedback: AnswerRating | null, note: string | null) => void;
}) {
  const [open, setOpen] = useState(false);
  const [draft, setDraft] = useState("");
  const [saving, setSaving] = useState(false);
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  // The rating's own save. A note waits for it, so a slow rating can't land after the note and clear it.
  const ratingSave = useRef<Promise<unknown> | null>(null);
  const noteId = useId();

  useEffect(() => {
    if (open) textareaRef.current?.focus();
  }, [open]);

  const post = (next: AnswerRating | null, reason?: string | null) =>
    apiFetch(`/api/chats/${sessionId}/messages/${messageId}/feedback`, {
      method: "POST",
      json: reason === undefined ? { feedback: next } : { feedback: next, reason },
    });

  const rate = async (type: AnswerRating) => {
    const previous = { feedback, note };
    const next = feedback === type ? null : type;
    onChange(next, null);
    setDraft("");
    setOpen(next !== null);
    const save = post(next);
    ratingSave.current = save.catch(() => undefined);
    try {
      await save;
      if (next === null) toast("Rating removed.");
    } catch (err) {
      // Nothing was saved: put the thumbs and note back.
      onChange(previous.feedback, previous.note);
      setOpen(false);
      toast.error(`Couldn't save your feedback. ${errorMessage(err)}`);
    }
  };

  const sendNote = async (e?: React.FormEvent) => {
    e?.preventDefault();
    const text = draft.trim();
    if (!feedback || !text || saving) return;
    setSaving(true);
    try {
      await ratingSave.current;
      await post(feedback, text);
      onChange(feedback, text);
      setOpen(false);
      toast.success("Thanks. Your note helps Noviant improve.");
    } catch (err) {
      toast.error(`Couldn't send your note. ${errorMessage(err)}`);
    } finally {
      setSaving(false);
    }
  };

  const editNote = () => {
    setDraft(note ?? "");
    setOpen(true);
  };

  const prompt = feedback === "positive" ? "What did you like about this answer?" : "What could be better?";
  const placeholder =
    feedback === "positive"
      ? "For example: clear summary, the right sources"
      : "For example: it missed the latest update, or cited the wrong doc";
  const remaining = FEEDBACK_NOTE_MAX - draft.length;

  return (
    <>
      <div className="ac-feedback" role="group" aria-label="Was this answer helpful?">
        {feedback && !note && !open ? (
          <button type="button" className="ui-btn ui-btn--ghost ui-btn--sm ac-feedback-add" onClick={editNote}>
            <Pencil size={14} /> <span className="ac-action-label">Add a note</span>
          </button>
        ) : (
          <span className="type-caption ac-feedback-label" aria-hidden="true">
            {feedback ? "Thanks for the feedback" : "Was this helpful?"}
          </span>
        )}
        <button
          type="button"
          className="ui-icon-btn ui-icon-btn--sm ac-feedback-btn"
          aria-label="Helpful"
          aria-pressed={feedback === "positive"}
          title={feedback === "positive" ? "Remove your rating" : "Mark as helpful"}
          onClick={() => void rate("positive")}
        >
          <ThumbsUp size={16} fill={feedback === "positive" ? "currentColor" : "none"} />
        </button>
        <button
          type="button"
          className="ui-icon-btn ui-icon-btn--sm ac-feedback-btn"
          aria-label="Not helpful"
          aria-pressed={feedback === "negative"}
          title={feedback === "negative" ? "Remove your rating" : "Mark as not helpful"}
          onClick={() => void rate("negative")}
        >
          <ThumbsDown size={16} fill={feedback === "negative" ? "currentColor" : "none"} />
        </button>
      </div>

      {feedback && open && (
        <form
          className="ac-feedback-note"
          onSubmit={sendNote}
          onKeyDown={(e) => {
            if (e.key === "Escape") {
              e.preventDefault();
              setOpen(false);
            } else if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) {
              e.preventDefault();
              void sendNote();
            }
          }}
        >
          <label htmlFor={noteId} className="ac-feedback-note-label">
            {prompt} <span className="ac-feedback-note-optional">Optional</span>
          </label>
          <textarea
            ref={textareaRef}
            id={noteId}
            className="ui-input ac-feedback-note-input"
            rows={2}
            maxLength={FEEDBACK_NOTE_MAX}
            placeholder={placeholder}
            value={draft}
            onChange={(e) => setDraft(e.target.value)}
            disabled={saving}
          />
          <div className="ac-feedback-note-footer">
            <span className="type-caption ac-feedback-note-hint" aria-live="polite">
              {remaining <= 80 ? `${remaining} characters left` : "Your workspace admins can read notes to improve answers."}
            </span>
            <div className="ac-feedback-note-actions">
              <button type="button" className="ui-btn ui-btn--ghost ui-btn--sm" onClick={() => setOpen(false)} disabled={saving}>
                Not now
              </button>
              <button
                type="submit"
                className="ui-btn ui-btn--primary ui-btn--sm"
                disabled={saving || !draft.trim() || draft.trim() === (note ?? "")}
              >
                {saving ? "Sending…" : "Send"}
              </button>
            </div>
          </div>
        </form>
      )}

      {feedback && !open && note && (
        <div className="ac-feedback-saved">
          <span className="ac-feedback-saved-text">
            <span className="ac-feedback-saved-label">Your note</span> {note}
          </span>
          <button type="button" className="ui-btn ui-btn--ghost ui-btn--sm ac-feedback-edit" onClick={editNote} aria-label="Edit your note">
            <Pencil size={14} /> Edit
          </button>
        </div>
      )}
    </>
  );
}
