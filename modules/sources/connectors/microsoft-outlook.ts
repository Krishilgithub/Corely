import type { ConnectorSync } from "@/lib/jobs/connectors";

/** microsoft_outlook connector (Wave 3b). Placeholder so the job registry can reference it; fails loudly until built. */
export const syncMicrosoftOutlook: ConnectorSync = async () => {
  throw new Error("The microsoft_outlook connector is not implemented yet.");
};
