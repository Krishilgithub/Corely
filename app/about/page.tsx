import Link from "next/link";
import SimplePageLayout from "../../components/landing/SimplePageLayout";
import { ROADMAP } from "../../components/landing/site";

export const metadata = {
  title: "About Us | Corely",
  description: "What Corely is, what it does today, and what is planned.",
};

export default function AboutPage() {
  return (
    <SimplePageLayout title="About Us" description="Corely helps teams find answers that are spread across their tools.">
      <h2>Our Mission</h2>
      <p>
        Company knowledge ends up scattered across documents, chat, email, code and tickets. Corely connects those
        tools and lets your team ask questions about them in plain language, with every answer linked back to the
        source it came from.
      </p>
      <h2>What Corely Does Today</h2>
      <ul>
        <li>Connects Notion, Google Drive (Docs, Sheets, PDFs and Word files), Gmail, GitHub, Slack and Linear, plus PDF and Word upload.</li>
        <li>Answers questions with Anthropic&apos;s Claude, with numbered citations and a freshness label on each source.</li>
        <li>Says it doesn&apos;t know when nothing relevant has been connected, instead of guessing.</li>
        <li>Keeps project memory: decisions, risks and milestones pulled from the content linked to a project.</li>
        <li>Encrypts the OAuth tokens for connected tools at rest, and uses roles to control what each workspace member can do.</li>
      </ul>
      <h2>On the Roadmap</h2>
      <p>These are planned and not available yet. None of them has a release date.</p>
      <ul>
        {ROADMAP.map((item) => (
          <li key={item}>{item}</li>
        ))}
      </ul>
      <h2>The Team</h2>
      <p>
        Corely is an early-stage, independently built product. See the <Link href="/changelog">changelog</Link> for
        what has shipped so far, or read about <Link href="/careers">careers</Link>.
      </p>
    </SimplePageLayout>
  );
}
