"use client";

import { useCallback, useEffect, useState } from "react";
import { toast } from "sonner";
import { Eye, Loader2, Mail, Send } from "lucide-react";
import { Dialog } from "@/components/ui/dialog";
import { ErrorState, Switch } from "@/components/ui/feedback";
import { SegmentedControl } from "@/components/ui/segmented-control";
import { apiFetch, errorMessage } from "@/lib/client-api";
import { DIGEST_SECTIONS, DIGEST_SECTION_LABELS, type DigestFrequency, type DigestSection } from "@/lib/digest/prefs";

interface DigestSettings {
  frequency: DigestFrequency;
  sections: Record<DigestSection, boolean>;
  lastSentAt: string | null;
  emailConfigured: boolean;
}

interface PreviewResponse {
  subject: string;
  html: string;
  digest: { total: number };
}

const FREQUENCY_HINT: Record<DigestFrequency, string> = {
  weekly: "Every Monday morning (UTC).",
  daily: "Every morning (UTC).",
  off: "No digest emails.",
};

/**
 * Profile → General: the personal digest. A weekly or daily email (plus an in-app notification) with
 * new decisions, open risks, stale documents you own and unanswered questions, built only from what
 * you can see. Settings live in User.preferences.digest (lib/digest/prefs.ts).
 */
export default function DigestPreferences() {
  const [settings, setSettings] = useState<DigestSettings | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [sending, setSending] = useState(false);
  const [preview, setPreview] = useState<PreviewResponse | null>(null);
  const [previewing, setPreviewing] = useState(false);

  const load = useCallback(async () => {
    try {
      setSettings(await apiFetch<DigestSettings>("/api/digest/preferences"));
      setError(null);
    } catch (err) {
      setError(errorMessage(err, "Couldn't load your digest settings."));
    }
  }, []);
  useEffect(() => { load(); }, [load]);
  // Links from digest emails and Home land on /dashboard/profile#digest; the card renders after loading.
  const loaded = settings !== null;
  useEffect(() => {
    if (loaded && window.location.hash === "#digest") document.getElementById("digest")?.scrollIntoView({ block: "start" });
  }, [loaded]);

  const save = async (patch: Partial<Pick<DigestSettings, "frequency" | "sections">>) => {
    if (!settings) return;
    const before = settings;
    setSettings({ ...settings, ...patch, sections: { ...settings.sections, ...(patch.sections ?? {}) } });
    setSaving(true);
    try {
      setSettings(await apiFetch<DigestSettings>("/api/digest/preferences", { method: "PUT", json: patch }));
    } catch (err) {
      setSettings(before);
      toast.error("Couldn't save your digest settings", { description: errorMessage(err) });
    } finally {
      setSaving(false);
    }
  };

  const showPreview = async () => {
    setPreviewing(true);
    try {
      setPreview(await apiFetch<PreviewResponse>("/api/digest/preview"));
    } catch (err) {
      toast.error("Couldn't build a preview", { description: errorMessage(err) });
    } finally {
      setPreviewing(false);
    }
  };

  const sendPreview = async () => {
    setSending(true);
    try {
      const res = await apiFetch<{ sentTo: string; delivered: boolean; items: number }>("/api/digest/preview", { method: "POST" });
      toast.success(res.delivered ? `Preview sent to ${res.sentTo}` : "Preview written to the server log", {
        description: res.delivered ? `${res.items} item${res.items === 1 ? "" : "s"}. Check your inbox.` : "Email isn't set up on this server, so nothing was delivered.",
      });
    } catch (err) {
      toast.error("Couldn't send a preview", { description: errorMessage(err) });
    } finally {
      setSending(false);
    }
  };

  const off = settings?.frequency === "off";

  return (
    <section id="digest" className="ui-card settings-card" aria-labelledby="digest-title">
      <div className="ui-card-header">
        <div className="settings-card-heading">
          <h2 id="digest-title" className="type-heading">Digest</h2>
          <p className="type-caption">
            An email and an in-app notification with what changed: new decisions, open risks, stale documents you own and
            unanswered questions. Only what you can see in Noviant is included.
          </p>
        </div>
      </div>

      {error ? (
        <div className="settings-card-body">
          <ErrorState compact title="Couldn't load your digest settings" message={error} onRetry={load} />
        </div>
      ) : !settings ? (
        <div className="settings-card-body" aria-busy="true">
          <div className="ui-skeleton" style={{ height: 120, borderRadius: 12 }} />
        </div>
      ) : (
        <>
          <div className="settings-row">
            <div className="settings-row-left">
              <div className="settings-row-icon" aria-hidden="true"><Mail size={16} /></div>
              <div>
                <p className="settings-row-label" id="digest-frequency-label">How often</p>
                <p className="settings-row-desc">
                  {FREQUENCY_HINT[settings.frequency]}
                  {settings.lastSentAt ? ` Last sent ${new Date(settings.lastSentAt).toLocaleDateString(undefined, { day: "numeric", month: "short" })}.` : ""}
                </p>
              </div>
            </div>
            <div className="settings-row-control">
              <SegmentedControl
                label="Digest frequency"
                value={settings.frequency}
                onChange={(v) => save({ frequency: v as DigestFrequency })}
                segments={[
                  { value: "weekly", label: "Weekly" },
                  { value: "daily", label: "Daily" },
                  { value: "off", label: "Off" },
                ]}
              />
            </div>
          </div>

          {DIGEST_SECTIONS.map((key) => (
            <div key={key} className="settings-row">
              <div className="settings-row-left">
                <div>
                  <label className="settings-row-label" htmlFor={`digest-${key}`}>{DIGEST_SECTION_LABELS[key].label}</label>
                  <p className="settings-row-desc">{DIGEST_SECTION_LABELS[key].hint}</p>
                </div>
              </div>
              <div className="settings-row-control">
                <Switch
                  id={`digest-${key}`}
                  checked={settings.sections[key]}
                  disabled={off || saving}
                  onCheckedChange={(next) => save({ sections: { [key]: next } as Record<DigestSection, boolean> })}
                />
              </div>
            </div>
          ))}

          {!settings.emailConfigured && (
            <div className="settings-card-body settings-card-body--tight">
              <p className="type-caption">
                Email isn&apos;t set up on this server yet, so digests appear only as in-app notifications until an administrator configures it.
              </p>
            </div>
          )}

          <div className="settings-card-footer settings-card-footer--start">
            <button type="button" className="ui-btn ui-btn--secondary" onClick={showPreview} disabled={previewing}>
              {previewing ? <Loader2 className="animate-spin" aria-hidden="true" /> : <Eye size={16} aria-hidden="true" />}
              Preview
            </button>
            <button type="button" className="ui-btn ui-btn--secondary" onClick={sendPreview} disabled={sending || !settings.emailConfigured}>
              {sending ? <Loader2 className="animate-spin" aria-hidden="true" /> : <Send size={16} aria-hidden="true" />}
              Send me a preview
            </button>
          </div>
        </>
      )}

      <Dialog
        open={preview !== null}
        onClose={() => setPreview(null)}
        size="lg"
        title="Digest preview"
        description={preview ? `${preview.subject}. This is what you'd get now; nothing was sent.` : undefined}
        footer={<button type="button" className="ui-btn ui-btn--secondary" onClick={() => setPreview(null)}>Close</button>}
      >
        {preview && (
          // The email HTML is built server-side with every value escaped; a sandboxed frame keeps its styles apart.
          <iframe title="Digest email preview" sandbox="" srcDoc={preview.html} style={{ width: "100%", height: "60vh", border: 0, borderRadius: 12, background: "#fafafa" }} />
        )}
      </Dialog>
    </section>
  );
}
