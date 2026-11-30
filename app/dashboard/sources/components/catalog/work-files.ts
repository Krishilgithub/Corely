import type { Connector } from "../catalog";

/** Catalog entries for Asana, Dropbox and Box (Wave 3b agent D5). Add an entry only once its connector really works. */
export const CONNECTORS: Connector[] = [
  {
    type: "asana",
    name: "Asana",
    category: "projects",
    description: "Projects, tasks with comments and subtasks, and status updates; private projects stay visible only to their members",
    connectPath: "/api/sources/asana/connect",
    reconnectUpdatesInPlace: true,
  },
  {
    type: "dropbox",
    name: "Dropbox",
    category: "files",
    description: "PDF, Office and text files in your Dropbox and team space, visible to the people they are shared with",
    connectPath: "/api/sources/dropbox/connect",
    reconnectUpdatesInPlace: true,
  },
  {
    type: "box",
    name: "Box",
    category: "files",
    description: "Documents in your Box folders, visible to their collaborators",
    connectPath: "/api/sources/box/connect",
    reconnectUpdatesInPlace: true,
  },
];
