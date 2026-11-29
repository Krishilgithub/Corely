"use client";

import { Suspense, useCallback, useEffect, useRef, useState, useSyncExternalStore } from "react";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { Dialog } from "@/components/ui/dialog";
import AskMain, { type PendingPrompt } from "./components/AskMain";
import AskRightSidebar from "./components/AskRightSidebar";

// Below this width the context panel opens as a drawer instead of a column.
const NARROW_QUERY = "(max-width: 1024px)";

function useIsNarrow() {
  return useSyncExternalStore(
    (onChange) => {
      const mq = window.matchMedia(NARROW_QUERY);
      mq.addEventListener("change", onChange);
      return () => mq.removeEventListener("change", onChange);
    },
    () => window.matchMedia(NARROW_QUERY).matches,
    () => false
  );
}

// useSearchParams needs a Suspense boundary in Next 15.
export default function AskCorelyPage() {
  return (
    <Suspense fallback={<main className="db-content ac-page" />}>
      <AskCorelyContent />
    </Suspense>
  );
}

function AskCorelyContent() {
  const router = useRouter();
  const pathname = usePathname();
  const searchParams = useSearchParams();
  const isNarrow = useIsNarrow();

  // "?q=" comes from links elsewhere (Topbar, command palette, Insights, ...).
  const urlQuestion = searchParams.get("q")?.trim() || null;
  const handledQuestion = useRef<string | null>(null);
  const promptCounter = useRef(0);

  // "?session=" reopens a conversation (for example a shared link).
  // A "?q=" link always starts a new conversation instead.
  const [activeSessionId, setActiveSessionId] = useState<string | null>(() =>
    urlQuestion ? null : searchParams.get("session")
  );
  const [refreshTrigger, setRefreshTrigger] = useState(0);
  const [pendingPrompt, setPendingPrompt] = useState<PendingPrompt | null>(null);
  // Context panel on the right (wide screens). Hiding it gives the chat the full width.
  const [contextOpen, setContextOpen] = useState(true);
  // On narrow screens the same panel opens in a drawer.
  const [drawerOpen, setDrawerOpen] = useState(false);

  useEffect(() => {
    try {
      if (localStorage.getItem("corely-ask-context") === "hidden") setContextOpen(false);
    } catch {}
  }, []);

  // Close the drawer if the screen widens.
  useEffect(() => {
    if (!isNarrow) setDrawerOpen(false);
  }, [isNarrow]);

  // A "?q=" question is sent once, in a new conversation. The ref stops a second
  // send (React runs effects twice in development) before "q" leaves the URL.
  useEffect(() => {
    if (!urlQuestion) {
      handledQuestion.current = null;
      return;
    }
    if (handledQuestion.current === urlQuestion) return;
    handledQuestion.current = urlQuestion;
    setActiveSessionId(null);
    promptCounter.current += 1;
    setPendingPrompt({ id: promptCounter.current, text: urlQuestion });
  }, [urlQuestion]);

  // Keep the open conversation in the URL, and drop "?q=" so a refresh does not ask again.
  useEffect(() => {
    const urlSession = searchParams.get("session");
    if (urlSession === activeSessionId && !searchParams.has("q")) return;
    const next = activeSessionId ? `${pathname}?session=${encodeURIComponent(activeSessionId)}` : pathname;
    router.replace(next, { scroll: false });
  }, [activeSessionId, pathname, router, searchParams]);

  const toggleContext = () => {
    if (isNarrow) {
      setDrawerOpen(true);
      return;
    }
    setContextOpen((open) => {
      try { localStorage.setItem("corely-ask-context", open ? "hidden" : "shown"); } catch {}
      return !open;
    });
  };

  const handleRefresh = useCallback(() => setRefreshTrigger((prev) => prev + 1), []);
  const handlePromptConsumed = useCallback(() => setPendingPrompt(null), []);

  const selectSession = useCallback((id: string | null) => {
    setActiveSessionId(id);
    setDrawerOpen(false);
  }, []);

  const showColumn = !isNarrow && contextOpen;

  return (
    // Layout lives in ask-corely.css: header on top, chat on the left, sidebar on the right.
    <main className="db-content ac-page">
      <div className={`ac-page-grid${showColumn ? "" : " ac-page-grid--wide"}`}>
        <AskMain
          activeSessionId={activeSessionId}
          setActiveSessionId={setActiveSessionId}
          onNewMessage={handleRefresh}
          pendingPrompt={pendingPrompt}
          onPromptConsumed={handlePromptConsumed}
          contextOpen={isNarrow ? drawerOpen : contextOpen}
          onToggleContext={toggleContext}
          contextIsDrawer={isNarrow}
        />
        {showColumn && (
          <AskRightSidebar
            activeSessionId={activeSessionId}
            setActiveSessionId={selectSession}
            refreshTrigger={refreshTrigger}
          />
        )}
      </div>

      {isNarrow && (
        <Dialog
          open={drawerOpen}
          onClose={() => setDrawerOpen(false)}
          title="Conversations and context"
          size="md"
        >
          <AskRightSidebar
            activeSessionId={activeSessionId}
            setActiveSessionId={selectSession}
            refreshTrigger={refreshTrigger}
            variant="drawer"
          />
        </Dialog>
      )}
    </main>
  );
}
