"use client";

import { useCallback, useEffect, useState } from "react";
import { Check, CheckCircle2, Copy, Eye, EyeOff, Info, RotateCw, TriangleAlert } from "lucide-react";
import { toast } from "sonner";
import { ErrorState } from "@/components/ui/feedback";
import { apiFetch, errorMessage } from "@/lib/client-api";

interface WebhookSettings {
  url: string;
  secret: string;
  contentType: string;
  events: string[];
  /** Noviant adds the webhooks itself (the connection has admin:repo_hook). */
  automatic: boolean;
  repos: { fullName: string; hookId: number | null; hookError: string | null }[];
}

/**
 * "Live updates" tab of a GitHub source's settings: the webhook GitHub should call, from
 * GET /api/sources/github/webhook. Loaded only when the tab opens, because each read of the
 * secret is written to the audit log.
 */
export function GitHubWebhookPanel({ sourceId }: { sourceId: string }) {
  const [data, setData] = useState<WebhookSettings | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [noSecret, setNoSecret] = useState(false);
  const [showSecret, setShowSecret] = useState(false);
  const [copied, setCopied] = useState<string | null>(null);
  const [rotating, setRotating] = useState(false);
  const [confirmRotate, setConfirmRotate] = useState(false);

  const load = useCallback(async () => {
    setError(null);
    setNoSecret(false);
    try {
      setData(await apiFetch<WebhookSettings>(`/api/sources/github/webhook?sourceId=${encodeURIComponent(sourceId)}`));
    } catch (err) {
      const status = (err as { status?: number })?.status;
      if (status === 409) setNoSecret(true);
      else setError(errorMessage(err, "Couldn't load the webhook settings."));
    }
  }, [sourceId]);

  useEffect(() => {
    void load();
  }, [load]);

  const copy = (key: string, text: string) => {
    navigator.clipboard.writeText(text).then(
      () => {
        setCopied(key);
        window.setTimeout(() => setCopied((c) => (c === key ? null : c)), 1600);
      },
      () => toast.error("Couldn't copy. Select the text and copy it yourself.")
    );
  };

  const rotate = async () => {
    setRotating(true);
    try {
      await apiFetch(`/api/sources/github/webhook?sourceId=${encodeURIComponent(sourceId)}`, { method: "POST", json: { action: "rotate" } });
      setConfirmRotate(false);
      setShowSecret(true);
      toast.success(noSecret ? "Webhook secret created" : "Webhook secret rotated", {
        description: "Webhooks Noviant added are updated on the next sync, which has started. Update any webhook you added by hand.",
      });
      await load();
    } catch (err) {
      toast.error("Couldn't change the webhook secret", { description: errorMessage(err) });
    } finally {
      setRotating(false);
    }
  };

  if (error) return <ErrorState compact title="Couldn't load webhook settings" message={error} onRetry={() => void load()} />;

  if (noSecret) {
    return (
      <div className="src-webhook">
        <p className="type-caption">
          This source has no webhook secret yet, so GitHub can&apos;t send live updates. Noviant still picks up changes on its sync
          schedule.
        </p>
        <div>
          <button type="button" className="ui-btn ui-btn--secondary ui-btn--sm" onClick={() => void rotate()} disabled={rotating}>
            {rotating ? "Creating…" : "Create a webhook secret"}
          </button>
        </div>
      </div>
    );
  }

  if (!data) {
    return (
      <div className="src-skeleton-list" aria-busy="true" aria-label="Loading webhook settings">
        {[1, 2, 3].map((i) => (
          <div key={i} className="ui-skeleton src-skeleton-line" />
        ))}
      </div>
    );
  }

  const added = data.repos.filter((r) => r.hookId).length;
  const failed = data.repos.filter((r) => r.hookError);

  const field = (key: string, label: string, value: string, opts: { secret?: boolean } = {}) => (
    <div className="src-webhook__field">
      <span className="src-webhook__label">{label}</span>
      <div className="src-webhook__value">
        <code className={opts.secret && !showSecret ? "is-masked" : undefined}>
          {opts.secret && !showSecret ? "•".repeat(24) : value}
        </code>
        {opts.secret && (
          <button
            type="button"
            className="ui-btn ui-btn--ghost ui-btn--sm src-webhook__icon-btn"
            onClick={() => setShowSecret((v) => !v)}
            aria-label={showSecret ? "Hide secret" : "Show secret"}
          >
            {showSecret ? <EyeOff size={15} aria-hidden="true" /> : <Eye size={15} aria-hidden="true" />}
          </button>
        )}
        <button type="button" className="ui-btn ui-btn--ghost ui-btn--sm src-webhook__icon-btn" onClick={() => copy(key, value)} aria-label={`Copy ${label.toLowerCase()}`}>
          {copied === key ? <Check size={15} aria-hidden="true" /> : <Copy size={15} aria-hidden="true" />}
        </button>
      </div>
    </div>
  );

  return (
    <div className="src-webhook">
      <div>
        <h3 className="type-heading src-legend-title">Live updates from GitHub</h3>
        <p className="type-caption">
          With a webhook, GitHub tells Noviant about new issues, pull requests, pushes and releases as they happen, so answers don&apos;t
          wait for the next scheduled sync.
        </p>
      </div>

      {data.automatic ? (
        <div className={`src-webhook__status ${failed.length ? "is-warning" : ""}`}>
          {failed.length ? <TriangleAlert size={16} aria-hidden="true" /> : <CheckCircle2 size={16} aria-hidden="true" />}
          <div>
            <p className="type-body src-strong">
              {data.repos.length === 0
                ? "Noviant adds webhooks itself after the first sync"
                : `Noviant added webhooks to ${added} of ${data.repos.length} ${data.repos.length === 1 ? "repository" : "repositories"}`}
            </p>
            {failed.length > 0 && (
              <ul className="src-webhook__errors type-caption">
                {failed.slice(0, 5).map((r) => (
                  <li key={r.fullName}>
                    <span className="src-strong">{r.fullName}</span>: {r.hookError}
                  </li>
                ))}
                {failed.length > 5 && <li>and {failed.length - 5} more</li>}
              </ul>
            )}
          </div>
        </div>
      ) : (
        <div className="src-note">
          <Info aria-hidden="true" />
          <p>
            Add the webhook in GitHub yourself: open the repository or organization, then Settings, Webhooks, Add webhook, and enter
            the values below. Choose &ldquo;Let me select individual events&rdquo; and tick the events listed.
          </p>
        </div>
      )}

      <div className="src-webhook__fields">
        {field("url", "Payload URL", data.url)}
        {field("type", "Content type", data.contentType)}
        {field("secret", "Secret", data.secret, { secret: true })}
        <div className="src-webhook__field">
          <span className="src-webhook__label">Events</span>
          <div className="src-webhook__events">
            {data.events.map((e) => (
              <span key={e} className="ui-badge ui-badge--neutral">
                {e}
              </span>
            ))}
          </div>
        </div>
      </div>

      <div className="src-webhook__rotate">
        {confirmRotate ? (
          <>
            <p className="type-caption">
              The old secret stops working at once. Webhooks Noviant added are updated on the next sync; any you added by hand must be
              edited in GitHub.
            </p>
            <div className="src-webhook__actions">
              <button type="button" className="ui-btn ui-btn--secondary ui-btn--sm" onClick={() => setConfirmRotate(false)} disabled={rotating}>
                Keep the current secret
              </button>
              <button type="button" className="ui-btn ui-btn--destructive ui-btn--sm" onClick={() => void rotate()} disabled={rotating}>
                {rotating ? "Rotating…" : "Rotate secret"}
              </button>
            </div>
          </>
        ) : (
          <button type="button" className="ui-btn ui-btn--ghost ui-btn--sm" onClick={() => setConfirmRotate(true)}>
            <RotateCw size={14} aria-hidden="true" /> Rotate secret
          </button>
        )}
        <p className="type-caption">Viewing these settings is recorded in the audit log.</p>
      </div>
    </div>
  );
}
