"use client";

import { useRouter } from "next/navigation";
import { Brain, FolderPlus, MessageSquarePlus, Plug, Upload, UserPlus, type LucideIcon } from "lucide-react";
import { Dialog } from "@/components/ui/dialog";
import { ListGroup, ListRow, type ListTone } from "@/components/ui/list-group";
import { useAuth } from "../../../lib/auth-context";

type Row = { href: string; label: string; hint: string; icon: LucideIcon; tone: ListTone; permission: string };

const ROWS: Row[] = [
  { href: "/dashboard/sources?add=1", label: "Connect a source", hint: "Notion, Drive, Gmail, GitHub and more", icon: Plug, tone: "blue", permission: "sources:write" },
  { href: "/dashboard/sources?upload=1", label: "Upload a file", hint: "PDFs, docs and notes", icon: Upload, tone: "teal", permission: "sources:write" },
  { href: "/dashboard/memory?new=1", label: "Add to memory", hint: "A fact your team should remember", icon: Brain, tone: "violet", permission: "memory:write" },
  { href: "/dashboard/projects?new=1", label: "New project", hint: "Group sources and questions", icon: FolderPlus, tone: "green", permission: "projects:manage" },
  { href: "/dashboard/settings/members?invite=1", label: "Invite a teammate", hint: "Send an invite by email", icon: UserPlus, tone: "accent", permission: "teams:manage" },
];

/** The phone's Create sheet, opened by the "+" beside the tab bar (or a swipe up on the bar). */
export default function CreateSheet({ open, onClose }: { open: boolean; onClose: () => void }) {
  const router = useRouter();
  const { hasPermission } = useAuth();
  const rows = ROWS.filter(r => hasPermission(r.permission));

  // Close first, then open the page once the sheet's own history entry (used so the phone's
  // Back button closes it) has been stepped back over. Pushing earlier would be undone by that step.
  const go = (href: string) => {
    const marker = (history.state as { __cp?: number } | null)?.__cp;
    onClose();
    const started = Date.now();
    const wait = () => {
      const now = (history.state as { __cp?: number } | null)?.__cp;
      if (marker && now === marker && Date.now() - started < 600) requestAnimationFrame(wait);
      else router.push(href);
    };
    requestAnimationFrame(wait);
  };

  return (
    <Dialog open={open} onClose={onClose} title="Create" description="What would you like to do?" size="sm" className="mcs-dialog">
      <div className="mcs-body">
        <button type="button" className="mcs-primary press" onClick={() => go("/dashboard/ask-corely?new=1")}>
          <span className="mcs-primary-icon" aria-hidden="true">
            <MessageSquarePlus size={20} strokeWidth={2} />
          </span>
          <span className="mcs-primary-text">
            <span className="mcs-primary-label">Ask a question</span>
            <span className="mcs-primary-hint">Answers with citations from your sources</span>
          </span>
        </button>
        {rows.length > 0 && (
          <ListGroup>
            {rows.map(r => (
              <ListRow key={r.href} icon={r.icon} tone={r.tone} label={r.label} hint={r.hint} onClick={() => go(r.href)} />
            ))}
          </ListGroup>
        )}
      </div>
    </Dialog>
  );
}
