"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { formatDistanceToNow } from "date-fns";
import { ArrowUpRight, Check, CheckCircle2, ChevronDown, ChevronRight, Clock, GitBranch, Globe, Loader2, Mail, MessageSquare, Sparkles, X } from "lucide-react";
import { toast } from "sonner";
import { PageHeader } from "@/components/ui/page-header";
import { SegmentedControl } from "@/components/ui/segmented-control";
import { StatusBadge } from "@/components/ui/status-badge";
import { EmptyState } from "@/components/ui/empty-state";
import { ErrorState } from "@/components/ui/feedback";
import { Dialog } from "@/components/ui/dialog";
import { SourceLogo } from "@/components/ui/source-logo";
import { apiFetch, errorMessage } from "@/lib/client-api";
import { useRefreshHandler } from "@/lib/mobile";
import { refreshPendingApprovals } from "../use-pending-approvals";
import { Avatar } from "../../teams/components/AvatarStack";
import { ApprovalPayload, resultLink } from "./ApprovalPayload";
import { APPROVAL_STATUS_LABEL, APPROVAL_STATUS_TONE, type ApprovalItem } from "./types";

type Tab = "pending" | "decided";

export function ProviderIcon({ provider }: { provider: string }) {
  if (provider === "slack" || provider === "linear") return <SourceLogo type={provider} size={16} tileSize={32} />;
  const Icon = provider === "email" ? Mail : provider === "http" ? Globe : provider === "corely" ? Sparkles : MessageSquare;
  return (
    <span className="apv-icon" aria-hidden="true">
      <Icon size={16} />
    </span>
  );
}

export function useDecision(onDone: (item: ApprovalItem) => void) {
  const [busy, setBusy] = useState<string | null>(null);
  const decide = async (item: ApprovalItem, decision: "approve" | "reject", reason?: string, payload?: Record<string, unknown>) => {
    setBusy(item.id);
    try {
      const data = await apiFetch<{ approval: ApprovalItem; result: Record<string, unknown> | null; error: string | null }>(`/api/approvals/${item.id}/decide`, {
        method: "POST",
        json: { decision, reason: reason || null, ...(payload ? { payload } : {}) },
      });
      onDone(data.approval);
      refreshPendingApprovals();
      if (decision === "reject") toast.success("Rejected", { description: item.summary });
      else if (data.error) toast.error("Approved, but the action failed", { description: data.error });
      else {
        const link = resultLink(data.result);
        toast.success("Done", { description: data.approval.summary, ...(link ? { action: { label: link.label, onClick: () => window.open(link.href, "_blank", "noopener") } } : {}) });
      }
      return data.approval;
    } catch (err) {
      toast.error(decision === "approve" ? "Couldn't approve" : "Couldn't reject", { description: errorMessage(err) });
      return null;
    } finally {
      setBusy(null);
    }
  };
  return { busy, decide };
}

export default function ApprovalsInbox() {
  const params = useSearchParams();
  const focusId = params.get("id");
  const [tab, setTab] = useState<Tab>("pending");
  const [items, setItems] = useState<ApprovalItem[] | null>(null);
  const [pendingCount, setPendingCount] = useState(0);
  const [error, setError] = useState<string | null>(null);
  const [open, setOpen] = useState<string | null>(focusId);
  const [rejecting, setRejecting] = useState<ApprovalItem | null>(null);
  const [reason, setReason] = useState("");
  const focused = useRef<HTMLLIElement | null>(null);

  const load = useCallback(async () => {
    try {
      const data = await apiFetch<{ approvals: ApprovalItem[]; pendingCount: number }>(`/api/approvals?status=${tab}`);
      setItems(data.approvals);
      setPendingCount(data.pendingCount);
      setError(null);
    } catch (err) {
      setError(errorMessage(err, "Couldn't load approvals."));
    }
  }, [tab]);

  useEffect(() => {
    setItems(null);
    load();
  }, [load]);
  useRefreshHandler(load);

  useEffect(() => {
    if (focusId && items?.some((i) => i.id === focusId)) focused.current?.scrollIntoView({ block: "center", behavior: "smooth" });
  }, [focusId, items]);

  const { busy, decide } = useDecision((updated) => {
    setItems((prev) => {
      if (!prev) return prev;
      return tab === "pending" ? prev.filter((i) => i.id !== updated.id) : prev.map((i) => (i.id === updated.id ? updated : i));
    });
    setPendingCount((n) => Math.max(0, n - 1));
  });

  const confirmReject = async () => {
    if (!rejecting) return;
    const done = await decide(rejecting, "reject", reason.trim());
    if (done) {
      setRejecting(null);
      setReason("");
    }
  };

  return (
    <div className="apv">
      <PageHeader
        title="Approvals"
        subtitle="Actions waiting for a person before Corely acts in your tools: workflow steps you can approve, and actions Ask Corely proposed to you."
        actions={
          <Link href="/dashboard/workflows" className="ui-btn ui-btn--secondary">
            <GitBranch size={16} aria-hidden="true" /> Automations
          </Link>
        }
      >
        <SegmentedControl<Tab>
          label="Show"
          value={tab}
          onChange={setTab}
          segments={[
            { value: "pending", label: "Waiting", count: pendingCount },
            { value: "decided", label: "Decided" },
          ]}
        />
      </PageHeader>

      {error ? (
        <div className="ui-card">
          <ErrorState title="Couldn't load approvals" message={error} onRetry={load} />
        </div>
      ) : items === null ? (
        <div className="apv-list">
          <div className="ui-skeleton apv-skel" />
          <div className="ui-skeleton apv-skel" />
        </div>
      ) : items.length === 0 ? (
        <div className="ui-card">
          <EmptyState
            icon={<CheckCircle2 />}
            title={tab === "pending" ? "Nothing waiting for you" : "No decisions yet"}
            description={tab === "pending" ? "When a workflow step or an Ask Corely proposal needs your approval, it shows up here." : "Approved, rejected and expired requests appear here."}
            action={
              <Link href="/dashboard/workflows" className="ui-btn ui-btn--secondary">
                Open Automations
              </Link>
            }
          />
        </div>
      ) : (
        <ul className="apv-list" aria-label={tab === "pending" ? "Waiting for approval" : "Decided"}>
          {items.map((item) => {
            const isOpen = open === item.id;
            const link = resultLink(item.result);
            const err = typeof item.result?.error === "string" ? item.result.error : null;
            return (
              <li
                key={item.id}
                ref={item.id === focusId ? focused : undefined}
                className={`ui-card apv-card${item.id === focusId ? " apv-card--focus" : ""}`}
                data-status={item.status}
              >
                <div className="apv-card__head">
                  <ProviderIcon provider={item.provider} />
                  <div className="apv-card__text">
                    <div className="apv-card__title">{item.actionLabel}</div>
                    <p className="apv-card__summary">{item.summary}</p>
                  </div>
                  <StatusBadge tone={APPROVAL_STATUS_TONE[item.status]} dot>{APPROVAL_STATUS_LABEL[item.status]}</StatusBadge>
                </div>

                <div className="apv-meta">
                  {item.kind === "workflow" ? (
                    <>
                      <span className="apv-meta__item">
                        <GitBranch aria-hidden="true" />
                        {item.workflowId ? (
                          <Link className="apv-meta__link" href={`/dashboard/workflows?workflow=${item.workflowId}${item.runId ? `&run=${item.runId}` : ""}`}>
                            {item.workflowTitle ?? "workflow"}
                          </Link>
                        ) : (
                          item.workflowTitle ?? "Workflow"
                        )}
                      </span>
                      {item.requestedByName && (
                        <span className="apv-meta__item">
                          <Avatar person={{ name: item.requestedByName }} size="sm" />
                          Runs as {item.requestedByName}
                        </span>
                      )}
                    </>
                  ) : (
                    <span className="apv-meta__item">
                      <Sparkles aria-hidden="true" />
                      Proposed by Ask Corely for you
                    </span>
                  )}
                  <span className="apv-meta__item">
                    <Clock aria-hidden="true" />
                    <time dateTime={item.createdAt}>{formatDistanceToNow(new Date(item.createdAt), { addSuffix: true })}</time>
                  </span>
                  {item.status === "pending" && item.expiresAt && (
                    <span className="apv-meta__item apv-meta__item--warn">Expires {formatDistanceToNow(new Date(item.expiresAt), { addSuffix: true })}</span>
                  )}
                  {item.decidedByName && item.status !== "pending" && (
                    <span className="apv-meta__item">
                      <Avatar person={{ name: item.decidedByName }} size="sm" />
                      {item.decidedByName}
                      {item.decidedAt ? ` · ${formatDistanceToNow(new Date(item.decidedAt), { addSuffix: true })}` : ""}
                    </span>
                  )}
                </div>

                {item.reason && item.status !== "pending" && <p className="apv-reason">“{item.reason}”</p>}
                {err && <p className="wf-field-error">{err}</p>}
                {link && (
                  <a className="apv-result-link" href={link.href} target="_blank" rel="noopener noreferrer">
                    {link.label} <ArrowUpRight size={14} aria-hidden="true" />
                  </a>
                )}

                <div className="apv-payload-wrap">
                  <button type="button" className="apv-toggle" aria-expanded={isOpen} onClick={() => setOpen(isOpen ? null : item.id)}>
                    {isOpen ? <ChevronDown size={14} /> : <ChevronRight size={14} />} Exactly what will be sent
                  </button>
                  {isOpen && <ApprovalPayload payload={item.payload} />}
                </div>

                {item.canDecide && item.status === "pending" && (
                  <div className="apv-card__actions">
                    <p className="apv-card__consequence">
                      {item.kind === "workflow"
                        ? "Approving runs this step now. Rejecting stops the workflow run here."
                        : "Approving runs this action now. Rejecting sends nothing."}
                    </p>
                    <button type="button" className="ui-btn ui-btn--secondary" onClick={() => setRejecting(item)} disabled={busy === item.id}>
                      <X /> Reject
                    </button>
                    <button type="button" className="ui-btn ui-btn--primary" onClick={() => decide(item, "approve")} disabled={busy === item.id}>
                      {busy === item.id ? <Loader2 className="animate-spin" /> : <Check />} Approve and run
                    </button>
                  </div>
                )}
              </li>
            );
          })}
        </ul>
      )}

      <Dialog
        open={rejecting !== null}
        onClose={() => setRejecting(null)}
        dismissible={busy === null}
        size="sm"
        title="Reject this action?"
        description={rejecting?.kind === "workflow" ? "The workflow run stops here." : "Nothing will be sent."}
        footer={
          <>
            <button type="button" className="ui-btn ui-btn--secondary" onClick={() => setRejecting(null)} disabled={busy !== null}>
              Cancel
            </button>
            <button type="button" className="ui-btn ui-btn--danger-solid" onClick={confirmReject} disabled={busy !== null}>
              {busy !== null && <Loader2 className="animate-spin" />} Reject
            </button>
          </>
        }
      >
        <div className="wf-form-group">
          <label className="wf-form-label" htmlFor="apv-reason">
            Reason <span className="wf-form-optional">(optional, shown in the run history)</span>
          </label>
          <textarea id="apv-reason" className="ui-input" rows={3} maxLength={500} value={reason} onChange={(e) => setReason(e.target.value)} />
        </div>
      </Dialog>
    </div>
  );
}
