"use client";

import { useState } from "react";
import { Check, ChevronDown, ChevronRight, Loader2, Search, X } from "lucide-react";
import { StatusBadge } from "@/components/ui/status-badge";
import { ApprovalPayload, resultLink } from "../../approvals/components/ApprovalPayload";
import { ProviderIcon, useDecision } from "../../approvals/components/ApprovalsInbox";
import { APPROVAL_STATUS_LABEL, APPROVAL_STATUS_TONE, type ApprovalItem } from "../../approvals/components/types";
import "../../approvals/approvals.css";

/**
 * An action Ask Corely proposed (AI-18). Nothing has happened yet: the asker reads exactly what will
 * be sent, then confirms (the action runs as them) or dismisses it.
 */
export function ActionProposalCard({ proposal, onChange }: { proposal: ApprovalItem; onChange: (next: ApprovalItem) => void }) {
  const [open, setOpen] = useState(true);
  const { busy, decide } = useDecision(onChange);
  const pending = proposal.status === "pending";
  const expired = pending && proposal.expiresAt ? new Date(proposal.expiresAt).getTime() < Date.now() : false;
  const link = resultLink(proposal.result);
  const err = typeof proposal.result?.error === "string" ? proposal.result.error : null;

  return (
    <div className="apv-proposal" role="group" aria-label={`Proposed action: ${proposal.actionLabel}`}>
      <div className="apv-proposal__head">
        <ProviderIcon provider={proposal.provider} />
        <div className="apv-card__text">
          <span className="apv-proposal__label">Proposed action · not done yet</span>
          <div className="apv-card__title">
            {proposal.actionLabel}
            {!pending && <StatusBadge tone={APPROVAL_STATUS_TONE[proposal.status]}>{proposal.status === "rejected" ? "Dismissed" : APPROVAL_STATUS_LABEL[proposal.status]}</StatusBadge>}
            {expired && <StatusBadge tone="neutral">Expired</StatusBadge>}
          </div>
          <p className="apv-card__summary">{proposal.summary}</p>
          {err && <p className="wf-field-error">{err}</p>}
          {link && (
            <a className="wfb-link" href={link.href} target="_blank" rel="noopener noreferrer">
              {link.label}
            </a>
          )}
        </div>
      </div>
      <button type="button" className="apv-toggle" aria-expanded={open} onClick={() => setOpen(!open)}>
        {open ? <ChevronDown size={14} /> : <ChevronRight size={14} />} Exactly what will be sent
      </button>
      {open && <ApprovalPayload payload={proposal.payload} />}
      {pending && !expired && proposal.canDecide && (
        <div className="apv-card__actions">
          <button type="button" className="ui-btn ui-btn--secondary ui-btn--sm" onClick={() => decide(proposal, "reject")} disabled={busy !== null}>
            <X /> Dismiss
          </button>
          <button type="button" className="ui-btn ui-btn--primary ui-btn--sm" onClick={() => decide(proposal, "approve")} disabled={busy !== null}>
            {busy ? <Loader2 className="animate-spin" /> : <Check />} Confirm and run
          </button>
        </div>
      )}
    </div>
  );
}

/** "Looked up 8 recent linear documents…" lines from read-only tools. */
export function ToolActivity({ lines }: { lines: string[] }) {
  if (lines.length === 0) return null;
  return (
    <div>
      {lines.map((line, i) => (
        <div key={i} className="apv-tool-activity">
          <Search size={12} aria-hidden="true" /> {line}
        </div>
      ))}
    </div>
  );
}
