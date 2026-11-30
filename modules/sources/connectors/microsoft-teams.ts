import type { ConnectorSync } from "@/lib/jobs/connectors";

/** microsoft_teams connector (Wave 3b). Placeholder so the job registry can reference it; fails loudly until built. */
export const syncMicrosoftTeams: ConnectorSync = async () => {
  throw new Error("The microsoft_teams connector is not implemented yet.");
};
