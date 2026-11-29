import { redirect } from "next/navigation";
import { DEFAULT_SETTINGS_TAB } from "./components/tabs";

export const metadata = {
  title: "Settings — Corely Enterprise",
  description: "Manage your workspace, members, roles and security",
};

export default function SettingsPage() {
  redirect(`/dashboard/settings/${DEFAULT_SETTINGS_TAB}`);
}
