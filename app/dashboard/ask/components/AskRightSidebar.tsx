"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import { toast } from "sonner";
import { Users, Brain, Link2, Search, Sparkles, Trash2, Download, Pencil, MoreHorizontal, SquarePen, Lock, PanelRightClose, Copy, Check, MessagesSquare } from "lucide-react";
import { SegmentedControl } from "@/components/ui/segmented-control";
import { SourceLogo } from "@/components/ui/source-logo";
import { Dialog } from "@/components/ui/dialog";
import { useConfirm } from "@/components/ui/confirm";
import { ErrorState, LoadMore } from "@/components/ui/feedback";
import { ListGroup, ListRow } from "@/components/ui/list-group";
import { apiFetch, errorMessage } from "@/lib/client-api";
import { useRefreshHandler } from "@/lib/mobile";

interface ChatSessionInfo {
  id: string;
  title: string;
  createdAt: string;
  updatedAt: string;
  /** "workspace" when the owner shared it with everyone in the workspace. */
  visibility?: "private" | "workspace";
  ownerName?: string | null;
  /** The caller started it. Only the owner can share it. */
  isOwner?: boolean;
  /** The caller may rename and delete it. */
  canManage?: boolean;
  canShare?: boolean;
  /** Where it was asked: the web app, or the Slack / Teams bot, or the API. */
  channel?: "web" | "slack" | "teams" | "api";
}

const CHANNEL_LABEL: Record<string, string> = { slack: "Slack", teams: "Teams", api: "API" };

/**
 * The small line under a conversation's title: who it belongs to (when it isn't the caller),
 * whether it is shared, where it was asked, and when it last changed.
 * Conversations whose owner has left (or that predate ownership) have no owner to name,
 * so they show only the date rather than a bare "No owner".
 */
function convoMeta(session: ChatSessionInfo): string {
  const parts: string[] = [];
  if (session.isOwner === false && session.ownerName) parts.push(`Shared by ${session.ownerName}`);
  else if (session.isOwner !== false && session.visibility === "workspace") parts.push("Shared");
  const channel = session.channel ? CHANNEL_LABEL[session.channel] : undefined;
  if (channel) parts.push(channel);
  parts.push(new Date(session.updatedAt).toLocaleDateString([], { month: "short", day: "numeric" }));
  return parts.join(" · ");
}

interface SessionsPage {
  sessions: ChatSessionInfo[];
  hasMore: boolean;
  nextCursor: string | null;
}

interface ContextStats {
  people: number;
  sources: number;
  sessions: number;
  memories: number;
}

const PAGE_SIZE = 30;
const MAX_PAGE_SIZE = 100;

interface AskRightSidebarProps {
  activeSessionId: string | null;
  setActiveSessionId: (id: string | null) => void;
  /** Bumped by the chat when the list should refresh (new conversation, new answer). */
  refreshTrigger: number;
  /**
   * "panel": the column on wide screens. "sheet": the conversation list in the phone's
   * full-height history sheet, with row actions in an action sheet instead of hover buttons.
   */
  variant?: "panel" | "sheet";
  /** Starts a new, empty conversation (shown at the top of the phone sheet). */
  onNewConversation?: () => void;
  /** Hides the panel (the button at the end of its tab bar). */
  onCollapse?: () => void;
}

type InspectorTab = "chats" | "details" | "workspace";

/** What the Details tab shows for the open conversation, worked out from its messages. */
interface ConvoDetails {
  id: string;
  createdAt: string;
  updatedAt: string;
  visibility: "private" | "workspace";
  channel: string;
  ownerName: string | null;
  isOwner: boolean;
  questions: number;
  citations: number;
  helpful: number;
  notHelpful: number;
  /** Citations per source, largest first. Restricted citations are grouped together. */
  bySource: { key: string; label: string; type: string | null; count: number }[];
}

interface ChatDetailResponse {
  id: string;
  createdAt: string;
  updatedAt: string;
  visibility?: "private" | "workspace";
  channel?: string;
  ownerName?: string | null;
  isOwner?: boolean;
  messages: { sender: string; feedback: string | null; sources: unknown }[];
}

const CHANNEL_NAME: Record<string, string> = { web: "Noviant web app", slack: "Slack", teams: "Microsoft Teams", api: "API" };

function summarize(d: ChatDetailResponse): ConvoDetails {
  let questions = 0, citations = 0, helpful = 0, notHelpful = 0;
  const groups = new Map<string, { key: string; label: string; type: string | null; count: number }>();
  for (const m of d.messages) {
    if (m.sender === "user") {
      questions++;
      continue;
    }
    if (m.feedback === "positive") helpful++;
    else if (m.feedback === "negative") notHelpful++;
    if (!Array.isArray(m.sources)) continue;
    for (const raw of m.sources) {
      if (!raw || typeof raw !== "object") continue;
      const c = raw as Record<string, unknown>;
      citations++;
      const restricted = c.restricted === true;
      const type = typeof c.sourceType === "string" ? c.sourceType : null;
      const name = typeof c.sourceName === "string" && c.sourceName ? c.sourceName : null;
      const key = restricted ? "restricted" : String(c.sourceId ?? name ?? type ?? "other");
      const label = restricted ? "Sources you can't open" : name ?? (type ? type.replace(/_/g, " ") : "Other");
      const g = groups.get(key) ?? { key, label, type: restricted ? null : type, count: 0 };
      g.count++;
      groups.set(key, g);
    }
  }
  return {
    id: d.id,
    createdAt: d.createdAt,
    updatedAt: d.updatedAt,
    visibility: d.visibility ?? "private",
    channel: d.channel ?? "web",
    ownerName: d.ownerName ?? null,
    isOwner: d.isOwner !== false,
    questions,
    citations,
    helpful,
    notHelpful,
    bySource: [...groups.values()].sort((a, b) => b.count - a.count),
  };
}

function timeAgo(iso: string): string {
  const mins = Math.max(0, Math.round((Date.now() - new Date(iso).getTime()) / 60000));
  if (mins < 1) return "Just now";
  if (mins < 60) return `${mins}m ago`;
  const hours = Math.round(mins / 60);
  if (hours < 24) return `${hours}h ago`;
  const days = Math.round(hours / 24);
  if (days < 30) return `${days}d ago`;
  return new Date(iso).toLocaleDateString([], { month: "short", day: "numeric" });
}

/** An id in a monospace chip with a copy button that confirms with a check. */
function CopyId({ value, label }: { value: string; label: string }) {
  const [copied, setCopied] = useState(false);
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(value);
      setCopied(true);
      setTimeout(() => setCopied(false), 1600);
    } catch {
      toast.error("Couldn't copy. Select the id and copy it instead.");
    }
  };
  return (
    <span className="ac-insp-id">
      <code title={value}>{value.slice(0, 8).toUpperCase()}…</code>
      <button type="button" className="ac-insp-copy" onClick={() => void copy()} aria-label={copied ? `${label} copied` : `Copy ${label}`} title={copied ? "Copied" : `Copy ${label}`}>
        {copied ? <Check size={14} aria-hidden="true" /> : <Copy size={14} aria-hidden="true" />}
      </button>
    </span>
  );
}

/** Time for a closing sheet to finish (and step back over its history entry) before the next opens. */
const SHEET_HANDOFF_MS = 320;

function exportSession(session: ChatSessionInfo) {
  const a = document.createElement("a");
  a.href = `/api/chats/${session.id}/export`;
  a.download = `noviant-${session.title.slice(0, 20)}.md`;
  a.click();
}

export default function AskRightSidebar({
  activeSessionId,
  setActiveSessionId,
  refreshTrigger,
  variant = "panel",
  onNewConversation,
  onCollapse,
}: AskRightSidebarProps) {
  const confirm = useConfirm();
  const isSheet = variant === "sheet";
  const [tab, setTab] = useState<InspectorTab>("chats");

  // ── Details of the open conversation (Details tab) ──────────────────────────
  const [details, setDetails] = useState<ConvoDetails | null>(null);
  const [detailsError, setDetailsError] = useState(false);
  const [detailsRetry, setDetailsRetry] = useState(0);
  useEffect(() => {
    if (isSheet || tab !== "details" || !activeSessionId) return;
    let alive = true;
    setDetailsError(false);
    apiFetch<ChatDetailResponse>(`/api/chats/${activeSessionId}`)
      .then((d) => alive && setDetails(summarize(d)))
      .catch(() => alive && setDetailsError(true));
    return () => {
      alive = false;
    };
  }, [isSheet, tab, activeSessionId, refreshTrigger, detailsRetry]);
  const shownDetails = details && details.id === activeSessionId ? details : null;

  // ── Context counts ──────────────────────────────────────────────────────────
  const [stats, setStats] = useState<ContextStats | null>(null);
  const [statsError, setStatsError] = useState(false);

  // ── Conversation list ───────────────────────────────────────────────────────
  const [sessions, setSessions] = useState<ChatSessionInfo[]>([]);
  const [hasMore, setHasMore] = useState(false);
  const [nextCursor, setNextCursor] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadingMore, setLoadingMore] = useState(false);
  const [listError, setListError] = useState<string | null>(null);
  const [search, setSearch] = useState("");
  const [serverQuery, setServerQuery] = useState("");
  const loadedCount = useRef(0);
  const requestId = useRef(0);

  // ── Rename dialog ───────────────────────────────────────────────────────────
  const [renaming, setRenaming] = useState<ChatSessionInfo | null>(null);
  const [renameValue, setRenameValue] = useState("");
  const [renameSaving, setRenameSaving] = useState(false);
  const [renameError, setRenameError] = useState<string | null>(null);

  // ── Phone action sheet for one conversation (rename, export, delete) ──────────
  const [actionsFor, setActionsFor] = useState<ChatSessionInfo | null>(null);

  useEffect(() => {
    loadedCount.current = sessions.length;
  }, [sessions.length]);

  const loadStats = useCallback(async () => {
    try {
      setStats(await apiFetch<ContextStats>("/api/context-stats"));
      setStatsError(false);
    } catch {
      setStatsError(true);
    }
  }, []);

  // The phone sheet shows only the conversation list, so it skips the workspace counts.
  useEffect(() => {
    if (!isSheet) void loadStats();
  }, [loadStats, refreshTrigger, isSheet]);

  // Search: filter what is loaded at once, then ask the server for every match.
  useEffect(() => {
    const t = setTimeout(() => setServerQuery(search.trim()), 300);
    return () => clearTimeout(t);
  }, [search]);

  /** Loads the first page again, keeping as many rows as are already shown. */
  const loadFirstPage = useCallback(async (q: string, keepCount: boolean) => {
    const id = ++requestId.current;
    setLoading(true);
    setListError(null);
    const limit = keepCount ? Math.min(MAX_PAGE_SIZE, Math.max(PAGE_SIZE, loadedCount.current)) : PAGE_SIZE;
    try {
      const params = new URLSearchParams({ limit: String(limit) });
      if (q) params.set("q", q);
      const page = await apiFetch<SessionsPage>(`/api/chats?${params}`);
      if (id !== requestId.current) return;
      setSessions(page.sessions ?? []);
      setHasMore(!!page.hasMore);
      setNextCursor(page.nextCursor ?? null);
    } catch (err) {
      if (id !== requestId.current) return;
      setListError(errorMessage(err, "Couldn't load your conversations."));
    } finally {
      if (id === requestId.current) setLoading(false);
    }
  }, []);

  // A new search starts from the top; a refresh keeps the rows already loaded.
  const lastQuery = useRef<string | null>(null);
  useEffect(() => {
    const queryChanged = lastQuery.current !== serverQuery;
    lastQuery.current = serverQuery;
    void loadFirstPage(serverQuery, !queryChanged);
  }, [serverQuery, refreshTrigger, loadFirstPage]);

  // Pull to refresh (phones): reload the list, keeping the rows already shown, and the counts.
  useRefreshHandler(() => Promise.all([loadFirstPage(serverQuery, true), isSheet ? null : loadStats()]));

  const loadMore = async () => {
    if (!nextCursor || loadingMore) return;
    const id = requestId.current;
    setLoadingMore(true);
    try {
      const params = new URLSearchParams({ limit: String(PAGE_SIZE), cursor: nextCursor });
      if (serverQuery) params.set("q", serverQuery);
      const page = await apiFetch<SessionsPage>(`/api/chats?${params}`);
      if (id !== requestId.current) return;
      setSessions((prev) => {
        const seen = new Set(prev.map((s) => s.id));
        return [...prev, ...(page.sessions ?? []).filter((s) => !seen.has(s.id))];
      });
      setHasMore(!!page.hasMore);
      setNextCursor(page.nextCursor ?? null);
    } catch (err) {
      toast.error(`Couldn't load more conversations. ${errorMessage(err)}`);
    } finally {
      setLoadingMore(false);
    }
  };

  const visibleSessions = useMemo(() => {
    const q = search.trim().toLowerCase();
    if (!q) return sessions;
    return sessions.filter((s) => s.title.toLowerCase().includes(q));
  }, [sessions, search]);

  // ── Delete ──────────────────────────────────────────────────────────────────
  const handleDelete = async (session: ChatSessionInfo) => {
    const ok = await confirm({
      title: "Delete this conversation?",
      description:
        session.visibility === "workspace"
          ? `"${session.title}" and all its messages will be deleted. It's shared, so it also disappears for everyone in your workspace. This can't be undone.`
          : `"${session.title}" and all its messages will be deleted. This can't be undone.`,
      confirmLabel: "Delete conversation",
      tone: "danger",
    });
    if (!ok) return;
    try {
      await apiFetch(`/api/chats/${session.id}`, { method: "DELETE" });
      setSessions((prev) => prev.filter((s) => s.id !== session.id));
      if (activeSessionId === session.id) setActiveSessionId(null);
      toast.success("Conversation deleted.");
      if (!isSheet) void loadStats();
    } catch (err) {
      toast.error(`Couldn't delete the conversation. ${errorMessage(err)}`);
    }
  };

  // ── Share with workspace (owner only) ───────────────────────────────────────
  const [sharingId, setSharingId] = useState<string | null>(null);
  const toggleShare = async (session: ChatSessionInfo) => {
    if (!session.canShare || sharingId) return;
    const share = session.visibility !== "workspace";
    if (share) {
      const ok = await confirm({
        title: "Share this conversation with your workspace?",
        description:
          "Everyone in your workspace can read it, export it and rate its answers. Answers can include information from sources only you can see; citations to those sources stay hidden from others. You can stop sharing at any time.",
        confirmLabel: "Share with workspace",
      });
      if (!ok) return;
    }
    setSharingId(session.id);
    try {
      await apiFetch(`/api/chats/${session.id}`, { method: "PATCH", json: { visibility: share ? "workspace" : "private" } });
      setSessions((prev) => prev.map((s) => (s.id === session.id ? { ...s, visibility: share ? "workspace" : "private" } : s)));
      toast.success(share ? "Shared with your workspace." : "Only you can see this conversation now.");
    } catch (err) {
      toast.error(`Couldn't change sharing. ${errorMessage(err)}`);
    } finally {
      setSharingId(null);
    }
  };

  // ── Rename ──────────────────────────────────────────────────────────────────
  const openRename = (session: ChatSessionInfo) => {
    setRenaming(session);
    setRenameValue(session.title);
    setRenameError(null);
  };

  const saveRename = async (e?: React.FormEvent) => {
    e?.preventDefault();
    if (!renaming) return;
    const title = renameValue.trim();
    if (!title) {
      setRenameError("Enter a name for the conversation.");
      return;
    }
    setRenameSaving(true);
    try {
      await apiFetch(`/api/chats/${renaming.id}`, { method: "PATCH", json: { title } });
      setSessions((prev) => prev.map((s) => (s.id === renaming.id ? { ...s, title } : s)));
      toast.success("Conversation renamed.");
      setRenaming(null);
    } catch (err) {
      setRenameError(errorMessage(err, "Couldn't rename the conversation."));
    } finally {
      setRenameSaving(false);
    }
  };

  // The context counts know the full total; the list only knows what it has loaded so far.
  const countLabel = !serverQuery && stats ? String(stats.sessions) : hasMore ? `${sessions.length}+` : String(sessions.length);

  /** Close the action sheet, then run the chosen action once it has gone. */
  const runAction = (fn: (session: ChatSessionInfo) => void) => {
    const session = actionsFor;
    setActionsFor(null);
    if (session) setTimeout(() => fn(session), SHEET_HANDOFF_MS);
  };

  const searchBox = (
    <div className="ac-convo-search">
      <Search size={16} className="ac-convo-search-icon" aria-hidden="true" />
      <input
        type="search"
        className="ui-input"
        aria-label="Search conversations"
        placeholder="Search conversations…"
        value={search}
        onChange={(e) => setSearch(e.target.value)}
      />
    </div>
  );

  const list = (
    <div className="ac-convo-list" data-lenis-prevent onWheel={(e) => e.stopPropagation()}>
      {loading && sessions.length === 0 && !listError && (
        <div className="ac-convo-skeletons" aria-busy="true" aria-label="Loading conversations">
          {[0, 1, 2, 3].map((i) => (
            <div key={i} className="ac-convo-skel">
              <div className="ui-skeleton ac-skel-70" />
              <div className="ui-skeleton ac-skel-30" />
            </div>
          ))}
        </div>
      )}

      {listError && (
        <div className="ac-card-pad">
          <ErrorState
            compact
            title="Couldn't load your conversations"
            message={listError}
            onRetry={() => void loadFirstPage(serverQuery, false)}
          />
        </div>
      )}

      {!loading && !listError && sessions.length === 0 && (
        <p className="type-caption ac-convo-empty">
          {serverQuery ? "No conversations match your search." : "No conversations yet. Ask a question to start one."}
        </p>
      )}
      {!listError && sessions.length > 0 && visibleSessions.length === 0 && (
        <p className="type-caption ac-convo-empty">
          {loading ? "Searching…" : "No conversations match your search."}
        </p>
      )}

      {!listError && visibleSessions.length > 0 && (
        <ul className="ac-convo-ul">
          {visibleSessions.map((session) => {
            const active = activeSessionId === session.id;
            return (
              <li key={session.id} className={`ac-convo-item${active ? " active" : ""}`}>
                <button
                  type="button"
                  className={`ac-convo-open${isSheet ? " press" : ""}`}
                  aria-current={active ? "true" : undefined}
                  onClick={() => setActiveSessionId(session.id)}
                >
                  <span className="ac-convo-title">{session.title}</span>
                  <span className="ac-convo-time">{convoMeta(session)}</span>
                </button>
                {isSheet ? (
                  <button
                    type="button"
                    className="ui-icon-btn ac-row-btn ac-row-more press"
                    aria-haspopup="dialog"
                    aria-label={`More actions for ${session.title}`}
                    onClick={() => setActionsFor(session)}
                  >
                    <MoreHorizontal size={18} />
                  </button>
                ) : (
                  <div className="ac-convo-actions">
                    {session.canShare && (
                      <button
                        type="button"
                        className="ui-icon-btn ui-icon-btn--sm ac-row-btn"
                        onClick={() => void toggleShare(session)}
                        disabled={sharingId === session.id}
                        aria-pressed={session.visibility === "workspace"}
                        title={session.visibility === "workspace" ? "Shared with workspace. Click to stop sharing" : "Share with workspace"}
                        aria-label={`Share with workspace: ${session.title}`}
                      >
                        {session.visibility === "workspace" ? <Users size={14} /> : <Lock size={14} />}
                      </button>
                    )}
                    {session.canManage && (
                      <button
                        type="button"
                        className="ui-icon-btn ui-icon-btn--sm ac-row-btn"
                        onClick={() => openRename(session)}
                        title="Rename conversation"
                        aria-label={`Rename conversation: ${session.title}`}
                      >
                        <Pencil size={14} />
                      </button>
                    )}
                    <a
                      className="ui-icon-btn ui-icon-btn--sm ac-row-btn"
                      href={`/api/chats/${session.id}/export`}
                      download={`noviant-${session.title.slice(0, 20)}.md`}
                      title="Export as Markdown"
                      aria-label={`Export conversation as Markdown: ${session.title}`}
                    >
                      <Download size={14} />
                    </a>
                    {session.canManage && (
                      <button
                        type="button"
                        className="ui-icon-btn ui-icon-btn--sm ac-row-btn ac-row-btn--danger"
                        onClick={() => void handleDelete(session)}
                        title="Delete conversation"
                        aria-label={`Delete conversation: ${session.title}`}
                      >
                        <Trash2 size={14} />
                      </button>
                    )}
                  </div>
                )}
              </li>
            );
          })}
        </ul>
      )}

      {!listError && (
        <LoadMore
          hasMore={hasMore}
          loading={loadingMore}
          onLoadMore={() => void loadMore()}
          label="Load older conversations"
        />
      )}
    </div>
  );

  const renameDialog = (
    <Dialog
      open={renaming !== null}
      onClose={() => setRenaming(null)}
      title="Rename conversation"
      size="sm"
      dismissible={!renameSaving}
      footer={
        <>
          <button type="button" className="ui-btn ui-btn--secondary" onClick={() => setRenaming(null)} disabled={renameSaving}>
            Cancel
          </button>
          <button type="submit" form="ac-rename-form" className="ui-btn ui-btn--primary" disabled={renameSaving}>
            {renameSaving ? "Saving…" : "Save name"}
          </button>
        </>
      }
    >
      <form id="ac-rename-form" onSubmit={saveRename} className="ac-rename-form">
        <label htmlFor="ac-rename-input" className="type-label">Name</label>
        <input
          id="ac-rename-input"
          className="ui-input"
          value={renameValue}
          maxLength={120}
          onChange={(e) => {
            setRenameValue(e.target.value);
            setRenameError(null);
          }}
          aria-invalid={renameError ? true : undefined}
          aria-describedby={renameError ? "ac-rename-error" : undefined}
        />
        {renameError && (
          <p id="ac-rename-error" className="ac-field-error" role="alert">{renameError}</p>
        )}
      </form>
    </Dialog>
  );

  if (isSheet) {
    return (
      <div className="ac-sheet" data-lenis-prevent>
        {onNewConversation && (
          <button type="button" className="ui-btn ui-btn--primary ac-sheet-new press" onClick={onNewConversation}>
            <SquarePen size={18} />
            New conversation
          </button>
        )}
        {searchBox}
        <section className="ac-sheet-list" aria-label="Recent conversations">
          {list}
        </section>

        <Dialog
          open={actionsFor !== null}
          onClose={() => setActionsFor(null)}
          title={actionsFor?.title ?? "Conversation"}
          size="sm"
          className="ac-action-sheet"
        >
          <ListGroup>
            {actionsFor?.canShare && (
              <ListRow
                icon={actionsFor.visibility === "workspace" ? Users : Lock}
                tone="teal"
                label="Share with workspace"
                hint={actionsFor.visibility === "workspace" ? "Everyone in your workspace can read it" : "Only you can see it"}
                value={actionsFor.visibility === "workspace" ? "On" : "Off"}
                chevron={false}
                onClick={() => runAction((s) => void toggleShare(s))}
              />
            )}
            {actionsFor?.canManage && (
              <ListRow icon={Pencil} tone="blue" label="Rename" chevron={false} onClick={() => runAction(openRename)} />
            )}
            <ListRow
              icon={Download}
              tone="slate"
              label="Export as Markdown"
              chevron={false}
              onClick={() => runAction(exportSession)}
            />
          </ListGroup>
          {actionsFor?.canManage && (
            <ListGroup className="ac-action-sheet-danger">
              <ListRow
                icon={Trash2}
                tone="red"
                label="Delete conversation"
                destructive
                chevron={false}
                onClick={() => runAction((s) => void handleDelete(s))}
              />
            </ListGroup>
          )}
        </Dialog>
        {renameDialog}
      </div>
    );
  }

  const statsTiles = (
    <ul className="ac-insp-tiles" aria-label="What Noviant can use">
      <li>
        <Link href="/dashboard/sources" className="ac-insp-tile" title="Connected data sources">
          <strong>
            {stats && stats.sources > 0 && <span className="ac-stat-dot" aria-hidden="true" />}
            {stats?.sources ?? "–"}
          </strong>
          <span><Link2 size={13} aria-hidden="true" /> Sources</span>
        </Link>
      </li>
      <li>
        <Link href="/dashboard/memory" className="ac-insp-tile" title="Memories Noviant can use">
          <strong>{stats?.memories ?? "–"}</strong>
          <span><Brain size={13} aria-hidden="true" /> Memories</span>
        </Link>
      </li>
      <li>
        <Link href="/dashboard/teams" className="ac-insp-tile" title="People in this workspace">
          <strong>{stats?.people ?? "–"}</strong>
          <span><Users size={13} aria-hidden="true" /> People</span>
        </Link>
      </li>
      <li>
        <button type="button" className="ac-insp-tile" onClick={() => setTab("chats")} title="Conversations you can open">
          <strong>{stats?.sessions ?? "–"}</strong>
          <span><MessagesSquare size={13} aria-hidden="true" /> Chats</span>
        </button>
      </li>
    </ul>
  );

  const d = shownDetails;
  const detailsBody = !activeSessionId ? (
    <section className="ac-insp-card ac-insp-empty">
      <MessagesSquare size={22} aria-hidden="true" />
      <h3>No conversation open</h3>
      <p>Open a conversation from Chats, or ask a question, to see its details here.</p>
      <button type="button" className="ui-btn ui-btn--secondary ui-btn--sm" onClick={() => setTab("chats")}>Show chats</button>
    </section>
  ) : detailsError && !d ? (
    <section className="ac-insp-card">
      <ErrorState compact title="Couldn't load this conversation" onRetry={() => setDetailsRetry((n) => n + 1)} />
    </section>
  ) : !d ? (
    <section className="ac-insp-card" aria-busy="true" aria-label="Loading conversation details">
      <div className="ac-insp-tiles">
        {[0, 1, 2, 3].map((k) => <div key={k} className="ui-skeleton ac-insp-tile-skel" />)}
      </div>
    </section>
  ) : (
    <>
      <section className="ac-insp-card" aria-labelledby="ac-insp-convo">
        <h3 id="ac-insp-convo" className="ac-insp-title">This conversation</h3>
        <ul className="ac-insp-tiles">
          <li className="ac-insp-tile is-static"><strong>{d.questions}</strong><span>Questions</span></li>
          <li className="ac-insp-tile is-static"><strong>{d.citations}</strong><span>Citations</span></li>
          <li className="ac-insp-tile is-static">
            <strong>{d.helpful}{d.notHelpful > 0 && <small> / {d.notHelpful}</small>}</strong>
            <span>{d.notHelpful > 0 ? "Helpful / not" : "Helpful"}</span>
          </li>
          <li className="ac-insp-tile is-static"><strong>{timeAgo(d.updatedAt)}</strong><span>Last active</span></li>
        </ul>
        {d.bySource.length > 0 && (
          <>
            <h4 className="ac-insp-eyebrow">Cited from</h4>
            <ul className="ac-insp-group">
              {d.bySource.slice(0, 5).map((g) => (
                <li key={g.key} className="ac-insp-row">
                  <span className="ac-insp-row-label">
                    {g.type ? <SourceLogo type={g.type} size={12} tileSize={22} /> : <Lock size={14} aria-hidden="true" />}
                    <span>{g.label}</span>
                  </span>
                  <span className="ac-insp-row-value"><strong>{g.count}</strong> {g.count === 1 ? "citation" : "citations"}</span>
                </li>
              ))}
            </ul>
          </>
        )}
      </section>

      <section className="ac-insp-card" aria-labelledby="ac-insp-sharing">
        <div className="ac-insp-title-row">
          <h3 id="ac-insp-sharing" className="ac-insp-title">Sharing</h3>
          <span className={`ac-insp-pill${d.visibility === "workspace" ? " is-on" : ""}`}>
            {d.visibility === "workspace" ? "Shared with workspace" : "Private"}
          </span>
        </div>
        <dl className="ac-insp-kv">
          <div><dt>Owner</dt><dd>{d.isOwner ? "You" : d.ownerName ?? "Not recorded"}</dd></div>
          <div><dt>Asked from</dt><dd>{CHANNEL_NAME[d.channel] ?? d.channel}</dd></div>
          <div><dt>Started</dt><dd>{new Date(d.createdAt).toLocaleDateString([], { day: "numeric", month: "short", year: "numeric" })}</dd></div>
        </dl>
        <p className="ac-insp-why">
          {d.visibility === "workspace"
            ? "Everyone in your workspace can read it. Citations to sources they can't open stay hidden from them."
            : d.isOwner
              ? "Only you can read it. Share it from Chats to let your workspace read it."
              : "It isn't shared with your workspace."}
        </p>
      </section>

      <section className="ac-insp-card" aria-labelledby="ac-insp-records">
        <h3 id="ac-insp-records" className="ac-insp-title">Linked records</h3>
        <dl className="ac-insp-kv">
          <div><dt>Conversation</dt><dd><CopyId value={d.id} label="conversation id" /></dd></div>
          <div>
            <dt>Export</dt>
            <dd>
              <a className="ac-insp-link" href={`/api/chats/${d.id}/export`} download>
                <Download size={14} aria-hidden="true" /> Markdown
              </a>
            </dd>
          </div>
        </dl>
        <p className="ac-insp-foot">Copy the id to find this conversation through the Noviant API or when you report a problem.</p>
      </section>
    </>
  );

  return (
    <aside className="ac-side" aria-label="Conversations and context" data-lenis-prevent>
      {/* One inspector panel, in the style of a macOS / iPadOS inspector: a segmented tab bar,
          then grouped inset cards. Chats is the conversation list; Details describes the open
          conversation; Workspace shows what Noviant can draw on. */}
      <section className="ac-inspector" aria-label="Conversations and context">
        <div className="ac-insp-bar">
          <SegmentedControl<InspectorTab>
            label="Panel view"
            value={tab}
            onChange={setTab}
            segments={[
              { value: "chats", label: "Chats" },
              { value: "details", label: "Details" },
              { value: "workspace", label: "Workspace" },
            ]}
            className="ac-insp-tabs"
          />
          {onCollapse && (
            <button type="button" className="ac-insp-collapse" onClick={onCollapse} aria-label="Hide panel" title="Hide panel">
              <PanelRightClose size={17} aria-hidden="true" />
            </button>
          )}
        </div>

        <div className="ac-insp-body">
          {tab === "chats" && (
            <section className="ac-insp-card ac-insp-card--list" aria-labelledby="ac-convo-heading">
              <div className="ac-insp-title-row">
                <span className="ac-insp-title-group">
                  <h3 id="ac-convo-heading" className="ac-insp-title">Conversations</h3>
                  {!loading && !listError && sessions.length > 0 && <span className="ac-insp-count">{countLabel}</span>}
                </span>
                {onNewConversation && (
                  <button type="button" className="ac-insp-new" onClick={onNewConversation} title="Start a new conversation">
                    <SquarePen size={15} aria-hidden="true" />
                    New
                  </button>
                )}
              </div>
              {searchBox}
              {list}
            </section>
          )}

          {tab === "details" && detailsBody}

          {tab === "workspace" && (
            <>
              <section className="ac-insp-card" aria-labelledby="ac-insp-ws">
                <h3 id="ac-insp-ws" className="ac-insp-title">What Noviant can use</h3>
                {statsError && !stats ? (
                  <ErrorState compact title="Couldn't load workspace counts" onRetry={() => void loadStats()} />
                ) : (
                  statsTiles
                )}
                <p className="ac-insp-foot">Answers only use sources and memories you can open. Select a tile to manage it.</p>
              </section>
              {stats && stats.sources === 0 && (
                <section className="ac-insp-card ac-cta-card">
                  <div className="ac-cta-title">
                    <span className="ac-cta-icon" aria-hidden="true">
                      <Sparkles size={16} />
                    </span>
                    <h3 className="ac-insp-title">Connect your first source</h3>
                  </div>
                  <p className="ac-cta-desc">Noviant answers from the tools you connect, like Slack, Google Drive or Jira.</p>
                  <Link href="/dashboard/sources" className="ui-btn ui-btn--primary ui-btn--sm ac-cta-btn">
                    Connect a source
                  </Link>
                </section>
              )}
            </>
          )}
        </div>
      </section>

      {renameDialog}
    </aside>
  );
}
