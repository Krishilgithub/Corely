"use client";

import { useState } from "react";
import { Loader2, Plus, Search, Upload } from "lucide-react";
import { Dialog } from "@/components/ui/dialog";
import { trackSpotlight } from "@/components/ui/fx";
import { EmptyState } from "@/components/ui/empty-state";
import { SourceLogo } from "@/components/ui/source-logo";
import { StatusBadge } from "@/components/ui/status-badge";
import { AVAILABLE_CATEGORIES, CATEGORY_LABEL, CONNECTORS, PLANNED } from "./catalog";
import type { Source } from "./source-utils";

/**
 * "Add a source": the connector catalog, grouped by category, plus file upload.
 * Planned integrations are listed below as plain text so people can see what is
 * coming, but there is nothing to click for them.
 */
export function ConnectDialog({
  open,
  onClose,
  sources,
  onDuplicateDrive,
  onUpload,
}: {
  open: boolean;
  onClose: () => void;
  sources: Source[];
  onDuplicateDrive: (source: Source) => Promise<void>;
  onUpload: () => void;
}) {
  const [query, setQuery] = useState("");
  const [duplicating, setDuplicating] = useState(false);

  const q = query.trim().toLowerCase();
  const matches = (name: string, extra = "") => !q || `${name} ${extra}`.toLowerCase().includes(q);
  const countByType = sources.reduce<Record<string, number>>((acc, s) => {
    acc[s.type] = (acc[s.type] ?? 0) + 1;
    return acc;
  }, {});
  const existingDrive = sources.find((s) => s.type === "google_drive");

  const sections = AVAILABLE_CATEGORIES.map((category) => ({
    category,
    connectors: CONNECTORS.filter((c) => c.category === category && matches(c.name, c.description)),
    showUpload: category === "files" && matches("Upload a file", "pdf doc txt markdown csv json manual"),
  })).filter((s) => s.connectors.length > 0 || s.showUpload);
  const planned = PLANNED.filter((p) => matches(p.name, p.detail));

  return (
    <Dialog
      open={open}
      onClose={onClose}
      size="lg"
      className="src-connect-dialog"
      title="Add a source"
      description="Connect a tool or upload a file. Corely indexes the content so you can ask questions about it."
      footer={
        <span className="type-caption src-connect__foot">You can disconnect a source at any time from its menu.</span>
      }
    >
      <div className="src-connect">
        <div className="src-search src-search--full">
          <Search aria-hidden="true" />
          <input
            type="search"
            className="ui-input"
            placeholder="Search integrations"
            aria-label="Search integrations"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
          />
        </div>

        {sections.length === 0 && planned.length === 0 && (
          <EmptyState compact icon={<Search />} title={`Nothing matches “${query}”`} description="Try another tool name." />
        )}

        {sections.map(({ category, connectors, showUpload }) => (
          <section key={category} className="src-connect__section" aria-labelledby={`src-cat-${category}`}>
            <div className="src-connect__cat">
              <h3 id={`src-cat-${category}`} className="type-eyebrow">
                {CATEGORY_LABEL[category]}
              </h3>
              <span className="src-connect__cat-count tabular" aria-hidden="true">
                {connectors.length + (showUpload ? 1 : 0)}
              </span>
              <span className="src-connect__cat-rule" aria-hidden="true" />
            </div>
            <ul className="src-provider-grid">
              {connectors.map((c) => {
                const count = countByType[c.type] ?? 0;
                const isDrive = c.type === "google_drive";
                return (
                  <li key={c.type} className={`src-provider fx-spotlight${count > 0 ? " is-connected" : ""}`} onPointerMove={trackSpotlight}>
                    <div className="src-provider__top">
                      <SourceLogo type={c.type} size={22} tileSize={40} />
                      {count > 0 && (
                        <span className="src-provider__badge">
                          <StatusBadge tone="success" dot>
                            {count > 1 ? `${count} connected` : "Connected"}
                          </StatusBadge>
                        </span>
                      )}
                      <div className="src-provider__text">
                        <div className="src-provider__name-row">
                          <span className="src-provider__name">{c.name}</span>
                        </div>
                        <span className="src-provider__desc" title={c.description}>{c.description}</span>
                      </div>
                      {/* Full-page navigation: the route starts the provider's OAuth flow. */}
                      <a
                        href={c.connectPath}
                        className="ui-btn ui-btn--secondary ui-btn--sm src-provider__cta"
                        aria-label={count > 0 ? `Connect another ${c.name} account` : `Connect ${c.name}`}
                      >
                        {count > 0 ? "Connect another" : "Connect"}
                      </a>
                    </div>
                    {c.alternateConnects?.length ? (
                      <div className="src-provider__extra">
                        {c.alternateConnects.map((alt) => (
                          <span key={alt.href} className="src-provider__alt">
                            <a
                              href={alt.href}
                              className="ui-btn ui-btn--ghost ui-btn--sm"
                              aria-label={`${alt.label}${alt.description ? ` (${alt.description})` : ""}: ${c.name}`}
                            >
                              {alt.label}
                            </a>
                            {alt.description && <span className="type-caption">{alt.description}</span>}
                          </span>
                        ))}
                      </div>
                    ) : null}
                    {isDrive && existingDrive && (
                      <div className="src-provider__extra">
                        <button
                          type="button"
                          className="ui-btn ui-btn--ghost ui-btn--sm"
                          disabled={duplicating}
                          onClick={async () => {
                            setDuplicating(true);
                            try {
                              await onDuplicateDrive(existingDrive);
                            } finally {
                              setDuplicating(false);
                            }
                          }}
                        >
                          {duplicating ? <Loader2 className="animate-spin" aria-hidden="true" /> : <Plus aria-hidden="true" />}
                          {duplicating ? "Adding…" : `Add another folder from ${existingDrive.name}`}
                        </button>
                      </div>
                    )}
                  </li>
                );
              })}
              {showUpload && (
                <li className="src-provider fx-spotlight" onPointerMove={trackSpotlight}>
                  <div className="src-provider__top">
                    <SourceLogo type="manual_upload" size={18} tileSize={40} />
                    <div className="src-provider__text">
                      <div className="src-provider__name-row">
                        <span className="src-provider__name">Upload a file</span>
                      </div>
                      <span className="src-provider__desc">PDF, DOC, DOCX, TXT, MD, CSV or JSON</span>
                    </div>
                    <button
                      type="button"
                      className="ui-btn ui-btn--secondary ui-btn--sm src-provider__cta"
                      onClick={() => {
                        onClose();
                        onUpload();
                      }}
                    >
                      <Upload aria-hidden="true" /> Choose file
                    </button>
                  </div>
                </li>
              )}
            </ul>
          </section>
        ))}

        {planned.length > 0 && (
          <section className="src-connect__section src-planned" aria-labelledby="src-cat-planned">
            <div className="src-planned__head">
              <h3 id="src-cat-planned" className="type-label">
                Planned integrations
              </h3>
              <span className="ui-badge ui-badge--neutral">Not available yet</span>
            </div>
            <p className="type-caption">
              Corely can&apos;t connect to these tools yet. They&apos;re listed so you know what&apos;s on the roadmap.
            </p>
            <ul className="src-planned__list">
              {planned.map((p) => (
                <li key={p.type} className="src-planned__item">
                  <SourceLogo type={p.type} size={16} tileSize={32} />
                  <span className="src-planned__text">
                    <span className="src-planned__name">{p.name}</span>
                    <span className="type-caption">{p.detail ?? CATEGORY_LABEL[p.category]}</span>
                  </span>
                </li>
              ))}
            </ul>
          </section>
        )}
      </div>
    </Dialog>
  );
}
