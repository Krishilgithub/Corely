"use client";

import { useCallback, useEffect, useMemo, useRef, useState, type ComponentType } from "react";
import { Command } from "cmdk";
import { useRouter } from "next/navigation";
import {
  Activity, Bell, Bot, CircleDollarSign, LayoutGrid, ShieldAlert, Brain, CheckCircle2, ExternalLink, FolderKanban, Home, Lightbulb, Link2, Loader2,
  MessageSquare, Plus, RotateCw, Search, Settings, Sparkles, User, UserPlus, Users, Workflow,
} from "lucide-react";
import { Dialog } from "@/components/ui/dialog";
import { SourceLogo, normaliseSourceType } from "@/components/ui/source-logo";
import { apiFetch, errorMessage } from "@/lib/client-api";
import { Kbd } from "@/components/ui/kbd";
import { goKeys } from "@/lib/shortcuts";
import "./command-palette.css";

/** Fired on window to open the palette from anywhere (e.g. the Topbar search field). */
const OPEN_EVENT = "corely:open-command-palette";

export function openCommandPalette() {
  if (typeof window !== "undefined") window.dispatchEvent(new Event(OPEN_EVENT));
}

type Entry = {
  id: string;
  label: string;
  href: string;
  icon: ComponentType<{ size?: number; "aria-hidden"?: boolean }>;
  keywords?: string;
};

const PAGES: Entry[] = [
  { id: "page-home", label: "Home", href: "/dashboard", icon: Home, keywords: "dashboard overview start" },
  { id: "page-ask", label: "Ask Corely", href: "/dashboard/ask-corely", icon: MessageSquare, keywords: "chat question ai answer" },
  { id: "page-projects", label: "Projects", href: "/dashboard/projects", icon: FolderKanban, keywords: "project" },
  { id: "page-memory", label: "Memory", href: "/dashboard/memory", icon: Brain, keywords: "knowledge decisions timeline" },
  { id: "page-insights", label: "Insights", href: "/dashboard/insights", icon: Lightbulb, keywords: "analytics knowledge" },
  { id: "page-sources", label: "Sources", href: "/dashboard/sources", icon: Link2, keywords: "integrations connectors notion drive gmail github slack linear" },
  { id: "page-pipeline", label: "Pipeline", href: "/dashboard/pipeline", icon: Activity, keywords: "demo flow sync index status live presentation" },
  { id: "page-teams", label: "Teams", href: "/dashboard/teams", icon: Users, keywords: "people groups workspace" },
  { id: "page-workflows", label: "Automations", href: "/dashboard/workflows", icon: Workflow, keywords: "workflows automation schedule trigger run" },
  { id: "page-agents", label: "Agents", href: "/dashboard/agents", icon: Bot, keywords: "agent ai assistant act tools preview" },
  { id: "page-catalogue", label: "Catalogue", href: "/dashboard/catalogue", icon: LayoutGrid, keywords: "everything running agents automations owner cost pause" },
  { id: "page-budgets", label: "Budgets", href: "/dashboard/settings/budgets", icon: CircleDollarSign, keywords: "spend cost limits forecast money ai usage" },
  { id: "page-guardrails", label: "Guardrails", href: "/dashboard/settings/guardrails", icon: ShieldAlert, keywords: "personal data pii mask block email rules safety" },
  { id: "page-approvals", label: "Approvals", href: "/dashboard/approvals", icon: CheckCircle2, keywords: "approve reject actions inbox pending" },
  { id: "page-notifications", label: "Notifications", href: "/dashboard/notifications", icon: Bell, keywords: "alerts inbox updates" },
  { id: "page-settings", label: "Settings", href: "/dashboard/settings", icon: Settings, keywords: "preferences workspace configuration" },
  { id: "page-profile", label: "Profile", href: "/dashboard/profile", icon: User, keywords: "account me password" },
];

const ACTIONS: Entry[] = [
  { id: "action-new-chat", label: "Start a new chat", href: "/dashboard/ask-corely", icon: Plus, keywords: "ask question conversation" },
  { id: "action-connect", label: "Connect a source", href: "/dashboard/sources", icon: Link2, keywords: "integration add notion drive gmail github slack linear" },
  { id: "action-invite", label: "Invite teammates", href: "/dashboard/settings/members", icon: UserPlus, keywords: "members people add user" },
];

const SOURCE_LABEL: Record<string, string> = {
  google_drive: "Google Drive",
  gmail: "Gmail",
  slack: "Slack",
  notion: "Notion",
  linear: "Linear",
  github: "GitHub",
  manual_upload: "Upload",
  manual: "Manual",
};

interface SearchResult {
  id: string;
  content: string;
  document_id: string;
  similarity: number;
  metadata: {
    document_title?: string;
    url?: string;
    source_type?: string;
    file_type?: string;
  } | null;
}

const MIN_SEARCH_LENGTH = 2;
const DEBOUNCE_MS = 300;

function matches(entry: Entry, q: string) {
  if (!q) return true;
  const hay = `${entry.label} ${entry.keywords ?? ""}`.toLowerCase();
  return q.toLowerCase().split(/\s+/).filter(Boolean).every(word => hay.includes(word));
}

function snippet(content: string, query: string) {
  const text = content.replace(/\s+/g, " ").trim();
  const max = 140;
  const first = query.toLowerCase().split(/\s+/).find(w => w.length > 2) ?? "";
  const idx = first ? text.toLowerCase().indexOf(first) : -1;
  const start = Math.max(0, idx - 30);
  const part = text.slice(start, start + max);
  return (start > 0 ? "…" : "") + part + (start + max < text.length ? "…" : "");
}

function externalUrl(url?: string) {
  if (!url) return null;
  try {
    const u = new URL(url);
    return u.protocol === "https:" || u.protocol === "http:" ? u.toString() : null;
  } catch {
    return null;
  }
}

export function CommandPalette() {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [selected, setSelected] = useState("");
  const [results, setResults] = useState<SearchResult[]>([]);
  const [searching, setSearching] = useState(false);
  const [searchError, setSearchError] = useState<string | null>(null);
  const [searchedFor, setSearchedFor] = useState("");
  const [retryTick, setRetryTick] = useState(0);
  const requestId = useRef(0);

  // Cmd/Ctrl+K toggles the palette anywhere in the dashboard; other parts of the UI open it by event.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key.toLowerCase() === "k" && (e.metaKey || e.ctrlKey) && !e.altKey && !e.shiftKey) {
        e.preventDefault();
        setOpen(o => !o);
      }
    };
    const onOpen = () => setOpen(true);
    document.addEventListener("keydown", onKey);
    window.addEventListener(OPEN_EVENT, onOpen);
    return () => {
      document.removeEventListener("keydown", onKey);
      window.removeEventListener(OPEN_EVENT, onOpen);
    };
  }, []);

  const close = useCallback(() => setOpen(false), []);

  // Every close path (Esc, backdrop, Cmd/Ctrl+K, selecting an item) starts the next open fresh.
  useEffect(() => {
    if (open) return;
    requestId.current++;
    setQuery("");
    setResults([]);
    setSearchError(null);
    setSearching(false);
    setSearchedFor("");
  }, [open]);

  const trimmed = query.trim();

  // Debounced knowledge search against /api/search. Stale responses are dropped.
  useEffect(() => {
    if (!open) return;
    if (trimmed.length < MIN_SEARCH_LENGTH) {
      requestId.current++;
      setResults([]);
      setSearching(false);
      setSearchError(null);
      setSearchedFor("");
      return;
    }
    setSearching(true);
    setSearchError(null);
    const id = ++requestId.current;
    const timer = setTimeout(async () => {
      try {
        const data = await apiFetch<{ results: SearchResult[] }>("/api/search", {
          method: "POST",
          json: { query: trimmed, limit: 8 },
        });
        if (id !== requestId.current) return;
        setResults(data?.results ?? []);
        setSearchedFor(trimmed);
      } catch (err) {
        if (id !== requestId.current) return;
        setResults([]);
        setSearchError(errorMessage(err, "Knowledge search failed."));
      } finally {
        if (id === requestId.current) setSearching(false);
      }
    }, DEBOUNCE_MS);
    return () => clearTimeout(timer);
  }, [trimmed, open, retryTick]);

  const pages = useMemo(() => PAGES.filter(p => matches(p, trimmed)), [trimmed]);
  const actions = useMemo(() => ACTIONS.filter(a => matches(a, trimmed)), [trimmed]);

  // Keep the highlighted row on the first option whenever the query changes:
  // a matching page or action when there is one, otherwise "Ask Corely".
  useEffect(() => {
    setSelected(pages[0]?.id ?? actions[0]?.id ?? "ask");
  }, [pages, actions]);

  const go = (href: string) => {
    close();
    router.push(href);
  };

  const askHref = `/dashboard/ask-corely?q=${encodeURIComponent(trimmed)}`;
  const showKnowledge = trimmed.length >= MIN_SEARCH_LENGTH;

  let status = "";
  if (showKnowledge) {
    if (searching) status = "Searching your knowledge…";
    else if (searchError) status = `Knowledge search failed. ${searchError}`;
    else if (searchedFor) status = results.length === 1 ? "1 knowledge result" : `${results.length} knowledge results`;
  }

  return (
    <Dialog
      open={open}
      onClose={close}
      title="Search Corely"
      size="lg"
      className="cmdk-palette"
      initialFocus="[cmdk-input]"
    >
      <Command
        label="Search Corely"
        shouldFilter={false}
        loop
        value={selected}
        onValueChange={setSelected}
        className="cmdk-root"
      >
        <div className="cmdk-input-row">
          {searching ? (
            <Loader2 size={18} className="animate-spin cmdk-input-icon" aria-hidden="true" />
          ) : (
            <Search size={18} className="cmdk-input-icon" aria-hidden="true" />
          )}
          <Command.Input
            value={query}
            onValueChange={setQuery}
            placeholder="Search your knowledge, ask a question or jump to a page…"
            className="cmdk-input"
            aria-describedby="cmdk-status"
          />
        </div>

        <div id="cmdk-status" className="cmdk-status" role="status" aria-live="polite">
          {status}
        </div>

        <Command.List className="cmdk-list" label="Results">
          {pages.length > 0 && (
            <Command.Group heading="Go to">
              {pages.map(p => (
                <Command.Item key={p.id} value={p.id} onSelect={() => go(p.href)}>
                  <span className="cmdk-item-icon"><p.icon size={16} aria-hidden={true} /></span>
                  <span className="cmdk-item-label">{p.label}</span>
                  {goKeys(p.href) && <Kbd keys={goKeys(p.href)!} className="cmdk-item-kbd" />}
                </Command.Item>
              ))}
            </Command.Group>
          )}

          {actions.length > 0 && (
            <Command.Group heading="Actions">
              {actions.map(a => (
                <Command.Item key={a.id} value={a.id} onSelect={() => go(a.href)}>
                  <span className="cmdk-item-icon"><a.icon size={16} aria-hidden={true} /></span>
                  <span className="cmdk-item-label">{a.label}</span>
                </Command.Item>
              ))}
            </Command.Group>
          )}

          {trimmed && (
            <Command.Group heading="Ask">
              <Command.Item value="ask" onSelect={() => go(askHref)}>
                <span className="cmdk-item-icon"><Sparkles size={16} aria-hidden={true} /></span>
                <span className="cmdk-item-label">
                  Ask Corely: <strong>{trimmed}</strong>
                </span>
              </Command.Item>
            </Command.Group>
          )}

          {showKnowledge && (
            <Command.Group heading="Knowledge">
              {searchError ? (
                <Command.Item value="retry-search" onSelect={() => setRetryTick(t => t + 1)} className="cmdk-item--error">
                  <span className="cmdk-item-icon"><RotateCw size={16} aria-hidden={true} /></span>
                  <span className="cmdk-item-label">Search failed: {searchError} Select to try again.</span>
                </Command.Item>
              ) : searching && results.length === 0 ? (
                <div className="cmdk-note" aria-hidden="true">Searching your connected sources…</div>
              ) : searchedFor && results.length === 0 ? (
                <div className="cmdk-note">
                  No matching documents. Ask Corely to look across everything, or connect more sources.
                </div>
              ) : (
                results.map(r => {
                  const meta = r.metadata ?? {};
                  const type = normaliseSourceType(meta.source_type || meta.file_type);
                  const sourceName = SOURCE_LABEL[type] ?? (meta.source_type || meta.file_type || "Document").replace(/_/g, " ");
                  const url = externalUrl(meta.url);
                  const title = meta.document_title || "Untitled document";
                  return (
                    <Command.Item
                      key={r.id}
                      value={`doc-${r.id}`}
                      onSelect={() => {
                        if (url) {
                          window.open(url, "_blank", "noopener,noreferrer");
                          close();
                        } else {
                          go(askHref);
                        }
                      }}
                      className="cmdk-item--result"
                    >
                      <span className="cmdk-item-icon cmdk-item-icon--logo">
                        <SourceLogo type={type} size={16} tile={false} />
                      </span>
                      <span className="cmdk-result">
                        <span className="cmdk-result-head">
                          <span className="cmdk-result-title">{title}</span>
                          <span className="cmdk-result-source">{sourceName}</span>
                        </span>
                        <span className="cmdk-result-snippet">{snippet(r.content, trimmed)}</span>
                        <span className="cmdk-result-action">
                          {url ? (
                            <>Open in {sourceName} <ExternalLink size={12} aria-hidden={true} /></>
                          ) : (
                            <>No link to the original. Select to ask Corely about it.</>
                          )}
                        </span>
                      </span>
                    </Command.Item>
                  );
                })
              )}
            </Command.Group>
          )}
        </Command.List>

        <div className="cmdk-footer" aria-hidden="true">
          <span><kbd className="ui-kbd">↑</kbd><kbd className="ui-kbd">↓</kbd> move</span>
          <span><kbd className="ui-kbd">↵</kbd> select</span>
          <span><kbd className="ui-kbd">Esc</kbd> close</span>
        </div>
      </Command>
    </Dialog>
  );
}
