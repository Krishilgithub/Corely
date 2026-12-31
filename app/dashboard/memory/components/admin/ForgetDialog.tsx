"use client";

import { useEffect, useState } from "react";
import { Loader2 } from "lucide-react";
import { toast } from "sonner";
import { Dialog } from "@/components/ui/dialog";
import { Switch } from "@/components/ui/feedback";
import { apiFetch, errorMessage } from "@/lib/client-api";
import type { ForgetTarget } from "./types";

function targetLabel(t: ForgetTarget) {
  if (t.kind === "source") return t.name;
  return t.name ? `“${t.name}”` : "this document";
}

/**
 * "Forget everything learned from …" a source or one document: deletes what Noviant extracted from it
 * (memories people wrote are kept) and can also stop Noviant learning from it again.
 */
export function ForgetDialog({ target, onClose, onDone }: { target: ForgetTarget | null; onClose: () => void; onDone: () => void }) {
  const [stopFuture, setStopFuture] = useState(true);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (target) {
      setStopFuture(true);
      setBusy(false);
    }
  }, [target]);

  if (!target) return null;
  const label = targetLabel(target);
  const isSource = target.kind === "source";

  const submit = async () => {
    setBusy(true);
    try {
      const res = await apiFetch<{ deleted: number; stopped: boolean }>("/api/admin/memory/forget", {
        method: "POST",
        json: { ...(isSource ? { sourceId: target.id } : { documentId: target.id }), stopFuture },
      });
      toast.success(`Forgot ${res.deleted.toLocaleString()} ${res.deleted === 1 ? "memory" : "memories"}`, {
        description: res.stopped ? `Noviant won't learn from ${label} again until you resume it.` : undefined,
      });
      onDone();
    } catch (err) {
      toast.error("Couldn't forget these memories", { description: errorMessage(err) });
      setBusy(false);
    }
  };

  return (
    <Dialog
      open
      onClose={onClose}
      dismissible={!busy}
      size="sm"
      title={`Forget everything learned from ${label}?`}
      description={
        isSource
          ? `Deletes the ${target.count.toLocaleString()} ${target.count === 1 ? "memory" : "memories"} Noviant extracted from ${label}, including corrected ones. Memories people wrote are kept. This can't be undone.`
          : "Deletes every memory Noviant extracted from this document, including corrected ones. Memories people wrote are kept. This can't be undone."
      }
      footer={
        <>
          <button type="button" className="ui-btn ui-btn--secondary" onClick={onClose} disabled={busy}>
            Cancel
          </button>
          <button type="button" className="ui-btn ui-btn--danger-solid" onClick={submit} disabled={busy}>
            {busy && <Loader2 className="animate-spin" />}
            Forget
          </button>
        </>
      }
    >
      <div className="mem-form-switch-row">
        <div>
          <label className="mem-form-label" htmlFor="mm-stop-future">
            Stop learning from {isSource ? "this source" : "this document"}
          </label>
          <span className="mem-form-hint">
            Without this, Noviant learns from it again the next time it changes. Search and Ask still use its content.
          </span>
        </div>
        <Switch id="mm-stop-future" checked={stopFuture} onCheckedChange={setStopFuture} disabled={busy} />
      </div>
    </Dialog>
  );
}
