import type { Connector } from "../catalog";

/** Catalog entries for HubSpot and Salesforce (Wave 3b agent D2). Add an entry only once its connector really works. */
export const CONNECTORS: Connector[] = [
  {
    type: "hubspot",
    name: "HubSpot",
    category: "crm",
    description: "Companies, contacts, deals, tickets and logged notes, emails, calls and meetings; owned records visible to their owner's team",
    connectPath: "/api/sources/hubspot/connect",
    reconnectUpdatesInPlace: true,
  },
  {
    type: "salesforce",
    name: "Salesforce",
    category: "crm",
    description: "Accounts, contacts, opportunities, cases, leads, tasks, events, notes and Knowledge; private records visible to their owner",
    connectPath: "/api/sources/salesforce/connect",
    reconnectUpdatesInPlace: true,
    alternateConnects: [{ label: "Connect a sandbox org", href: "/api/sources/salesforce/connect?environment=sandbox" }],
  },
];
