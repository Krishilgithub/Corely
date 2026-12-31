import SettingsLanding from "./components/SettingsLanding";

export const metadata = {
  title: "Settings — Noviant Enterprise",
  description: "Manage your workspace, members, roles and security",
};

/**
 * Computers: goes straight to the first tab (the mini-nav on the left lists the rest).
 * Phones: the Settings list, like the iPhone Settings app; each row opens its own page.
 */
export default function SettingsPage() {
  return <SettingsLanding />;
}
