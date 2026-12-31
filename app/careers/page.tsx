import SimplePageLayout from "../../components/landing/SimplePageLayout";
import { CONTACT_EMAIL } from "../../components/landing/site";

export const metadata = {
  title: "Careers | Noviant",
  description: "Working on Noviant.",
};

export default function CareersPage() {
  return (
    <SimplePageLayout title="Careers" description="Working on Noviant.">
      <h2>Open Roles</h2>
      <p>There are no open roles right now.</p>
      <h2>Get in Touch</h2>
      <p>
        If you would like to hear about future roles, email{" "}
        <a href={`mailto:${CONTACT_EMAIL}`} className="select-all">{CONTACT_EMAIL}</a> with a short note about
        yourself and what you would like to work on.
      </p>
    </SimplePageLayout>
  );
}
