"use client";

import Link from "next/link";
import { ChevronRight, Keyboard, LifeBuoy, MessageCircle } from "lucide-react";
import "./help-modal.css";
import { Dialog } from "@/components/ui/dialog";

export default function HelpModal({ isOpen, onClose }: { isOpen: boolean; onClose: () => void }) {
  return (
    <Dialog
      open={isOpen}
      onClose={onClose}
      title="Help & shortcuts"
      description="Keyboard shortcuts and how to reach us."
      size="sm"
      footer={<span className="type-caption db-help-version">Corely v0.1.0</span>}
    >
      <div className="db-help-sections hm-help">
        <section className="db-help-section" aria-labelledby="help-shortcuts">
          <h3 id="help-shortcuts" className="db-help-section-title type-label">
            <Keyboard aria-hidden="true" /> Keyboard shortcuts
          </h3>
          <dl className="db-help-list">
            <div className="db-help-row">
              <dt className="type-body">Search your knowledge, ask Corely or jump to a page</dt>
              <dd className="db-help-keys">
                <kbd className="ui-kbd">Cmd/Ctrl</kbd>
                <kbd className="ui-kbd">K</kbd>
              </dd>
            </div>
            <div className="db-help-row">
              <dt className="type-body">Move through results</dt>
              <dd className="db-help-keys">
                <kbd className="ui-kbd">↑</kbd>
                <kbd className="ui-kbd">↓</kbd>
              </dd>
            </div>
            <div className="db-help-row">
              <dt className="type-body">Send a question in Ask Corely (Shift + Enter adds a new line)</dt>
              <dd className="db-help-keys">
                <kbd className="ui-kbd">Enter</kbd>
              </dd>
            </div>
            <div className="db-help-row">
              <dt className="type-body">Close a dialog, menu or panel</dt>
              <dd className="db-help-keys">
                <kbd className="ui-kbd">Esc</kbd>
              </dd>
            </div>
          </dl>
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
