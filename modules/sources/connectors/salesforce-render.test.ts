import { describe, expect, it, vi } from "vitest";
import { createHash, createHmac } from "node:crypto";

process.env.SALESFORCE_CLIENT_ID = "sf-client";
process.env.SALESFORCE_CLIENT_SECRET = "sf-secret";

import { renderSalesforceRecord, salesforceAccess, sfDate, effectiveModel, type SfRecord } from "./salesforce-render";
import {
  isSalesforceUrl,
  newPkceVerifier,
  pkceChallenge,
  requestSalesforceToken,
  salesforceLoginUrl,
  SalesforceAuthError,
  verifySalesforceTokenSignature,
} from "./salesforce-client";
import { buildQuery, planObject, soqlDateTime } from "./salesforce";

const ORG = "00D000000000001AAA";
const JANE = "005000000000001AAA";
const ACC_OWNER = "005000000000002AAA";
const INSTANCE = "https://acme.my.salesforce.com";

const opp: SfRecord = {
  Id: "006000000000001AAA",
  Name: "Acme renewal",
  StageName: "Negotiation/Review",
  Amount: 120000,
  CurrencyIsoCode: "USD",
  CloseDate: "2026-12-31",
  Probability: 80,
  ForecastCategoryName: "Commit",
  NextStep: "Send redlines",
  IsClosed: false,
  IsWon: false,
  LastActivityDate: "2026-11-20",
  Account: { Name: "Acme Inc" },
  OwnerId: JANE,
  Owner: { Name: "Jane Doe", Email: "Jane@Acme.test" },
  SystemModstamp: "2026-11-21T10:00:00.000+0000",
};

describe("Salesforce record rendering", () => {
  it("renders an opportunity with stage, amount, close date, owner and next step", () => {
    const doc = renderSalesforceRecord("Opportunity", opp, INSTANCE);
    expect(doc.title).toBe("Opportunity: Acme renewal");
    expect(doc.url).toBe(`${INSTANCE}/lightning/r/Opportunity/006000000000001AAA/view`);
    expect(doc.content).toContain("Account: Acme Inc");
    expect(doc.content).toContain("Stage: Negotiation/Review (80% probability)");
    expect(doc.content).toContain("Amount: 120,000 USD");
    expect(doc.content).toContain("Close date: 2026-12-31");
    expect(doc.content).toContain("Owner: Jane Doe (Jane@Acme.test)");
    expect(doc.content).toContain("Next step: Send redlines");
    expect(doc.content).toContain("Last activity: 2026-11-20");
  });

  it("renders calls, events and notes with what they relate to", () => {
    const call = renderSalesforceRecord(
      "Task",
      { Id: "00T1", Subject: "Pricing call", TaskSubtype: "Call", CallType: "Outbound", CallDurationInSeconds: 125, ActivityDate: "2026-11-02", Description: "Discussed tiers", What: { Name: "Acme renewal", Type: "Opportunity" }, Who: { Name: "John Smith", Type: "Contact" }, Owner: { Name: "Jane Doe" } },
      INSTANCE
    );
    expect(call.title).toBe("Call: Pricing call (2026-11-02)");
    expect(call.content).toContain("Duration: 2 min 5 s");
    expect(call.content).toContain("Related to: Opportunity: Acme renewal; Contact: John Smith");
    expect(call.content).toContain("Discussed tiers");

    const event = renderSalesforceRecord("Event", { Id: "00U1", Subject: "QBR", StartDateTime: "2026-11-03T16:00:00.000+0000", EndDateTime: "2026-11-03T17:00:00.000+0000" }, INSTANCE);
    expect(event.content).toContain("When: 2026-11-03 16:00 to 2026-11-03 17:00 UTC");

    const note = renderSalesforceRecord("ContentNote", { Id: "0691", Title: "Kickoff", TextPreview: "short" }, INSTANCE, {
      body: "<p>Full <b>notes</b></p>",
      links: [{ linkedEntityId: "0011", type: "Account", name: "Acme Inc" }, { linkedEntityId: JANE, type: "User", name: "Jane" }],
    });
    expect(note.title).toBe("Note: Kickoff (Acme Inc)");
    expect(note.content).toContain("Related to: Account: Acme Inc");
    expect(note.content).toContain("Full notes");
  });

  it("parses Salesforce datetimes and builds SOQL from the describe", () => {
    expect(sfDate("2026-11-21T10:00:00.000+0000")?.toISOString()).toBe("2026-11-21T10:00:00.000Z");
    expect(soqlDateTime("2026-11-21T10:00:00.123Z")).toBe("2026-11-21T10:00:00Z");
    const plan = planObject("Opportunity", {
      name: "Opportunity",
      replicateable: true,
      fields: [
        { name: "Id" }, { name: "Name" }, { name: "StageName" }, { name: "SystemModstamp" }, { name: "OwnerId", relationshipName: "Owner" }, { name: "AccountId", relationshipName: "Account" },
      ],
    })!;
    expect(plan.fields).toEqual(["Id", "Name", "StageName", "AccountId", "Account.Name", "OwnerId", "Owner.Name", "Owner.Email", "SystemModstamp"]);
    expect(buildQuery(plan, "2026-11-01T00:00:00.000Z")).toBe(
      "SELECT Id, Name, StageName, AccountId, Account.Name, OwnerId, Owner.Name, Owner.Email, SystemModstamp FROM Opportunity WHERE SystemModstamp >= 2026-11-01T00:00:00Z ORDER BY SystemModstamp ASC, Id ASC"
    );
    const kav = planObject("Knowledge__kav", {
      name: "Knowledge__kav",
      fields: [{ name: "Id" }, { name: "Title" }, { name: "KnowledgeArticleId" }, { name: "SystemModstamp" }, { name: "Answer__c", custom: true, type: "textarea", extraTypeInfo: "richtextarea" }],
    })!;
    expect(kav.bodyFields).toEqual(["Answer__c"]);
    expect(buildQuery(kav, undefined)).toContain("WHERE PublishStatus = 'Online' AND IsLatestVersion = true ORDER BY");
  });
});

describe("Salesforce sharing → document access", () => {
  const owner = (r: SfRecord) => ({ ...r, OwnerId: JANE, Owner: { Email: "jane@acme.test" } });
  const ids = (a: ReturnType<typeof salesforceAccess>) => (a.principals ?? []).map(p => `${p.type}:${p.provider ?? ""}:${p.id}`).sort();

  it("public org-wide defaults follow the source; private ones restrict to the owner", () => {
    expect(salesforceAccess("Opportunity", owner({}), ORG, { Opportunity: "Read" })).toEqual({ mode: "source" });
    expect(salesforceAccess("Account", owner({}), ORG, { Account: "ReadWrite" })).toEqual({ mode: "source" });
    const priv = salesforceAccess("Opportunity", owner({}), ORG, { Opportunity: "Private" });
    expect(priv.mode).toBe("restricted");
    expect(ids(priv)).toEqual(["email::jane@acme.test", `external_user:salesforce:${ORG}:${JANE}`]);
    // Unknown model → private (never wider).
    expect(salesforceAccess("Lead", owner({}), ORG, {}).mode).toBe("restricted");
  });

  it("queue-owned records keep no user principal; contacts controlled by parent follow the account", () => {
    expect(salesforceAccess("Case", { OwnerId: "00G000000000001AAA", Owner: { Email: "queue@acme.test" } }, ORG, { Case: "Private" })).toEqual({ mode: "restricted", principals: [] });
    expect(effectiveModel("Contact", { Contact: "ControlledByParent", Account: "Read" })).toBe("Read");
    expect(salesforceAccess("Contact", owner({}), ORG, { Contact: "ControlledByParent", Account: "Read" })).toEqual({ mode: "source" });
    const c = salesforceAccess("Contact", owner({ Account: { OwnerId: ACC_OWNER, Owner: { Email: "boss@acme.test" } } }), ORG, { Contact: "ControlledByParent", Account: "Private" });
    expect(ids(c)).toContain("email::boss@acme.test");
  });

  it("activities follow their parent unless private", () => {
    const models = { Task: "ControlledByParent", Event: "ControlledByParent", Opportunity: "Private", Account: "Read" };
    const onOpp = owner({ What: { Type: "Opportunity" }, AccountId: "0011", Account: { OwnerId: ACC_OWNER, Owner: { Email: "boss@acme.test" } } });
    expect(ids(salesforceAccess("Task", onOpp, ORG, models))).toEqual(
      ["email::boss@acme.test", "email::jane@acme.test", `external_user:salesforce:${ORG}:${JANE}`, `external_user:salesforce:${ORG}:${ACC_OWNER}`]
    );
    expect(salesforceAccess("Task", owner({ What: { Type: "Account" } }), ORG, models)).toEqual({ mode: "source" });
    expect(ids(salesforceAccess("Event", owner({ What: { Type: "Account" }, IsPrivate: true }), ORG, models))).toHaveLength(2);
    expect(salesforceAccess("Task", owner({ What: { Type: "Account" } }), ORG, { ...models, Task: "Private" }).mode).toBe("restricted");
  });

  it("notes, content notes and knowledge", () => {
    expect(salesforceAccess("Note", owner({ Parent: { Type: "Account" } }), ORG, { Account: "Read" })).toEqual({ mode: "source" });
    expect(salesforceAccess("Note", owner({ Parent: { Type: "Account" }, IsPrivate: true }), ORG, { Account: "Read" }).mode).toBe("restricted");
    expect(salesforceAccess("ContentNote", owner({}), ORG, { Account: "Read" }, [{ linkedEntityId: "0011", type: "Account", name: "A" }])).toEqual({ mode: "source" });
    const mixed = salesforceAccess("ContentNote", owner({}), ORG, { Account: "Read", Opportunity: "Private" }, [
      { linkedEntityId: "0011", type: "Account", name: "A" },
      { linkedEntityId: "0061", type: "Opportunity", name: "O" },
      { linkedEntityId: ACC_OWNER, type: "User", name: "Boss" },
    ]);
    expect(ids(mixed)).toContain(`external_user:salesforce:${ORG}:${ACC_OWNER}`);
    // Not linked to any record: only the owner.
    expect(salesforceAccess("ContentNote", owner({}), ORG, {}, []).mode).toBe("restricted");
    expect(salesforceAccess("Knowledge__kav", {}, ORG, {})).toEqual({ mode: "source" });
  });
});

describe("Salesforce OAuth: PKCE, login hosts, token response checks", () => {
  it("creates RFC 7636 S256 challenges", () => {
    const verifier = newPkceVerifier();
    expect(verifier).toMatch(/^[A-Za-z0-9_-]{43,128}$/);
    expect(pkceChallenge(verifier)).toBe(createHash("sha256").update(verifier).digest("base64url"));
    expect(pkceChallenge(verifier)).not.toContain("=");
    expect(newPkceVerifier()).not.toBe(verifier);
  });

  it("accepts only https Salesforce hosts", () => {
    expect(isSalesforceUrl("https://acme.my.salesforce.com")).toBe(true);
    expect(isSalesforceUrl("https://acme--dev.sandbox.my.salesforce.com/services")).toBe(true);
    expect(isSalesforceUrl("https://login.salesforce.com/id/00D/005")).toBe(true);
    expect(isSalesforceUrl("http://acme.my.salesforce.com")).toBe(false);
    expect(isSalesforceUrl("https://salesforce.com.evil.test")).toBe(false);
    expect(isSalesforceUrl("https://evilsalesforce.com")).toBe(false);
    expect(isSalesforceUrl("https://user:pw@acme.my.salesforce.com")).toBe(false);
    expect(salesforceLoginUrl("sandbox")).toBe("https://test.salesforce.com");
    expect(salesforceLoginUrl(null)).toBe("https://login.salesforce.com");
  });

  const signed = (over: Record<string, unknown> = {}) => {
    const id = "https://login.salesforce.com/id/00D000000000001AAA/005000000000001AAA";
    const issued_at = "1764000000000";
    return {
      access_token: "sf-access",
      refresh_token: "sf-refresh",
      instance_url: INSTANCE,
      id,
      issued_at,
      signature: createHmac("sha256", "sf-secret").update(`${id}${issued_at}`).digest("base64"),
      ...over,
    };
  };
  const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

  it("exchanges the code with the verifier and checks the response signature and URLs", async () => {
    const fetch = vi.fn().mockResolvedValueOnce(json(signed()));
    const token = await requestSalesforceToken("https://login.salesforce.com", { grant_type: "authorization_code", code: "c", code_verifier: "v", redirect_uri: "r" }, { fetch });
    expect(token.instance_url).toBe(INSTANCE);
    const [url, init] = fetch.mock.calls[0];
    expect(url).toBe("https://login.salesforce.com/services/oauth2/token");
    const params = new URLSearchParams(init.body);
    expect(params.get("code_verifier")).toBe("v");
    expect(params.get("client_secret")).toBe("sf-secret");
    expect(verifySalesforceTokenSignature(signed(), "sf-secret")).toBe(true);
    expect(verifySalesforceTokenSignature({ ...signed(), issued_at: "1" }, "sf-secret")).toBe(false);

    await expect(requestSalesforceToken("https://login.salesforce.com", {}, { fetch: vi.fn().mockResolvedValueOnce(json({ ...signed(), signature: "forged" })) })).rejects.toThrow(/signature/);
    // A validly signed response pointing at a non-Salesforce instance is refused.
    const evil = signed({ instance_url: "https://evil.test" });
    await expect(requestSalesforceToken("https://login.salesforce.com", {}, { fetch: vi.fn().mockResolvedValueOnce(json(evil)) })).rejects.toThrow(/outside Salesforce/);
    await expect(requestSalesforceToken("https://login.salesforce.com", {}, { fetch: vi.fn().mockResolvedValueOnce(json({ error: "invalid_grant" }, 400)) })).rejects.toBeInstanceOf(SalesforceAuthError);
    await expect(requestSalesforceToken("https://evil.test", {}, { fetch })).rejects.toThrow(/not a Salesforce/);
  });
});
