import type { Connector } from "../catalog";

/** Catalog entries for WhatsApp Business, Zendesk and Intercom (Wave 3b agent D4). Add an entry only once its connector really works. */
export const CONNECTORS: Connector[] = [
  {
    type: "whatsapp",
    name: "WhatsApp Business",
    category: "communication",
    description: "Customer chats on your business number from the moment you connect (WhatsApp keeps no history for apps), visible only to you unless you share them",
    connectPath: "/api/sources/whatsapp/connect",
    reconnectUpdatesInPlace: true,
  },
  {
    type: "zendesk",
    name: "Zendesk",
    category: "support",
    description: "Tickets with their replies, internal notes (agents only) and Help Center articles",
    connectPath: "/api/sources/zendesk/connect",
    reconnectUpdatesInPlace: true,
  },
  {
    type: "intercom",
    name: "Intercom",
    category: "support",
    description: "Conversations, internal notes (teammates only), company summaries and Help Center articles",
    connectPath: "/api/sources/intercom/connect",
    reconnectUpdatesInPlace: true,
  },
];
