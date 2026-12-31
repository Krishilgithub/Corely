"use client";

import {
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { ExternalLink } from "lucide-react";
import { Dialog } from "@/components/ui/dialog";
import { SourceLogo, normaliseSourceType } from "@/components/ui/source-logo";
import { StatusBadge, type StatusTone } from "@/components/ui/status-badge";
import { useIsCompact } from "@/lib/mobile";

// ─── Types ────────────────────────────────────────────────────────────────────

/** One citation as /api/ask sends it (older saved answers only have the first five fields). */
export interface SourceInfo {
  title: string;
  url: string | null;
  /** Content type, e.g. "notion_page", "slack_channel". */
  type: string;
  confidenceScore?: number;
  confidenceLabel?: "Fresh" | "Stale" | "Aged";
  documentId?: string | null;
  sourceId?: string;
  /** Connector type of the source, e.g. "notion", "google_drive". */
  sourceType?: string | null;
  sourceName?: string | null;
  /** About 240 characters of the matched passage. */
  snippet?: string;
  similarity?: number;
  updatedAt?: string | null;
}

// ─── Helpers ──────────────────────────────────────────────────────────────────

const TOOL_LABEL: Record<string, string> = {
  google_drive: "Google Drive",
  gmail: "Gmail",
  slack: "Slack",
  notion: "Notion",
  linear: "Linear",
  github: "GitHub",
  manual_upload: "Uploads",
};

/** "Notion", "Google Drive"… from whichever type field the citation has. */
export function toolLabel(src: Pick<SourceInfo, "sourceType" | "type">): string | null {
  const key = normaliseSourceType(src.sourceType || src.type);
  return TOOL_LABEL[key] ?? null;
}

/** Only http(s) URLs are ever rendered as links. */
export function safeHttpUrl(value?: string | null): string | null {
  if (!value) return null;
  try {
    const u = new URL(value);
    return u.protocol === "http:" || u.protocol === "https:" ? u.toString() : null;
  } catch {
    return null;
  }
}

// Badge tone for a source's freshness label: Fresh → green, Aged → amber, Stale → red.
export function toneForConfidence(label?: SourceInfo["confidenceLabel"]): StatusTone {
  if (label === "Fresh") return "success";
  if (label === "Aged") return "warning";
  if (label === "Stale") return "error";
  return "neutral";
}

// Turns a source type such as "notion_page" into "Notion page".
export function formatSourceType(type?: string): string {
  const words = (type || "document").replace(/[_-]+/g, " ").trim();
  return words.charAt(0).toUpperCase() + words.slice(1);
}

/** "Nov 14, 2026", or with `short` "Nov 14" when the date is in the current year (source cards are narrow). */
function formatDate(iso?: string | null, short = false): string | null {
  if (!iso) return null;
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return null;
  const sameYear = d.getFullYear() === new Date().getFullYear();
  return d.toLocaleDateString([], { year: short && sameYear ? undefined : "numeric", month: "short", day: "numeric" });
}

// ─── Preview card ─────────────────────────────────────────────────────────────

/** The preview's content. In the phone sheet the title and link live in the sheet's own header and footer. */
function PreviewCard({ index, source, inSheet = false }: { index: number; source: SourceInfo; inSheet?: boolean }) {
  const url = safeHttpUrl(source.url);
  const tool = toolLabel(source);
  const updated = formatDate(source.updatedAt);
  return (
    <>
      {!inSheet && (
        <span className="ac-preview-head">
          <SourceLogo type={source.sourceType || source.type} size={16} tile={false} />
          <span className="ac-preview-title">
            <span className="ac-preview-num">{index}</span>
            {source.title}
          </span>
        </span>
      )}
      <span className="ac-preview-meta">
        <span>
          {source.sourceName || tool || "Source"} · {formatSourceType(source.type)}
        </span>
        {source.confidenceLabel && (
          <StatusBadge tone={toneForConfidence(source.confidenceLabel)}>
            {source.confidenceLabel} · {source.confidenceScore}%
          </StatusBadge>
        )}
      </span>
      {updated && <span className="ac-preview-updated">Updated {updated}</span>}
      {source.snippet ? (
        <span className="ac-preview-snippet">“{source.snippet}”</span>
      ) : (
        <span className="ac-preview-snippet ac-preview-snippet--none">
          No passage preview is available for this source.
        </span>
      )}
      {url && !inSheet && (
        <a className="ac-preview-open" href={url} target="_blank" rel="noopener noreferrer">
          Open in {tool ?? "source"}
          <ExternalLink size={12} aria-hidden="true" />
        </a>
      )}
    </>
  );
}

// ─── Citation (inline chip or source card) with hover / focus / tap preview ───

const POPOVER_WIDTH = 340;
const GAP = 6;

/**
 * A citation trigger that opens a preview of the cited passage.
 * Opens on hover, keyboard focus and tap; Escape or a tap elsewhere closes it.
 * The card sits right after the trigger in the DOM, so Tab reaches its
 * "Open in …" link. It is position: fixed so the scrolling thread never clips it.
 */
export function Citation({
  index,
  source,
  variant,
}: {
  index: number;
  source: SourceInfo;
  variant: "inline" | "card";
}) {
  const compact = useIsCompact();
  // Phones: a tap opens the preview as a bottom sheet instead of a hover card.
  const [sheetOpen, setSheetOpen] = useState(false);
  const [open, setOpen] = useState(false);
  const [pos, setPos] = useState<{ top: number; left: number; width: number } | null>(null);
  const wrapRef = useRef<HTMLSpanElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const popRef = useRef<HTMLSpanElement>(null);
  const closeTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  // Set while Escape hands focus back to the trigger, so that focus doesn't reopen the card.
  const skipFocusOpen = useRef(false);
  const popId = useId();

  const cancelClose = () => {
    if (closeTimer.current) clearTimeout(closeTimer.current);
    closeTimer.current = null;
  };
  const show = useCallback(() => {
    cancelClose();
    setOpen(true);
  }, []);
  const hide = useCallback(() => {
    cancelClose();
    setOpen(false);
  }, []);
  const hideSoon = () => {
    cancelClose();
    closeTimer.current = setTimeout(() => setOpen(false), 150);
  };

  useEffect(() => () => cancelClose(), []);

  // Place the card under the trigger (or above it when there is no room), inside the viewport.
  useLayoutEffect(() => {
    if (!open) {
      setPos(null);
      return;
    }
    const trigger = triggerRef.current;
    if (!trigger) return;
    const r = trigger.getBoundingClientRect();
    const vw = window.innerWidth;
    const vh = window.innerHeight;
    const width = Math.min(POPOVER_WIDTH, vw - 32);
    const left = Math.min(Math.max(16, r.left), vw - width - 16);
    const height = popRef.current?.offsetHeight ?? 180;
    const below = r.bottom + GAP;
    const top = below + height > vh - 8 && r.top - GAP - height > 8 ? r.top - GAP - height : below;
    setPos({ top, left, width });
  }, [open]);

  // Close on a tap elsewhere, on scroll (the card is fixed) and on resize.
  useEffect(() => {
    if (!open) return;
    const onPointer = (e: PointerEvent) => {
      if (!wrapRef.current?.contains(e.target as Node)) hide();
    };
    const onScroll = (e: Event) => {
      if (popRef.current && e.target instanceof Node && popRef.current.contains(e.target)) return;
      hide();
    };
    document.addEventListener("pointerdown", onPointer);
    window.addEventListener("scroll", onScroll, true);
    window.addEventListener("resize", hide);
    return () => {
      document.removeEventListener("pointerdown", onPointer);
      window.removeEventListener("scroll", onScroll, true);
      window.removeEventListener("resize", hide);
    };
  }, [open, hide]);

  // Moving between phone and desktop widths closes whichever preview was open.
  useEffect(() => {
    setOpen(false);
    setSheetOpen(false);
  }, [compact]);

  const label = `Source ${index}: ${source.title}`;
  const expanded = compact ? sheetOpen : open;
  const onTrigger = compact ? () => setSheetOpen(true) : show;
  let trigger: ReactNode;
  if (variant === "inline") {
    trigger = (
      <button
        ref={triggerRef}
        type="button"
        className="ac-cite"
        aria-label={label}
        aria-haspopup={compact ? "dialog" : undefined}
        aria-expanded={expanded}
        aria-controls={open ? popId : undefined}
        onClick={onTrigger}
      >
        <SourceLogo type={source.sourceType || source.type} size={12} tile={false} />
        <span className="ac-cite-title">{source.title}</span>
        <span className="ac-cite-num" aria-hidden="true">{index}</span>
      </button>
    );
  } else {
    trigger = (
      <button
        ref={triggerRef}
        type="button"
        className="ac-r-source-badge"
        aria-label={`${label}. Show preview`}
        aria-haspopup={compact ? "dialog" : undefined}
        aria-expanded={expanded}
        aria-controls={open ? popId : undefined}
        onClick={onTrigger}
      >
        {/* Card layout (Perplexity/Glean-style): where it's from on top, the title, a two-line
            excerpt of the matched passage, then freshness. Clicking opens the full preview. */}
        <span className="ac-source-head">
          <span className="ac-source-num">{index}</span>
          <span className="ac-source-type">
            <SourceLogo type={source.sourceType || source.type} size={14} tile={false} />
            <span className="ac-source-origin">{source.sourceName || toolLabel(source) || formatSourceType(source.type)}</span>
          </span>
          {formatDate(source.updatedAt, true) && (
            <span className="ac-source-date">{formatDate(source.updatedAt, true)}</span>
          )}
        </span>
        <span className="ac-source-main">
          <span className="ac-source-title">{source.title}</span>
          {source.snippet && <span className="ac-source-snippet">{source.snippet}</span>}
          <span className="ac-source-meta">
            <span className="ac-source-kind">{formatSourceType(source.type)}</span>
            {source.confidenceLabel && (
              <StatusBadge tone={toneForConfidence(source.confidenceLabel)} dot>
                {source.confidenceLabel} · {source.confidenceScore}%
              </StatusBadge>
            )}
          </span>
        </span>
      </button>
    );
  }

  const wrapClass = variant === "inline" ? "ac-cite-wrap" : "ac-source-wrap";

  if (compact) {
    const url = safeHttpUrl(source.url);
    const tool = toolLabel(source);
    return (
      <span className={wrapClass}>
        {trigger}
        <Dialog
          open={sheetOpen}
          onClose={() => setSheetOpen(false)}
          title={
            <span className="ac-preview-sheet-title">
              <span className="ac-preview-num">{index}</span>
              {source.title}
            </span>
          }
          size="sm"
          footer={
            url ? (
              <a className="ui-btn ui-btn--primary" href={url} target="_blank" rel="noopener noreferrer">
                Open in {tool ?? "source"}
                <ExternalLink size={14} aria-hidden="true" />
              </a>
            ) : undefined
          }
        >
          <span className="ac-preview-sheet">
            <PreviewCard index={index} source={source} inSheet />
          </span>
        </Dialog>
      </span>
    );
  }

  return (
    <span
      ref={wrapRef}
      className={wrapClass}
      onMouseEnter={show}
      onMouseLeave={hideSoon}
      onFocus={() => {
        if (skipFocusOpen.current) {
          skipFocusOpen.current = false;
          return;
        }
        show();
      }}
      onBlur={(e) => {
        if (!wrapRef.current?.contains(e.relatedTarget as Node | null)) hide();
      }}
      onKeyDown={(e) => {
        if (e.key === "Escape" && open) {
          e.stopPropagation();
          hide();
          if (document.activeElement !== triggerRef.current) {
            skipFocusOpen.current = true;
            triggerRef.current?.focus();
          }
        }
      }}
    >
      {trigger}
      {open && (
        <span
          ref={popRef}
          id={popId}
          role="group"
          aria-label={`Preview of source ${index}`}
          className="ac-preview"
          style={
            pos
              ? { top: pos.top, left: pos.left, width: pos.width }
              : { top: 0, left: 0, width: POPOVER_WIDTH, visibility: "hidden" }
          }
        >
          <PreviewCard index={index} source={source} />
        </span>
      )}
    </span>
  );
}
