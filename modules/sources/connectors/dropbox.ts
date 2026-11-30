import type { ConnectorSync } from "@/lib/jobs/connectors";

/** dropbox connector (Wave 3b). Placeholder so the job registry can reference it; fails loudly until built. */
export const syncDropbox: ConnectorSync = async () => {
  throw new Error("The dropbox connector is not implemented yet.");
};
