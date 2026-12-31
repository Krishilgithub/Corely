import SimplePageLayout from "../../components/landing/SimplePageLayout";

export const metadata = {
  title: "Terms of Service | Noviant",
  description: "Noviant's Terms of Service.",
};

export default function TermsPage() {
  return (
    <SimplePageLayout title="Terms of Service" description="Last updated: November 2026">
      <h2>1. Acceptance of Terms</h2>
      <p>
        By accessing or using the Noviant service, you agree to be bound by these Terms of Service and all applicable laws and regulations.
      </p>
      <h2>2. Description of Service</h2>
      <p>
        Noviant provides a service that connects to third-party tools (e.g., Slack, GitHub) to index organizational data and answer questions about it. We reserve the right to modify or discontinue the service at any time.
      </p>
      <h2>3. User Responsibilities</h2>
      <p>
        You are responsible for maintaining the security of your account and for all activities that occur under your account. You must ensure you have the appropriate rights and permissions to connect third-party integrations and process the associated data through Noviant.
      </p>
      <h2>4. Limitation of Liability</h2>
      <p>
        In no event shall Noviant be liable for any indirect, incidental, special, consequential or punitive damages, or any loss of profits or revenues, whether incurred directly or indirectly, resulting from your use of the service.
      </p>
    </SimplePageLayout>
  );
}
