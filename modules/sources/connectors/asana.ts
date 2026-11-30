import type { ConnectorSync } from "@/lib/jobs/connectors";

/** asana connector (Wave 3b). Placeholder so the job registry can reference it; fails loudly until built. */
export const syncAsana: ConnectorSync = async () => {
  throw new Error("The asana connector is not implemented yet.");
};
