import SimplePageLayout from "../../components/landing/SimplePageLayout";
import { CONTACT_EMAIL } from "../../components/landing/site";

export const metadata = {
  title: "Data Processing Agreement | Noviant",
  description: "Noviant's Data Processing Agreement (DPA).",
};

export default function DPAPage() {
  return (
    <SimplePageLayout title="Data Processing Agreement" description="Last updated: November 2026">
      <h2>Overview</h2>
      <p>
        This Data Processing Agreement (&quot;DPA&quot;) forms part of the Terms of Service between Noviant and the
        customer. It describes how Noviant processes personal data on the customer&apos;s behalf when the customer
        connects tools to Noviant or uploads files.
      </p>
      <h2>Data Processing Roles</h2>
      <p>
        Noviant acts as a Data Processor for the organizational data indexed through our integrations, and the Customer
        acts as the Data Controller.
      </p>
      <h2>Subprocessors</h2>
      <p>Noviant uses these third-party services to run the product:</p>
      <ul>
        <li><strong>Supabase</strong>: Postgres database that stores accounts, indexed document text and search embeddings.</li>
        <li><strong>Anthropic</strong>: generates answers (Claude) and extracts project memory from the text sent with each request.</li>
        <li><strong>OpenAI</strong>: creates search embeddings from document text and questions.</li>
        <li><strong>Google (Gmail)</strong>: sends account emails such as password resets and invitations, when email is configured.</li>
        <li>The cloud provider that hosts the Noviant application.</li>
      </ul>
      <p>
        For questions about subprocessors, email <a href={`mailto:${CONTACT_EMAIL}`}>{CONTACT_EMAIL}</a>.
      </p>
      <h2>Security and Compliance</h2>
      <p>The technical measures in place today are:</p>
      <ul>
        <li>OAuth tokens for connected tools are encrypted at rest with AES before they are stored.</li>
        <li>Passwords are stored as hashes, not in plain text.</li>
        <li>Access within a workspace is controlled by roles and permissions.</li>
      </ul>
      <p>
        Indexed document text and embeddings are stored in the database without additional application-level
        encryption. Noviant has not completed a SOC 2 audit or an external penetration test, and does not offer
        end-to-end encryption.
      </p>
    </SimplePageLayout>
  );
}
