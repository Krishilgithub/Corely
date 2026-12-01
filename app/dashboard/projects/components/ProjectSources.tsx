"use client";

import { useCallback, useEffect, useState } from "react";
import { formatDistanceToNow } from "date-fns";
import { Check, ExternalLink, Link2, Loader2, Plus, RefreshCw, RotateCcw, X, FileText, ListFilter } from "lucide-react";
import { toast } from "sonner";
import { useConfirm } from "@/components/ui/confirm";
import { ErrorState, LoadMore } from "@/components/ui/feedback";
import { apiFetch, errorMessage } from "@/lib/client-api";
import { EmptyState } from "@/components/ui/empty-state";
import { FilterToolbar } from "@/components/ui/filter-toolbar";
import { Select } from "@/components/ui/select";
import { SourceLogo } from "@/components/ui/source-logo";
import LinkSourcesModal from "./LinkSourcesModal";
import { SOURCE_LABEL, type ProjectLink } from "../types";
import { UrlParamSync, initialUrlParam } from "@/app/dashboard/components/UrlParamSync";

type DocStatus = "confirmed" | "suggested" | "rejected";
const DOC_STATUSES: DocStatus[] = ["confirmed", "suggested", "rejected"];
type DocRow = {
  documentId: string;
  method: string;
  confidence: number;
  status: DocStatus;
  title: string;
  url: string | null;
  fileType: string | null;
  updatedAt: string;
  source: { id: string; name: string; type: string };
};

const METHOD_LABEL: Record<string, string> = {
  linked: "Linked source",
  rule: "Name match",
  ai: "AI match",
  manual: "Added by a person",
};

const SCOPE_LABEL: Record<string, string> = {
  source: "Whole source", channel: "Channel", page: "Page tree", folder: "Folder",
  repo: "Repository", linear_team: "Team", linear_project: "Project",
  asana_project: "Project", jira_project: "Project", confluence_space: "Space",
};

type DocPage = { items: DocRow[]; counts: Record<string, number>; total: number };

type Props = {
  projectId: string;
  links: ProjectLink[];
  canManage: boolean;
  onChanged: () => void;
};

export default function ProjectSources({ projectId, links, canManage, onChanged }: Props) {
  // ?docs=suggested (the "Suggestions to review" tiles) opens the matching list. Mounts in the browser only.
  const [status, setStatus] = useState<DocStatus>(() => initialUrlParam("docs", DOC_STATUSES, "confirmed"));
  const [query, setQuery] = useState("");
  const [rows, setRows] = useState<DocRow[] | null>(null);
  const [counts, setCounts] = useState<Record<string, number>>({});
  const [total, setTotal] = useState(0);
  const [page, setPage] = useState(1);
  const [busy, setBusy] = useState<string | null>(null);
  const [linkOpen, setLinkOpen] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [loadingMore, setLoadingMore] = useState(false);
  const confirm = useConfirm();

  const load = useCallback(async (p = 1, append = false) => {
    const params = new URLSearchParams({ status, page: String(p) });
    if (query.trim()) params.set("q", query.trim());
    if (append) setLoadingMore(true);
    try {
      const data = await apiFetch<DocPage>(`/api/projects/${projectId}/documents?${params}`);
      setLoadError(null);
      setCounts(data.counts);
      setTotal(data.total);
      setPage(p);
      setRows(prev => (append && prev ? [...prev, ...data.items] : data.items));
    } catch (err) {
      if (append) toast.error("Couldn't load more documents", { description: errorMessage(err) });
      else setLoadError(errorMessage(err, "Couldn't load this project's documents."));
    } finally {
      setLoadingMore(false);
    }
  }, [projectId, status, query]);

  useEffect(() => {
    const t = setTimeout(() => load(1), query ? 250 : 0);
    return () => clearTimeout(t);
  }, [load, query]);

  const setDocStatus = async (row: DocRow, next: "confirmed" | "rejected") => {
    setBusy(row.documentId);
    try {
      await apiFetch(`/api/projects/${projectId}/documents/${row.documentId}`, { method: "PATCH", json: { status: next } });
      toast.success(
        next === "confirmed"
          ? row.status === "rejected" ? `Restored "${row.title}" to the project` : `Added "${row.title}" to the project`
          : row.status === "suggested" ? `Rejected "${row.title}"` : `Removed "${row.title}" from the project`
      );
      await load(1);
      onChanged();
    } catch (err) {
      toast.error("Couldn't update this document", { description: errorMessage(err) });
    } finally {
      setBusy(null);
    }
  };

  const unlink = async (link: ProjectLink) => {
    const ok = await confirm({
      title: `Unlink ${link.scopeName}?`,
      description: "Documents that only belong to the project through this link leave the project, and Corely stops adding new ones from it. Nothing is deleted from the source.",
      confirmLabel: "Unlink",
      tone: "danger",
    });
    if (!ok) return;
    setBusy(link.id);
    try {
      await apiFetch(`/api/projects/${projectId}/links/${link.id}`, { method: "DELETE" });
      toast.success(`Unlinked ${link.scopeName}`);
      onChanged();
      load(1);
    } catch (err) {
      toast.error("Couldn't unlink this source", { description: errorMessage(err) });
    } finally {
      setBusy(null);
    }
  };

  const refresh = async () => {
    setBusy("refresh");
    try {
      const t = await apiFetch<{ linked: number; rule: number; suggested: number }>(`/api/projects/${projectId}/refresh`, { method: "POST" });
      toast.success("Project documents checked again", {
        description: `${t.linked} from linked sources, ${t.rule} by name, ${t.suggested} to review.`,
      });
      onChanged();
      load(1);
    } catch (err) {
      toast.error("Couldn't check the project's documents", { description: errorMessage(err) });
    } finally {
      setBusy(null);
    }
  };

  return (
    <div className="pj-stack">
      <UrlParamSync name="docs" value={status} onChange={setStatus} values={DOC_STATUSES} defaultValue="confirmed" />
      {/* Linked scopes */}
      <div className="ui-card">
        <div className="ui-card-header">
          <div>
            <div className="type-heading">Linked sources</div>
            <div className="type-caption">Everything inside a linked channel, folder, page or repo belongs to this project.</div>
          </div>
          {canManage && (
            <div className="ui-page-header__actions">
              <button type="button" className="ui-btn ui-btn--secondary ui-btn--sm" onClick={refresh} disabled={busy === "refresh"}>
                {busy === "refresh" ? <Loader2 className="animate-spin" /> : <RefreshCw />} Check again
              </button>
              <button type="button" className="ui-btn ui-btn--primary ui-btn--sm" onClick={() => setLinkOpen(true)}>
                <Plus /> Link sources
              </button>
            </div>
          )}
        </div>
        {links.length === 0 ? (
          <EmptyState
            compact
            icon={<Link2 />}
            title="No sources linked yet"
            description="Link the project's Slack channels, Notion pages, Drive folders, repos or Linear teams. Corely also finds documents that mention the project by name."
            action={canManage && <button type="button" className="ui-btn ui-btn--primary" onClick={() => setLinkOpen(true)}><Plus /> Link sources</button>}
          />
        ) : (
          <div className="pj-list">
            {links.map(l => (
              <div key={l.id} className="pj-list-row">
                <div className="pj-ident">
                  <SourceLogo type={l.source.type} />
                  <div>
                    <span className="pj-name">{l.scopeName}</span>
                    <span className="pj-sub">{SOURCE_LABEL[l.source.type] ?? l.source.type} · {SCOPE_LABEL[l.scopeType] ?? l.scopeType} · {l.source.name}</span>
                  </div>
                </div>
                {canManage && (
                  <button type="button" className="ui-btn ui-btn--ghost ui-btn--sm" onClick={() => unlink(l)} aria-label={`Unlink ${l.scopeName}`} disabled={busy === l.id}>
                    {busy === l.id ? <Loader2 className="animate-spin" /> : <X />} Unlink
                  </button>
                )}
              </div>
            ))}
          </div>
        )}
      </div>

      {/* Documents in the project */}
      <div className="ui-card">
        <div className="ui-card-header pj-wrap">
          <div>
            <div className="type-heading">Documents</div>
            <div className="type-caption">What Corely counts as part of this project, and how it knows.</div>
          </div>
          <FilterToolbar
            search={{ value: query, onChange: setQuery, placeholder: "Search titles" }}
            actions={
              <Select
                size="sm"
                aria-label="Show documents"
                leadingIcon={<ListFilter size={14} />}
                value={status}
                onChange={v => setStatus(v as DocStatus)}
                options={(["confirmed", "suggested", "rejected"] as DocStatus[]).map(s => ({
                  value: s,
                  label: s === "confirmed" ? "In project" : s === "suggested" ? "To review" : "Rejected",
                  count: counts[s] ?? 0,
                }))}
                menuWidth={200}
              />
            }
          />
        </div>

        {loadError ? (
          <ErrorState compact title="Couldn't load documents" message={loadError} onRetry={() => load(1)} />
        ) : rows === null ? (
          <div className="ui-card-body pj-stack">{[0, 1, 2].map(i => <div key={i} className="ui-skeleton pj-skel-doc" />)}</div>
        ) : rows.length === 0 ? (
          <EmptyState
            compact
            icon={<FileText />}
            title={status === "suggested" ? "Nothing to review" : status === "rejected" ? "No rejected documents" : "No documents yet"}
            description={
              status === "suggested"
                ? "Documents that mention the project by name show up here for you to confirm."
                : status === "rejected"
                  ? "Documents you remove from the project stay here, so Corely does not add them back."
                  : "Link a source, or give the project a key and other names so Corely can find its documents."
            }
          />
        ) : (
          <div className="pj-list">
            {rows.map(r => (
              <div key={r.documentId} className="pj-list-row pj-doc-row">
                <div className="pj-ident">
                  <SourceLogo type={r.source.type} />
                  <div>
                    {r.url ? (
                      <a className="pj-name" href={r.url} target="_blank" rel="noreferrer">{r.title} <ExternalLink size={12} className="pj-inline-icon" aria-hidden="true" /><span className="sr-only">(opens in a new tab)</span></a>
                    ) : <span className="pj-name">{r.title}</span>}
                    <span className="pj-sub">
                      {SOURCE_LABEL[r.source.type] ?? r.source.type} · updated {formatDistanceToNow(new Date(r.updatedAt), { addSuffix: true })}
                    </span>
                  </div>
                </div>
                <div className="pj-doc-meta">
                  <span className={`ui-badge ${r.method === "linked" ? "ui-badge--accent" : "ui-badge--neutral"}`}>{METHOD_LABEL[r.method] ?? r.method}</span>
                  {r.method !== "linked" && r.method !== "manual" && (
                    <span className="pj-sub pj-num">{Math.round(r.confidence * 100)}%</span>
                  )}
                  {canManage && (
                    r.status === "suggested" ? (
                      <>
                        <button type="button" className="ui-btn ui-btn--secondary ui-btn--sm" onClick={() => setDocStatus(r, "confirmed")} disabled={busy === r.documentId}><Check /> Confirm</button>
                        <button type="button" className="ui-btn ui-btn--ghost ui-btn--sm" onClick={() => setDocStatus(r, "rejected")} disabled={busy === r.documentId}><X /> Reject</button>
                      </>
                    ) : r.status === "confirmed" ? (
                      <button type="button" className="ui-btn ui-btn--ghost ui-btn--sm" onClick={() => setDocStatus(r, "rejected")} disabled={busy === r.documentId} aria-label={`Remove ${r.title} from project`}><X /> Remove</button>
                    ) : (
                      <button type="button" className="ui-btn ui-btn--ghost ui-btn--sm" onClick={() => setDocStatus(r, "confirmed")} disabled={busy === r.documentId}><RotateCcw /> Restore</button>
                    )
                  )}
                </div>
              </div>
            ))}
          </div>
        )}
        {!loadError && rows && rows.length < total && (
          <div className="pj-more">
            <LoadMore
              hasMore
              loading={loadingMore}
              onLoadMore={() => load(page + 1, true)}
              label={`Show more (${(total - rows.length).toLocaleString()} left)`}
            />
          </div>
        )}
      </div>

      <LinkSourcesModal
        open={linkOpen}
        projectId={projectId}
        existing={links}
        onClose={() => setLinkOpen(false)}
        onLinked={msg => { setLinkOpen(false); toast.success(msg); onChanged(); load(1); }}
      />
    </div>
  );
}
