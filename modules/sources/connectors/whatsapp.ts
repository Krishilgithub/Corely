import type { ConnectorSync } from "@/lib/jobs/connectors";

/** whatsapp connector (Wave 3b). Placeholder so the job registry can reference it; fails loudly until built. */
export const syncWhatsapp: ConnectorSync = async () => {
  throw new Error("The whatsapp connector is not implemented yet.");
};
