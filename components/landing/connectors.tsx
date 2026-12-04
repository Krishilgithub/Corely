import { SourceLogo } from "@/components/ui/source-logo";
import { CATEGORY_LABEL, CONNECTORS, type CatalogCategory } from "@/app/dashboard/sources/components/catalog";

/*
 * The connectors shown on the marketing pages. The list is the app's Sources catalog (only tools
 * with a real OAuth flow and sync job), so the site lists exactly what a workspace can connect.
 */

export const LANDING_CONNECTORS = CONNECTORS.map((c) => ({ type: c.type, name: c.name, category: c.category }));

/* Category order for the integrations grid. */
export const LANDING_CATEGORIES: { id: CatalogCategory; label: string }[] = (
  ["docs", "communication", "email", "calendar", "engineering", "projects", "files", "crm", "support"] as CatalogCategory[]
)
  .filter((id) => CONNECTORS.some((c) => c.category === id))
  .map((id) => ({ id, label: CATEGORY_LABEL[id] }));

/** A connector's own full-colour logo, in both themes. */
export function ConnectorMark({ type, size = 20, tileSize, className }: { type: string; name?: string; size?: number; tileSize?: number; className?: string }) {
  return <SourceLogo type={type} size={size} tileSize={tileSize} className={className} />;
}
