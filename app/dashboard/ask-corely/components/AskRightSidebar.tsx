"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import { toast } from "sonner";
import { Users, MessagesSquare, Brain, Link2, Search, Sparkles, Trash2, Download, Pencil, MoreHorizontal, SquarePen, Lock, ChevronRight } from "lucide-react";
import { StatusBadge } from "@/components/ui/status-badge";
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
}

/** Time for a closing sheet to finish (and step back over its history entry) before the next opens. */
const SHEET_HANDOFF_MS = 320;

function exportSession(session: ChatSessionInfo) {
  const a = document.createElement("a");
  a.href = `/api/chats/${session.id}/export`;
  a.download = `corely-${session.title.slice(0, 20)}.md`;
  a.click();
}

export default function AskRightSidebar({
  activeSessionId,
  setActiveSessionId,
  refreshTrigger,
  variant = "panel",
  onNewConversation,
}: AskRightSidebarProps) {
  const confirm = useConfirm();
  const isSheet = variant === "sheet";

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
                      download={`corely-${session.title.slice(0, 20)}.md`}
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

  return (
    <aside
      className="ac-side"
      aria-label="Conversations and context"
      data-lenis-prevent
    >
      {/* Context: what Corely can draw on. Each row opens the page that manages it. */}
      <section className="ui-card" aria-labelledby="ac-context-heading">
        <div className="ui-card-header">
          <h2 id="ac-context-heading" className="type-heading">Workspace context</h2>
        </div>

        {statsError && !stats ? (
          <div className="ac-card-pad">
            <ErrorState compact title="Couldn't load workspace counts" onRetry={() => void loadStats()} />
          </div>
        ) : (
          <ul className="ac-card-rows">
            <li>
              <Link href="/dashboard/sources" className="ac-card-row ac-card-row--link">
                <span className="ac-row-left"><Link2 size={16} aria-hidden="true" /> Data sources</span>
                <span className="ac-row-right">
                  <StatusBadge tone={stats && stats.sources > 0 ? "success" : "neutral"} dot={!!stats && stats.sources > 0}>
                    {stats ? `${stats.sources} connected` : "–"}
                  </StatusBadge>
                  <ChevronRight size={14} className="ac-row-chevron" aria-hidden="true" />
                </span>
              </Link>
            </li>
            <li>
              <Link href="/dashboard/memory" className="ac-card-row ac-card-row--link">
                <span className="ac-row-left"><Brain size={16} aria-hidden="true" /> Memories</span>
                <span className="ac-row-right">
                  <span className="ui-badge">{stats?.memories ?? "–"}</span>
                  <ChevronRight size={14} className="ac-row-chevron" aria-hidden="true" />
                </span>
              </Link>
            </li>
            <li>
              <Link href="/dashboard/teams" className="ac-card-row ac-card-row--link">
                <span className="ac-row-left"><Users size={16} aria-hidden="true" /> People</span>
                <span className="ac-row-right">
                  <span className="ui-badge">{stats?.people ?? "–"}</span>
                  <ChevronRight size={14} className="ac-row-chevron" aria-hidden="true" />
                </span>
              </Link>
            </li>
            <li className="ac-card-row">
              <span className="ac-row-left"><MessagesSquare size={16} aria-hidden="true" /> Conversations</span>
              <span className="ac-row-right">
                <span className="ui-badge">{stats?.sessions ?? "–"}</span>
                <span className="ac-row-chevron-gap" aria-hidden="true" />
              </span>
            </li>
          </ul>
        )}
      </section>

      {/* Conversations */}
      <section className="ui-card ac-convo-card" aria-labelledby="ac-convo-heading">
        <div className="ui-card-header">
          <h2 id="ac-convo-heading" className="type-heading">Recent conversations</h2>
          {!loading && !listError && sessions.length > 0 && <span className="ui-badge">{countLabel}</span>}
        </div>

        {searchBox}
        {list}
      </section>

      {/* Call to action: only while there is nothing for Corely to search yet. */}
      {stats && stats.sources === 0 && (
        <section className="ui-card ac-cta-card">
          <div className="ac-cta-title">
            <span className="ac-cta-icon" aria-hidden="true">
              <Sparkles size={16} />
            </span>
            <h2 className="type-heading">Connect your first source</h2>
          </div>
          <p className="ac-cta-desc">Corely answers from the tools you connect, like Slack, Google Drive or Jira.</p>
          <Link href="/dashboard/sources" className="ui-btn ui-btn--primary ui-btn--sm ac-cta-btn">
            Connect a source
          </Link>
        </section>
      )}

      {renameDialog}
    </aside>
  );
}
