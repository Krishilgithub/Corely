import type { IconType } from "react-icons";
import { SiAsana, SiBox, SiConfluence, SiDropbox, SiHubspot, SiIntercom, SiJira, SiSalesforce, SiWhatsapp, SiZendesk } from "react-icons/si";
import { SourceLogo } from "@/components/ui/source-logo";
import { CATEGORY_LABEL, CONNECTORS, type CatalogCategory } from "@/app/dashboard/sources/components/catalog";
import { cn } from "@/lib/utils";

/*
 * The connectors shown on the marketing pages. The list is the app's Sources catalog (only tools
 * with a real OAuth flow and sync job), so the site lists exactly what a workspace can connect.
 */

/* Monochrome brand marks for tools that have no logo file in /public. */
const MARKS: Record<string, IconType> = {
  jira: SiJira,
  confluence: SiConfluence,
  hubspot: SiHubspot,
  salesforce: SiSalesforce,
  zendesk: SiZendesk,
  intercom: SiIntercom,
  asana: SiAsana,
  dropbox: SiDropbox,
  box: SiBox,
  whatsapp: SiWhatsapp,
};

export const LANDING_CONNECTORS = CONNECTORS.map((c) => ({ type: c.type, name: c.name, category: c.category }));

/* Category order for the integrations grid. */
export const LANDING_CATEGORIES: { id: CatalogCategory; label: string }[] = (
  ["docs", "communication", "email", "calendar", "engineering", "projects", "files", "crm", "support"] as CatalogCategory[]
)
  .filter((id) => CONNECTORS.some((c) => c.category === id))
  .map((id) => ({ id, label: CATEGORY_LABEL[id] }));

/** A connector's logo on the standard white logo tile (`.ui-source-logo`), in both themes. */
export function ConnectorMark({ type, name, size = 20, tileSize, className }: { type: string; name: string; size?: number; tileSize?: number; className?: string }) {
  const box = tileSize ?? Math.round(size * 1.8);
  const Mark = MARKS[type];
  if (!Mark) return <SourceLogo type={type} size={size} tileSize={box} className={className} />;
  return (
    <span className={cn("ui-source-logo", className)} style={{ width: box, height: box }} role="img" aria-label={name} title={name}>
      <Mark size={size * 0.9} aria-hidden="true" />
    </span>
  );
}
