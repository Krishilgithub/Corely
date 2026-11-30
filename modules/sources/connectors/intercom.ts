import type { ConnectorSync } from "@/lib/jobs/connectors";

/** intercom connector (Wave 3b). Placeholder so the job registry can reference it; fails loudly until built. */
export const syncIntercom: ConnectorSync = async () => {
  throw new Error("The intercom connector is not implemented yet.");
};
