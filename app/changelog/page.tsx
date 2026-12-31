import SimplePageLayout from "../../components/landing/SimplePageLayout";

export const metadata = {
  title: "Changelog | Noviant",
  description: "New features and product updates.",
};

/*
 * Every entry matches a change in the repository history. Dates are the month
 * the change landed. Planned work does not belong here.
 */
const LOGS = [
  {
    date: "December 2026",
    title: "Corely is now Noviant",
    features: [
      "A new name, logo and web address. Your workspace, sources, chats and settings are unchanged.",
      "Links to the old address still open the right page. You will need to sign in once on the new one.",
    ],
  },
  {
    date: "November 2026",
    title: "Enterprise sign-in, 21 connectors, workflows",
    features: [
      "Single sign-on with SAML 2.0 or OIDC, verified domains, SCIM 2.0 provisioning and two-factor sign-in, on every plan.",
      "New connectors: Google Calendar, Jira, Confluence, HubSpot, Salesforce, Outlook, Outlook Calendar, Microsoft Teams, OneDrive & SharePoint, WhatsApp Business, Zendesk, Intercom, Asana, Dropbox and Box.",
      "Answers respect each tool's sharing, down to single documents.",
      "Organisational memory, insights and digests, workflows with approvals, and Noviant in Slack and Microsoft Teams.",
      "A tamper-evident audit log, retention settings, data export, erasure and a public API.",
      "Plans and per-seat billing through Stripe, with a 14-day Team trial.",
    ],
  },
  {
    date: "November 2026",
    title: "Answers by Claude, and honest screens",
    features: [
      "Ask Noviant answers and project memory extraction now use Anthropic's Claude. Search embeddings stay on OpenAI.",
      "Choose Claude Opus 5.5 or Claude Haiku 5.5 for answers in workspace settings.",
      "Dashboard screens show real numbers only; demo data and placeholder stats were removed.",
      "Login, workspace and permission checks were added to more API routes.",
    ],
  },
  {
    date: "October 2026",
    title: "Redesign and project memory",
    features: [
      "A new look for the website and the app.",
      "Projects with project memory: decisions, risks and milestones pulled from the content linked to a project.",
      "Layouts now work on phone-sized screens.",
    ],
  },
  {
    date: "May 2026",
    title: "First release",
    features: [
      "Connect Notion, Google Drive, Gmail, GitHub, Slack and Linear.",
      "Upload PDF and Word files.",
      "Ask questions and get answers with inline numbered citations and freshness labels.",
    ],
  },
];

export default function ChangelogPage() {
  return (
    <SimplePageLayout title="Changelog" description="See what's new in Noviant.">
      {/* Timeline: the newest release gets the brand-coloured marker */}
      <div className="not-prose relative flex flex-col gap-12 ml-1.5 pl-8 border-l border-hairline">
        {LOGS.map((log, idx) => (
          <section key={log.title} className="relative" aria-labelledby={`release-${idx}`}>
            <div
              className={`absolute -left-[39px] top-1 size-3 rounded-full ring-4 ring-canvas ${idx === 0 ? "bg-accent-fill" : "bg-border-strong"}`}
              aria-hidden="true"
            />
            <div className="text-sm font-medium text-text-tertiary mb-2">{log.date}</div>
            <h2 id={`release-${idx}`} className="text-xl font-semibold tracking-tight text-text-primary mb-4">
              {log.title}
            </h2>
            <ul className="list-disc pl-5 space-y-2 marker:text-text-disabled">
              {log.features.map((feature) => (
                <li key={feature} className="text-base leading-relaxed text-text-secondary">{feature}</li>
              ))}
            </ul>
          </section>
        ))}
      </div>
    </SimplePageLayout>
  );
}
