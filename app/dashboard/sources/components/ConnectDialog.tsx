"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import {
  ArrowLeft,
  Ban,
  Check,
  ChevronRight,
  Eye,
  EyeOff,
  Inbox,
  KeyRound,
  Loader2,
  MessageSquarePlus,
  Plus,
  RefreshCw,
  Search,
  Settings2,
  Upload,
  Users,
  Zap,
} from "lucide-react";
import Link from "next/link";
import { toast } from "sonner";
import { Dialog } from "@/components/ui/dialog";
import { EmptyState } from "@/components/ui/empty-state";
import { SegmentedControl } from "@/components/ui/segmented-control";
import { SourceLogo } from "@/components/ui/source-logo";
import { StatusBadge } from "@/components/ui/status-badge";
import { apiFetch, errorMessage } from "@/lib/client-api";
import {
  ACTION_MODE_TEXT,
  AVAILABILITY_TEXT,
  CONNECT_BLOCK_TEXT,
  type ConnectorAvailability,
  type ConnectorPolicy,
  type ConnectorRequest,
} from "@/lib/connector-policy";
import { AVAILABLE_CATEGORIES, CATEGORY_LABEL, CONNECTORS, PLANNED, connectorFor, microsoftAdminConsentPath, type Connector } from "./catalog";
import { factsFor } from "./catalog/facts";
import { ConnectorAdminPanel } from "./ConnectorAdminPanel";
import { audienceText, meterText, rowStatus, ruleFor, syncText, toolRequestTally, type PolicyData } from "./connect-model";
import type { Source } from "./source-utils";
import "../add-sources.css";

type Pane = string; // a connector type, or one of the special panes below
const UPLOAD = "@upload";
const REQUESTS = "@requests";
const DEFAULTS = "@defaults";
const ASK = "@ask";
type ListFilter = "all" | "connected" | "available";

/**
 * "Add a source": a two-pane connector picker. The left pane lists every connector with its status
 * for this person (connected, needs attention, turned off, admins only, not set up on this server).
 * The right pane answers the trust questions before sign-in: what Corely reads and never reads, the
 * access it asks for, who will see it, how it syncs and what automations can do there. People who
 * manage sources also govern each connector from that pane (ConnectorAdminPanel), review requests
 * and set the default for new connectors. Data: GET /api/sources/policy.
 */
export function ConnectDialog({
  open,
  onClose,
  sources,
  onDuplicateDrive,
  onUpload,
  onDemoConnected,
}: {
  open: boolean;
  onClose: () => void;
  sources: Source[];
  onDuplicateDrive: (source: Source) => Promise<void>;
  onUpload: () => void;
  /** A demo connector was added: refresh the list and watch it sync. */
  onDemoConnected?: () => void;
}) {
  const [query, setQuery] = useState("");
  const [filter, setFilter] = useState<ListFilter>("all");
  const [pane, setPane] = useState<Pane | null>(null);
  // Phones show one pane at a time: the list, or the detail after a tap.
  const [mobileDetail, setMobileDetail] = useState(false);
  const [data, setData] = useState<PolicyData | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [duplicating, setDuplicating] = useState(false);

  const load = useCallback(async () => {
    setLoadError(null);
    try {
      setData(await apiFetch<PolicyData>("/api/sources/policy"));
    } catch (err) {
      setLoadError(errorMessage(err, "Couldn't load connector settings."));
    }
  }, []);

  useEffect(() => {
    if (!open) return;
    void load();
    setMobileDetail(false);
  }, [open, load]);

  const myRequests = useMemo(() => (data?.requests ?? []).filter((r) => !data?.userId || r.userId === data.userId), [data]);
  const q = query.trim().toLowerCase();
  const matches = (c: Pick<Connector, "name" | "description">) => !q || `${c.name} ${c.description}`.toLowerCase().includes(q);

  const sections = AVAILABLE_CATEGORIES.map((category) => ({
    category,
    connectors: CONNECTORS.filter((c) => {
      if (c.category !== category || !matches(c)) return false;
      if (filter === "all") return true;
      const n = sources.filter((s) => s.type === c.type).length;
      return filter === "connected" ? n > 0 : n === 0;
    }),
    showUpload: category === "files" && filter !== "connected" && (!q || "upload a file pdf doc txt markdown csv json".includes(q)),
  })).filter((s) => s.connectors.length > 0 || s.showUpload);
  const planned = PLANNED.filter((p) => !q || `${p.name} ${p.detail ?? ""}`.toLowerCase().includes(q));
  const firstType = sections[0]?.connectors[0]?.type ?? (sections[0]?.showUpload ? UPLOAD : null);
  const current = pane ?? firstType;
  const openRequests = data?.canManage ? data.requests.length : 0;

  const choose = (p: Pane) => {
    setPane(p);
    setMobileDetail(true);
  };

  const meter = data ? meterText(data.usage) : null;

  // Show the saved policy at once, then re-read so statuses and what this person may do follow it.
  const setPolicy = (policy: ConnectorPolicy) => {
    setData((d) => (d ? { ...d, policy } : d));
    void load();
  };

  return (
    <Dialog
      open={open}
      onClose={onClose}
      size="xl"
      className="src-connect-dialog asx-dialog"
      title="Add a source"
      description="Connect a tool or upload a file. See exactly what Corely reads and who sees it before you sign in."
      footer={
        <div className="asx-foot">
          {meter ? (
            <span className={`asx-meter${meter.full ? " is-full" : ""}`}>
              {meter.ratio !== null && (
                <span className="asx-meter__bar" aria-hidden="true">
                  <span style={{ width: `${Math.round(meter.ratio * 100)}%` }} />
                </span>
              )}
              <span className="type-caption">{meter.text}</span>
              {meter.full && (
                <Link href="/dashboard/settings/billing" className="asx-link">
                  Upgrade
                </Link>
              )}
            </span>
          ) : (
            <span className="type-caption">You can disconnect a source at any time from its menu.</span>
          )}
          <span className="type-caption asx-foot__right">Read only for search · disconnect any time</span>
        </div>
      }
    >
      <div className="asx" data-mobile-detail={mobileDetail || undefined}>
        {/* ── List ─────────────────────────────────────── */}
        <div className="asx-list" aria-label="Connectors">
          <div className="asx-list__tools">
            <div className="src-search src-search--full src-search--sm">
              <Search aria-hidden="true" />
              <input
                type="search"
                className="ui-input"
                placeholder="Search integrations"
                aria-label="Search integrations"
                value={query}
                onChange={(e) => setQuery(e.target.value)}
              />
            </div>
            <SegmentedControl
              label="Show"
              size="sm"
              fullWidth
              value={filter}
              onChange={setFilter}
              segments={[
                { value: "all", label: "All" },
                { value: "connected", label: "Connected" },
                { value: "available", label: "Not yet" },
              ]}
            />
          </div>

          <div className="asx-list__scroll">
            {data?.canManage && (
              <div className="asx-group">
                <button type="button" className="asx-item" data-active={current === REQUESTS || undefined} onClick={() => choose(REQUESTS)}>
                  <span className="asx-item__icon"><Inbox size={16} aria-hidden="true" /></span>
                  <span className="asx-item__name">Requests</span>
                  {openRequests > 0 && <span className="asx-count tabular">{openRequests}</span>}
                  <ChevronRight className="asx-item__chev" aria-hidden="true" />
                </button>
                <button type="button" className="asx-item" data-active={current === DEFAULTS || undefined} onClick={() => choose(DEFAULTS)}>
                  <span className="asx-item__icon"><Settings2 size={16} aria-hidden="true" /></span>
                  <span className="asx-item__name">Workspace defaults</span>
                  <span className="asx-item__meta">{AVAILABILITY_TEXT[data.policy.defaultAvailability].label}</span>
                  <ChevronRight className="asx-item__chev" aria-hidden="true" />
                </button>
              </div>
            )}

            {sections.length === 0 && planned.length === 0 && (
              <EmptyState compact icon={<Search />} title={`Nothing matches “${query}”`} description="Ask your admin for it below." />
            )}

            {sections.map(({ category, connectors, showUpload }) => (
              <div key={category} className="asx-group" role="group" aria-labelledby={`asx-cat-${category}`}>
                <h3 id={`asx-cat-${category}`} className="asx-group__label">{CATEGORY_LABEL[category]}</h3>
                {connectors.map((c) => {
                  const st = rowStatus(c.type, sources, data, myRequests);
                  return (
                    <button
                      key={c.type}
                      type="button"
                      className="asx-item"
                      data-active={current === c.type || undefined}
                      data-muted={!st.canConnect || undefined}
                      onClick={() => choose(c.type)}
                    >
                      <SourceLogo type={c.type} size={16} tileSize={28} />
                      <span className="asx-item__name">{c.name}</span>
                      {st.label && (
                        <span className={`asx-status asx-status--${st.tone}`}>
                          {st.tone !== "neutral" && <span className="asx-status__dot" aria-hidden="true" />}
                          {st.label}
                        </span>
                      )}
                      <ChevronRight className="asx-item__chev" aria-hidden="true" />
                    </button>
                  );
                })}
                {showUpload && (
                  <button type="button" className="asx-item" data-active={current === UPLOAD || undefined} onClick={() => choose(UPLOAD)}>
                    <SourceLogo type="manual_upload" size={14} tileSize={28} />
                    <span className="asx-item__name">Upload a file</span>
                    <ChevronRight className="asx-item__chev" aria-hidden="true" />
                  </button>
                )}
              </div>
            ))}

            {planned.length > 0 && (
              <div className="asx-group">
                <h3 className="asx-group__label">Planned</h3>
                {planned.map((p) => (
                  <div key={p.type} className="asx-item" data-muted>
                    <SourceLogo type={p.type} size={16} tileSize={28} />
                    <span className="asx-item__name">{p.name}</span>
                    <span className="asx-status asx-status--neutral">Not yet</span>
                  </div>
                ))}
              </div>
            )}

            <div className="asx-group">
              <button type="button" className="asx-item asx-item--ask" data-active={current === ASK || undefined} onClick={() => choose(ASK)}>
                <span className="asx-item__icon"><MessageSquarePlus size={16} aria-hidden="true" /></span>
                <span className="asx-item__name">Don&apos;t see your tool?</span>
                <ChevronRight className="asx-item__chev" aria-hidden="true" />
              </button>
            </div>
          </div>
        </div>

        {/* ── Detail ───────────────────────────────────── */}
        <div className="asx-detail" aria-live="polite">
          <button type="button" className="asx-back ui-btn ui-btn--ghost ui-btn--sm" onClick={() => setMobileDetail(false)}>
            <ArrowLeft aria-hidden="true" /> All connectors
          </button>
          {loadError && (
            <div className="asx-banner" role="alert">
              <span>{loadError} Status and admin settings may be missing.</span>
              <button type="button" className="ui-btn ui-btn--ghost ui-btn--sm" onClick={() => void load()}>
                <RefreshCw aria-hidden="true" /> Retry
              </button>
            </div>
          )}
          {current === REQUESTS && data ? (
            <RequestsPane data={data} onChange={load} />
          ) : current === DEFAULTS && data ? (
            <DefaultsPane data={data} onSaved={setPolicy} />
          ) : current === ASK ? (
            <AskPane initial={query} requests={myRequests} onSent={load} />
          ) : current === UPLOAD ? (
            <UploadPane
              onUpload={() => {
                onClose();
                onUpload();
              }}
            />
          ) : current && connectorFor(current) ? (
            <ConnectorPane
              connector={connectorFor(current)!}
              sources={sources}
              data={data}
              requests={myRequests}
              onRequested={load}
              onPolicySaved={setPolicy}
              onDemoConnected={onDemoConnected}
              duplicating={duplicating}
              onDuplicateDrive={async (s) => {
                setDuplicating(true);
                try {
                  await onDuplicateDrive(s);
                } finally {
                  setDuplicating(false);
                }
              }}
            />
          ) : (
            <EmptyState compact icon={<Search />} title="Pick a connector" description="Choose a tool on the left to see what Corely reads." />
          )}
        </div>
      </div>
    </Dialog>
  );
}

// ── Connector detail ─────────────────────────────────────────────────────────

function ConnectorPane({
  connector: c,
  sources,
  data,
  requests,
  onRequested,
  onPolicySaved,
  onDemoConnected,
  duplicating,
  onDuplicateDrive,
}: {
  connector: Connector;
  sources: Source[];
  data: PolicyData | null;
  requests: ConnectorRequest[];
  onRequested: () => void;
  onPolicySaved: (p: ConnectorPolicy) => void;
  onDemoConnected?: () => void;
  duplicating: boolean;
  onDuplicateDrive: (s: Source) => Promise<void>;
}) {
  const st = rowStatus(c.type, sources, data, requests);
  const facts = factsFor(c.type);
  const rule = ruleFor(data, c.type);
  const actions = data?.actions[c.type] ?? [];
  const existingDrive = c.type === "google_drive" ? sources.find((s) => s.type === "google_drive") : undefined;
  const full = data ? meterText(data.usage).full : false;
  const block = data?.blocks[c.type] ?? null;
  const myRequest = requests.find((r) => r.type === c.type && r.kind === "connect");
  const [asking, setAsking] = useState(false);
  const [note, setNote] = useState("");
  const [sending, setSending] = useState(false);
  const [demoConnecting, setDemoConnecting] = useState(false);

  useEffect(() => {
    setAsking(false);
    setNote("");
  }, [c.type]);

  const sendRequest = async () => {
    setSending(true);
    try {
      await apiFetch("/api/sources/requests", { method: "POST", json: { type: c.type, kind: "connect", note: note.trim() || undefined } });
      toast.success(`Asked an admin for ${c.name}`, { description: "You'll get a notification when it's approved." });
      setAsking(false);
      onRequested();
    } catch (err) {
      toast.error("Couldn't send the request", { description: errorMessage(err) });
    } finally {
      setSending(false);
    }
  };

  // Demo workspace: add the sample data for this connector, no sign-in (POST /api/demo/connect).
  const connectDemo = async () => {
    setDemoConnecting(true);
    try {
      await apiFetch("/api/demo/connect", { method: "POST", json: { type: c.type } });
      toast.success(`${c.name} connected`, {
        description: "Sample data is syncing now.",
        action: { label: "Watch the pipeline", onClick: () => window.location.assign("/dashboard/pipeline") },
      });
      onDemoConnected?.();
    } catch (err) {
      toast.error(`Couldn't connect ${c.name}`, { description: errorMessage(err) });
    } finally {
      setDemoConnecting(false);
    }
  };

  const withdraw = async () => {
    if (!myRequest) return;
    try {
      await apiFetch(`/api/sources/requests/${myRequest.id}`, { method: "DELETE" });
      onRequested();
    } catch (err) {
      toast.error("Couldn't withdraw the request", { description: errorMessage(err) });
    }
  };

  let cta: React.ReactNode;
  let ctaNote: string | null = null;
  if (data?.demo) {
    cta = (
      <button type="button" className="ui-btn ui-btn--primary" onClick={() => void connectDemo()} disabled={demoConnecting}>
        {st.count > 0 ? "Sync sample data again" : demoConnecting ? "Connecting…" : `Connect ${c.name}`}
      </button>
    );
    ctaNote = `Demo workspace: this adds sample ${c.name} data from Fieldwise, a fictional company. No sign-in, and nothing is sent to ${c.name}.`;
  } else if (st.kind === "not_set_up") {
    cta = <button type="button" className="ui-btn ui-btn--secondary" disabled>Not set up</button>;
    ctaNote = data?.canManage
      ? `This server has no OAuth app for ${c.name} yet. Add its client ID and secret to the environment (docs/OWNER_CHECKLIST.md), then redeploy.`
      : `${c.name} isn't set up on this server yet. Ask your admin.`;
  } else if (st.kind === "requested") {
    cta = (
      <button type="button" className="ui-btn ui-btn--secondary" onClick={() => void withdraw()}>
        <Check aria-hidden="true" /> Requested · Withdraw
      </button>
    );
    ctaNote = "An admin has your request. You'll get a notification when it's approved.";
  } else if (block) {
    cta = (
      <button type="button" className="ui-btn ui-btn--primary" onClick={() => setAsking(true)} disabled={asking}>
        <MessageSquarePlus aria-hidden="true" /> Ask an admin
      </button>
    );
    ctaNote = CONNECT_BLOCK_TEXT[block];
  } else if (full) {
    cta = <button type="button" className="ui-btn ui-btn--secondary" disabled>Connect</button>;
    ctaNote = "Your plan's source limit is reached. Upgrade or remove a source to connect another.";
  } else {
    cta = (
      // Full-page navigation: the route starts the provider's OAuth flow.
      <a href={c.connectPath} className="ui-btn ui-btn--primary" aria-label={st.count > 0 ? `Connect another ${c.name} account` : `Connect ${c.name}`}>
        {st.count > 0 ? <Plus aria-hidden="true" /> : null}
        {st.count > 0 ? "Connect another" : `Connect ${c.name}`}
      </a>
    );
  }

  return (
    <div className="asx-pane">
      <header className="asx-pane__head">
        <SourceLogo type={c.type} size={24} tileSize={48} />
        <div className="asx-pane__titles">
          <h3 className="asx-pane__title">{c.name}</h3>
          <span className="asx-pane__sub">
            {CATEGORY_LABEL[c.category]}
            {st.label && (
              <StatusBadge tone={st.tone} dot={st.tone !== "neutral"}>
                {st.label}
              </StatusBadge>
            )}
          </span>
        </div>
        <div className="asx-pane__cta">{asking ? null : cta}</div>
      </header>
      {ctaNote && <p className="asx-pane__note">{ctaNote}</p>}

      {asking && (
        <div className="asx-ask">
          <label htmlFor="asx-ask-note" className="asx-field__label">Why do you need {c.name}? (optional)</label>
          <textarea id="asx-ask-note" className="ui-input asx-ask__text" rows={2} maxLength={300} value={note} onChange={(e) => setNote(e.target.value)} placeholder="For example: our support team answers from Zendesk macros" />
          <div className="asx-ask__row">
            <button type="button" className="ui-btn ui-btn--ghost ui-btn--sm" onClick={() => setAsking(false)}>Cancel</button>
            <button type="button" className="ui-btn ui-btn--primary ui-btn--sm" onClick={() => void sendRequest()} disabled={sending} aria-busy={sending}>
              {sending ? "Sending…" : "Send request"}
            </button>
          </div>
        </div>
      )}

      <p className="asx-pane__lead">{c.description}.</p>

      <dl className="asx-facts">
        {facts && (
          <div className="asx-fact">
            <dt><EyeOff size={14} aria-hidden="true" /> Never reads</dt>
            <dd>
              <ul>{facts.neverReads.map((x) => <li key={x}>{x}</li>)}</ul>
            </dd>
          </div>
        )}
        {facts && (
          <div className="asx-fact">
            <dt><KeyRound size={14} aria-hidden="true" /> Access it asks for</dt>
            <dd>
              <ul>{facts.access.map((x) => <li key={x}>{x}</li>)}</ul>
            </dd>
          </div>
        )}
        <div className="asx-fact">
          <dt><Users size={14} aria-hidden="true" /> Who sees it in Corely</dt>
          <dd>{audienceText(rule, data?.roles ?? null, facts?.defaultAudience ?? "Follows the tool's own sharing")}</dd>
        </div>
        <div className="asx-fact">
          <dt><RefreshCw size={14} aria-hidden="true" /> Sync</dt>
          <dd>{syncText(rule)}</dd>
        </div>
        <div className="asx-fact asx-fact--wide">
          <dt><Zap size={14} aria-hidden="true" /> In automations</dt>
          <dd>
            {actions.length === 0 ? (
              "Corely only reads this tool. No automation can act in it."
            ) : rule.actions === "read_only" ? (
              <>Read only: an admin turned off actions in {c.name}.</>
            ) : (
              <>
                <span className="asx-actions">
                  {actions.map((a) => <span key={a} className="asx-pill">{a}</span>)}
                </span>
                <span className="asx-fact__sub">
                  {rule.actions === "approval" ? "Every action waits for someone to approve it." : "Each workflow's own approval steps apply; Ask Corely always asks first."}
                </span>
              </>
            )}
          </dd>
        </div>
        {rule.exclude && (rule.exclude.keywords.length || rule.exclude.locations.length || rule.exclude.fileTypes.length || rule.exclude.olderThanMonths) ? (
          <div className="asx-fact asx-fact--wide">
            <dt><Ban size={14} aria-hidden="true" /> Never indexed here</dt>
            <dd className="asx-actions">
              {rule.exclude.keywords.map((k) => <span key={`k${k}`} className="asx-pill">Title: {k}</span>)}
              {rule.exclude.locations.map((k) => <span key={`l${k}`} className="asx-pill">In: {k}</span>)}
              {rule.exclude.fileTypes.map((k) => <span key={`f${k}`} className="asx-pill">.{k}</span>)}
              {rule.exclude.olderThanMonths ? <span className="asx-pill">Older than {rule.exclude.olderThanMonths} months</span> : null}
            </dd>
          </div>
        ) : null}
      </dl>

      {(c.alternateConnects?.length || existingDrive || c.type.startsWith("microsoft_")) && st.canConnect && (
        <div className="asx-more">
          {c.alternateConnects?.map((alt) => (
            <a key={alt.href} href={alt.href} className="ui-btn ui-btn--ghost ui-btn--sm" aria-label={`${alt.label}: ${c.name}`}>
              {alt.label}
              {alt.description ? <span className="type-caption"> · {alt.description}</span> : null}
            </a>
          ))}
          {existingDrive && (
            <button type="button" className="ui-btn ui-btn--ghost ui-btn--sm" disabled={duplicating} onClick={() => void onDuplicateDrive(existingDrive)}>
              {duplicating ? <Loader2 className="animate-spin" aria-hidden="true" /> : <Plus aria-hidden="true" />}
              {duplicating ? "Adding…" : `Add another folder from ${existingDrive.name}`}
            </button>
          )}
          {data?.canManage && c.type.startsWith("microsoft_") && !c.alternateConnects?.length && (
            <a href={microsoftAdminConsentPath(c.type)} className="ui-btn ui-btn--ghost ui-btn--sm">
              Approve for your Microsoft 365 organization
            </a>
          )}
        </div>
      )}

      {data?.canManage && data.roles && (
        <ConnectorAdminPanel
          type={c.type}
          name={c.name}
          policy={data.policy}
          roles={data.roles}
          teams={data.teams ?? []}
          health={data.health?.[c.type] ?? null}
          hasActions={actions.length > 0}
          onSaved={onPolicySaved}
        />
      )}
    </div>
  );
}

function UploadPane({ onUpload }: { onUpload: () => void }) {
  return (
    <div className="asx-pane">
      <header className="asx-pane__head">
        <SourceLogo type="manual_upload" size={22} tileSize={48} />
        <div className="asx-pane__titles">
          <h3 className="asx-pane__title">Upload a file</h3>
          <span className="asx-pane__sub">Files</span>
        </div>
        <div className="asx-pane__cta">
          <button type="button" className="ui-btn ui-btn--primary" onClick={onUpload}>
            <Upload aria-hidden="true" /> Choose file
          </button>
        </div>
      </header>
      <p className="asx-pane__lead">PDF, DOC, DOCX, TXT, MD, CSV or JSON. Corely indexes the text so you can ask about it.</p>
      <dl className="asx-facts">
        <div className="asx-fact">
          <dt><Users size={14} aria-hidden="true" /> Who sees it in Corely</dt>
          <dd>Everyone in the workspace who can see uploads.</dd>
        </div>
        <div className="asx-fact">
          <dt><Eye size={14} aria-hidden="true" /> Stays up to date</dt>
          <dd>No. Upload a new version when the file changes, or connect the tool it lives in.</dd>
        </div>
      </dl>
    </div>
  );
}

// ── Admin panes ──────────────────────────────────────────────────────────────

function RequestsPane({ data, onChange }: { data: PolicyData; onChange: () => void }) {
  const connect = data.requests.filter((r) => r.kind === "connect");
  const tally = toolRequestTally(data.requests);
  const [busy, setBusy] = useState<string | null>(null);
  const roleName = (id: string | null) => (id ? data.roles?.find((r) => r.id === id)?.name : null) ?? null;

  const act = async (id: string, approve: boolean) => {
    setBusy(id);
    try {
      await apiFetch(`/api/sources/requests/${id}`, { method: approve ? "POST" : "DELETE" });
      toast.success(approve ? "Approved. They can connect it now." : "Request dismissed");
      onChange();
    } catch (err) {
      toast.error("Couldn't update the request", { description: errorMessage(err) });
    } finally {
      setBusy(null);
    }
  };
  const dismissAll = async (ids: string[]) => {
    setBusy(ids[0]);
    try {
      for (const id of ids) await apiFetch(`/api/sources/requests/${id}`, { method: "DELETE" });
      onChange();
    } catch (err) {
      toast.error("Couldn't dismiss those requests", { description: errorMessage(err) });
    } finally {
      setBusy(null);
    }
  };

  return (
    <div className="asx-pane">
      <header className="asx-pane__head asx-pane__head--plain">
        <div className="asx-pane__titles">
          <h3 className="asx-pane__title">Requests</h3>
          <span className="asx-pane__sub">Members asking for connectors they can&apos;t add, and tools Corely doesn&apos;t have yet</span>
        </div>
      </header>

      <section className="asx-block">
        <h4 className="asx-block__title">Asked to connect</h4>
        {connect.length === 0 ? (
          <p className="asx-empty">No open requests. When someone can&apos;t connect a tool, their request shows up here.</p>
        ) : (
          <ul className="asx-reqs">
            {connect.map((r) => {
              const c = connectorFor(r.type);
              return (
                <li key={r.id} className="asx-req">
                  <SourceLogo type={r.type} size={14} tileSize={28} />
                  <span className="asx-req__text">
                    <span className="asx-req__title">
                      {r.userName} · {c?.name ?? r.type}
                    </span>
                    <span className="asx-req__meta">
                      {roleName(r.roleId) ? `${roleName(r.roleId)} · ` : ""}
                      {new Date(r.at).toLocaleDateString(undefined, { month: "short", day: "numeric" })}
                      {r.note ? ` · “${r.note}”` : ""}
                    </span>
                  </span>
                  <span className="asx-req__actions">
                    <button type="button" className="ui-btn ui-btn--ghost ui-btn--sm" disabled={busy === r.id} onClick={() => void act(r.id, false)}>
                      Dismiss
                    </button>
                    <button type="button" className="ui-btn ui-btn--secondary ui-btn--sm" disabled={busy === r.id} onClick={() => void act(r.id, true)}>
                      Approve
                    </button>
                  </span>
                </li>
              );
            })}
          </ul>
        )}
      </section>

      <section className="asx-block">
        <h4 className="asx-block__title">Tools people want</h4>
        {tally.length === 0 ? (
          <p className="asx-empty">Nobody has asked for a new tool yet.</p>
        ) : (
          <ul className="asx-reqs">
            {tally.map((t) => (
              <li key={t.name} className="asx-req">
                <span className="asx-req__count tabular">{t.count}</span>
                <span className="asx-req__text">
                  <span className="asx-req__title">{t.name}</span>
                  <span className="asx-req__meta">{t.people.slice(0, 4).join(", ")}{t.people.length > 4 ? ` +${t.people.length - 4}` : ""}</span>
                </span>
                <span className="asx-req__actions">
                  <button type="button" className="ui-btn ui-btn--ghost ui-btn--sm" disabled={busy === t.ids[0]} onClick={() => void dismissAll(t.ids)}>
                    Dismiss
                  </button>
                </span>
              </li>
            ))}
          </ul>
        )}
      </section>
    </div>
  );
}

function DefaultsPane({ data, onSaved }: { data: PolicyData; onSaved: (p: ConnectorPolicy) => void }) {
  const [saving, setSaving] = useState(false);
  const rules = Object.entries(data.policy.connectors);
  const count = (pred: (t: string) => boolean) => CONNECTORS.filter((c) => pred(c.type)).length;
  const off = count((t) => ruleFor(data, t).availability === "off");
  const admins = count((t) => ruleFor(data, t).availability === "admins");
  const readOnly = count((t) => ruleFor(data, t).actions === "read_only");
  const withRules = count((t) => {
    const ex = ruleFor(data, t).exclude;
    return ex.keywords.length + ex.locations.length + ex.fileTypes.length > 0 || ex.olderThanMonths !== null;
  });
  const notSetUp = CONNECTORS.filter((c) => data.setUp[c.type] === false);

  const save = async (v: ConnectorAvailability) => {
    setSaving(true);
    try {
      const res = await apiFetch<{ policy: ConnectorPolicy }>("/api/sources/policy", { method: "PUT", json: { defaultAvailability: v } });
      onSaved(res.policy);
      toast.success(`New connectors: ${AVAILABILITY_TEXT[v].label}`);
    } catch (err) {
      toast.error("Couldn't save the default", { description: errorMessage(err) });
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="asx-pane">
      <header className="asx-pane__head asx-pane__head--plain">
        <div className="asx-pane__titles">
          <h3 className="asx-pane__title">Workspace defaults</h3>
          <span className="asx-pane__sub">How connectors behave unless you set them one by one</span>
        </div>
      </header>

      <div className="asx-admin asx-admin--flat">
        <div className="asx-admin__rows">
          <div className="asx-row">
            <div className="asx-row__label">
              <span className="asx-row__title">Connectors you haven&apos;t configured</span>
              <span className="asx-row__hint">{AVAILABILITY_TEXT[data.policy.defaultAvailability].description} This also covers connectors Corely adds later.</span>
            </div>
            <SegmentedControl
              label="Default availability"
              size="sm"
              value={data.policy.defaultAvailability}
              onChange={(v) => !saving && void save(v)}
              segments={(["on", "admins", "off"] as ConnectorAvailability[]).map((v) => ({ value: v, label: AVAILABILITY_TEXT[v].label }))}
            />
          </div>
        </div>
      </div>

      <div className="asx-stats">
        <div className="asx-stat"><span className="asx-stat__n tabular">{rules.length}</span><span className="asx-stat__l">configured one by one</span></div>
        <div className="asx-stat"><span className="asx-stat__n tabular">{off}</span><span className="asx-stat__l">turned off</span></div>
        <div className="asx-stat"><span className="asx-stat__n tabular">{admins}</span><span className="asx-stat__l">admins only</span></div>
        <div className="asx-stat"><span className="asx-stat__n tabular">{withRules}</span><span className="asx-stat__l">with exclusion rules</span></div>
        <div className="asx-stat"><span className="asx-stat__n tabular">{readOnly}</span><span className="asx-stat__l">read only for automations</span></div>
      </div>

      <dl className="asx-facts">
        <div className="asx-fact asx-fact--wide">
          <dt><Zap size={14} aria-hidden="true" /> Automations</dt>
          <dd>{ACTION_MODE_TEXT.allowed.description} Make a tool read only, or make every action wait for approval, in its own settings.</dd>
        </div>
        {notSetUp.length > 0 && (
          <div className="asx-fact asx-fact--wide">
            <dt><KeyRound size={14} aria-hidden="true" /> Not set up on this server</dt>
            <dd className="asx-actions">
              {notSetUp.map((c) => <span key={c.type} className="asx-pill">{c.name}</span>)}
            </dd>
          </div>
        )}
      </dl>
    </div>
  );
}

function AskPane({ initial, requests, onSent }: { initial: string; requests: ConnectorRequest[]; onSent: () => void }) {
  const [tool, setTool] = useState(initial);
  const [sending, setSending] = useState(false);
  const mine = requests.filter((r) => r.kind === "notify");
  const send = async () => {
    if (!tool.trim()) return;
    setSending(true);
    try {
      await apiFetch("/api/sources/requests", { method: "POST", json: { type: "other", kind: "notify", note: tool.trim() } });
      toast.success(`Asked for ${tool.trim()}`, { description: "Your admins see the request, and how many people want it." });
      setTool("");
      onSent();
    } catch (err) {
      toast.error("Couldn't send the request", { description: errorMessage(err) });
    } finally {
      setSending(false);
    }
  };
  return (
    <div className="asx-pane">
      <header className="asx-pane__head asx-pane__head--plain">
        <div className="asx-pane__titles">
          <h3 className="asx-pane__title">Ask for a tool</h3>
          <span className="asx-pane__sub">Tell your admins which tool Corely should connect next</span>
        </div>
      </header>
      <form
        className="asx-askform"
        onSubmit={(e) => {
          e.preventDefault();
          void send();
        }}
      >
        <label htmlFor="asx-tool" className="asx-field__label">Tool name</label>
        <div className="asx-askform__row">
          <input id="asx-tool" className="ui-input" value={tool} maxLength={80} onChange={(e) => setTool(e.target.value)} placeholder="For example: Gong, ServiceNow, Figma" />
          <button type="submit" className="ui-btn ui-btn--primary" disabled={!tool.trim() || sending} aria-busy={sending}>
            {sending ? "Sending…" : "Ask for it"}
          </button>
        </div>
      </form>
      {mine.length > 0 && (
        <section className="asx-block">
          <h4 className="asx-block__title">You asked for</h4>
          <div className="asx-actions">
            {mine.map((r) => <span key={r.id} className="asx-pill">{r.type === "other" ? r.note : r.type}</span>)}
          </div>
        </section>
      )}
    </div>
  );
}
