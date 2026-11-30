import Image from "next/image";
import { Upload, Database, FileText } from "lucide-react";
import { cn } from "@/lib/utils";

/**
 * Each connector's own logo mark (full colour SVG in /public/logos, from the CC0 gilbarbara/logos set and
 * HubSpot's sprocket from Simple Icons). Shown bare, without a tile behind it. Black marks are inverted in
 * dark mode by CSS (see .ui-source-logo[data-source=...] in app/globals.css).
 */
const LOGO: Record<string, string> = {
  google_drive: "/logos/google_drive.svg",
  gmail: "/logos/gmail.svg",
  google_calendar: "/logos/google_calendar.svg",
  slack: "/logos/slack.svg",
  notion: "/logos/notion.svg",
  linear: "/logos/linear.svg",
  jira: "/logos/jira.svg",
  confluence: "/logos/confluence.svg",
  hubspot: "/logos/hubspot.svg",
  salesforce: "/logos/salesforce.svg",
  microsoft_365: "/logos/microsoft_365.svg",
  microsoft_outlook: "/logos/microsoft_outlook.svg",
  microsoft_onedrive: "/logos/microsoft_onedrive.svg",
  microsoft_teams: "/logos/microsoft_teams.svg",
  microsoft_calendar: "/logos/microsoft_calendar.svg",
  whatsapp: "/logos/whatsapp.svg",
  zendesk: "/logos/zendesk.svg",
  intercom: "/logos/intercom.svg",
  asana: "/logos/asana.svg",
  dropbox: "/logos/dropbox.svg",
  box: "/logos/box.svg",
};

const LABEL: Record<string, string> = {
  google_drive: "Google Drive",
  gmail: "Gmail",
  google_calendar: "Google Calendar",
  slack: "Slack",
  notion: "Notion",
  linear: "Linear",
  github: "GitHub",
  manual_upload: "Upload",
  jira: "Jira",
  confluence: "Confluence",
  hubspot: "HubSpot",
  salesforce: "Salesforce",
  microsoft_365: "Microsoft 365",
  microsoft_outlook: "Outlook",
  microsoft_onedrive: "OneDrive & SharePoint",
  microsoft_teams: "Microsoft Teams",
  microsoft_calendar: "Outlook Calendar",
  whatsapp: "WhatsApp Business",
  zendesk: "Zendesk",
  intercom: "Intercom",
  asana: "Asana",
  dropbox: "Dropbox",
  box: "Box",
};

/** Turns loose names ("Google Drive", "google-drive", "GitHub") into a source type key. */
export function normaliseSourceType(type?: string | null) {
  const t = (type || "").toLowerCase().replace(/[\s-]+/g, "_");
  // Microsoft first: "microsoft_calendar" and "microsoft_onedrive" must not match the Google rules below.
  if (t.startsWith("microsoft_")) return t;
  if (t.includes("outlook")) return "microsoft_outlook";
  if (t.includes("onedrive") || t.includes("sharepoint")) return "microsoft_onedrive";
  if (t === "teams" || t === "ms_teams") return "microsoft_teams";
  if (t.includes("dropbox")) return "dropbox";
  if (t.includes("drive")) return "google_drive";
  if (t.includes("calendar")) return "google_calendar";
  if (t.includes("gmail") || t === "email") return "gmail";
  if (t.includes("github")) return "github";
  if (t.includes("slack")) return "slack";
  if (t.includes("notion")) return "notion";
  if (t.includes("linear")) return "linear";
  if (t.includes("upload") || t === "manual") return "manual_upload";
  if (t.includes("jira")) return "jira";
  if (t.includes("confluence")) return "confluence";
  if (t.includes("hubspot")) return "hubspot";
  if (t.includes("salesforce")) return "salesforce";
  if (t.includes("whatsapp")) return "whatsapp";
  if (t.includes("zendesk")) return "zendesk";
  if (t.includes("intercom")) return "intercom";
  if (t.includes("asana")) return "asana";
  if (t === "box" || t === "box_com") return "box";
  if (["m365", "office_365"].includes(t)) return "microsoft_365";
  return t;
}

/** GitHub mark. Uses currentColor so it is black in light mode and white in dark mode. */
function GitHubMark({ size }: { size: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
      <path d="M12 .297c-6.63 0-12 5.373-12 12 0 5.303 3.438 9.8 8.205 11.385.6.113.82-.258.82-.577 0-.285-.01-1.04-.015-2.04-3.338.724-4.042-1.61-4.042-1.61C4.422 18.07 3.633 17.7 3.633 17.7c-1.087-.744.084-.729.084-.729 1.205.084 1.838 1.236 1.838 1.236 1.07 1.835 2.809 1.305 3.495.998.108-.776.417-1.305.76-1.605-2.665-.3-5.466-1.332-5.466-5.93 0-1.31.465-2.38 1.235-3.22-.135-.303-.54-1.523.105-3.176 0 0 1.005-.322 3.3 1.23.96-.267 1.98-.399 3-.405 1.02.006 2.04.138 3 .405 2.28-1.552 3.285-1.23 3.285-1.23.645 1.653.24 2.873.12 3.176.765.84 1.23 1.91 1.23 3.22 0 4.61-2.805 5.625-5.475 5.92.42.36.81 1.096.81 2.22 0 1.606-.015 2.896-.015 3.286 0 .315.21.69.825.57C20.565 22.092 24 17.592 24 12.297c0-6.627-5.373-12-12-12" />
    </svg>
  );
}

/**
 * The real logo of a source, shown bare. `tile` (default) reserves a square box of `tileSize`
 * (default size × 1.8) so lists line up; `tile={false}` renders the mark at `size` inline.
 */
export function SourceLogo({
  type,
  size = 20,
  tile = true,
  tileSize,
  className,
}: {
  type?: string | null;
  size?: number;
  tile?: boolean;
  tileSize?: number;
  className?: string;
}) {
  const key = normaliseSourceType(type);
  const label = LABEL[key] ?? (type || "Source");

  // Without the old tile behind it, the mark fills most of the box it is given.
  const box = tileSize ?? Math.round(size * 1.8);
  const markSize = tile ? Math.round(box * 0.72) : size;
  const mark = LOGO[key] ? (
    <Image src={LOGO[key]} alt="" width={markSize} height={markSize} unoptimized style={{ width: markSize, height: markSize, objectFit: "contain" }} />
  ) : key === "github" ? (
    <GitHubMark size={markSize} />
  ) : key === "manual_upload" ? (
    <Upload size={markSize * 0.85} />
  ) : key ? (
    <FileText size={markSize * 0.85} />
  ) : (
    <Database size={markSize * 0.85} />
  );

  if (!tile) return <span className={cn("ui-source-logo--bare", className)} role="img" aria-label={label} data-source={key}>{mark}</span>;
  return (
    <span
      className={cn("ui-source-logo", className)}
      style={{ width: box, height: box }}
      role="img"
      aria-label={label}
      title={label}
      data-source={key}
    >
      {mark}
    </span>
  );
}
