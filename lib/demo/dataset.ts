/**
 * The demo company: Fieldwise, a fictional 250-person company that sells scheduling software to
 * field-service businesses. Everything here is made up; every address uses the reserved .example
 * domain. The story threads through several tools on purpose, so one question needs several
 * sources to answer:
 *
 *  - SSO for enterprise customers slipped two weeks because of a SCIM bug (Linear, GitHub, Slack),
 *    but Acme Logistics was promised an earlier date (HubSpot, Gmail). Acme's renewal is at risk.
 *  - Pricing v3 replaced v2, but the pricing page copy in Drive still shows v2.
 *  - The payments on-call owner changed in Slack; the Notion runbook still names the old one.
 *  - A duplicate-jobs bug hits Acme in support (Zendesk, WhatsApp) and is fixed in GitHub.
 *  - Two deals went quiet (stalled-deal automation), one moved stage, one was lost over SSO.
 *
 * Dates are relative to the day the demo is created, so the story always reads as this week.
 */

export interface DemoDates {
  /** A short date for N days from today (negative = past), e.g. "Mon 21 Dec". */
  day(offset: number): string;
}

export interface DemoDoc {
  /** Stable id inside its source (the "external id"). */
  id: string;
  title: string;
  fileType?: string;
  /** When it last changed in the tool, in days before today. */
  daysAgo: number;
  content: string;
  /** People who can open it in the tool; omitted = everyone who can see the source. */
  restrictedTo?: string[];
}

export interface DemoSourceSpec {
  type: string;
  /** Name shown on the Sources page. */
  name: string;
  /** Connected when the demo workspace is created (the rest can be connected live). */
  core: boolean;
  docs(d: DemoDates): DemoDoc[];
}

export const DEMO_COMPANY = {
  name: "Fieldwise (demo)",
  domain: "fieldwise.example",
  blurb: "Fieldwise is a fictional 250-person company that sells scheduling software to field-service businesses.",
};

const lines = (...l: string[]) => l.join("\n");

export const DEMO_SOURCES: DemoSourceSpec[] = [
  {
    type: "hubspot",
    name: "Fieldwise HubSpot",
    core: true,
    docs: (d) => [
      {
        id: "deal-acme-renewal",
        title: "Deal: Acme Logistics renewal",
        fileType: "deal",
        daysAgo: 9,
        content: lines(
          "Deal: Acme Logistics renewal",
          "Pipeline: Sales pipeline. Stage: Contract sent (80%). Amount: $84,000 a year. Close date: " + d.day(12) + ". Owner: Jordan Reyes.",
          "Last activity: " + d.day(-9) + " (no activity since).",
          "Note from Priya Nair (CSM), " + d.day(-7) + ": Told Acme's IT lead, Dana Whitfield, that SSO with Okta will be live by " + d.day(5) + ". They need SSO before they can sign the renewal.",
          "Note from Jordan Reyes, " + d.day(-9) + ": Procurement has the paperwork. Exec sponsor Tom Becker is unhappy about duplicate jobs on their routes."
        ),
      },
      {
        id: "deal-brightline",
        title: "Deal: Brightline HVAC, new business",
        fileType: "deal",
        daysAgo: 11,
        content: lines(
          "Deal: Brightline HVAC, new business",
          "Stage: Demo completed (40%). Amount: $36,000 a year. Close date: " + d.day(30) + ". Owner: Sofia Alvarez.",
          "Last activity: " + d.day(-11) + ". Demo went well; they asked for a security questionnaire and the SSO timeline. No reply sent yet."
        ),
      },
      {
        id: "deal-northwind",
        title: "Deal: Northwind Plumbing expansion",
        fileType: "deal",
        daysAgo: 2,
        content: lines(
          "Deal: Northwind Plumbing expansion (40 more technicians)",
          "Stage: Proposal sent (60%). Amount: $22,500 a year. Close date: " + d.day(20) + ". Owner: Sofia Alvarez.",
          "Last activity: " + d.day(-2) + ". They want the invoice PDF to show their tax ID before expanding."
        ),
      },
      {
        id: "deal-summit",
        title: "Deal: Summit Electric",
        fileType: "deal",
        daysAgo: 3,
        content: lines(
          "Deal: Summit Electric",
          "Stage moved from Proposal sent to Negotiation on " + d.day(-3) + ". Amount: $48,000 a year. Close date: " + d.day(15) + ". Owner: Jordan Reyes.",
          "Legal is reviewing redlines on the MSA (limitation of liability)."
        ),
      },
      {
        id: "deal-coastal",
        title: "Deal: Coastal Pest Control",
        fileType: "deal",
        daysAgo: 4,
        content: "Deal: Coastal Pest Control. Stage: Closed won on " + d.day(-4) + ". Amount: $18,000 a year. Owner: Sofia Alvarez. Chose Fieldwise over ServiceTitan on price and the route optimizer.",
      },
      {
        id: "deal-greenfield",
        title: "Deal: Greenfield Roofing",
        fileType: "deal",
        daysAgo: 5,
        content: "Deal: Greenfield Roofing. Stage: Closed lost on " + d.day(-5) + ". Amount: $27,000 a year. Owner: Jordan Reyes. Lost reason: they need SSO with Azure AD now and could not wait for our date.",
      },
      {
        id: "deal-harbor",
        title: "Deal: Harbor Solar",
        fileType: "deal",
        daysAgo: 6,
        content: "Deal: Harbor Solar. Stage: Discovery (10%). Amount: $61,000 a year. Created " + d.day(-6) + " from a partner referral. Owner: Jordan Reyes. 120 installers across three states.",
      },
      {
        id: "company-acme",
        title: "Company: Acme Logistics",
        fileType: "company",
        daysAgo: 7,
        content: "Company: Acme Logistics. 600 employees, 210 technicians on Fieldwise. Customer since 2023. Contacts: Dana Whitfield (IT lead), Tom Becker (VP Operations, exec sponsor). Open tickets: 2. Renewal: " + d.day(12) + ".",
      },
    ],
  },
  {
    type: "slack",
    name: "Fieldwise Slack",
    core: true,
    docs: (d) => [
      {
        id: "release-sso",
        title: "#release: SSO launch date",
        fileType: "thread",
        daysAgo: 6,
        content: lines(
          "#release, " + d.day(-6),
          "Maya Chen (Eng manager): SCIM provisioning still fails for nested Okta groups (SSO-412). I don't want to ship SSO on " + d.day(3) + " with that open.",
          "Leo Park (PM): Agreed. Decision: SSO moves to " + d.day(17) + ". Release 2.14 still goes out on " + d.day(4) + " without SSO.",
          "Priya Nair (CSM): Heads up, I told Acme we'd have it before their renewal. I'll update them.",
          "Leo Park: Thanks. Please also tell sales; Brightline asked about it too."
        ),
      },
      {
        id: "sales-acme",
        title: "#sales: Acme renewal",
        fileType: "thread",
        daysAgo: 9,
        content: lines(
          "#sales, " + d.day(-9),
          "Jordan Reyes: Acme renewal is in procurement. $84K. They want SSO first and they're annoyed about duplicate jobs on their routes.",
          "Sofia Alvarez: Duplicate jobs is the calendar sync bug, right? Support has a workaround.",
          "Jordan Reyes: Yes. If the fix ships in 2.14 I think we're fine."
        ),
      },
      {
        id: "oncall-payments",
        title: "#oncall: payments on-call change",
        fileType: "thread",
        daysAgo: 12,
        content: "#oncall, " + d.day(-12) + ". Maya Chen: From this week Mei Lin owns payments on-call (Dev Patel moved to the platform team). Page Mei for anything in billing or invoicing.",
      },
      {
        id: "eng-route-optimizer",
        title: "#eng: route optimizer blocked",
        fileType: "thread",
        daysAgo: 2,
        content: "#eng, " + d.day(-2) + ". Ravi Kumar: ENG-233 (route optimizer timeouts) is blocked. We hit the Maps API quota again. Waiting on finance to approve the higher tier. Without it, big customers like Acme see slow routes at 7 AM.",
      },
      {
        id: "leadership-weekly",
        title: "#leadership: weekly priorities",
        fileType: "thread",
        daysAgo: 1,
        content: "#leadership, " + d.day(-1) + ". Ana Ortiz (COO): Top three this week: 1) save the Acme renewal, 2) ship 2.14 on " + d.day(4) + ", 3) approve the Maps API tier so routes stop timing out.",
        restrictedTo: ["ana@fieldwise.example", "leo@fieldwise.example", "maya@fieldwise.example"],
      },
    ],
  },
  {
    type: "linear",
    name: "Linear: Fieldwise Engineering",
    core: true,
    docs: (d) => [
      {
        id: "SSO-412",
        title: "SSO-412 SCIM provisioning fails for nested Okta groups",
        fileType: "issue",
        daysAgo: 8,
        content: lines(
          "SSO-412 SCIM provisioning fails for nested Okta groups. Status: In progress. Priority: Urgent. Assignee: Ravi Kumar. Project: Enterprise SSO.",
          "Comment from Maya Chen, " + d.day(-8) + ": Users in nested groups are created without a team, so they can't see their jobs. This blocks the SSO launch. Estimate: 8 more working days.",
          "Linked: GitHub PR #1196."
        ),
      },
      {
        id: "SSO-398",
        title: "SSO-398 SAML login for Okta",
        fileType: "issue",
        daysAgo: 20,
        content: "SSO-398 SAML login for Okta. Status: Done (" + d.day(-20) + "). Login works; provisioning (SCIM) is tracked in SSO-412.",
      },
      {
        id: "ENG-233",
        title: "ENG-233 Route optimizer times out for large fleets",
        fileType: "issue",
        daysAgo: 2,
        content: "ENG-233 Route optimizer times out for large fleets. Status: Blocked. Blocked by: Maps API quota (finance approval). Customers affected: Acme Logistics, Summit Electric.",
      },
      {
        id: "REL-14",
        title: "REL-14 Release 2.14 checklist",
        fileType: "issue",
        daysAgo: 1,
        content: "REL-14 Release 2.14 checklist. Ship date: " + d.day(4) + ". Includes: calendar sync duplicate-jobs fix (GitHub #1203), invoice PDF tax ID, faster job search. Not included: SSO (moved to " + d.day(17) + ").",
      },
    ],
  },
  {
    type: "github",
    name: "fieldwise/platform",
    core: true,
    docs: (d) => [
      {
        id: "issue-1187",
        title: "Issue #1187: Calendar sync creates duplicate jobs when a technician is reassigned",
        fileType: "issue",
        daysAgo: 10,
        content: "Issue #1187: Calendar sync creates duplicate jobs when a technician is reassigned. Reported by support (Zendesk #4821, Acme Logistics). Root cause: the sync matches on technician id instead of job id. Fixed by PR #1203.",
      },
      {
        id: "pr-1203",
        title: "PR #1203: Match calendar events on job id",
        fileType: "pull_request",
        daysAgo: 1,
        content: "PR #1203: Match calendar events on job id. Merged " + d.day(-1) + " by Ravi Kumar. Fixes #1187. Ships in release 2.14 on " + d.day(4) + ". Includes a cleanup script that removes existing duplicates.",
      },
      {
        id: "pr-1196",
        title: "PR #1196: SCIM: resolve nested group membership",
        fileType: "pull_request",
        daysAgo: 3,
        content: "PR #1196: SCIM: resolve nested group membership. Open, changes requested. Part of SSO-412. Needs a test with three levels of nesting before merge.",
      },
    ],
  },
  {
    type: "zendesk",
    name: "Fieldwise Support (Zendesk)",
    core: true,
    docs: (d) => [
      {
        id: "ticket-4821",
        title: "Ticket #4821: Duplicate jobs on technician routes (Acme Logistics)",
        fileType: "ticket",
        daysAgo: 4,
        content: "Ticket #4821, Acme Logistics, priority Urgent. Duplicate jobs appear on routes after a dispatcher reassigns a technician. 37 duplicates last week. Workaround (macro): unassign, wait 60 seconds, reassign. Engineering: GitHub #1187, fix in 2.14. Last update " + d.day(-4) + ": customer says the workaround is too slow for 7 AM dispatch.",
      },
      {
        id: "ticket-4902",
        title: "Ticket #4902: When will SSO be available? (Brightline HVAC)",
        fileType: "ticket",
        daysAgo: 10,
        content: "Ticket #4902, Brightline HVAC. Asked when SSO with Okta will be available. Agent replied 'early this month' on " + d.day(-10) + ".",
      },
      {
        id: "ticket-4877",
        title: "Ticket #4877: Invoice PDF is missing our tax ID (Northwind Plumbing)",
        fileType: "ticket",
        daysAgo: 6,
        content: "Ticket #4877, Northwind Plumbing. The invoice PDF doesn't show the customer's tax ID, which their accountant needs. Fixed in 2.14 (REL-14).",
      },
    ],
  },
  {
    type: "gmail",
    name: "Jordan's Gmail",
    core: true,
    docs: (d) => [
      {
        id: "mail-acme-procurement",
        title: "Re: Acme Logistics renewal paperwork",
        fileType: "email",
        daysAgo: 9,
        content: "From: Dana Whitfield <dana@acme-logistics.example>. To: Jordan Reyes. " + d.day(-9) + ". Hi Jordan, procurement has the renewal. As discussed, we can only sign once SSO with Okta is live for our 600 users. Priya mentioned " + d.day(5) + ". Please confirm.",
      },
      {
        id: "mail-summit-redlines",
        title: "Summit Electric: MSA redlines",
        fileType: "email",
        daysAgo: 3,
        content: "From: legal@summit-electric.example. " + d.day(-3) + ". Attached are our redlines. Main ask: cap liability at 12 months of fees. Can we close by " + d.day(15) + "?",
      },
      {
        id: "mail-brightline",
        title: "Brightline HVAC: security questionnaire",
        fileType: "email",
        daysAgo: 11,
        content: "From: it@brightline-hvac.example. " + d.day(-11) + ". Thanks for the demo. Could you send your security questionnaire answers and the SSO timeline? (No reply yet.)",
      },
    ],
  },
  {
    type: "notion",
    name: "Fieldwise Notion",
    core: true,
    docs: (d) => [
      {
        id: "runbook-payments",
        title: "Runbook: Payments on-call",
        fileType: "page",
        daysAgo: 64,
        content: "Runbook: Payments on-call. Owner: Dev Patel. Page Dev for failed card payments, invoice generation errors or Stripe webhook alerts. Escalate to Maya Chen after 30 minutes.",
      },
      {
        id: "pricing-log",
        title: "Pricing decision log",
        fileType: "page",
        daysAgo: 28,
        content: lines(
          "Pricing decision log.",
          "v3, decided " + d.day(-28) + " (replaces v2): Starter $15 per technician per month, Pro $29, Enterprise from $45 with SSO and SCIM. Annual plans get 15% off.",
          "v2, decided " + d.day(-128) + ": Starter $12, Pro $24, Enterprise by quote. Annual discount 10%."
        ),
      },
      {
        id: "onboarding-eng",
        title: "Onboarding: engineers, week one",
        fileType: "page",
        daysAgo: 40,
        content: "Onboarding for engineers, week one: set up the dev environment, read the architecture overview, shadow on-call for one shift, ship a small PR. Ask in #eng-help. Deploys go through the release checklist (REL tickets in Linear).",
      },
      {
        id: "roadmap-q1",
        title: "Product roadmap: next quarter",
        fileType: "page",
        daysAgo: 15,
        content: "Next quarter: Enterprise SSO and SCIM (moving to " + d.day(17) + "), route optimizer for fleets over 200 technicians, offline mode for the technician app, QuickBooks sync.",
      },
    ],
  },
  {
    type: "google_drive",
    name: "Fieldwise Drive",
    core: true,
    docs: (d) => [
      {
        id: "pricing-page-copy",
        title: "Website pricing page copy",
        fileType: "doc",
        daysAgo: 95,
        content: "Pricing page copy (live on the website). Starter $12 per technician per month. Pro $24. Enterprise: talk to sales. Save 10% with annual billing.",
      },
      {
        id: "acme-qbr",
        title: "Acme Logistics QBR deck",
        fileType: "slides",
        daysAgo: 30,
        content: "Acme Logistics QBR. 210 technicians, 4,800 jobs a month, on-time arrival up from 81% to 92%. Asks: SSO with Okta, faster routes at 7 AM, fewer duplicate jobs. Renewal on " + d.day(12) + ".",
      },
      {
        id: "board-update",
        title: "Board update: last month",
        fileType: "doc",
        daysAgo: 20,
        content: "Board update. ARR $14.2M (+31% year on year). Net revenue retention 112%. Biggest risk: enterprise deals waiting on SSO (Acme, Brightline, Greenfield lost).",
        restrictedTo: ["ana@fieldwise.example"],
      },
    ],
  },
  {
    type: "google_calendar",
    name: "Sales calendar",
    core: false,
    docs: (d) => [
      { id: "cal-acme", title: "Acme renewal call", fileType: "event", daysAgo: 1, content: "Acme renewal call on " + d.day(2) + " at 10:00. Attendees: Jordan Reyes, Priya Nair, Dana Whitfield, Tom Becker. Agenda: SSO date, duplicate jobs fix, renewal paperwork." },
      { id: "cal-pipeline", title: "Weekly pipeline review", fileType: "event", daysAgo: 7, content: "Weekly pipeline review, Mondays 09:00. Attendees: sales team and Ana Ortiz." },
    ],
  },
  {
    type: "salesforce",
    name: "Partner Salesforce",
    core: false,
    docs: (d) => [
      { id: "opp-harbor", title: "Opportunity: Harbor Solar (partner)", fileType: "opportunity", daysAgo: 6, content: "Opportunity: Harbor Solar, referred by partner SunPath. Amount $61,000. Stage: Qualification. Close date " + d.day(45) + ". Partner fee 10%." },
      { id: "acct-coastal", title: "Account: Coastal Pest Control", fileType: "account", daysAgo: 4, content: "Account: Coastal Pest Control. Signed " + d.day(-4) + ". 45 technicians. Implementation starts next week." },
    ],
  },
  {
    type: "jira",
    name: "Jira: IT and Ops",
    core: false,
    docs: (d) => [
      { id: "OPS-88", title: "OPS-88 Upgrade the reporting database", fileType: "issue", daysAgo: 5, content: "OPS-88 Upgrade the reporting database to Postgres 17. Status: Scheduled for " + d.day(9) + ". Owner: Ravi Kumar." },
      { id: "OPS-91", title: "OPS-91 Raise the Maps API quota", fileType: "issue", daysAgo: 2, content: "OPS-91 Raise the Maps API quota to the Business tier ($2,400 a month). Status: Waiting for finance approval. Unblocks ENG-233." },
    ],
  },
  {
    type: "confluence",
    name: "Confluence: Security",
    core: false,
    docs: () => [
      { id: "sec-overview", title: "Security overview for questionnaires", fileType: "page", daysAgo: 45, content: "Security overview: data encrypted at rest (AES-256) and in transit (TLS 1.2+). SOC 2 Type II report available under NDA. SSO with SAML; SCIM coming with Enterprise SSO." },
      { id: "postmortem-billing", title: "Postmortem: invoice emails delayed", fileType: "page", daysAgo: 33, content: "Postmortem: invoice emails were delayed for 6 hours because the email provider key expired. Action: alert on key expiry 14 days ahead." },
    ],
  },
  {
    type: "microsoft_outlook",
    name: "Partner Outlook",
    core: false,
    docs: (d) => [
      { id: "mail-sunpath", title: "SunPath partnership: next steps", fileType: "email", daysAgo: 6, content: "From: partners@sunpath.example. " + d.day(-6) + ". Great call. We'll introduce two more solar installers this quarter. Can you share the reseller agreement draft?" },
    ],
  },
  {
    type: "microsoft_onedrive",
    name: "Partner OneDrive",
    core: false,
    docs: () => [
      { id: "reseller-draft", title: "Reseller agreement draft (SunPath)", fileType: "docx", daysAgo: 5, content: "Reseller agreement draft: 10% referral fee on first-year ARR, 2-year term, co-marketing for solar installers." },
    ],
  },
  {
    type: "microsoft_teams",
    name: "Partner Teams",
    core: false,
    docs: () => [
      { id: "teams-partners", title: "Partners channel", fileType: "thread", daysAgo: 3, content: "Partners channel: SunPath wants a joint webinar in January. Marketing to propose dates." },
    ],
  },
  {
    type: "microsoft_calendar",
    name: "Partner calendar",
    core: false,
    docs: (d) => [
      { id: "cal-sunpath", title: "SunPath quarterly review", fileType: "event", daysAgo: 2, content: "SunPath quarterly review on " + d.day(8) + " at 15:00." },
    ],
  },
  {
    type: "whatsapp",
    name: "Field technicians (WhatsApp)",
    core: false,
    docs: (d) => [
      { id: "wa-acme-route", title: "Acme route group", fileType: "chat", daysAgo: 2, content: "Acme route group, " + d.day(-2) + ". Technician Luis: got two jobs for the same address again this morning, skipped one. Dispatcher: yes, it's the duplicate bug, fix coming." },
    ],
  },
  {
    type: "intercom",
    name: "Fieldwise Intercom",
    core: false,
    docs: () => [
      { id: "ic-sso", title: "Chat: Is SSO available on Pro?", fileType: "conversation", daysAgo: 8, content: "Visitor asked if SSO is on the Pro plan. Agent: SSO and SCIM come with Enterprise (from $45 per technician), launching soon." },
      { id: "ic-offline", title: "Chat: offline mode for technicians", fileType: "conversation", daysAgo: 12, content: "Customer asked for offline mode in basements. Agent: it's on next quarter's roadmap." },
    ],
  },
  {
    type: "asana",
    name: "Marketing (Asana)",
    core: false,
    docs: (d) => [
      { id: "asana-sso-launch", title: "SSO launch campaign", fileType: "task", daysAgo: 6, content: "SSO launch campaign. Launch email and blog post scheduled for " + d.day(3) + ". Owner: Nina Brooks. Needs a new date (SSO moved)." },
    ],
  },
  {
    type: "dropbox",
    name: "Brand assets (Dropbox)",
    core: false,
    docs: () => [
      { id: "case-study-coastal", title: "Case study draft: Coastal Pest Control", fileType: "doc", daysAgo: 3, content: "Case study draft: Coastal Pest Control cut drive time 18% in the first month with the route optimizer." },
    ],
  },
  {
    type: "box",
    name: "Contracts (Box)",
    core: false,
    docs: () => [
      { id: "msa-summit", title: "Summit Electric MSA (redlined)", fileType: "pdf", daysAgo: 3, content: "Summit Electric MSA, redlined. Open point: limitation of liability, they ask for 12 months of fees; our standard is 6." },
    ],
  },
];

/** Things Noviant "remembered" from the story, as extraction would produce them. */
export interface DemoMemory {
  key: string;
  type: "decision" | "commitment" | "risk" | "milestone" | "question";
  title: string;
  content: string;
  sourceName: string;
  daysAgo: number;
  /** Key of the newer memory that replaced this one. */
  supersededBy?: string;
}

export function demoMemories(d: DemoDates): DemoMemory[] {
  return [
    { key: "sso-new", type: "decision", title: "SSO launch moves to " + d.day(17), content: "Decided in #release: SSO waits for the SCIM fix (SSO-412). Release 2.14 ships on " + d.day(4) + " without it.", sourceName: "#release: SSO launch date", daysAgo: 6 },
    { key: "sso-old", type: "decision", title: "SSO launch on " + d.day(3), content: "The original plan was to ship SSO with release 2.14.", sourceName: "Product roadmap: next quarter", daysAgo: 30, supersededBy: "sso-new" },
    { key: "pricing-v3", type: "decision", title: "Pricing v3: Starter $15, Pro $29, Enterprise from $45", content: "Annual plans get 15% off. Replaces v2.", sourceName: "Pricing decision log", daysAgo: 28 },
    { key: "pricing-v2", type: "decision", title: "Pricing v2: Starter $12, Pro $24", content: "Annual discount 10%.", sourceName: "Pricing decision log", daysAgo: 128, supersededBy: "pricing-v3" },
    { key: "acme-promise", type: "commitment", title: "Acme was promised SSO by " + d.day(5), content: "Priya told Dana Whitfield (Acme IT) that SSO would be live by " + d.day(5) + ", before the renewal.", sourceName: "Deal: Acme Logistics renewal", daysAgo: 7 },
    { key: "oncall", type: "decision", title: "Mei Lin owns payments on-call", content: "Dev Patel moved to the platform team.", sourceName: "#oncall: payments on-call change", daysAgo: 12 },
    { key: "dup-fix", type: "milestone", title: "Duplicate-jobs fix ships in 2.14 on " + d.day(4), content: "PR #1203 merged; includes a cleanup script for existing duplicates.", sourceName: "PR #1203: Match calendar events on job id", daysAgo: 1 },
    { key: "acme-risk", type: "risk", title: "Acme renewal ($84K) at risk", content: "Acme needs SSO before signing and is unhappy about duplicate jobs; the promised SSO date no longer holds.", sourceName: "#sales: Acme renewal", daysAgo: 9 },
    { key: "maps-question", type: "question", title: "Will finance approve the Maps API tier?", content: "$2,400 a month; it unblocks the route optimizer (ENG-233).", sourceName: "OPS-91 Raise the Maps API quota", daysAgo: 2 },
  ];
}

export interface DemoInsight {
  key: string;
  kind: "contradiction" | "risk" | "stale" | "blocker";
  severity: "medium" | "high" | "critical";
  title: string;
  body: string;
  evidence: { title: string; quote: string }[];
}

export function demoInsights(d: DemoDates): DemoInsight[] {
  return [
    {
      key: "acme-sso-date",
      kind: "contradiction",
      severity: "high",
      title: "Acme was promised SSO by " + d.day(5) + ", but SSO now ships " + d.day(17),
      body: "The HubSpot note and Dana Whitfield's email expect SSO before the renewal. The #release decision moved SSO 12 days later. Tell Acme before the renewal call on " + d.day(2) + ".",
      evidence: [
        { title: "Deal: Acme Logistics renewal", quote: "SSO with Okta will be live by " + d.day(5) },
        { title: "#release: SSO launch date", quote: "Decision: SSO moves to " + d.day(17) },
      ],
    },
    {
      key: "oncall-owner",
      kind: "contradiction",
      severity: "medium",
      title: "The payments runbook names the wrong on-call owner",
      body: "Notion says Dev Patel; #oncall says Mei Lin took over 12 days ago. Update the runbook.",
      evidence: [
        { title: "Runbook: Payments on-call", quote: "Owner: Dev Patel" },
        { title: "#oncall: payments on-call change", quote: "Mei Lin owns payments on-call" },
      ],
    },
    {
      key: "pricing-page",
      kind: "stale",
      severity: "medium",
      title: "The website pricing page still shows v2 prices",
      body: "Pricing v3 was decided 28 days ago, but the page copy in Drive still lists Starter $12 and Pro $24.",
      evidence: [
        { title: "Website pricing page copy", quote: "Starter $12 per technician per month. Pro $24." },
        { title: "Pricing decision log", quote: "v3: Starter $15, Pro $29" },
      ],
    },
    {
      key: "route-blocker",
      kind: "blocker",
      severity: "high",
      title: "Route optimizer blocked on a finance approval",
      body: "ENG-233 waits on OPS-91 (Maps API tier, $2,400 a month). Acme and Summit see slow routes at 7 AM.",
      evidence: [
        { title: "ENG-233 Route optimizer times out for large fleets", quote: "Blocked by: Maps API quota" },
        { title: "#eng: route optimizer blocked", quote: "Waiting on finance to approve the higher tier" },
      ],
    },
  ];
}

/** Automations the demo starts with. Steps use real action types; actions are simulated in demo workspaces. */
export interface DemoWorkflow {
  title: string;
  desc: string;
  icon: string;
  cron: string;
  minutesSaved: number;
  steps: { key: string; type: string; config: Record<string, unknown> }[];
}

export const DEMO_WORKFLOWS: DemoWorkflow[] = [
  {
    title: "Stalled deal follow-ups",
    desc: "Each weekday, find deals with no activity for a week and email the sales lead a follow-up plan.",
    icon: "TrendingUp",
    cron: "30 8 * * 1-5",
    minutesSaved: 20,
    steps: [
      { key: "ask", type: "corely.ask", config: { question: "Which open deals have had no activity in the last 7 days? For each: the account, the amount, the last conversation in one line, and a suggested follow-up.", sourceTypes: ["hubspot", "gmail", "zendesk"] } },
      { key: "email", type: "email.send", config: { to: "jordan.reyes@fieldwise.example", subject: "Deals to follow up today", body: "{{ steps.ask.answer }}" } },
    ],
  },
  {
    title: "Weekly pipeline summary",
    desc: "Every Monday, post deals that moved, slipped, were won or lost to #sales.",
    icon: "BarChart3",
    cron: "0 9 * * 1",
    minutesSaved: 45,
    steps: [
      { key: "ask", type: "corely.ask", config: { question: "Summarise last week's pipeline: deals that moved stage, slipped, were won or lost, with amounts and owners.", sourceTypes: ["hubspot", "salesforce"] } },
      { key: "post", type: "slack.post_message", config: { channel: "#sales", text: "*Pipeline this week*\n{{ steps.ask.answer }}" } },
    ],
  },
  {
    title: "Monday leadership brief",
    desc: "Every Monday, a cited brief of decisions, risks and blockers across every tool, posted to #leadership.",
    icon: "Newspaper",
    cron: "0 8 * * 1",
    minutesSaved: 60,
    steps: [
      { key: "ask", type: "corely.ask", config: { question: "Write a short leadership brief for this week: decisions made, customer risks, blockers and what changed in the pipeline. Cite sources." } },
      { key: "post", type: "slack.post_message", config: { channel: "#leadership", text: "*Monday brief*\n{{ steps.ask.answer }}" } },
    ],
  },
  {
    title: "Weekly support themes",
    desc: "Every Friday, summarise support tickets and chats into themes with examples, posted to #support.",
    icon: "LifeBuoy",
    cron: "0 16 * * 5",
    minutesSaved: 45,
    steps: [
      { key: "ask", type: "corely.ask", config: { question: "What were this week's main support themes? Group tickets and chats, give counts and one example each, and say which are fixed in an upcoming release.", sourceTypes: ["zendesk", "intercom", "whatsapp"] } },
      { key: "post", type: "slack.post_message", config: { channel: "#support", text: "*Support themes this week*\n{{ steps.ask.answer }}" } },
    ],
  },
  {
    title: "Morning blocker check",
    desc: "Each weekday, list blocked work and what it waits on, posted to #eng.",
    icon: "AlertTriangle",
    cron: "0 9 * * 1-5",
    minutesSaved: 15,
    steps: [
      { key: "ask", type: "corely.ask", config: { question: "Which engineering issues are blocked right now, what is each one waiting on, and which customers does it affect?", sourceTypes: ["linear", "github", "jira", "slack"] } },
      { key: "post", type: "slack.post_message", config: { channel: "#eng", text: "*Blocked this morning*\n{{ steps.ask.answer }}" } },
    ],
  },
];

/** Questions to ask live; each needs several tools to answer. */
export const DEMO_QUESTIONS: string[] = [
  "Why did SSO slip, and what did we tell Acme?",
  "Which deals went quiet this week, and what should we do next?",
  "Is the duplicate jobs bug fixed, and when does the fix ship?",
  "What are our current prices, and is the website up to date?",
  "Who is on call for payments right now?",
];
