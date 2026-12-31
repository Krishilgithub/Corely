import SimplePageLayout from "../../components/landing/SimplePageLayout";

export const metadata = {
  title: "Cookie Policy | Noviant",
  description: "Noviant's Cookie Policy.",
};

export default function CookiePage() {
  return (
    <SimplePageLayout title="Cookie Policy" description="Last updated: November 2026">
      <h2>What Are Cookies</h2>
      <p>
        Cookies are small text files that are stored on your computer or mobile device when you visit a website. They
        are widely used to make websites work, or work more efficiently.
      </p>
      <h2>How We Use Cookies</h2>
      <p>Noviant sets one cookie:</p>
      <ul>
        <li>
          <strong>Session cookie (<code>corely_session</code>):</strong> keeps you signed in. It is required for the
          app to work and is set when you sign in or create an account.
        </li>
      </ul>
      <p>We do not use analytics or advertising cookies.</p>
      <h2>Local Storage</h2>
      <p>
        Your browser&apos;s local storage remembers a few display preferences on your device, such as light or dark
        theme and whether the sidebar is collapsed. These are not sent to us.
      </p>
      <h2>Managing Cookies</h2>
      <p>
        Most web browsers allow you to control cookies through their settings. If you block the session cookie, you
        will not be able to sign in to Noviant.
      </p>
    </SimplePageLayout>
  );
}
