"use client";

import type { FocusEvent, KeyboardEvent } from "react";

/*
 * Phone helpers shared by the sign-in, sign-up and reset-password forms.
 *
 * keepSubmitInView: when a field gets focus on a phone, wait for the on-screen keyboard to open,
 * then scroll so the focused field AND the form's submit button are both visible above it.
 * If they don't both fit, the focused field wins and is centred instead.
 * Use it as the form's onFocus handler (React's onFocus bubbles from the inputs).
 */
const COMPACT = "(max-width: 1024px)";

export function keepSubmitInView(e: FocusEvent<HTMLFormElement>) {
  if (typeof window === "undefined" || !window.matchMedia(COMPACT).matches) return;
  const field = e.target as HTMLElement;
  if (!(field instanceof HTMLInputElement) || field.type === "checkbox") return;
  const form = e.currentTarget;
  // The keyboard animates in over ~250ms; measure after it has settled.
  window.setTimeout(() => {
    if (document.activeElement !== field) return;
    const submit = form.querySelector<HTMLElement>('button[type="submit"]');
    const reduce = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    const behavior: ScrollBehavior = reduce ? "auto" : "smooth";
    // The visible area is the visual viewport: the part of the page above the keyboard.
    const vv = window.visualViewport;
    const viewTop = vv?.offsetTop ?? 0;
    const viewH = vv?.height ?? window.innerHeight;
    if (!submit) {
      field.scrollIntoView({ block: "center", behavior });
      return;
    }
    const top = field.getBoundingClientRect().top - viewTop;
    const bottom = submit.getBoundingClientRect().bottom - viewTop;
    if (bottom - top + 32 <= viewH) {
      // Both fit: scroll just enough to show the submit button (nothing moves if it already shows).
      const overBy = bottom - (viewH - 16);
      if (overBy > 0) window.scrollBy({ top: overBy, behavior });
    } else {
      field.scrollIntoView({ block: "center", behavior });
    }
  }, 320);
}

/*
 * advanceOnEnter: on phones, the keyboard's "Next" key (enterKeyHint="next") moves to the next
 * field instead of submitting the half-filled form. Use it as the form's onKeyDown handler.
 */
export function advanceOnEnter(e: KeyboardEvent<HTMLFormElement>) {
  if (e.key !== "Enter" || !window.matchMedia(COMPACT).matches) return;
  const field = e.target as HTMLElement;
  if (!(field instanceof HTMLInputElement) || field.enterKeyHint !== "next") return;
  const fields = Array.from(
    e.currentTarget.querySelectorAll<HTMLElement>("input:not([type=checkbox]):not([disabled]), textarea:not([disabled])")
  );
  const next = fields[fields.indexOf(field) + 1];
  if (next) {
    e.preventDefault();
    next.focus();
  }
}

/* Attributes for email fields on phones: email keyboard, no auto-capitals or autocorrect. */
export const emailInputProps = {
  type: "email",
  inputMode: "email",
  autoCapitalize: "none",
  autoCorrect: "off",
  spellCheck: false,
} as const;
