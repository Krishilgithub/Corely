"use client";

import { useState, useRef, useEffect, useCallback } from "react";
import { motion, AnimatePresence } from "framer-motion";
import { toast } from "sonner";
import {
  Sparkles,
  Paperclip,
  ArrowUp,
  TrendingUp,
  AlertTriangle,
  Smile,
  Target,
  Copy,
  Share2,
  BookmarkPlus,
  ThumbsUp,
  ThumbsDown,
  Loader2,
  FileText,
  Download,
  X,
  Check,
  PanelRightOpen,
  Square,
  RotateCcw,
  ListFilter,
  ArrowDown,
  History,
  SquarePen,
  ChevronRight,
} from "lucide-react";
import { PageHeader } from "@/components/ui/page-header";
import { TextShimmer } from "@/components/ui/text-shimmer";
import { AuroraBackground, GradientText, trackSpotlight } from "@/components/ui/fx";
import { ErrorState } from "@/components/ui/feedback";
import { SourceLogo } from "@/components/ui/source-logo";
import CorelyLogo from "@/components/icons/corely-logo";
import { apiFetch, ApiError, errorMessage } from "@/lib/client-api";
import { COMPACT_QUERY, useIsCompact, useRefreshHandler } from "@/lib/mobile";
import { TopBarActions } from "../../components/mobile/TopBarActions";
import { Citation, safeHttpUrl, type SourceInfo } from "./citations";
import { MarkdownAnswer } from "./MarkdownAnswer";
import { SourceScopeDialog, type ScopeSource } from "./SourceScopeDialog";
import { ActionProposalCard, ToolActivity } from "./ActionProposalCard";
import type { ApprovalItem } from "../../approvals/components/types";
import { refreshPendingApprovals } from "../../approvals/use-pending-approvals";

// ─── Types ────────────────────────────────────────────────────────────────────

/** What was asked, kept on the answer so it can be regenerated or retried. */
interface Turn {
  /** Text shown in the user's bubble. */
  display: string;
  /** Text sent to the server (includes an attached file's content). */
  question: string;
  /** Source filter used. Undefined: use whatever the composer has now. */
  scopeIds?: string[];
}

interface ChatMessage {
  id: string;
  sender: "user" | "corely";
  query?: string;
  text: string;
  sources?: SourceInfo[];
  isStreaming?: boolean;
  /** True once the server has sent the "sources" event (the search step is over). */
  sourcesReceived?: boolean;
  timestamp: string;
  feedback?: "positive" | "negative" | null;
  turn?: Turn;
  /** The server saved this question (so regenerating must remove it first). */
  serverHasTurn?: boolean;
  /** "stopped": the user stopped it. "error": the request or stream failed. */
  status?: "stopped" | "error";
  errorMessage?: string;
  /** Actions Corely proposed in this answer (AI-18); each waits for the asker to confirm. */
  proposals?: ApprovalItem[];
  /** Read-only lookups Corely made while answering. */
  toolActivity?: string[];
}

interface DbMessage {
  id: string;
  sender: string;
  text: string;
  sources: unknown;
  feedback: string | null;
  createdAt: string;
}

export interface PendingPrompt {
  /** Unique per request, so the same question can be sent again later but never twice. */
  id: number;
  text: string;
  /** Limit this question (and the composer after it) to these sources. */
  sourceIds?: string[];
}

// ─── Preset Prompts ───────────────────────────────────────────────────────────

const PRESET_PROMPTS = [
  { icon: <TrendingUp size={16} />, text: "What changed across product teams this week?" },
  { icon: <AlertTriangle size={16} />, text: "Summarize key blockers" },
  { icon: <Smile size={16} />, text: "Show customer sentiment trends" },
  { icon: <Target size={16} />, text: "How did we decide on the new API design?" },
];

// Plain-text files the composer can read in the browser.
const TEXT_FILE_EXTENSIONS = ["txt", "md", "csv", "json"];
const MAX_ATTACHMENT_CHARS = 8000;

// Client-side ids start with this until the server sends the saved message id.
const TEMP_ID_PREFIX = "temp-";

const timeLabel = (d: Date = new Date()) => d.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });

// Composer height limits: about 7 lines on desktop, 5 on phones (24px lines + 8px padding).
const COMPOSER_MAX_DESKTOP = 160;
const COMPOSER_MAX_PHONE = 128;
// Within this many pixels of the end, the thread counts as "at the latest message".
const PINNED_SLACK = 80;
// Show "Jump to latest" once the newest message is this far below the view.
const JUMP_THRESHOLD = 160;

/** Saved messages, as GET /api/chats/[id] returns them, turned into chat messages. */
function toChatMessages(dbMessages: DbMessage[]): ChatMessage[] {
  const transformed: ChatMessage[] = [];
  for (let i = 0; i < dbMessages.length; i++) {
    const msg = dbMessages[i];
    const timestamp = timeLabel(new Date(msg.createdAt));
    if (msg.sender === "corely") {
      const prevMsg = i > 0 ? dbMessages[i - 1] : null;
      const asked = prevMsg && prevMsg.sender === "user" ? prevMsg.text : undefined;
      transformed.push({
        id: msg.id,
        sender: "corely",
        query: asked,
        text: msg.text,
        sources: Array.isArray(msg.sources) ? (msg.sources as SourceInfo[]) : [],
        feedback: msg.feedback === "positive" || msg.feedback === "negative" ? msg.feedback : null,
        timestamp,
        turn: asked ? { display: asked, question: asked } : undefined,
        serverHasTurn: true,
      });
    } else if (msg.sender === "user") {
      transformed.push({ id: msg.id, sender: "user", text: msg.text, timestamp });
    }
  }
  return transformed;
}

function downloadMarkdown(lines: string[], filename: string) {
  const blob = new Blob([lines.join("\n")], { type: "text/markdown" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  a.click();
  URL.revokeObjectURL(url);
}

function sourceLine(src: SourceInfo, i: number) {
  const url = safeHttpUrl(src.url);
  const freshness = src.confidenceLabel ? ` — ${src.confidenceLabel} (${src.confidenceScore ?? ""}%)` : "";
  return `${i + 1}. ${url ? `[${src.title}](${url})` : src.title}${freshness}`;
}

// ─── Thinking State ───────────────────────────────────────────────────────────

type StepState = "done" | "active" | "pending";

function StepIcon({ state }: { state: StepState }) {
  return (
    <span className="ac-step-icon" aria-hidden="true">
      {state === "done" ? (
        <Check size={12} strokeWidth={3} />
      ) : state === "active" ? (
        <Loader2 size={16} className="animate-spin" />
      ) : (
        <span className="ac-step-dot" />
      )}
    </span>
  );
}

// Steps follow real stream events: "searching" until the sources event
// arrives, then "writing" until the first words of the answer arrive.
function ThinkingState({ sources, sourcesReceived }: { sources?: SourceInfo[]; sourcesReceived?: boolean }) {
  const count = sources?.length ?? 0;
  const searchStep: StepState = sourcesReceived ? "done" : "active";
  const writeStep: StepState = sourcesReceived ? "active" : "pending";
  const searchDoneLabel = count > 0 ? `Found ${count} source${count === 1 ? "" : "s"}` : "Searched your knowledge";

  return (
    <div className="ac-thinking">
      <div className="ac-steps">
        <motion.div
          className={`ac-step is-${searchStep}`}
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          transition={{ duration: 0.15 }}
        >
          <StepIcon state={searchStep} />
          {searchStep === "active"
            ? <TextShimmer>Searching your knowledge…</TextShimmer>
            : <span>{searchDoneLabel}</span>}
        </motion.div>

        <motion.div
          className={`ac-step is-${writeStep}`}
          initial={{ opacity: 0 }}
          animate={{ opacity: sourcesReceived ? 1 : 0.5 }}
          transition={{ duration: 0.15 }}
        >
          <StepIcon state={writeStep} />
          {writeStep === "active" ? <TextShimmer>Writing the answer…</TextShimmer> : <span>Writing the answer…</span>}
        </motion.div>
      </div>

      <div className="ac-thinking-lines" aria-hidden="true">
        <div className="ui-skeleton ac-skel-90" />
        <div className="ui-skeleton ac-skel-75" />
      </div>
    </div>
  );
}

// ─── Props ────────────────────────────────────────────────────────────────────

interface AskMainProps {
  activeSessionId: string | null;
  setActiveSessionId: (id: string | null) => void;
  /** Called when the conversation list should refresh (new session, new answer). */
  onNewMessage: () => void;
  /** A question to send once in a new conversation (from a "?q=" link). */
  pendingPrompt: PendingPrompt | null;
  onPromptConsumed: () => void;
  /** Whether the context panel (or, on small screens, the drawer) is showing. */
  contextOpen?: boolean;
  onToggleContext?: () => void;
  /** True on small screens, where the context panel opens as a drawer. */
  contextIsDrawer?: boolean;
  /** Bumped by the page to start a new, empty conversation (for example from "?new=1"). */
  newChatRequest?: number;
}

// ─── Main Component ───────────────────────────────────────────────────────────

export default function AskMain({
  activeSessionId,
  setActiveSessionId,
  onNewMessage,
  pendingPrompt,
  onPromptConsumed,
  contextOpen = true,
  onToggleContext,
  contextIsDrawer = false,
  newChatRequest = 0,
}: AskMainProps) {
  // Phones and small tablets: the page scrolls as a whole and the composer is docked at the bottom.
  const isCompact = useIsCompact();
  const [query, setQuery] = useState("");
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [historyLoading, setHistoryLoading] = useState(false);
  const [historyError, setHistoryError] = useState<string | null>(null);
  const [historyReload, setHistoryReload] = useState(0);
  // True while a question is being answered.
  const [busy, setBusy] = useState(false);

  // ── Source filter ────────────────────────────────────────────────────────────
  const [scope, setScope] = useState<ScopeSource[]>([]);
  const [scopeDialogOpen, setScopeDialogOpen] = useState(false);

  // ── File attachment ──────────────────────────────────────────────────────────
  const [attachedFile, setAttachedFile] = useState<{ name: string; content: string } | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  // ── Per-message copy state ─────────────────────────────────────────────────
  const [copiedMessageId, setCopiedMessageId] = useState<string | null>(null);

  const mainRef = useRef<HTMLDivElement | null>(null);
  const threadScrollRef = useRef<HTMLDivElement | null>(null);
  const threadInnerRef = useRef<HTMLDivElement | null>(null);
  const composerRef = useRef<HTMLFormElement | null>(null);
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);
  const skipNextFetchRef = useRef(false);

  // Refs read by the streaming code, which outlives the render that started it.
  const busyRef = useRef(false);
  const abortRef = useRef<AbortController | null>(null);
  const runIdRef = useRef(0);
  const streamingSessionRef = useRef<string | null>(null);
  const activeSessionIdRef = useRef(activeSessionId);
  const scopeRef = useRef<ScopeSource[]>(scope);
  const consumedPromptRef = useRef<number | null>(null);

  useEffect(() => {
    activeSessionIdRef.current = activeSessionId;
  }, [activeSessionId]);
  useEffect(() => {
    scopeRef.current = scope;
  }, [scope]);

  // ─── Stop the answer being written ────────────────────────────────────────
  const stopGenerating = useCallback(() => {
    abortRef.current?.abort();
  }, []);

  // Stop streaming when the page goes away.
  useEffect(() => () => abortRef.current?.abort(), []);

  // ─── Load message history ─────────────────────────────────────────────────
  useEffect(() => {
    // Switching to another conversation stops an answer still being written here.
    if (busyRef.current && streamingSessionRef.current !== activeSessionId) {
      abortRef.current?.abort();
    }

    setHistoryError(null);
    if (!activeSessionId) {
      setMessages([]);
      return;
    }

    if (skipNextFetchRef.current) {
      skipNextFetchRef.current = false;
      return;
    }

    let cancelled = false;
    const fetchSessionMessages = async () => {
      setHistoryLoading(true);
      setMessages([]);
      try {
        const data = await apiFetch<{ messages?: DbMessage[] }>(`/api/chats/${activeSessionId}`);
        if (cancelled) return;

        const loaded = toChatMessages(data.messages || []);
        setMessages(loaded);
        // Proposal cards made in this conversation (AI-18) come back from the approvals API.
        const answerIds = loaded.filter((m) => m.sender === "corely").map((m) => m.id).slice(-50);
        if (answerIds.length > 0) {
          apiFetch<{ approvals: ApprovalItem[] }>(`/api/approvals?status=all&messageIds=${answerIds.join(",")}`)
            .then(({ approvals }) => {
              if (cancelled || approvals.length === 0) return;
              setMessages((prev) =>
                prev.map((m) => {
                  const mine = approvals.filter((a) => a.chatMessageId === m.id);
                  return mine.length ? { ...m, proposals: mine.reverse() } : m;
                })
              );
            })
            .catch(() => undefined);
        }
      } catch (err) {
        if (cancelled) return;
        if (err instanceof ApiError && err.status === 404) {
          // For example a shared link to a conversation from another workspace.
          toast.error("That conversation could not be found. It may have been deleted.");
          setActiveSessionId(null);
          return;
        }
        setHistoryError(errorMessage(err, "Couldn't load this conversation."));
      } finally {
        if (!cancelled) setHistoryLoading(false);
      }
    };

    void fetchSessionMessages();
    return () => {
      cancelled = true;
    };
  }, [activeSessionId, setActiveSessionId, historyReload]);

  // ─── Pull to refresh (phones): reload the open conversation unless an answer is being written ──
  useRefreshHandler(async () => {
    const id = activeSessionIdRef.current;
    if (!id || busyRef.current) return;
    try {
      const data = await apiFetch<{ messages?: DbMessage[] }>(`/api/chats/${id}`);
      if (activeSessionIdRef.current === id && !busyRef.current) setMessages(toChatMessages(data.messages || []));
    } catch (err) {
      toast.error(`Couldn't refresh this conversation. ${errorMessage(err)}`);
    }
  });

  // ─── Auto scroll ────────────────────────────────────────────────────────────
  // Follow the newest message (also while it streams in) as long as the person is at the end
  // of the thread. Once they scroll up to read, stay put and offer "Jump to latest" instead.
  // Desktop scrolls the thread box; phones scroll the whole page.
  const pinnedRef = useRef(true);
  const [showJump, setShowJump] = useState(false);
  const isCompactRef = useRef(isCompact);
  const hasMessagesRef = useRef(false);
  useEffect(() => {
    isCompactRef.current = isCompact;
  }, [isCompact]);
  useEffect(() => {
    hasMessagesRef.current = messages.length > 0;
  }, [messages.length]);

  const getScroller = useCallback((): HTMLElement | null => {
    if (isCompactRef.current) return (document.scrollingElement as HTMLElement | null) ?? document.documentElement;
    return threadScrollRef.current;
  }, []);

  const scrollToLatest = useCallback(
    (smooth = false) => {
      const el = getScroller();
      if (!el) return;
      const reduce = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
      el.scrollTo({ top: el.scrollHeight, behavior: smooth && !reduce ? "smooth" : "auto" });
    },
    [getScroller]
  );

  // Track whether the person is at the end of the thread.
  useEffect(() => {
    const target: HTMLElement | Window | null = isCompact ? window : threadScrollRef.current;
    if (!target) return;
    const onScroll = () => {
      const el = getScroller();
      if (!el) return;
      const distance = el.scrollHeight - el.scrollTop - el.clientHeight;
      pinnedRef.current = distance < PINNED_SLACK;
      setShowJump(hasMessagesRef.current && distance > JUMP_THRESHOLD);
    };
    onScroll();
    target.addEventListener("scroll", onScroll, { passive: true });
    return () => target.removeEventListener("scroll", onScroll);
  }, [isCompact, getScroller]);

  // Opening another conversation (or a new one) starts at its latest message.
  useEffect(() => {
    pinnedRef.current = true;
    setShowJump(false);
  }, [activeSessionId]);

  // New text, a new message, or the thread growing for any other reason (sources, a resize,
  // the phone keyboard opening): keep the latest message in view while pinned.
  useEffect(() => {
    if (pinnedRef.current && messages.length > 0) scrollToLatest();
  }, [messages, scrollToLatest]);
  useEffect(() => {
    const inner = threadInnerRef.current;
    if (!inner) return;
    const follow = () => {
      if (pinnedRef.current && hasMessagesRef.current) scrollToLatest();
    };
    const ro = new ResizeObserver(follow);
    ro.observe(inner);
    // On phones the page grows for other reasons too (the keyboard closing gives back the tab bar's space).
    ro.observe(document.body);
    window.addEventListener("resize", follow);
    return () => {
      ro.disconnect();
      window.removeEventListener("resize", follow);
    };
  }, [scrollToLatest]);

  const jumpToLatest = () => {
    pinnedRef.current = true;
    setShowJump(false);
    scrollToLatest(true);
  };

  // ─── Composer height (phones pad the thread so the docked composer never hides the last answer) ──
  useEffect(() => {
    const form = composerRef.current;
    const main = mainRef.current;
    if (!form || !main) return;
    const ro = new ResizeObserver(() => {
      main.style.setProperty("--ac-composer-h", `${Math.ceil(form.getBoundingClientRect().height)}px`);
    });
    ro.observe(form);
    return () => ro.disconnect();
  }, []);

  // ─── Auto resize textarea ───────────────────────────────────────────────────
  useEffect(() => {
    if (textareaRef.current) {
      const max = isCompact ? COMPOSER_MAX_PHONE : COMPOSER_MAX_DESKTOP;
      textareaRef.current.style.height = "auto";
      textareaRef.current.style.height = `${Math.min(textareaRef.current.scrollHeight, max)}px`;
    }
  }, [query, isCompact]);

  // ─── Ask a question and stream the answer ──────────────────────────────────
  const send = useCallback(
    async (turn: Turn) => {
      if (busyRef.current) return;
      busyRef.current = true;
      setBusy(true);
      const runId = ++runIdRef.current;
      const controller = new AbortController();
      abortRef.current = controller;

      const scopeIds = turn.scopeIds ?? scopeRef.current.map((s) => s.id);
      const fullTurn: Turn = { ...turn, scopeIds };
      const timestamp = timeLabel();
      const stamp = Date.now();
      // Asking always brings the new question into view.
      pinnedRef.current = true;
      setShowJump(false);

      // Swapped for the saved message id when the server sends "message_id".
      let corelyMsgId = `${TEMP_ID_PREFIX}corely-${stamp}`;
      setMessages((prev) => [
        ...prev,
        { id: `${TEMP_ID_PREFIX}user-${stamp}`, sender: "user", text: turn.display, timestamp },
        {
          id: corelyMsgId,
          sender: "corely",
          query: turn.display,
          text: "",
          sources: [],
          isStreaming: true,
          timestamp,
          turn: fullTurn,
        },
      ]);

      const patch = (fn: (m: ChatMessage) => ChatMessage) => {
        const id = corelyMsgId;
        setMessages((prev) => prev.map((m) => (m.id === id ? fn(m) : m)));
      };

      let streamError: string | null = null;
      try {
        const sessionId = activeSessionIdRef.current;
        streamingSessionRef.current = sessionId;

        // Without a conversation the server creates one with the question (newSession) and
        // announces it with a "session" event, so a refused question leaves no empty chat.
        const response = await fetch("/api/ask", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            question: turn.question,
            ...(sessionId ? { sessionId } : { newSession: true, title: turn.display }),
            ...(scopeIds.length > 0 ? { sourceIds: scopeIds } : {}),
          }),
          signal: controller.signal,
        });

        if (!response.ok || !response.body) {
          if (response.status === 429) throw new Error("You're asking too quickly. Wait a moment, then try again.");
          if (response.status === 401) throw new Error("Your session has ended. Sign in again to continue.");
          if (response.status === 402) {
            const body = (await response.json().catch(() => null)) as { error?: string } | null;
            throw new Error(
              body?.error ||
                "This workspace has used its monthly AI budget. An admin can raise the limit in Settings → AI; it resets on the 1st."
            );
          }
          const body = (await response.json().catch(() => null)) as { error?: string } | null;
          throw new Error(body?.error && response.status < 500 ? body.error : "Corely couldn't answer right now. Try again in a moment.");
        }
        // The server saved the question before it started streaming.
        patch((m) => ({ ...m, serverHasTurn: true }));

        const reader = response.body.getReader();
        const decoder = new TextDecoder();
        let buffer = "";

        while (true) {
          const { done, value } = await reader.read();
          if (done) break;

          buffer += decoder.decode(value, { stream: true });
          const events = buffer.split("\n\n");
          buffer = events.pop() ?? "";

          for (const line of events) {
            if (!line.startsWith("data: ")) continue;
            const dataStr = line.slice(6).trim();
            if (dataStr === "[DONE]") continue;
            let parsed: {
              type: "session" | "sources" | "text" | "citations" | "no_knowledge" | "error" | "message_id" | "action_proposal" | "tool_activity";
              sources?: SourceInfo[];
              proposal?: ApprovalItem;
              label?: string;
              text?: string;
              message?: string;
              id?: string;
            };
            try {
              parsed = JSON.parse(dataStr);
            } catch {
              continue;
            }
            if (parsed.type === "session" && parsed.id) {
              // The server created the conversation for this question.
              const newId = parsed.id;
              streamingSessionRef.current = newId;
              skipNextFetchRef.current = true;
              activeSessionIdRef.current = newId;
              setActiveSessionId(newId);
              onNewMessage();
            } else if (parsed.type === "citations") {
              // The checked answer: citation markers that point at no source are removed.
              // It is what was saved, so the screen matches the conversation after a reload.
              if (typeof parsed.text === "string" && parsed.text) {
                const verified = parsed.text;
                patch((m) => ({ ...m, text: verified }));
              }
            } else if (parsed.type === "sources") {
              patch((m) => ({ ...m, sources: parsed.sources ?? [], sourcesReceived: true }));
            } else if (parsed.type === "message_id" && parsed.id) {
              // Use the saved id so feedback reaches the real message.
              const savedId = parsed.id;
              patch((m) => ({ ...m, id: savedId }));
              corelyMsgId = savedId;
            } else if (parsed.type === "action_proposal" && parsed.proposal) {
              const proposal = parsed.proposal;
              patch((m) => ({ ...m, proposals: [...(m.proposals ?? []), proposal] }));
              void refreshPendingApprovals();
            } else if (parsed.type === "tool_activity" && parsed.label) {
              const label = parsed.label;
              patch((m) => ({ ...m, toolActivity: [...(m.toolActivity ?? []), label] }));
            } else if (parsed.type === "no_knowledge") {
              patch((m) => ({ ...m, text: parsed.text ?? "" }));
            } else if (parsed.type === "error") {
              streamError = parsed.message ?? "Corely could not finish this answer.";
            } else if (parsed.type === "text") {
              const chunk = parsed.text ?? "";
              patch((m) => ({ ...m, text: m.text + chunk }));
            }
          }
        }

        patch((m) => {
          if (streamError) return { ...m, isStreaming: false, status: "error", errorMessage: streamError };
          if (!m.text) return { ...m, isStreaming: false, status: "error", errorMessage: "No answer came back. Try again." };
          return { ...m, isStreaming: false };
        });
        onNewMessage();
      } catch (err) {
        if (controller.signal.aborted) {
          patch((m) => ({ ...m, isStreaming: false, status: "stopped" }));
        } else {
          console.error("Ask Corely request failed:", err);
          patch((m) => ({
            ...m,
            isStreaming: false,
            status: "error",
            errorMessage: errorMessage(err, "Corely couldn't answer right now. Try again in a moment."),
          }));
        }
      } finally {
        if (runIdRef.current === runId) {
          busyRef.current = false;
          abortRef.current = null;
          streamingSessionRef.current = null;
          setBusy(false);
        }
      }
    },
    [onNewMessage, setActiveSessionId]
  );

  // ─── Regenerate / retry the last answer ────────────────────────────────────
  const regenerate = useCallback(
    async (msg: ChatMessage) => {
      if (busyRef.current || !msg.turn) return;
      const sessionId = activeSessionIdRef.current;
      // Remove the saved question and answer first, so the old answer is not kept
      // in the conversation or fed back into the new one.
      if (msg.serverHasTurn && sessionId) {
        try {
          await apiFetch(`/api/chats/${sessionId}/messages/last-turn`, { method: "DELETE" });
        } catch (err) {
          toast.error(`Couldn't regenerate the answer. ${errorMessage(err)}`);
          return;
        }
      }
      setMessages((prev) => {
        const idx = prev.findIndex((m) => m.id === msg.id);
        if (idx < 0) return prev;
        const start = idx > 0 && prev[idx - 1].sender === "user" ? idx - 1 : idx;
        return prev.slice(0, start);
      });
      void send(msg.turn);
    },
    [send]
  );

  // ─── "?q=" question from a link: send it once ──────────────────────────────
  useEffect(() => {
    if (!pendingPrompt || consumedPromptRef.current === pendingPrompt.id) return;
    // The ref (not state) guards against React running this effect twice in development.
    consumedPromptRef.current = pendingPrompt.id;
    onPromptConsumed();
    if (busyRef.current) {
      // A link opened mid-answer: stop that answer, then ask in the new conversation.
      abortRef.current?.abort();
      busyRef.current = false;
    }
    const sourceIds = pendingPrompt.sourceIds;
    void send({ display: pendingPrompt.text, question: pendingPrompt.text, ...(sourceIds ? { scopeIds: sourceIds } : {}) });
    if (sourceIds) {
      // Show the filter in the composer so follow-up questions stay on the same sources.
      // Ids the user can't read are left out by /api/sources (and ignored by /api/ask).
      apiFetch<{ sources: ScopeSource[] }>("/api/sources")
        .then(({ sources }) => {
          const picked = sources.filter((s) => sourceIds.includes(s.id));
          if (picked.length) setScope(picked);
        })
        .catch(() => {});
    }
  }, [pendingPrompt, onPromptConsumed, send]);

  // ─── File Attachment ─────────────────────────────────────────────────────────
  const handleFileSelect = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;

    // readAsText only works for plain-text files. PDF and Word files go through Sources.
    const ext = file.name.split(".").pop()?.toLowerCase() ?? "";
    if (!TEXT_FILE_EXTENSIONS.includes(ext)) {
      toast.error("Only .txt, .md, .csv or .json files can be attached. Upload PDF or Word files in Sources.");
      if (fileInputRef.current) fileInputRef.current.value = "";
      return;
    }

    const reader = new FileReader();
    reader.onload = (ev) => {
      const content = ev.target?.result as string;
      setAttachedFile({ name: file.name, content: content.slice(0, MAX_ATTACHMENT_CHARS) });
      if (content.length > MAX_ATTACHMENT_CHARS) {
        toast(`Only the first ${MAX_ATTACHMENT_CHARS.toLocaleString()} characters of ${file.name} will be used.`);
      }
    };
    reader.onerror = () => toast.error(`Couldn't read ${file.name}.`);
    reader.readAsText(file);
    // Reset input so same file can be reselected
    if (fileInputRef.current) fileInputRef.current.value = "";
  };

  // ─── Copy with success flash ─────────────────────────────────────────────────
  const handleCopy = (text: string, messageId: string) => {
    navigator.clipboard.writeText(text).then(
      () => {
        setCopiedMessageId(messageId);
        setTimeout(() => setCopiedMessageId(null), 2000);
      },
      () => toast.error("Couldn't copy the answer. Select the text and copy it instead.")
    );
  };

  // ─── Share ────────────────────────────────────────────────────────────────────
  // The link opens this conversation for anyone signed in to the same workspace.
  const handleShare = () => {
    if (!activeSessionId) {
      toast("Nothing to share yet.");
      return;
    }
    const link = `${window.location.origin}/dashboard/ask-corely?session=${encodeURIComponent(activeSessionId)}`;
    navigator.clipboard.writeText(link).then(
      () => toast.success("Link copied. People in your workspace can open this conversation."),
      () => toast.error("Couldn't copy the link."),
    );
  };

  // ─── Export conversation as Markdown ──────────────────────────────────────────
  const handleExport = () => {
    if (messages.length === 0) {
      toast("No conversation to export.");
      return;
    }
    const lines: string[] = ["# Corely conversation", `_Exported: ${new Date().toLocaleString()}_`, ""];
    messages.forEach((msg) => {
      if (msg.sender === "user") {
        lines.push(`## You (${msg.timestamp})`, msg.text, "");
      } else {
        lines.push(`## Corely (${msg.timestamp})`, msg.text);
        if (msg.sources && msg.sources.length > 0) {
          lines.push("", "**Sources:**", ...msg.sources.map(sourceLine));
        }
        lines.push("");
      }
    });
    downloadMarkdown(lines, `corely-conversation-${Date.now()}.md`);
    toast.success("Conversation exported as Markdown.");
  };

  // ─── Export one answer (question, answer and sources) as Markdown ────────────
  const handleExportMessage = (msg: ChatMessage) => {
    const lines: string[] = ["# Corely answer", `_Exported: ${new Date().toLocaleString()}_`, ""];
    if (msg.query) lines.push("## Question", msg.query, "");
    lines.push(`## Answer (${msg.timestamp})`, msg.text, "");
    if (msg.sources && msg.sources.length > 0) {
      lines.push("## Sources", ...msg.sources.map(sourceLine), "");
    }
    downloadMarkdown(lines, `corely-answer-${Date.now()}.md`);
    toast.success("Answer exported as Markdown.");
  };

  // ─── Save to Memory ──────────────────────────────────────────────────────────
  const handleSaveToMemory = async (msg: ChatMessage) => {
    try {
      const title = msg.query
        ? `AI Answer: ${msg.query.slice(0, 60)}${msg.query.length > 60 ? "..." : ""}`
        : "Corely AI Response";
      await apiFetch("/api/memory", {
        method: "POST",
        json: {
          title,
          content: msg.text.slice(0, 2000),
          category: "insight",
          badges: ["Corely AI", "Chat Export"],
          sourceName: "Corely AI",
        },
      });
      toast.success("Saved to workspace memory.");
    } catch (err) {
      toast.error(`Couldn't save to memory. ${errorMessage(err)}`);
    }
  };

  // ─── Feedback ─────────────────────────────────────────────────────────────────
  const handleFeedback = async (messageId: string, feedbackType: "positive" | "negative") => {
    if (!activeSessionId || messageId.startsWith(TEMP_ID_PREFIX)) return;

    const targetMsg = messages.find((m) => m.id === messageId);
    const previousFeedback = targetMsg?.feedback ?? null;
    const newFeedback = previousFeedback === feedbackType ? null : feedbackType;

    // Optimistic update
    setMessages((prev) => prev.map((msg) => (msg.id === messageId ? { ...msg, feedback: newFeedback } : msg)));

    try {
      await apiFetch(`/api/chats/${activeSessionId}/messages/${messageId}/feedback`, {
        method: "POST",
        json: { feedback: newFeedback },
      });
      if (newFeedback === "positive") toast.success("Marked as helpful. Thanks for the feedback.");
      else if (newFeedback === "negative") toast.success("Marked as not helpful. Thanks for the feedback.");
      else toast("Feedback removed.");
    } catch (err) {
      // Put the thumbs back the way they were, since nothing was saved.
      setMessages((prev) => prev.map((msg) => (msg.id === messageId ? { ...msg, feedback: previousFeedback } : msg)));
      toast.error(`Couldn't save your feedback. ${errorMessage(err)}`);
    }
  };

  // ─── Composer ─────────────────────────────────────────────────────────────────
  const handleSubmit = (e?: React.FormEvent) => {
    e?.preventDefault();
    const promptText = query.trim();
    if (!promptText || busyRef.current) return;

    const question = attachedFile
      ? `[Attached file: ${attachedFile.name}]\n\n${attachedFile.content}\n\n---\n\nUser question: ${promptText}`
      : promptText;

    setQuery("");
    setAttachedFile(null);
    void send({ display: promptText, question });
  };

  // Enter sends, Shift+Enter adds a new line (and never while an IME is composing).
  // On phones the keyboard's return key adds a new line, like other chat apps; the send button sends.
  const handleKeyDown = (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
    if (isCompact && window.matchMedia("(pointer: coarse)").matches) return;
    if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
      e.preventDefault();
      handleSubmit();
    }
  };

  // On phones the composer is not focused, so the keyboard doesn't cover the suggestions.
  const startNewConversation = useCallback(
    (focus: boolean) => {
      stopGenerating();
      setActiveSessionId(null);
      if (focus) textareaRef.current?.focus();
    },
    [stopGenerating, setActiveSessionId]
  );

  // The page asks for a new conversation ("?new=1", or the history sheet's button).
  const handledNewChatRef = useRef(newChatRequest);
  useEffect(() => {
    if (newChatRequest === handledNewChatRef.current) return;
    handledNewChatRef.current = newChatRequest;
    startNewConversation(!window.matchMedia(COMPACT_QUERY).matches);
  }, [newChatRequest, startNewConversation]);

  const lastMessageId = messages[messages.length - 1]?.id;

  // ─── Render ────────────────────────────────────────────────────────────────────

  return (
    // "ac-main" uses display: contents, so the header, thread and composer
    // below sit straight in the page grid set up in ask-corely.css.
    <div className="ac-main" ref={mainRef}>
      {/* Phones: history and "new conversation" live in the top bar. */}
      {contextIsDrawer && onToggleContext && (
        <TopBarActions>
          <button
            type="button"
            className="mtb-icon-btn press"
            onClick={onToggleContext}
            aria-haspopup="dialog"
            aria-expanded={contextOpen}
            aria-label="Conversation history"
          >
            <History size={20} />
          </button>
          <button
            type="button"
            className="mtb-icon-btn press"
            onClick={() => startNewConversation(false)}
            aria-label="New conversation"
          >
            <SquarePen size={20} />
          </button>
        </TopBarActions>
      )}

      {/* Hidden file input */}
      <input
        ref={fileInputRef}
        type="file"
        accept=".txt,.md,.csv,.json"
        className="ac-hidden-input"
        tabIndex={-1}
        aria-hidden="true"
        onChange={handleFileSelect}
      />

      <PageHeader
        className="ac-header"
        title="Ask Corely"
        subtitle="Your AI partner for company intelligence."
        actions={
          <>
            {messages.length > 0 && (
              <button
                type="button"
                className="ui-btn ui-btn--secondary"
                onClick={handleExport}
                title="Export conversation as Markdown"
              >
                <Download size={16} />
                Export
              </button>
            )}
            {/* Wide screens: the panel holds the conversation list and its own "New" button.
                These two only appear while the panel is hidden, so neither is ever lost. */}
            {onToggleContext && !contextIsDrawer && !contextOpen && (
              <>
                <button
                  type="button"
                  className="ui-icon-btn"
                  onClick={() => startNewConversation(true)}
                  aria-label="New conversation"
                  title="New conversation"
                >
                  <SquarePen size={18} />
                </button>
                <button
                  type="button"
                  className="ui-icon-btn ac-context-toggle"
                  onClick={onToggleContext}
                  aria-pressed={false}
                  aria-label="Show panel"
                  title="Show panel"
                >
                  <PanelRightOpen size={18} />
                </button>
              </>
            )}
          </>
        }
      />

      {/* Chat thread */}
      <div className="ac-thread">
        <div ref={threadScrollRef} className="ac-thread-scroll" data-lenis-prevent onWheel={(e) => e.stopPropagation()}>
          <div ref={threadInnerRef} className="ac-thread-inner">
            {messages.map((msg) => {
              if (msg.sender === "user") {
                return (
                  <div key={msg.id} className="ac-msg-user">
                    <div className="ac-user-bubble">{msg.text}</div>
                    <span className="type-caption ac-msg-time">{msg.timestamp}</span>
                  </div>
                );
              }

              const isLast = msg.id === lastMessageId;
              const sources = msg.sources ?? [];
              const scopedCount = msg.turn?.scopeIds?.length ?? 0;
              const canFeedback = !msg.status && !msg.id.startsWith(TEMP_ID_PREFIX);

              return (
                <article key={msg.id} className="ac-response-card" aria-label={msg.query ? `Answer to: ${msg.query}` : "Corely answer"}>
                  <span className="ac-avatar" aria-hidden="true">
                    <CorelyLogo size={18} />
                  </span>

                  <div className="ac-response-body">
                    <div className="ac-response-header">
                      <span className="ac-response-title">Corely</span>
                      <span className="type-caption">{msg.timestamp}</span>
                      {scopedCount > 0 && (
                        <span className="ui-badge" title="This answer only searched the sources you picked">
                          {scopedCount} source{scopedCount === 1 ? "" : "s"} searched
                        </span>
                      )}
                    </div>

                    {/* The newest answer is a live region, announced once it finishes. */}
                    <div
                      className="ac-response-context"
                      aria-live={isLast ? "polite" : undefined}
                      aria-busy={isLast ? !!msg.isStreaming : undefined}
                    >
                      {msg.text ? (
                        <MarkdownAnswer text={msg.text} sources={sources} />
                      ) : msg.isStreaming ? (
                        <ThinkingState sources={msg.sources} sourcesReceived={msg.sourcesReceived} />
                      ) : null}

                      {msg.sender === "corely" && msg.toolActivity && <ToolActivity lines={msg.toolActivity} />}
                      {msg.sender === "corely" &&
                        (msg.proposals ?? []).map((p) => (
                          <ActionProposalCard
                            key={p.id}
                            proposal={p}
                            onChange={(next) =>
                              setMessages((prev) =>
                                prev.map((m) => (m.id === msg.id ? { ...m, proposals: (m.proposals ?? []).map((x) => (x.id === next.id ? next : x)) } : m))
                              )
                            }
                          />
                        ))}

                      {msg.status === "stopped" && (
                        <p className="type-caption ac-stopped-note">
                          {msg.text ? "You stopped this answer before it finished." : "You stopped this answer before it started."}
                        </p>
                      )}
                      {msg.status === "error" && (
                        <ErrorState
                          compact
                          className="ac-answer-error"
                          title="Corely couldn't finish this answer"
                          message={msg.errorMessage}
                          onRetry={isLast && !busy && msg.turn ? () => void regenerate(msg) : undefined}
                        />
                      )}
                    </div>

                    {sources.length > 0 && (
                      <div className="ac-r-source-wrap">
                        <span className="ac-r-source-label">
                          Sources
                          <span className="ui-badge">{sources.length}</span>
                        </span>
                        <div className="ac-source-grid">
                          {sources.map((src, i) => (
                            <Citation key={`${src.documentId ?? src.title}-${i}`} index={i + 1} source={src} variant="card" />
                          ))}
                        </div>
                      </div>
                    )}

                    {!msg.isStreaming && (msg.text || msg.status === "stopped") && (
                      <div className="ac-response-footer">
                        <div className="ac-footer-actions">
                          {msg.text && (
                            <>
                              <button
                                type="button"
                                className={`ui-btn ui-btn--ghost ui-btn--sm ac-action-btn${copiedMessageId === msg.id ? " is-copied" : ""}`}
                                onClick={() => handleCopy(msg.text, msg.id)}
                                aria-label={copiedMessageId === msg.id ? "Copied" : "Copy answer"}
                              >
                                {copiedMessageId === msg.id ? (
                                  <><Check size={16} /> <span className="ac-action-label">Copied</span></>
                                ) : (
                                  <><Copy size={16} /> <span className="ac-action-label">Copy</span></>
                                )}
                              </button>
                              <button
                                type="button"
                                className="ui-btn ui-btn--ghost ui-btn--sm ac-action-btn"
                                onClick={handleShare}
                                aria-label="Share conversation link"
                              >
                                <Share2 size={16} /> <span className="ac-action-label">Share</span>
                              </button>
                              <button
                                type="button"
                                className="ui-btn ui-btn--ghost ui-btn--sm ac-action-btn"
                                onClick={() => void handleSaveToMemory(msg)}
                                aria-label="Save to memory"
                              >
                                <BookmarkPlus size={16} /> <span className="ac-action-label">Save to memory</span>
                              </button>
                              <button
                                type="button"
                                className="ui-btn ui-btn--ghost ui-btn--sm ac-action-btn"
                                onClick={() => handleExportMessage(msg)}
                                title="Export this question, answer and sources as Markdown"
                                aria-label="Export answer as Markdown"
                              >
                                <Download size={16} /> <span className="ac-action-label">Export</span>
                              </button>
                            </>
                          )}
                          {isLast && msg.turn && msg.status !== "error" && (
                            <button
                              type="button"
                              className="ui-btn ui-btn--ghost ui-btn--sm ac-action-btn"
                              onClick={() => void regenerate(msg)}
                              disabled={busy}
                              title="Ask the same question again and replace this answer"
                              aria-label="Regenerate answer"
                            >
                              <RotateCcw size={16} /> <span className="ac-action-label">Regenerate</span>
                            </button>
                          )}
                        </div>

                        {canFeedback && (
                          <div className="ac-feedback" role="group" aria-label="Was this answer helpful?">
                            <span className="type-caption ac-feedback-label" aria-hidden="true">Was this helpful?</span>
                            <button
                              type="button"
                              className="ui-icon-btn ui-icon-btn--sm ac-feedback-btn"
                              aria-label="Helpful"
                              aria-pressed={msg.feedback === "positive"}
                              title={msg.feedback === "positive" ? "Remove your rating" : "Mark as helpful"}
                              onClick={() => void handleFeedback(msg.id, "positive")}
                            >
                              <ThumbsUp size={16} fill={msg.feedback === "positive" ? "currentColor" : "none"} />
                            </button>
                            <button
                              type="button"
                              className="ui-icon-btn ui-icon-btn--sm ac-feedback-btn"
                              aria-label="Not helpful"
                              aria-pressed={msg.feedback === "negative"}
                              title={msg.feedback === "negative" ? "Remove your rating" : "Mark as not helpful"}
                              onClick={() => void handleFeedback(msg.id, "negative")}
                            >
                              <ThumbsDown size={16} fill={msg.feedback === "negative" ? "currentColor" : "none"} />
                            </button>
                          </div>
                        )}
                      </div>
                    )}
                  </div>
                </article>
              );
            })}

            {/* Placeholder while an old conversation loads */}
            {messages.length === 0 && historyLoading && (
              <div className="ac-history-loading" aria-busy="true" aria-label="Loading conversation">
                <div className="ui-skeleton ac-skel-bubble" />
                <div className="ui-skeleton ac-skel-85" />
                <div className="ui-skeleton ac-skel-70" />
                <div className="ui-skeleton ac-skel-50" />
              </div>
            )}

            {/* The conversation failed to load: say so (not the empty state) and offer a retry. */}
            {messages.length === 0 && !historyLoading && historyError && (
              <ErrorState
                title="Couldn't load this conversation"
                message={historyError}
                onRetry={() => setHistoryReload((n) => n + 1)}
              />
            )}

            {/* Empty state with preset prompts */}
            {messages.length === 0 && !historyLoading && !historyError && (
              <div className="ui-empty ac-empty">
                <AuroraBackground variant="both" focus="center" className="ac-empty-aurora" />
                <span className="ui-icon-well ui-icon-well--lg ui-icon-well--accent ac-empty-icon">
                  <Sparkles />
                </span>
                {/* Phones open with a large page title instead of the page header. */}
                <h1 className="ac-empty-title">Ask Corely</h1>
                <h2 className="type-heading ac-empty-heading">
                  Ask anything about <GradientText>your company</GradientText>
                </h2>
                <p className="type-subtitle ui-empty__text">
                  Corely searches your connected sources and answers with citations you can check.
                </p>
                <p className="ac-prompts-label" aria-hidden="true">Try asking</p>
                <div className="ac-prompts-grid" role="group" aria-label="Suggested questions">
                  {PRESET_PROMPTS.map((p) => (
                    <button
                      key={p.text}
                      type="button"
                      className="ac-prompt-card fx-spotlight"
                      onPointerMove={trackSpotlight}
                      onClick={() => void send({ display: p.text, question: p.text })}
                      disabled={busy}
                    >
                      <span className="ac-prompt-icon">{p.icon}</span>
                      <span className="ac-prompt-text">{p.text}</span>
                      <ChevronRight size={18} className="ac-prompt-chevron" aria-hidden="true" />
                    </button>
                  ))}
                </div>
              </div>
            )}

          </div>
        </div>

        {showJump && (
          <button type="button" className="ac-jump nav-follow press" onClick={jumpToLatest}>
            <ArrowDown size={16} aria-hidden="true" />
            Jump to latest
          </button>
        )}
      </div>

      {/* Composer */}
      <form ref={composerRef} onSubmit={handleSubmit} className="ac-composer-form nav-follow">
        <div className="ac-input-wrapper">
          <AnimatePresence>
            {/* Phones show the source filter only as the compact chip below. */}
            {(attachedFile || (scope.length > 0 && !isCompact)) && (
              <motion.div
                className="ac-input-chips"
                initial={{ opacity: 0, height: 0 }}
                animate={{ opacity: 1, height: "auto" }}
                exit={{ opacity: 0, height: 0 }}
                transition={{ duration: 0.15 }}
              >
                <div className="ac-input-chips-inner">
                  {attachedFile && (
                    <span className="ac-chip">
                      <FileText size={12} />
                      <span className="ac-chip-label">{attachedFile.name}</span>
                      <button
                        type="button"
                        className="ac-chip-remove"
                        aria-label={`Remove attached file ${attachedFile.name}`}
                        onClick={() => setAttachedFile(null)}
                      >
                        <X size={12} />
                      </button>
                    </span>
                  )}
                  {!isCompact && scope.map((src) => (
                    <span key={src.id} className="ac-chip">
                      <SourceLogo type={src.type} size={12} tile={false} />
                      <span className="ac-chip-label">{src.name}</span>
                      <button
                        type="button"
                        className="ac-chip-remove"
                        aria-label={`Stop limiting questions to ${src.name}`}
                        onClick={() => setScope((prev) => prev.filter((s) => s.id !== src.id))}
                      >
                        <X size={12} />
                      </button>
                    </span>
                  ))}
                </div>
              </motion.div>
            )}
          </AnimatePresence>

          <textarea
            ref={textareaRef}
            className="ac-input-field"
            aria-label="Ask Corely"
            placeholder={isCompact ? "Ask Corely…" : "Ask anything about your company…"}
            aria-describedby="ac-composer-hint"
            enterKeyHint={isCompact ? "enter" : "send"}
            rows={1}
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            onKeyDown={handleKeyDown}
          />
          <span id="ac-composer-hint" className="ac-sr-only">
            {isCompact ? "Use the send button to ask." : "Press Enter to send and Shift+Enter for a new line."}
          </span>
          <div className="ac-input-actions">
            <div className="ac-input-tools">
              <button
                type="button"
                className={`ui-btn ui-btn--ghost ac-tool-btn${attachedFile ? " is-active" : ""}`}
                aria-label="Attach a text file"
                title="Attach a text file (.txt, .md, .csv, .json) as context. Upload PDF or Word files in Sources."
                onClick={() => fileInputRef.current?.click()}
              >
                <Paperclip size={16} />
              </button>
              <button
                type="button"
                className={`ui-btn ui-btn--ghost ui-btn--sm ac-scope-btn${scope.length > 0 ? " is-active" : ""}`}
                aria-haspopup="dialog"
                onClick={() => setScopeDialogOpen(true)}
                title="Choose which sources Corely searches"
              >
                <ListFilter size={16} />
                {scope.length > 0 ? `${scope.length} source${scope.length === 1 ? "" : "s"}` : "All sources"}
                {isCompact && <ChevronRight size={14} className="ac-scope-chevron" aria-hidden="true" />}
              </button>
            </div>

            <div className="ac-input-send">
              {!isCompact && (
                <span className="ac-kbd-hint" aria-hidden="true">
                  {busy ? (
                    "Writing the answer…"
                  ) : (
                    <>
                      <kbd className="ui-kbd">Enter</kbd> to send
                      <span className="ac-kbd-sep">·</span>
                      <kbd className="ui-kbd">Shift</kbd>
                      <kbd className="ui-kbd">Enter</kbd> new line
                    </>
                  )}
                </span>
              )}
              {busy ? (
                <button
                  type="button"
                  className="ui-btn ui-btn--secondary ac-submit-btn ac-stop-btn"
                  aria-label="Stop generating"
                  title="Stop generating"
                  onClick={stopGenerating}
                >
                  <Square size={14} fill="currentColor" />
                </button>
              ) : (
                <button
                  type="submit"
                  className="ui-btn ui-btn--primary ac-submit-btn"
                  aria-label="Send question"
                  disabled={!query.trim()}
                >
                  <ArrowUp size={16} strokeWidth={2.5} />
                </button>
              )}
            </div>
          </div>
        </div>
      </form>

      <SourceScopeDialog
        open={scopeDialogOpen}
        onClose={() => setScopeDialogOpen(false)}
        selected={scope}
        onApply={(picked) => {
          setScope(picked);
          if (picked.length > 0) toast.success(`Questions will only search ${picked.length} source${picked.length === 1 ? "" : "s"}.`);
          else toast("Questions will search all your sources.");
        }}
      />
    </div>
  );
}
