import type { ConnectorSync } from "@/lib/jobs/connectors";

/** salesforce connector (Wave 3b). Placeholder so the job registry can reference it; fails loudly until built. */
export const syncSalesforce: ConnectorSync = async () => {
  throw new Error("The salesforce connector is not implemented yet.");
};
