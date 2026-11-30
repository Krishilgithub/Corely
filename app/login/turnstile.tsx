"use client";

/**
 * Cloudflare Turnstile widget for the sign-in, reset and sign-up forms (server side: lib/captcha.ts).
 * The layouts pass the site key only when CAPTCHA is fully configured (both keys), so with CAPTCHA off
 * nothing here renders and the forms are unchanged.
 */
import { createContext, useContext, useEffect, useRef, type ReactNode } from "react";

const SCRIPT_URL = "https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit";

interface TurnstileApi {
  render(el: HTMLElement, opts: Record<string, unknown>): string;
  reset(id: string): void;
  remove(id: string): void;
}
declare global {
  interface Window {
    turnstile?: TurnstileApi;
  }
}

const SiteKeyContext = createContext<string | null>(null);

export function CaptchaProvider({ siteKey, children }: { siteKey: string | null; children: ReactNode }) {
  return <SiteKeyContext.Provider value={siteKey}>{children}</SiteKeyContext.Provider>;
}

/** The Turnstile site key, or null when CAPTCHA is off. */
export function useCaptchaSiteKey(): string | null {
  return useContext(SiteKeyContext);
}

let scriptPromise: Promise<TurnstileApi> | null = null;
function loadTurnstile(): Promise<TurnstileApi> {
  if (window.turnstile) return Promise.resolve(window.turnstile);
  scriptPromise ??= new Promise<TurnstileApi>((resolve, reject) => {
    const script = document.createElement("script");
    script.src = SCRIPT_URL;
    script.async = true;
    script.defer = true;
    script.onload = () => (window.turnstile ? resolve(window.turnstile) : reject(new Error("Turnstile did not load")));
    script.onerror = () => {
      scriptPromise = null;
      reject(new Error("Turnstile did not load"));
    };
    document.head.appendChild(script);
  });
  return scriptPromise;
}

/**
 * The widget. Calls onToken with a fresh token (or null when it expires or fails). Tokens are single
 * use: bump `resetKey` after every submit to get a new one.
 */
export function Turnstile({
  action,
  onToken,
  resetKey = 0,
}: {
  action: "signup" | "forgot_password" | "login";
  onToken: (token: string | null) => void;
  resetKey?: number;
}) {
  const siteKey = useCaptchaSiteKey();
  const box = useRef<HTMLDivElement | null>(null);
  const widget = useRef<string | null>(null);
  const callback = useRef(onToken);
  callback.current = onToken;

  useEffect(() => {
    if (!siteKey || !box.current) return;
    let cancelled = false;
    loadTurnstile()
      .then((api) => {
        if (cancelled || !box.current || widget.current) return;
        widget.current = api.render(box.current, {
          sitekey: siteKey,
          action,
          theme: "auto",
          size: "flexible",
          callback: (token: string) => callback.current(token),
          "expired-callback": () => callback.current(null),
          "error-callback": () => callback.current(null),
        });
      })
      .catch(() => callback.current(null));
    return () => {
      cancelled = true;
      if (widget.current && window.turnstile) window.turnstile.remove(widget.current);
      widget.current = null;
    };
  }, [siteKey, action]);

  useEffect(() => {
    if (resetKey > 0 && widget.current && window.turnstile) {
      window.turnstile.reset(widget.current);
      callback.current(null);
    }
  }, [resetKey]);

  if (!siteKey) return null;
  return <div ref={box} className="auth-captcha" aria-label="Human check" style={{ minHeight: 65, width: "100%" }} />;
}
