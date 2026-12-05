"use client";

import { Suspense, useCallback, useEffect, useRef, useState } from "react";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { Dialog } from "@/components/ui/dialog";
import { useIsCompact } from "@/lib/mobile";
import AskMain, { type PendingPrompt } from "./components/AskMain";
import AskRightSidebar from "./components/AskRightSidebar";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** "&source=" ids from a link (comma separated, at most 20), or undefined for none. */
function parseSourceIds(raw: string | null): string[] | undefined {
  const ids = (raw ?? "").split(",").map((s) => s.trim()).filter((s) => UUID.test(s)).slice(0, 20);
  return ids.length ? ids : undefined;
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
  // Phones and small tablets: the conversation list opens as a full-height sheet instead of a column.
  const isNarrow = useIsCompact();

  // "?q=" comes from links elsewhere (Topbar, command palette, Insights, ...).
  const urlQuestion = searchParams.get("q")?.trim() || null;
  // "&source=<id>" (from "Ask about this source") limits that question to one source.
  const urlSource = searchParams.get("source");
  const handledQuestion = useRef<string | null>(null);
  const promptCounter = useRef(0);

  // "?session=" reopens a conversation (for example a shared link).
  // A "?q=" link always starts a new conversation instead.
  // "?new=1" (the phone's Create sheet) also starts a new conversation.
  const [activeSessionId, setActiveSessionId] = useState<string | null>(() =>
    urlQuestion || searchParams.has("new") ? null : searchParams.get("session")
  );
  // Bumped to ask the chat to start a new, empty conversation.
  const [newChatRequest, setNewChatRequest] = useState(0);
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
    setPendingPrompt({ id: promptCounter.current, text: urlQuestion, sourceIds: parseSourceIds(urlSource) });
    // urlSource always arrives with urlQuestion, so the question alone decides when to send.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [urlQuestion]);

  // "?new=1": start a fresh, empty conversation, then tidy "new" (and any old session) out of the URL.
  // A "?q=" link already starts a new conversation, and the effect below tidies the URL for it.
  useEffect(() => {
    if (!searchParams.has("new") || searchParams.has("q")) return;
    setActiveSessionId(null);
    setDrawerOpen(false);
    setNewChatRequest((n) => n + 1);
    const params = new URLSearchParams(searchParams.toString());
    params.delete("new");
    params.delete("session");
    const qs = params.toString();
    router.replace(qs ? `${pathname}?${qs}` : pathname, { scroll: false });
  }, [searchParams, pathname, router]);

  // Keep the open conversation in the URL, and drop "?q=" so a refresh does not ask again.
  useEffect(() => {
    const urlSession = searchParams.get("session");
    if (urlSession === activeSessionId && !searchParams.has("q")) return;
    // The "?new=1" effect above tidies that URL.
    if (searchParams.has("new") && !searchParams.has("q")) return;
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

  const startNewFromSheet = useCallback(() => {
    setDrawerOpen(false);
    setNewChatRequest((n) => n + 1);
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
          newChatRequest={newChatRequest}
        />
        {showColumn && (
          <AskRightSidebar
            activeSessionId={activeSessionId}
            setActiveSessionId={selectSession}
            refreshTrigger={refreshTrigger}
            onCollapse={toggleContext}
            onNewConversation={startNewFromSheet}
          />
        )}
      </div>

      {isNarrow && (
        <Dialog
          open={drawerOpen}
          onClose={() => setDrawerOpen(false)}
          title="Conversations"
          size="md"
          className="ac-history-sheet"
        >
          <AskRightSidebar
            activeSessionId={activeSessionId}
            setActiveSessionId={selectSession}
            refreshTrigger={refreshTrigger}
            variant="sheet"
            onNewConversation={startNewFromSheet}
          />
        </Dialog>
      )}
    </main>
  );
}
