import { describe, expect, it } from "vitest";
import {
  hubspotAccess,
  hubspotKindOf,
  renderDeal,
  renderEngagement,
  renderContact,
  teamMembers,
  type HubSpotOwner,
  type RenderContext,
} from "./hubspot-render";

const owners = new Map<string, HubSpotOwner>([
  ["10", { id: "10", email: "Jane@Acme.test", firstName: "Jane", lastName: "Doe", userId: 501, teams: [{ id: "t1", name: "West", primary: true }] }],
  ["11", { id: "11", email: "sam@acme.test", firstName: "Sam", lastName: "Lee", userId: 502, teams: [{ id: "t1", name: "West" }] }],
  ["12", { id: "12", email: "eve@acme.test", firstName: "Eve", userId: 503, teams: [{ id: "t2", name: "East" }] }],
  ["13", { id: "13", email: "old@acme.test", userId: 504, archived: true, teams: [{ id: "t1" }] }],
]);
const ctx: RenderContext = {
  portalId: "777",
  owners,
  stages: new Map([["deals:default:contractsent", { label: "Contract sent", pipelineLabel: "Sales Pipeline", probability: 0.9 }]]),
  pipelines: new Map([["deals:default", "Sales Pipeline"]]),
};

describe("HubSpot record rendering", () => {
  it("renders a deal with stage, amount, close date, owner, last activity, related records and notes", () => {
    const doc = renderDeal(
      {
        id: "900",
        properties: {
          dealname: "Acme renewal",
          pipeline: "default",
          dealstage: "contractsent",
          amount: "12000",
          deal_currency_code: "USD",
          closedate: "2026-12-31T00:00:00Z",
          hubspot_owner_id: "10",
          notes_last_updated: "2026-11-20T10:00:00Z",
          hs_next_step: "Send redlines",
          description: "<p>Renewal for <b>2027</b></p>",
        },
      },
      [
        { kind: "companies", id: "1", name: "Acme Inc" },
        { kind: "contacts", id: "2", name: "John Smith (john@acme.test)" },
      ],
      [
        { id: "n1", timestamp: "2026-11-01T00:00:00Z", ownerId: "11", body: "<p>Older note</p>" },
        { id: "n2", timestamp: "2026-11-20T00:00:00Z", ownerId: "10", body: "Legal approved the MSA." },
      ],
      ctx
    );
    expect(doc.title).toBe("Deal: Acme renewal");
    expect(doc.url).toBe("https://app.hubspot.com/contacts/777/record/0-3/900");
    expect(doc.content).toContain("Pipeline: Sales Pipeline");
    expect(doc.content).toContain("Stage: Contract sent (90% probability)");
    expect(doc.content).toContain("Amount: 12,000 USD");
    expect(doc.content).toContain("Close date: 2026-12-31");
    expect(doc.content).toContain("Owner: Jane Doe (Jane@Acme.test)");
    expect(doc.content).toContain("Last activity: 2026-11-20");
    expect(doc.content).toContain("Next step: Send redlines");
    expect(doc.content).toContain("Companies: Acme Inc");
    expect(doc.content).toContain("Contacts: John Smith (john@acme.test)");
    expect(doc.content).toContain("Renewal for 2027");
    // Newest note first, author without email.
    const notes = doc.content.slice(doc.content.indexOf("Related notes"));
    expect(notes.indexOf("Legal approved")).toBeLessThan(notes.indexOf("Older note"));
    expect(notes).toContain("[2026-11-20] Jane Doe: Legal approved the MSA.");
  });

  it("falls back for unknown stages and unset fields", () => {
    const doc = renderDeal({ id: "5", properties: { dealname: null, dealstage: "custom123" } }, [], [], ctx);
    expect(doc.title).toBe("Deal: Deal 5");
    expect(doc.content).toContain("Stage: custom123");
    expect(doc.content).toContain("Amount: Not set");
    expect(doc.content).toContain("Owner: Unassigned");
  });

  it("renders contacts and engagements with what they relate to", () => {
    const contact = renderContact({ id: "2", properties: { firstname: "John", lastname: "Smith", email: "john@acme.test", jobtitle: "CFO" } }, [{ kind: "companies", id: "1", name: "Acme Inc" }], ctx);
    expect(contact.title).toBe("Contact: John Smith");
    expect(contact.content).toContain("Job title: CFO");

    const related = [{ kind: "deals" as const, id: "900", name: "Acme renewal" }, { kind: "contacts" as const, id: "2", name: "John Smith" }];
    const call = renderEngagement("calls", { id: "c1", properties: { hs_timestamp: "2026-11-02T15:00:00Z", hs_call_body: "Discussed pricing", hs_call_duration: "125000", hs_call_direction: "OUTBOUND", hubspot_owner_id: "11" } }, related, ctx);
    expect(call.title).toBe("Call: Call with Acme renewal (2026-11-02)");
    expect(call.url).toBe("https://app.hubspot.com/contacts/777/record/0-3/900");
    expect(call.content).toContain("Duration: 2 min 5 s");
    expect(call.content).toContain("Deals: Acme renewal");
    expect(call.content).toContain("Discussed pricing");

    const email = renderEngagement("emails", { id: "e1", properties: { hs_email_subject: "Renewal quote", hs_email_html: "<p>Hi John,<br>Attached.</p>", hs_email_from_email: "jane@acme.test", hs_email_to_email: "john@acme.test;cfo@acme.test" } }, related, ctx);
    expect(email.content).toContain("To: john@acme.test, cfo@acme.test");
    expect(email.content).toContain("Hi John,\nAttached.");

    const meeting = renderEngagement("meetings", { id: "m1", properties: { hs_meeting_title: "QBR", hs_meeting_start_time: "2026-11-03T16:00:00Z", hs_meeting_end_time: "2026-11-03T17:00:00Z" } }, [], ctx);
    expect(meeting.content).toContain("When: 2026-11-03 16:00 UTC to 17:00 UTC");
  });

  it("maps object type ids and names to kinds", () => {
    expect(hubspotKindOf("0-3")).toBe("deals");
    expect(hubspotKindOf("contact")).toBe("contacts");
    expect(hubspotKindOf("TICKET")).toBe("tickets");
    expect(hubspotKindOf("0-999")).toBeNull();
  });
});

describe("HubSpot access mapping", () => {
  const members = teamMembers(owners.values());

  it("restricts owned records to the owner and their teams (emails + HubSpot user ids), skipping archived owners", () => {
    const a = hubspotAccess("10", null, owners, members);
    expect(a.mode).toBe("restricted");
    const ids = a.principals!.map(p => `${p.type}:${p.id}`).sort();
    expect(ids).toEqual(["email:jane@acme.test", "email:sam@acme.test", "external_user:501", "external_user:502"]);
    expect(a.principals!.find(p => p.type === "external_user")!.provider).toBe("hubspot");
  });

  it("adds the record's own team, and keeps unknown owners restricted (never wider)", () => {
    const withTeam = hubspotAccess("10", "t2", owners, members);
    expect(withTeam.principals!.map(p => p.id)).toContain("eve@acme.test");
    expect(hubspotAccess("999", null, owners, members)).toEqual({ mode: "restricted", principals: [] });
  });

  it("uses the source's visibility for unowned records or when the source is set to source mode", () => {
    expect(hubspotAccess(null, null, owners, members)).toEqual({ mode: "source" });
    expect(hubspotAccess("10", null, owners, members, "source")).toEqual({ mode: "source" });
  });
});
