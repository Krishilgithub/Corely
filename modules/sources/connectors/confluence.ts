import type { ConnectorSync } from "@/lib/jobs/connectors";

/** confluence connector (Wave 3b). Placeholder so the job registry can reference it; fails loudly until built. */
export const syncConfluence: ConnectorSync = async () => {
  throw new Error("The confluence connector is not implemented yet.");
};
