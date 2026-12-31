import Link from "next/link";
import SimplePageLayout from "../../components/landing/SimplePageLayout";
import { LIVE_CONNECTORS, ROADMAP } from "../../components/landing/site";

export const metadata = {
  title: "About Us | Noviant",
  description: "What Noviant is, what it does today, and what is planned.",
};

export default function AboutPage() {
  return (
    <SimplePageLayout title="About Us" description="Noviant helps teams find answers that are spread across their tools.">
      <h2>Our Mission</h2>
      <p>
        Company knowledge ends up scattered across documents, chat, email, code and tickets. Noviant connects those
        tools and lets your team ask questions about them in plain language, with every answer linked back to the
        source it came from.
      </p>
      <h2>What Noviant Does Today</h2>
      <ul>
        <li>Connects {LIVE_CONNECTORS.length} tools ({LIVE_CONNECTORS.join(", ")}), plus PDF and Word upload.</li>
        <li>Answers questions with Anthropic&apos;s Claude, with numbered citations and a freshness label on each source, in Noviant, in Slack and Microsoft Teams, and through a public API.</li>
        <li>Says it doesn&apos;t know when nothing relevant has been connected, instead of guessing.</li>
        <li>Follows each tool&apos;s own sharing, so people only get answers from content they can open.</li>
        <li>Keeps organisational memory: decisions, risks, commitments and milestones pulled from new content, each linked to its source.</li>
        <li>Runs workflows on a schedule or on events, with a person&apos;s approval before anything acts in an outside tool.</li>
        <li>Offers SSO (SAML or OIDC), SCIM provisioning, two-factor sign-in and a tamper-evident audit log on every plan.</li>
      </ul>
      <h2>On the Roadmap</h2>
      <p>This is planned and not available yet. It has no release date.</p>
      <ul>
        {ROADMAP.map((item) => (
          <li key={item}>{item}</li>
        ))}
      </ul>
      <h2>The Team</h2>
      <p>
        Noviant is an early-stage, independently built product. See the <Link href="/changelog">changelog</Link> for
        what has shipped so far, or read about <Link href="/careers">careers</Link>.
      </p>
    </SimplePageLayout>
  );
}
