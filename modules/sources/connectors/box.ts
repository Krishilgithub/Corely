import type { ConnectorSync } from "@/lib/jobs/connectors";

/** box connector (Wave 3b). Placeholder so the job registry can reference it; fails loudly until built. */
export const syncBox: ConnectorSync = async () => {
  throw new Error("The box connector is not implemented yet.");
};
