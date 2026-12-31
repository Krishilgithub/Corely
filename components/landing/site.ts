/*
 * Facts shared by the public pages. Keep every claim here true to what the
 * product does today; planned work belongs only in ROADMAP, with no dates.
 */
import { CONNECTORS } from "@/app/dashboard/sources/components/catalog";

/* The one public contact address used across the site. */
export const CONTACT_EMAIL = "support@krishilagrawal.dev";

/* Tools a workspace can connect today: read from the Sources catalog, so the site never drifts from the app. */
export const LIVE_CONNECTORS: readonly string[] = CONNECTORS.map((c) => c.name);

/* Planned capabilities. No dates: nothing here is promised for a specific release. */
export const ROADMAP = ["Data residency options (choosing the region your workspace's data is stored in)"] as const;
