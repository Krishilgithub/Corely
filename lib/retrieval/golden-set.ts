/**
 * Golden questions (answer quality loop): a small, realistic workspace and questions people would
 * ask about it, each with the document that must come back. lib/retrieval/golden.test.ts runs them
 * through hybridSearch on every CI run, so a retrieval change that stops finding the right document
 * fails the build. Keyword search only (no embedding key in CI); with embeddings, results only improve.
 *
 * Add a question when an answer goes wrong in real use: copy the shape of the question, put the
 * document it should have found here, and keep the content fictional.
 */

export interface GoldenDocument {
  key: string;
  source: "notion" | "google_drive" | "slack" | "linear" | "gmail" | "github";
  title: string;
  /** One or more passages; each becomes a chunk. */
  chunks: string[];
}

export interface GoldenQuestion {
  question: string;
  /** Key of the document that must be in the top results. */
  expect: string;
}

export const GOLDEN_DOCUMENTS: GoldenDocument[] = [
  {
    key: "atlas-plan",
    source: "google_drive",
    title: "Atlas Migration Plan",
    chunks: [
      "Atlas migration plan. We move billing from the legacy Rails monolith to the new Atlas service in three phases. Phase one moves invoice generation, phase two moves payment retries, phase three retires the old tables.",
      "Atlas timeline: phase one finishes on 14 January, phase two on 18 February, and the cutover weekend is 7 March. Priya owns the migration; Daniel owns the rollback runbook.",
    ],
  },
  {
    key: "pricing-log",
    source: "notion",
    title: "Pricing Decision Log",
    chunks: [
      "Pricing decision log. 3 November: we decided to drop the Starter plan and move its customers to Team at the same price for twelve months. Reason: Starter accounts cost more to support than they paid.",
      "10 November: decided the Business plan stays at 24 dollars per seat per month, with annual billing at 20 dollars. Enterprise pricing is quoted per deal and needs approval from Maya.",
    ],
  },
  {
    key: "incident-billing",
    source: "notion",
    title: "Incident Review: Billing outage (Nov 12)",
    chunks: [
      "Incident review for the billing outage on 12 November. For 47 minutes customers could not pay invoices. Root cause: an expired TLS certificate on the payment gateway proxy. The renewal job had been failing silently since October.",
      "Follow-ups from the billing outage: alert when any certificate expires within 21 days, add the proxy to the status page, and run a game day on payment failures before the Atlas cutover.",
    ],
  },
  {
    key: "onboarding",
    source: "notion",
    title: "Onboarding Guide for Engineers",
    chunks: [
      "Engineering onboarding. Day one: get laptop access from IT, join the #eng and #incidents Slack channels, and pair with your onboarding buddy. Day two: run the app locally with the setup script and ship a small fix.",
      "On-call: new engineers shadow two on-call weeks before joining the rotation. Pages go to PagerDuty; the escalation policy is primary, secondary, then the engineering manager.",
    ],
  },
  {
    key: "okta",
    source: "linear",
    title: "PLAT-398 SSO with Okta",
    chunks: [
      "PLAT-398 SSO with Okta. Support SAML single sign-on with Okta for Enterprise workspaces, including just-in-time provisioning. Status: in review. Blocked on the Okta integration network listing approval.",
    ],
  },
  {
    key: "latency",
    source: "linear",
    title: "PLAT-377 Reduce p95 search latency",
    chunks: [
      "PLAT-377 Reduce p95 search latency. Search p95 is 1.8 seconds; the goal is under 600 milliseconds. Plan: add the HNSW index, cache query embeddings for an hour, and cut the candidate pool from 200 to 40.",
    ],
  },
  {
    key: "security-q",
    source: "google_drive",
    title: "Security Questionnaire – Globex",
    chunks: [
      "Globex security questionnaire answers. Data is encrypted at rest with AES-256 and in transit with TLS 1.2 or newer. We do not hold SOC 2 yet; the audit window starts in Q2. Customer data is stored in the US.",
    ],
  },
  {
    key: "standup",
    source: "slack",
    title: "#platform-standup",
    chunks: [
      "Rahul: the sync worker move is done in staging, production next Tuesday. Ana: the Okta listing is still waiting on their review team. Priya: Atlas phase one is on track, two flaky tests left.",
    ],
  },
  {
    key: "vendor-email",
    source: "gmail",
    title: "Renewal quote for Datadog",
    chunks: [
      "Hi team, attached is the Datadog renewal quote for next year: 38,400 dollars, up 12 percent, because of the extra APM hosts. The quote is valid until 20 December. Let me know if you want to negotiate a two-year term.",
    ],
  },
  {
    key: "roadmap",
    source: "notion",
    title: "Q4 Platform Roadmap",
    chunks: [
      "Q4 platform roadmap goals: finish the Atlas billing migration, launch Okta SSO for Enterprise, bring search p95 under 600 ms, and move background sync jobs to the dedicated worker.",
    ],
  },
  {
    key: "deploy-readme",
    source: "github",
    title: "acme/platform README",
    chunks: [
      "Deploying: merge to main runs CI, then the deploy workflow ships to staging automatically. Production deploys need a manual approval in GitHub Actions from someone in the release team. Roll back with the redeploy-previous workflow.",
    ],
  },
];

export const GOLDEN_QUESTIONS: GoldenQuestion[] = [
  { question: "When is the Atlas cutover weekend?", expect: "atlas-plan" },
  { question: "Who owns the Atlas rollback runbook?", expect: "atlas-plan" },
  { question: "Why did we drop the Starter plan?", expect: "pricing-log" },
  { question: "How much does the Business plan cost per seat?", expect: "pricing-log" },
  { question: "What caused the billing outage in November?", expect: "incident-billing" },
  { question: "Which Slack channels should a new engineer join?", expect: "onboarding" },
  { question: "How does the on-call escalation policy work?", expect: "onboarding" },
  { question: "What is blocking Okta single sign-on?", expect: "okta" },
  { question: "What is the plan to reduce search latency?", expect: "latency" },
  { question: "Do we have SOC 2?", expect: "security-q" },
  { question: "How much is the Datadog renewal quote?", expect: "vendor-email" },
  { question: "How do production deploys get approved?", expect: "deploy-readme" },
  { question: "What are the Q4 platform goals?", expect: "roadmap" },
];
