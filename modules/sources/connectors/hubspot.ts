import type { ConnectorSync } from "@/lib/jobs/connectors";

/** hubspot connector (Wave 3b). Placeholder so the job registry can reference it; fails loudly until built. */
export const syncHubspot: ConnectorSync = async () => {
  throw new Error("The hubspot connector is not implemented yet.");
};
