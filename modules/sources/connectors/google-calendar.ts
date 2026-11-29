import type { ConnectorSync } from "@/lib/jobs/connectors";

/**
 * Google Calendar connector (Wave 2, agent B1 implements it). Placeholder so the job registry and
 * the build can reference the module; it fails loudly instead of pretending to sync.
 */
export const syncGoogleCalendar: ConnectorSync = async () => {
  throw new Error("The Google Calendar connector is not implemented yet.");
};
