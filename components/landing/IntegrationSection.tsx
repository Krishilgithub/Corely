"use client";

import { Upload } from "lucide-react";
import { SpotlightCard } from "@/components/ui/fx";
import { SectionHeader } from "./primitives";
import { ConnectorMark, LANDING_CATEGORIES, LANDING_CONNECTORS } from "./connectors";

/*
 * "Connects your tools": every connector a workspace can connect today, grouped like the app's
 * Sources catalog. Real tools only, no customer logos.
 */
export default function IntegrationSection() {
  return (
    <section id="integrations" className="relative py-24 lg:py-32 max-sm:py-16 border-t border-hairline bg-surface scroll-mt-24">
      <div className="max-w-6xl mx-auto px-6">
        <SectionHeader
          eyebrow="Integrations"
          title={
            <>
              Connects the tools your team <span className="sm:block">already works in.</span>
            </>
          }
          description={`${LANDING_CONNECTORS.length} connectors today. Each one is a sign-in with that tool; the first sync starts on its own and keeps the source's sharing, so restricted content stays restricted.`}
          className="mb-12 lg:mb-16"
        />

        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
          {LANDING_CATEGORIES.map(({ id, label }) => {
            const items = LANDING_CONNECTORS.filter((c) => c.category === id);
            return (
              <SpotlightCard key={id} className="p-5 flex flex-col gap-4">
                <h3 className="text-xs font-semibold uppercase tracking-[0.1em] text-text-tertiary">{label}</h3>
                <ul className="flex flex-col gap-2.5">
                  {items.map((c) => (
                    <li key={c.type} className="flex items-center gap-3">
                      <ConnectorMark type={c.type} name={c.name} size={18} tileSize={34} />
                      <span className="text-sm font-medium text-text-primary">{c.name}</span>
                    </li>
                  ))}
                </ul>
              </SpotlightCard>
            );
          })}
        </div>

        <p className="mt-6 flex items-center justify-center gap-2 text-sm text-text-tertiary">
          <Upload className="size-4" aria-hidden="true" />
          Plus PDF and Word files you upload yourself.
        </p>
      </div>
    </section>
  );
}
