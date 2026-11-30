import type { Connector } from "../catalog";

/**
 * Catalog entries for Jira and Confluence (Wave 3b agent D1). One Atlassian OAuth app; each product
 * connects on its own (modules/sources/connectors/atlassian-connect.ts). Reconnecting updates the
 * person's existing source for the same site.
 */
export const CONNECTORS: Connector[] = [
  {
    type: "jira",
    name: "Jira",
    category: "engineering",
    description: "Issues with their comments, sprints and epics, and project overviews, visible to whoever can browse them in Jira",
    connectPath: "/api/sources/jira/connect",
    reconnectUpdatesInPlace: true,
  },
  {
    type: "confluence",
    name: "Confluence",
    category: "docs",
    description: "Spaces, pages, blog posts with their comments, and PDF/Office attachments, following space permissions and page restrictions",
    connectPath: "/api/sources/confluence/connect",
    reconnectUpdatesInPlace: true,
  },
];
