"use client";

import { useCallback, useEffect, useState } from "react";
import { toast } from "sonner";
import { Key, Trash2 } from "lucide-react";
import { apiFetch, errorMessage } from "@/lib/client-api";
import { ErrorState } from "@/components/ui/feedback";
import { useConfirm } from "@/components/ui/confirm";
import { useAuth } from "@/app/lib/auth-context";
import { useRefreshHandler } from "@/lib/mobile";
import { formatDate, MANAGE_MEMBERS, ReadOnlyNote, SettingsSectionHead, SettingsSkeleton } from "./shared";

interface ApiKey {
  id: string;
  name: string;
  prefix: string;
  createdAt: string;
  lastUsed: string | null;
}

/**
 * API keys are stored, but nothing in Corely checks them yet, so a key cannot
 * be used to call the API. Creating new keys is therefore not offered here.
 * Existing keys are listed so admins can revoke them.
 */
export default function ApiKeysTab() {
  const { hasPermission, isLoading: authLoading } = useAuth();
  const canManage = hasPermission(MANAGE_MEMBERS);
  const confirm = useConfirm();

  const [keys, setKeys] = useState<ApiKey[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [revokingId, setRevokingId] = useState<string | null>(null);

  const load = useCallback(async (silent = false) => {
    if (!silent) setLoading(true);
    setLoadError(null);
    try {
      const data = await apiFetch<{ apiKeys: ApiKey[] }>("/api/settings/api-keys");
      setKeys(data.apiKeys || []);
    } catch (err) {
      setLoadError(errorMessage(err));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    load();
  }, [load]);

  useRefreshHandler(() => load(true));

  const revoke = async (key: ApiKey) => {
    const ok = await confirm({
      title: `Revoke "${key.name}"?`,
      description: "The key is deleted for good. This can't be undone.",
      confirmLabel: "Revoke key",
      tone: "danger",
    });
    if (!ok) return;
    setRevokingId(key.id);
    try {
      await apiFetch(`/api/settings/api-keys?id=${encodeURIComponent(key.id)}`, { method: "DELETE" });
      setKeys((prev) => prev.filter((k) => k.id !== key.id));
      toast.success(`Revoked "${key.name}"`);
    } catch (err) {
      toast.error(errorMessage(err, "Couldn't revoke the key. Try again."));
    } finally {
      setRevokingId(null);
    }
  };

  if (loading || authLoading) return <SettingsSkeleton rows={1} />;

  return (
    <div className="settings-stack">
      <SettingsSectionHead title="API keys" description="Keys for calling Corely from your own tools." />

      <section className="ui-card settings-card settings-unavailable" aria-label="API access status">
        <div className="settings-unavailable__body">
          <span className="settings-row-icon" aria-hidden="true"><Key size={16} /></span>
          <div className="settings-unavailable__text">
            <p className="settings-row-label">Not available yet: API access</p>
            <p className="settings-row-desc">
              Corely&apos;s API doesn&apos;t accept API keys yet, so a key can&apos;t be used to call it. Creating new keys is turned off until it does.
            </p>
          </div>
        </div>
      </section>

      {loadError ? (
        <ErrorState title="Couldn't load API keys" message={loadError} onRetry={() => load()} />
      ) : keys.length > 0 ? (
        <div className="ui-card settings-card">
          <div className="ui-card-header">
            <div className="settings-card-heading">
              <p className="type-heading">Existing keys</p>
              <p className="type-caption">
                {keys.length} key{keys.length === 1 ? "" : "s"} created earlier. They can&apos;t be used yet.
              </p>
            </div>
          </div>
          {keys.map((key) => (
            <div key={key.id} className="settings-row settings-row--key">
              <div className="settings-row-left">
                <div className="settings-row-icon" aria-hidden="true"><Key size={16} /></div>
                <div>
                  <p className="settings-row-label">{key.name}</p>
                  <p className="settings-row-desc">Created {formatDate(key.createdAt)}</p>
                </div>
              </div>
              <div className="settings-row-control">
                <code className="settings-key-chip" aria-label={`Key starts with ${key.prefix}`}>{key.prefix}</code>
                {canManage && (
                  <button
                    type="button"
                    className="ui-btn ui-btn--ghost ui-btn--sm settings-danger-ghost"
                    onClick={() => revoke(key)}
                    disabled={revokingId === key.id}
                  >
                    <Trash2 size={16} aria-hidden="true" /> {revokingId === key.id ? "Revoking…" : "Revoke"}
                  </button>
                )}
              </div>
            </div>
          ))}
          {!canManage && (
            <div className="settings-card-footer settings-card-footer--start">
              <ReadOnlyNote>Only workspace admins can revoke API keys.</ReadOnlyNote>
            </div>
          )}
        </div>
      ) : null}
    </div>
  );
}
