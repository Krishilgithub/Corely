import type { ConnectorSync } from "@/lib/jobs/connectors";

/** microsoft_calendar connector (Wave 3b). Placeholder so the job registry can reference it; fails loudly until built. */
export const syncMicrosoftCalendar: ConnectorSync = async () => {
  throw new Error("The microsoft_calendar connector is not implemented yet.");
};
