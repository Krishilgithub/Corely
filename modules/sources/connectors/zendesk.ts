import type { ConnectorSync } from "@/lib/jobs/connectors";

/** zendesk connector (Wave 3b). Placeholder so the job registry can reference it; fails loudly until built. */
export const syncZendesk: ConnectorSync = async () => {
  throw new Error("The zendesk connector is not implemented yet.");
};
