import type { ReactNode } from "react";
import {
  AlertTriangle,
  CheckCircle2,
  FileText,
  Flag,
  HelpCircle,
  Info,
  Lightbulb,
  MessageSquare,
  BookOpen,
  Handshake,
} from "lucide-react";

type CategoryMeta = { label: string; plural: string; icon: ReactNode };

/** Every category a memory can have. Extracted types come from lib/memory/types.ts. */
export const CATEGORY_META: Record<string, CategoryMeta> = {
  decision: { label: "Decision", plural: "Decisions", icon: <CheckCircle2 size={16} /> },
  discussion: { label: "Discussion", plural: "Discussions", icon: <MessageSquare size={16} /> },
  knowledge: { label: "Knowledge", plural: "Knowledge", icon: <BookOpen size={16} /> },
  insight: { label: "Insight", plural: "Insights", icon: <Lightbulb size={16} /> },
  risk: { label: "Risk", plural: "Risks", icon: <AlertTriangle size={16} /> },
  milestone: { label: "Milestone", plural: "Milestones", icon: <Flag size={16} /> },
  question: { label: "Open question", plural: "Questions", icon: <HelpCircle size={16} /> },
  fact: { label: "Fact", plural: "Facts", icon: <Info size={16} /> },
  commitment: { label: "Commitment", plural: "Commitments", icon: <Handshake size={16} /> },
  // Older entries saved as "Document added" before documents moved to Sources.
  document: { label: "Document note", plural: "Document notes", icon: <FileText size={16} /> },
};

/**
 * Category chip: icon + label, tinted by kind so a list reads at a glance
 * (decisions in the brand tint, risks red, commitments/milestones/questions amber,
 * insights in the secondary tint, the rest neutral). Colours live in memory.css.
 */
export function CategoryChip({ category, iconOnly = false }: { category: string; iconOnly?: boolean }) {
  const meta = categoryMeta(category);
  if (iconOnly) {
    return (
      <span className="mem-cat-icon" data-cat={category} aria-hidden="true">
        {meta.icon}
      </span>
    );
  }
  return (
    <span className="mem-cat" data-cat={category}>
      {meta.icon}
      {meta.label}
    </span>
  );
}

/** Categories a person can pick when saving a memory by hand. */
export const EDITABLE_CATEGORIES = ["decision", "discussion", "knowledge", "insight"] as const;

/** Order of the category tabs. */
export const CATEGORY_ORDER = ["decision", "discussion", "knowledge", "insight", "risk", "commitment", "milestone", "question", "fact", "document"];

export function categoryMeta(category: string): CategoryMeta {
  return (
    CATEGORY_META[category] ?? {
      label: (category || "Memory").replace(/^\w/, (c) => c.toUpperCase()),
      plural: (category || "Memory").replace(/^\w/, (c) => c.toUpperCase()),
      icon: <Info size={16} />,
    }
  );
}

/** Older manual entries were saved with a placeholder instead of the author's name. */
const PLACEHOLDER_AUTHORS = new Set(["user input", "added manually"]);

export function isPlaceholderAuthor(name: string) {
  return PLACEHOLDER_AUTHORS.has(name.trim().toLowerCase());
}

/** Two-letter initials, e.g. "Jane Doe" → "JD", "jane@acme.com" → "JA". */
export function initials(name: string) {
  const words = name.replace(/@.*$/, "").trim().split(/[\s._-]+/).filter(Boolean);
  if (words.length >= 2) return (words[0][0] + words[1][0]).toUpperCase();
  if (words.length === 1) return words[0].slice(0, 2).toUpperCase();
  return "?";
}
