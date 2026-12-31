import Link from "next/link";
import SimplePageLayout from "../../components/landing/SimplePageLayout";

export const metadata = {
  title: "Privacy Policy | Noviant",
  description: "Noviant's Privacy Policy.",
};

export default function PrivacyPage() {
  return (
    <SimplePageLayout title="Privacy Policy" description="Last updated: November 2026">
      <h2>1. Information We Collect</h2>
      <p>
        We collect information you provide directly to us, such as when you create an account, connect integrations
        (like Slack, GitHub, or Google Drive), upload files, or otherwise communicate with us. When you connect a tool,
        Noviant stores the text of the content it indexes from that tool, along with search embeddings of that text.
      </p>
      <h2>2. How We Use Your Information</h2>
      <p>
        We use the information we collect to provide, maintain, and improve our services and to protect Noviant and our
        users. Data indexed from your integrations is kept separate per workspace by the application and is not used
        to train AI models.
      </p>
      <h2>3. Information Sharing</h2>
      <p>
        We do not share your personal information or indexed organizational data with third parties except as
        necessary to provide our services, comply with the law, or protect our rights. To provide the service, the text
        needed for each request is sent to Anthropic (to generate answers with Claude) and OpenAI (to create search
        embeddings). Data is stored in a Postgres database hosted by Supabase. The full list is in our{" "}
        <Link href="/dpa">Data Processing Agreement</Link>.
      </p>
      <h2>4. Data Security</h2>
      <p>
        We take reasonable measures to help protect your information. OAuth tokens for connected tools are encrypted
        at rest with AES, passwords are stored as hashes, and roles control what each workspace member can do. Indexed
        document text is stored in the database without additional application-level encryption.
      </p>
    </SimplePageLayout>
  );
}
