"use client";

import { format } from "date-fns";
import { ExternalLink, Lock } from "lucide-react";
import { SourceLogo, normaliseSourceType } from "@/components/ui/source-logo";
import { AuthorAvatar } from "../MemoryOrigin";
import type { AdminMemory } from "./types";
import { LOW_CONFIDENCE } from "./types";

const LABEL: Record<string, string> = {
  google_drive: "Google Drive",
  gmail: "Gmail",
  google_calendar: "Google Calendar",
  github: "GitHub",
  slack: "Slack",
  notion: "Notion",
  linear: "Linear",
  manual_upload: "Upload",
  jira: "Jira",
  confluence: "Confluence",
  hubspot: "HubSpot",
  salesforce: "Salesforce",
  whatsapp: "WhatsApp",
  zendesk: "Zendesk",
  intercom: "Intercom",
  asana: "Asana",
  dropbox: "Dropbox",
  box: "Box",
  microsoft_outlook: "Outlook",
  microsoft_onedrive: "OneDrive",
  microsoft_teams: "Teams",
  microsoft_calendar: "Outlook Calendar",
};

/** "Slack", "Google Drive"… for a source type. */
export function connectorName(type: string | null | undefined): string {
  const key = normaliseSourceType(type);
  return LABEL[key] ?? (type ? type.replace(/_/g, " ").replace(/^\w/, (c) => c.toUpperCase()) : "Source");
}

/** "Slack · Acme Slack" (connector · source name), or just the name when they say the same. */
export function sourceTitle(source: { name: string; type: string }): string {
  const tool = connectorName(source.type);
  return source.name.toLowerCase().includes(tool.toLowerCase()) ? source.name : `${tool} · ${source.name}`;
}

/** Who a memory is from: the person who wrote it, or "Extracted by Noviant". */
export function authorLabel(m: AdminMemory): string {
  if (m.origin === "extracted") return "Extracted by Noviant";
  return m.author?.name ?? m.sourceName ?? "Added manually";
}

export function confidenceLabel(c: number | null): string | null {
  return c === null ? null : `${Math.round(c * 100)}%`;
}

/** Logo (extracted) or avatar (manual), for rows. */
export function OriginIcon({ memory, size = 32 }: { memory: AdminMemory; size?: number }) {
  if (memory.source) return <SourceLogo type={memory.source.type} size={Math.round(size * 0.58)} tileSize={size} />;
  return <AuthorAvatar name={memory.author?.name ?? memory.sourceName ?? "?"} avatarUrl={memory.author?.avatarUrl ?? null} size={size} />;
}

/** Where a memory came from, when, how sure Noviant was, and who last corrected it. */
export function MemoryProvenance({ memory: m }: { memory: AdminMemory }) {
  const conf = confidenceLabel(m.confidence);
  return (
    <dl className="mm-prov">
      <div className="mm-prov__row">
        <dt>From</dt>
        <dd>
          <span className="mm-prov__origin">
            <OriginIcon memory={m} size={22} />
            <span>{m.source ? sourceTitle(m.source) : authorLabel(m)}</span>
          </span>
        </dd>
      </div>
      {m.origin === "extracted" && (
        <div className="mm-prov__row">
          <dt>Document</dt>
          <dd>
            {m.redacted || !m.document?.title ? (
              <span className="mm-muted"><Lock size={12} aria-hidden="true" /> A document you can&apos;t open</span>
            ) : m.document.url ? (
              <a href={m.document.url} target="_blank" rel="noopener noreferrer" className="mm-link">
                {m.document.title} <ExternalLink size={12} aria-hidden="true" />
              </a>
            ) : (
              m.document.title
            )}
          </dd>
        </div>
      )}
      <div className="mm-prov__row">
        <dt>{m.origin === "extracted" ? "Extracted" : "Added"}</dt>
        <dd>
          {format(new Date(m.createdAt), "d MMM yyyy, HH:mm")}
          {m.origin === "manual" && m.author ? ` by ${m.author.name}` : ""}
        </dd>
      </div>
      {conf && m.origin === "extracted" && (
        <div className="mm-prov__row">
          <dt>Confidence</dt>
          <dd>
            {conf}
            {m.confidence! < LOW_CONFIDENCE && <span className="ui-badge ui-badge--warning mm-prov__badge">Low</span>}
          </dd>
        </div>
      )}
      {m.visibility === "private" && (
        <div className="mm-prov__row">
          <dt>Who sees it</dt>
          <dd>Only you</dd>
        </div>
      )}
      {m.project && (
        <div className="mm-prov__row">
          <dt>Project</dt>
          <dd>{m.project.name}</dd>
        </div>
      )}
      <div className="mm-prov__row">
        <dt>Last edited</dt>
        <dd>{m.editedAt ? `${m.editedBy?.name ?? "Someone"} · ${format(new Date(m.editedAt), "d MMM yyyy")}` : "Never corrected"}</dd>
      </div>
    </dl>
  );
}
