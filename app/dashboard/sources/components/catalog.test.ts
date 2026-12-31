/**
 * The Sources UI knows every connector: the catalog, the sync registry (lib/jobs/connectors.ts) and
 * the labels can't drift apart again, and the OAuth error codes the callbacks send read well.
 */
import { describe, expect, it } from "vitest";
import { SYNCABLE_SOURCE_TYPES } from "@/lib/jobs/connectors";
import { CONNECTOR_TYPES, CONNECTORS, PLANNED, connectorFor, oauthErrorMessage, providerDisplayName, providerName } from "./catalog";
import { isLearningPaused, isSyncable, sourceTypeLabel, SYNCABLE_TYPES } from "./source-utils";

const WAVE_3B = [
  "jira", "confluence", "hubspot", "salesforce", "microsoft_outlook", "microsoft_onedrive", "microsoft_teams",
  "microsoft_calendar", "whatsapp", "zendesk", "intercom", "asana", "dropbox", "box", "google_calendar",
];

describe("catalog ↔ sync connectors", () => {
  it("every catalog connector has a sync connector and every sync connector is in the catalog", () => {
    expect([...CONNECTOR_TYPES].sort()).toEqual([...SYNCABLE_SOURCE_TYPES].sort());
  });

  it("the Sources page can sync every connector, including the Wave 3b ones", () => {
    for (const type of WAVE_3B) {
      expect(isSyncable(type), type).toBe(true);
      expect(SYNCABLE_TYPES).toContain(type);
    }
    expect(isSyncable("manual_upload")).toBe(false);
  });

  it("names every connector type readably", () => {
    expect(sourceTypeLabel("microsoft_onedrive")).toBe("OneDrive & SharePoint");
    expect(sourceTypeLabel("whatsapp")).toBe("WhatsApp Business");
    expect(sourceTypeLabel("google_calendar")).toBe("Google Calendar");
    expect(sourceTypeLabel("manual_upload")).toBe("Manual upload");
    expect(sourceTypeLabel("something_new")).toBe("Something new");
    for (const c of CONNECTORS) expect(sourceTypeLabel(c.type)).toBe(c.name);
  });

  it("nothing connectable is still listed as planned", () => {
    for (const p of PLANNED) expect(connectorFor(p.type), p.type).toBeUndefined();
  });

  it("only Drive and GitHub hold the first sync for the scope picker; OneDrive and Calendar have pickers too", () => {
    expect(CONNECTORS.filter((c) => c.scopeBeforeFirstSync).map((c) => c.type).sort()).toEqual(["github", "google_drive"]);
    expect(connectorFor("microsoft_onedrive")?.scope).toBe("sites");
    expect(connectorFor("google_calendar")?.scope).toBe("calendars");
  });

  it("offers a Salesforce sandbox connect and Microsoft admin approval", () => {
    expect(connectorFor("salesforce")?.alternateConnects?.[0].href).toBe("/api/sources/salesforce/connect?environment=sandbox");
    expect(connectorFor("microsoft_teams")?.alternateConnects?.[0].href).toBe("/api/sources/microsoft/admin-consent?product=teams");
  });
});

describe("provider names", () => {
  it("names shared accounts (identities and early OAuth errors)", () => {
    expect(providerName("microsoft")).toBe("Microsoft 365");
    expect(providerName("atlassian")).toBe("Atlassian");
    expect(providerName("google")).toBe("Google");
    expect(providerName("google-drive")).toBe("Google Drive");
    expect(providerName("nope")).toBe("the tool");
    expect(providerDisplayName("hubspot")).toBe("HubSpot");
    expect(providerDisplayName("email")).toBeNull();
  });
});

describe("oauthErrorMessage", () => {
  it("admin_consent_required asks for the Microsoft 365 admin and links the admin consent for the product", () => {
    const m = oauthErrorMessage("admin_consent_required", "microsoft_teams");
    expect(m.title).toMatch(/Microsoft Teams needs your Microsoft 365 admin's approval/);
    expect(m.description).toMatch(/Ask your Microsoft 365 admin to approve Noviant/);
    expect(m.action).toEqual({ label: expect.any(String), href: "/api/sources/microsoft/admin-consent?product=teams" });
    expect(oauthErrorMessage("admin_consent_required", "microsoft_onedrive").action?.href).toBe("/api/sources/microsoft/admin-consent?product=onedrive");
    expect(oauthErrorMessage("admin_consent_required", null).action?.href).toBe("/api/sources/microsoft/admin-consent?product=teams");
  });

  it("no_site explains the missing Atlassian site", () => {
    const m = oauthErrorMessage("no_site", "jira");
    expect(m.title).toBe("No Jira site found");
    expect(m.description).toMatch(/Atlassian account/);
  });

  it("names the provider for shared OAuth providers", () => {
    expect(oauthErrorMessage("invalid_state", "atlassian").title).toBe("Couldn't verify the Atlassian connection");
    expect(oauthErrorMessage("not_configured", "microsoft").title).toBe("Microsoft 365 isn't set up on this server");
  });

  it("scope_denied no longer mentions Google for other tools", () => {
    expect(oauthErrorMessage("scope_denied", "microsoft_outlook").description).not.toMatch(/Google/);
  });
});

describe("isLearningPaused", () => {
  it("reads Source.config.memoryExtraction", () => {
    expect(isLearningPaused({ config: { memoryExtraction: "off" } })).toBe(true);
    expect(isLearningPaused({ config: {} })).toBe(false);
    expect(isLearningPaused({ config: null })).toBe(false);
  });
});
