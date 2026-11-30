import type { ConnectorSync } from "@/lib/jobs/connectors";

/** microsoft_onedrive connector (Wave 3b). Placeholder so the job registry can reference it; fails loudly until built. */
export const syncMicrosoftOnedrive: ConnectorSync = async () => {
  throw new Error("The microsoft_onedrive connector is not implemented yet.");
};
