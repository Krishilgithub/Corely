"use client";

import { useState } from "react";
import { Check, ChevronDown, ChevronRight, Loader2, Pencil, Search, X } from "lucide-react";
import { toast } from "sonner";
import { StatusBadge } from "@/components/ui/status-badge";
import { apiFetch, errorMessage } from "@/lib/client-api";
import { StepConfigForm } from "../../workflows/components/StepConfigForm";
import type { ActionInfo, JsonSchema } from "../../workflows/components/types";
import { payloadChanged, validateProposalInput, type ProposalValidation } from "./proposal-validation";
import { ApprovalPayload, resultLink } from "../../approvals/components/ApprovalPayload";
import { ProviderIcon, useDecision } from "../../approvals/components/ApprovalsInbox";
import { APPROVAL_STATUS_LABEL, APPROVAL_STATUS_TONE, type ApprovalItem } from "../../approvals/components/types";
import "../../approvals/approvals.css";
import "../../workflows/workflows.css";
import "../../workflows/builder.css";

/** The actions catalog (input schemas), fetched once per page load for editing proposals. */
let catalog: Promise<Map<string, JsonSchema>> | null = null;
function loadSchemas(): Promise<Map<string, JsonSchema>> {
  catalog ??= apiFetch<{ actions: ActionInfo[] }>("/api/workflows/actions")
    .then((d) => new Map(d.actions.map((a) => [a.type, a.schema])))
    .catch((err) => {
      catalog = null; // try again next time
      throw err;
    });
  return catalog;
}

/**
 * An action Ask Noviant proposed (AI-18). Nothing has happened yet: the asker reads exactly what will
 * be sent, then confirms (the action runs as them) or dismisses it.
 */
export function ActionProposalCard({ proposal, onChange }: { proposal: ApprovalItem; onChange: (next: ApprovalItem) => void }) {
  const [open, setOpen] = useState(true);
  const { busy, decide } = useDecision(onChange);
  const pending = proposal.status === "pending";
  const expired = pending && proposal.expiresAt ? new Date(proposal.expiresAt).getTime() < Date.now() : false;
  const link = resultLink(proposal.result);
  const err = typeof proposal.result?.error === "string" ? proposal.result.error : null;
  // Editing: the asker can change the fields before confirming; checked against the action's schema
  // here and again on the server.
  const [schema, setSchema] = useState<JsonSchema | null>(null);
  const [draft, setDraft] = useState<Record<string, unknown> | null>(null);
  const [check, setCheck] = useState<ProposalValidation | null>(null);
  const [loadingSchema, setLoadingSchema] = useState(false);
  const editing = draft !== null && schema !== null;

  const startEdit = async () => {
    setLoadingSchema(true);
    try {
      const found = (await loadSchemas()).get(proposal.actionType);
      if (!found) throw new Error("This action can't be edited here.");
      setSchema(found);
      setDraft({ ...proposal.payload });
      setCheck(null);
      setOpen(true);
    } catch (e) {
      toast.error("Couldn't open the editor", { description: errorMessage(e) });
    } finally {
      setLoadingSchema(false);
    }
  };
  const cancelEdit = () => {
    setDraft(null);
    setCheck(null);
  };
  const confirm = async () => {
    if (!editing) {
      await decide(proposal, "approve");
      return;
    }
    const result = validateProposalInput(schema, draft);
    setCheck(result);
    if (!result.ok) return;
    const changed = payloadChanged(proposal.payload, draft);
    const next = await decide(proposal, "approve", undefined, changed ? draft : undefined);
    if (next) cancelEdit();
  };
  const issues = check && !check.ok ? [...Object.entries(check.fieldErrors).map(([k, m]) => `${(schema?.properties?.[k]?.title ?? k)}: ${m}`), ...check.formErrors] : [];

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
      {editing && (
        <div role="group" aria-label="Edit before confirming">
          <StepConfigForm
            idPrefix={`proposal-${proposal.id}`}
            schema={schema}
            value={draft}
            onChange={(next) => {
              setDraft(next);
              if (check) setCheck(validateProposalInput(schema, next));
            }}
            disabled={busy !== null}
          />
          {issues.length > 0 && (
            <ul className="wf-field-error" role="alert" style={{ margin: "8px 0 0", paddingLeft: 18 }}>
              {issues.map((m) => (
                <li key={m}>{m}</li>
              ))}
            </ul>
          )}
        </div>
      )}
      <button type="button" className="apv-toggle" aria-expanded={open} onClick={() => setOpen(!open)}>
        {open ? <ChevronDown size={14} /> : <ChevronRight size={14} />} Exactly what will be sent
      </button>
      {open && <ApprovalPayload payload={editing ? draft : proposal.payload} />}
      {pending && !expired && proposal.canDecide && (
        <div className="apv-card__actions">
          {editing ? (
            <button type="button" className="ui-btn ui-btn--secondary ui-btn--sm" onClick={cancelEdit} disabled={busy !== null}>
              <X /> Discard edits
            </button>
          ) : (
            <>
              <button type="button" className="ui-btn ui-btn--secondary ui-btn--sm" onClick={() => decide(proposal, "reject")} disabled={busy !== null}>
                <X /> Dismiss
              </button>
              <button type="button" className="ui-btn ui-btn--secondary ui-btn--sm" onClick={startEdit} disabled={busy !== null || loadingSchema}>
                {loadingSchema ? <Loader2 className="animate-spin" /> : <Pencil />} Edit
              </button>
            </>
          )}
          <button type="button" className="ui-btn ui-btn--primary ui-btn--sm" onClick={confirm} disabled={busy !== null}>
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
