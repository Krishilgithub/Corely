"use client";

/**
 * "Noviant in Slack and Teams" (C8): whether each bot is set up and on for this workspace, the slash
 * command, how members link their accounts, a Test button for admins, and the confirmation dialog
 * for account links the bots send (…/settings/workspace?botLink=<token>).
 */
import { useCallback, useEffect, useState } from "react";
import { toast } from "sonner";
import { CheckCircle2, Hash, Link2, MessageSquare, Users, XCircle } from "lucide-react";
import { apiFetch, errorMessage } from "@/lib/client-api";
import { ErrorState, Switch } from "@/components/ui/feedback";
import { Dialog } from "@/components/ui/dialog";
import { Select } from "@/components/ui/select";
import { StatusBadge, type StatusTone } from "@/components/ui/status-badge";
import { FieldError, ReadOnlyNote } from "./shared";

interface BotStatus {
  canManage: boolean;
  slack: {
    configured: boolean;
    enabled: boolean;
    channelReplies: "auto" | "private";
    slashCommand: string;
    urls: { commands: string; interactivity: string; events: string };
    workspaces: { sourceId: string; teamName: string; missingScopes: string[] }[];
    linked: boolean;
  };
  teams: { configured: boolean; enabled: boolean; tenantId: string | null; messagingEndpoint: string; linked: boolean };
}

interface TestResult {
  platform: "slack" | "teams";
  ok: boolean;
  checks: { label: string; ok: boolean; detail: string }[];
}

interface LinkPreview {
  provider: "slack" | "microsoft";
  displayName: string | null;
  email: string | null;
  workspaceName: string | null;
  signedInAs: string;
}

/** Long setup URLs wrap instead of being cut off (phones included). */
const URL_STYLE = { wordBreak: "break-all" as const, fontSize: "0.85em" };

const TENANT_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const CHANNEL_REPLY_OPTIONS = [
  { value: "auto", label: "In the thread when everyone can see the sources", description: "Otherwise only the asker sees the answer" },
  { value: "private", label: "Only to the person who asked", description: "Every channel answer is private (ephemeral)" },
];

function slackBadge(s: BotStatus["slack"]): { tone: StatusTone; label: string } {
  if (!s.configured) return { tone: "neutral", label: "Not set up" };
  if (s.workspaces.length === 0) return { tone: "warning", label: "Connect Slack" };
  if (!s.enabled) return { tone: "neutral", label: "Off" };
  if (s.workspaces.some((w) => w.missingScopes.length)) return { tone: "warning", label: "Reconnect Slack" };
  return { tone: "success", label: "On" };
}

function teamsBadge(t: BotStatus["teams"]): { tone: StatusTone; label: string } {
  if (!t.configured) return { tone: "neutral", label: "Not set up" };
  if (!t.tenantId) return { tone: "warning", label: "Connect Teams" };
  if (!t.enabled) return { tone: "neutral", label: "Off" };
  return { tone: "success", label: "On" };
}

function readLinkToken(): string | null {
  if (typeof window === "undefined") return null;
  return new URLSearchParams(window.location.search).get("botLink");
}

function clearLinkToken() {
  const url = new URL(window.location.href);
  url.searchParams.delete("botLink");
  window.history.replaceState(window.history.state, "", `${url.pathname}${url.search}${url.hash}`);
}

export default function BotsSection() {
  const [status, setStatus] = useState<BotStatus | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [saving, setSaving] = useState<string | null>(null);
  const [tenant, setTenant] = useState("");
  const [tenantError, setTenantError] = useState<string | null>(null);
  const [testing, setTesting] = useState<"slack" | "teams" | null>(null);
  const [testResult, setTestResult] = useState<TestResult | null>(null);
  const [linkToken, setLinkToken] = useState<string | null>(null);
  const [linkPreview, setLinkPreview] = useState<LinkPreview | null>(null);
  const [linkError, setLinkError] = useState<string | null>(null);
  const [linking, setLinking] = useState(false);

  const load = useCallback(async () => {
    setLoadError(null);
    try {
      const data = await apiFetch<BotStatus>("/api/bots");
      setStatus(data);
      setTenant(data.teams.tenantId ?? "");
    } catch (err) {
      setLoadError(errorMessage(err));
    }
  }, []);

  useEffect(() => {
    load();
  }, [load]);

  // A link from the Slack/Teams bot: show what would be linked and ask before linking.
  useEffect(() => {
    const token = readLinkToken();
    if (!token) return;
    setLinkToken(token);
    apiFetch<LinkPreview>("/api/bots/link/preview", { method: "POST", json: { token } })
      .then(setLinkPreview)
      .catch((err) => setLinkError(errorMessage(err, "This link has expired or was already used.")));
    document.getElementById("corely-bots")?.scrollIntoView({ block: "start" });
  }, []);

  const closeLink = () => {
    setLinkToken(null);
    setLinkPreview(null);
    setLinkError(null);
    clearLinkToken();
  };

  const confirmLink = async () => {
    if (!linkToken) return;
    setLinking(true);
    try {
      await apiFetch("/api/bots/link", { method: "POST", json: { token: linkToken } });
      toast.success(`Your ${linkPreview?.provider === "microsoft" ? "Teams" : "Slack"} account is linked. Ask your question again there.`);
      closeLink();
      load();
    } catch (err) {
      setLinkError(errorMessage(err, "Couldn't link the account. Try again."));
    } finally {
      setLinking(false);
    }
  };

  const save = async (key: string, json: Record<string, unknown>, success: string) => {
    setSaving(key);
    try {
      const data = await apiFetch<BotStatus>("/api/bots", { method: "PATCH", json });
      setStatus(data);
      setTenant(data.teams.tenantId ?? "");
      toast.success(success);
      return true;
    } catch (err) {
      toast.error(errorMessage(err, "Couldn't save. Try again."));
      return false;
    } finally {
      setSaving(null);
    }
  };

  const saveTenant = async (e: React.FormEvent) => {
    e.preventDefault();
    const value = tenant.trim();
    if (value && !TENANT_RE.test(value)) {
      setTenantError("Enter the tenant ID as a GUID, e.g. 72f988bf-86f1-41af-91ab-2d7cd011db47.");
      return;
    }
    setTenantError(null);
    await save("tenant", { teams: { tenantId: value || null } }, value ? "Teams organization connected" : "Teams organization disconnected");
  };

  const runTest = async (platform: "slack" | "teams") => {
    setTesting(platform);
    try {
      setTestResult(await apiFetch<TestResult>("/api/bots/test", { method: "POST", json: { platform } }));
    } catch (err) {
      toast.error(errorMessage(err, "Couldn't run the test. Try again."));
    } finally {
      setTesting(null);
    }
  };

  const linkDialog = (
    <Dialog
      open={Boolean(linkToken)}
      onClose={closeLink}
      dismissible={!linking}
      title={`Link your ${linkPreview?.provider === "microsoft" ? "Microsoft Teams" : "Slack"} account`}
      description="Noviant will answer questions from that account with your Noviant access."
      size="sm"
      footer={
        <>
          <button type="button" className="ui-btn ui-btn--secondary" onClick={closeLink} disabled={linking}>
            Cancel
          </button>
          {linkPreview && !linkError && (
            <button type="button" className="ui-btn ui-btn--primary" onClick={confirmLink} disabled={linking}>
              {linking ? "Linking…" : "Link account"}
            </button>
          )}
        </>
      }
    >
      {linkError ? (
        <p className="settings-row-desc" role="alert">{linkError}</p>
      ) : !linkPreview ? (
        <p className="settings-row-desc">Checking the link…</p>
      ) : (
        <div className="settings-stack">
          <p className="settings-row-desc">
            {linkPreview.provider === "microsoft" ? "Teams" : "Slack"} account:{" "}
            <strong>{linkPreview.displayName || linkPreview.email || "unknown name"}</strong>
            {linkPreview.email && linkPreview.displayName ? ` (${linkPreview.email})` : ""}
            {linkPreview.workspaceName ? ` · for the Noviant workspace ${linkPreview.workspaceName}` : ""}
          </p>
          <p className="settings-row-desc">
            Noviant account: <strong>{linkPreview.signedInAs}</strong>
          </p>
          <p className="settings-row-desc">
            Only continue if this is your own account and you just asked Noviant for this link. Anyone using that account will see answers drawn from
            what you can access.
          </p>
        </div>
      )}
    </Dialog>
  );

  if (loadError) {
    return (
      <section id="corely-bots" className="settings-stack" aria-label="Noviant in Slack and Teams">
        <ErrorState title="Couldn't load Noviant in Slack and Teams" message={loadError} onRetry={load} />
        {linkDialog}
      </section>
    );
  }
  if (!status) {
    return (
      <section id="corely-bots" aria-busy="true" aria-label="Noviant in Slack and Teams">
        <div className="ui-skeleton" style={{ height: 120, borderRadius: 12 }} />
        {linkDialog}
      </section>
    );
  }

  const { slack, teams, canManage } = status;
  const sb = slackBadge(slack);
  const tb = teamsBadge(teams);

  return (
    <section id="corely-bots" className="settings-stack" aria-labelledby="corely-bots-title">
      <div className="settings-subsection-head">
        <h2 className="type-heading" id="corely-bots-title">Noviant in Slack and Teams</h2>
        <p className="type-subtitle">
          Ask Noviant where you already work. Answers use the asker&apos;s own Noviant access, cite their sources, and are saved to their Ask Noviant history.
        </p>
      </div>

      {/* Slack */}
      <section className="ui-card settings-card" aria-labelledby="bots-slack">
        <div className="settings-row">
          <div className="settings-row-left">
            <div className="settings-row-icon" aria-hidden="true"><Hash size={16} /></div>
            <div>
              <div className="settings-card-title-row">
                <p className="settings-row-label" id="bots-slack">Slack</p>
                <StatusBadge tone={sb.tone}>{sb.label}</StatusBadge>
              </div>
              <p className="settings-row-desc">
                {!slack.configured
                  ? "This deployment has no Slack signing secret (SLACK_SIGNING_SECRET), so Slack can't reach Noviant."
                  : slack.workspaces.length === 0
                    ? "Connect a Slack workspace on the Sources page first; the bot answers in the Slack workspaces connected here."
                    : `Type ${slack.slashCommand} followed by a question, mention @Noviant in a channel or thread, or message Noviant directly. Connected: ${slack.workspaces.map((w) => w.teamName).join(", ")}.`}
              </p>
              {slack.configured && slack.workspaces.some((w) => w.missingScopes.length) && (
                <p className="settings-row-desc">
                  Reconnect Slack on the Sources page to grant {[...new Set(slack.workspaces.flatMap((w) => w.missingScopes))].join(", ")}.
                </p>
              )}
            </div>
          </div>
          <div className="settings-row-control">
            <Switch
              checked={slack.enabled}
              onCheckedChange={(next) => save("slack-enabled", { slack: { enabled: next } }, next ? "Noviant answers in Slack" : "Noviant in Slack turned off")}
              disabled={!canManage || saving !== null}
              label="Answer questions in Slack"
            />
          </div>
        </div>
        <div className="settings-row">
          <div className="settings-row-left">
            <div className="settings-row-icon" aria-hidden="true"><Users size={16} /></div>
            <div>
              <p className="settings-row-label" id="bots-slack-channel">Channel answers</p>
              <p className="settings-row-desc">
                Direct messages are always private. In channels, an answer is posted for everyone only when every source it drew on is shared with the whole
                workspace and the channel isn&apos;t shared with another organization.
              </p>
            </div>
          </div>
          <div className="settings-row-control">
            <Select
              className="settings-select"
              aria-label="Channel answers"
              value={slack.channelReplies}
              onChange={(v) => save("slack-replies", { slack: { channelReplies: v } }, "Channel answers updated")}
              disabled={!canManage || saving !== null}
              options={CHANNEL_REPLY_OPTIONS}
            />
          </div>
        </div>
        <div className="settings-row">
          <div className="settings-row-left">
            <div className="settings-row-icon" aria-hidden="true"><Link2 size={16} /></div>
            <div>
              <p className="settings-row-label">Your Slack account</p>
              <p className="settings-row-desc">
                {slack.linked
                  ? "Linked. Noviant answers your Slack questions with your access. Remove the link from Profile → Connected accounts."
                  : "Not linked yet. Ask Noviant anything in Slack: it links you automatically when your Slack email matches your Noviant email, otherwise it sends you a private link."}
              </p>
            </div>
          </div>
          <div className="settings-row-control">
            <StatusBadge tone={slack.linked ? "success" : "neutral"}>{slack.linked ? "Linked" : "Not linked"}</StatusBadge>
          </div>
        </div>
        {canManage && (
          <div className="settings-row">
            <div className="settings-row-left">
              <div>
                <p className="settings-row-label">Slack app setup</p>
                <p className="settings-row-desc">
                  Slash command {slack.slashCommand}: <code style={URL_STYLE}>{slack.urls.commands}</code>
                  <br />
                  Interactivity: <code style={URL_STYLE}>{slack.urls.interactivity}</code>
                  <br />
                  Event subscriptions (app_mention, message.im): <code style={URL_STYLE}>{slack.urls.events}</code>
                </p>
              </div>
            </div>
          </div>
        )}
        <div className={`settings-card-footer${canManage ? "" : " settings-card-footer--start"}`}>
          {canManage ? (
            <button type="button" className="ui-btn ui-btn--secondary" onClick={() => runTest("slack")} disabled={testing !== null}>
              {testing === "slack" ? "Testing…" : "Test Slack"}
            </button>
          ) : (
            <ReadOnlyNote>Only people who manage workspace settings can change these.</ReadOnlyNote>
          )}
        </div>
      </section>

      {/* Microsoft Teams */}
      <form className="ui-card settings-card" aria-labelledby="bots-teams" onSubmit={saveTenant} noValidate>
        <div className="settings-row">
          <div className="settings-row-left">
            <div className="settings-row-icon" aria-hidden="true"><MessageSquare size={16} /></div>
            <div>
              <div className="settings-card-title-row">
                <p className="settings-row-label" id="bots-teams">Microsoft Teams</p>
                <StatusBadge tone={tb.tone}>{tb.label}</StatusBadge>
              </div>
              <p className="settings-row-desc">
                {!teams.configured
                  ? "This deployment has no Azure Bot credentials (MICROSOFT_APP_ID, MICROSOFT_APP_PASSWORD), so Teams can't reach Noviant."
                  : "Message Noviant in a 1:1 chat for answers from everything you can access. In channels and group chats, @mention Noviant: those answers only use sources everyone in the workspace can see."}
              </p>
            </div>
          </div>
          <div className="settings-row-control">
            <Switch
              checked={teams.enabled}
              onCheckedChange={(next) => save("teams-enabled", { teams: { enabled: next } }, next ? "Noviant answers in Teams" : "Noviant in Teams turned off")}
              disabled={!canManage || saving !== null}
              label="Answer questions in Microsoft Teams"
            />
          </div>
        </div>
        <div className="settings-row">
          <div className="settings-row-left">
            <div>
              <label htmlFor="bots-tenant" className="settings-row-label">Microsoft Entra tenant ID</label>
              <p className="settings-row-desc">Your organization&apos;s tenant ID (Entra admin center → Overview). Noviant also shows it when someone from an unconnected organization messages it.</p>
            </div>
          </div>
          <div className="settings-row-control settings-row-control--field">
            <input
              id="bots-tenant"
              type="text"
              className="ui-input settings-control-input"
              value={tenant}
              onChange={(e) => setTenant(e.target.value)}
              disabled={!canManage || saving !== null}
              placeholder="00000000-0000-0000-0000-000000000000"
              autoCapitalize="none"
              spellCheck={false}
              aria-invalid={tenantError ? true : undefined}
              aria-describedby={tenantError ? "bots-tenant-error" : undefined}
            />
            <FieldError id="bots-tenant-error" message={tenantError} />
          </div>
        </div>
        <div className="settings-row">
          <div className="settings-row-left">
            <div className="settings-row-icon" aria-hidden="true"><Link2 size={16} /></div>
            <div>
              <p className="settings-row-label">Your Teams account</p>
              <p className="settings-row-desc">
                {teams.linked
                  ? "Linked. Noviant answers your Teams questions with your access."
                  : "Not linked yet. Message Noviant in a 1:1 chat: it links you automatically when your Teams email matches your Noviant email, otherwise it sends you a link."}
              </p>
            </div>
          </div>
          <div className="settings-row-control">
            <StatusBadge tone={teams.linked ? "success" : "neutral"}>{teams.linked ? "Linked" : "Not linked"}</StatusBadge>
          </div>
        </div>
        {canManage && (
          <div className="settings-row">
            <div className="settings-row-left">
              <div>
                <p className="settings-row-label">Azure Bot messaging endpoint</p>
                <p className="settings-row-desc"><code style={URL_STYLE}>{teams.messagingEndpoint}</code></p>
              </div>
            </div>
          </div>
        )}
        <div className={`settings-card-footer${canManage ? "" : " settings-card-footer--start"}`}>
          {canManage ? (
            <>
              <button type="button" className="ui-btn ui-btn--secondary" onClick={() => runTest("teams")} disabled={testing !== null}>
                {testing === "teams" ? "Testing…" : "Test Teams"}
              </button>
              <button type="submit" className="ui-btn ui-btn--primary" disabled={saving !== null || tenant.trim().toLowerCase() === (teams.tenantId ?? "")}>
                {saving === "tenant" ? "Saving…" : "Save tenant"}
              </button>
            </>
          ) : (
            <ReadOnlyNote>Only people who manage workspace settings can change these.</ReadOnlyNote>
          )}
        </div>
      </form>

      <Dialog
        open={Boolean(testResult)}
        onClose={() => setTestResult(null)}
        title={`${testResult?.platform === "teams" ? "Teams" : "Slack"} test ${testResult?.ok ? "passed" : "found problems"}`}
        size="sm"
        footer={
          <button type="button" className="ui-btn ui-btn--primary" onClick={() => setTestResult(null)}>
            Done
          </button>
        }
      >
        <ul className="settings-stack" aria-label="Checks">
          {testResult?.checks.map((c) => (
            <li key={c.label} className="settings-row-left">
              <span className="settings-row-icon" aria-hidden="true">{c.ok ? <CheckCircle2 size={16} /> : <XCircle size={16} />}</span>
              <span>
                <span className="settings-row-label">{c.label}{c.ok ? "" : " (needs attention)"}</span>
                <span className="settings-row-desc" style={{ display: "block" }}>{c.detail}</span>
              </span>
            </li>
          ))}
        </ul>
      </Dialog>

      {linkDialog}
    </section>
  );
}
