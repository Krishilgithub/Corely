import type { ConnectorSync } from "@/lib/jobs/connectors";

/** jira connector (Wave 3b). Placeholder so the job registry can reference it; fails loudly until built. */
export const syncJira: ConnectorSync = async () => {
  throw new Error("The jira connector is not implemented yet.");
};
