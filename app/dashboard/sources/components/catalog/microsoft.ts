import type { Connector } from "../catalog";

/**
 * Catalog entries for Microsoft 365 (Wave 3b agent D3): one Microsoft Entra app, one connect route
 * per product (/api/sources/microsoft/connect?product=…). Connecting the same Microsoft account again
 * updates the existing source (new scopes, tokens) instead of adding another.
 */
export const CONNECTORS: Connector[] = [
  {
    type: "microsoft_outlook",
    name: "Outlook",
    category: "email",
    description: "Email conversations and their attachments from the last 180 days, visible only to you",
    connectPath: "/api/sources/microsoft/connect?product=outlook",
    reconnectUpdatesInPlace: true,
  },
  {
    type: "microsoft_calendar",
    name: "Outlook Calendar",
    category: "calendar",
    description: "Events from 90 days back to 180 days ahead, visible to their attendees",
    connectPath: "/api/sources/microsoft/connect?product=calendar",
    reconnectUpdatesInPlace: true,
  },
  {
    type: "microsoft_teams",
    name: "Microsoft Teams",
    category: "communication",
    description: "Channel threads and chats, visible to their members. Channel messages need your Microsoft 365 admin's approval",
    connectPath: "/api/sources/microsoft/connect?product=teams",
    reconnectUpdatesInPlace: true,
    alternateConnects: [
      {
        label: "Approve for my organization",
        href: "/api/sources/microsoft/admin-consent?product=teams",
        description: "Microsoft 365 admins only",
      },
    ],
  },
  {
    type: "microsoft_onedrive",
    name: "OneDrive & SharePoint",
    category: "files",
    description: "Word, Excel, PowerPoint, PDF and text files from your OneDrive and the SharePoint sites you follow, with their sharing",
    connectPath: "/api/sources/microsoft/connect?product=onedrive",
    reconnectUpdatesInPlace: true,
    scope: "sites",
  },
];
