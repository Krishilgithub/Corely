import Image from "next/image";
import { Upload, Database, FileText, SquareKanban, BookOpen, ContactRound, Cloud, Grid2x2, MessageCircle, Mail, HardDrive, Users, CalendarDays, LifeBuoy, MessagesSquare, ListChecks, Box, Archive } from "lucide-react";
import type { LucideIcon } from "lucide-react";
import { cn } from "@/lib/utils";

/** Brand logo files in /public, by source type. */
const PNG: Record<string, string> = {
  google_drive: "/drive.png",
  gmail: "/gmail.png",
  slack: "/slack.png",
  notion: "/notion.png",
  linear: "/linear.png",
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

/**
 * Tools without a connector yet (shown as "planned" in the Sources catalog).
 * There are no brand files for them in /public, so they get a neutral
 * monochrome glyph instead of an imitation of their logo.
 */
const GLYPH: Record<string, LucideIcon> = {
  jira: SquareKanban,
  confluence: BookOpen,
  hubspot: ContactRound,
  salesforce: Cloud,
  microsoft_365: Grid2x2,
  microsoft_outlook: Mail,
  microsoft_onedrive: HardDrive,
  microsoft_teams: Users,
  microsoft_calendar: CalendarDays,
  whatsapp: MessageCircle,
  zendesk: LifeBuoy,
  intercom: MessagesSquare,
  asana: ListChecks,
  dropbox: Archive,
  box: Box,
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

/** Google Calendar mark (calendar page in Google's colours). No brand file in /public, so drawn here. */
function CalendarMark({ size }: { size: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" aria-hidden="true">
      <rect x="3" y="4" width="18" height="17" rx="2.5" fill="#fff" stroke="#4285F4" strokeWidth="1.5" />
      <path d="M3 6.5A2.5 2.5 0 0 1 5.5 4h13A2.5 2.5 0 0 1 21 6.5V9H3z" fill="#4285F4" />
      <rect x="7" y="2.5" width="1.8" height="3.5" rx=".9" fill="#1967D2" />
      <rect x="15.2" y="2.5" width="1.8" height="3.5" rx=".9" fill="#1967D2" />
      <text x="12" y="18.6" textAnchor="middle" fontSize="8.5" fontWeight="700" fontFamily="Arial, sans-serif" fill="#1967D2">31</text>
    </svg>
  );
}

/**
 * The real logo of a source (Slack, Notion, Drive, Gmail, GitHub, Linear,
 * uploads, planned tools) inside a small tile. `tile={false}` renders the bare logo.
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
  const Glyph = GLYPH[key];

  const mark = PNG[key] ? (
    <Image src={PNG[key]} alt="" width={size} height={size} style={{ width: size, height: size, objectFit: "contain" }} />
  ) : key === "github" ? (
    <GitHubMark size={size} />
  ) : key === "google_calendar" ? (
    <CalendarMark size={size} />
  ) : key === "manual_upload" ? (
    <Upload size={size * 0.85} />
  ) : Glyph ? (
    <Glyph size={size * 0.85} aria-hidden="true" />
  ) : key ? (
    <FileText size={size * 0.85} />
  ) : (
    <Database size={size * 0.85} />
  );

  if (!tile) return <span className={cn("ui-source-logo--bare", className)} role="img" aria-label={label}>{mark}</span>;
  const box = tileSize ?? Math.round(size * 1.8);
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
