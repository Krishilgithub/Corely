"use client";

import Link from "next/link";
import { ChevronRight, Keyboard, LifeBuoy, MessageCircle } from "lucide-react";
import "./help-modal.css";
import { Dialog } from "@/components/ui/dialog";
import { Kbd } from "@/components/ui/kbd";
import { KEY_HELP, KEY_NEW, KEY_SEARCH, goKeys, useModKey } from "@/lib/shortcuts";
import { NAV_FOOTER, NAV_SECTIONS } from "./nav-model";

type Row = { label: string; keys: string[] };

/** Pages with a "G then key" shortcut, in sidebar order. */
const GO_ROWS: Row[] = [...NAV_SECTIONS.flatMap(s => s.items), ...NAV_FOOTER]
  .filter(item => goKeys(item.href))
  .map(item => ({ label: item.label, keys: goKeys(item.href)! }));

export default function HelpModal({ isOpen, onClose }: { isOpen: boolean; onClose: () => void }) {
  const mod = useModKey();
  const groups: { title: string; rows: Row[]; grid?: boolean }[] = [
    {
      title: "General",
      rows: [
        { label: "Search, ask Noviant or jump to a page", keys: [mod, "K"] },
        { label: "Search (quick key)", keys: [KEY_SEARCH] },
        { label: "Create something new", keys: [KEY_NEW] },
        { label: "Show these shortcuts", keys: [KEY_HELP] },
        { label: "Collapse or expand the sidebar", keys: [mod, "\\"] },
        { label: "Move through menus and results", keys: ["↑", "↓"] },
        { label: "Close a dialog, menu or panel", keys: ["Esc"] },
      ],
    },
    { title: "Go to a page: press G, then the key", rows: GO_ROWS, grid: true },
    {
      title: "Ask Noviant",
      rows: [
        { label: "Send a question", keys: ["Enter"] },
        { label: "Add a new line", keys: ["Shift", "Enter"] },
      ],
    },
  ];
  return (
    <Dialog
      open={isOpen}
      onClose={onClose}
      title="Help & shortcuts"
      description="Keyboard shortcuts and how to reach us."
      size="sm"
      footer={<span className="type-caption db-help-version">Noviant v0.1.0</span>}
    >
      <div className="db-help-sections hm-help">
        <section className="db-help-section" aria-labelledby="help-shortcuts">
          <h3 id="help-shortcuts" className="db-help-section-title type-label">
            <Keyboard aria-hidden="true" /> Keyboard shortcuts
          </h3>
          {groups.map(group => (
            <div key={group.title} className="db-help-group">
              <p className="db-help-group-title">{group.title}</p>
              <dl className={group.grid ? "db-help-list hm-help-grid" : "db-help-list"}>
                {group.rows.map(row => (
                  <div key={row.label} className="db-help-row">
                    <dt className="type-body">{row.label}</dt>
                    <dd className="db-help-keys"><Kbd keys={row.keys} /></dd>
                  </div>
                ))}
              </dl>
            </div>
          ))}
        </section>

        <section className="db-help-section" aria-labelledby="help-support">
          <h3 id="help-support" className="db-help-section-title type-label">
            <LifeBuoy aria-hidden="true" /> Support
          </h3>
          <Link href="/contact" className="db-help-resource" onClick={onClose}>
            <span className="db-row-icon" aria-hidden="true"><MessageCircle /></span>
            <span className="hm-help-resource-text">
              <span className="db-help-resource-title">Contact support</span>
              <span className="type-caption db-help-resource-text">Open the contact page to reach our team.</span>
            </span>
            <ChevronRight className="hm-help-chevron" aria-hidden="true" />
          </Link>
        </section>
      </div>
    </Dialog>
  );
}
