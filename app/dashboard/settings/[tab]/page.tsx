import { redirect } from "next/navigation";
import SettingsMain from "../components/SettingsMain";
import { DEFAULT_SETTINGS_TAB, LEGACY_SETTINGS_TABS, SETTINGS_TABS } from "../components/tabs";

export default async function SettingsTabPage({ params }: { params: Promise<{ tab: string }> }) {
  const { tab } = await params;
  if (LEGACY_SETTINGS_TABS[tab]) redirect(LEGACY_SETTINGS_TABS[tab]);
  if (!SETTINGS_TABS.some((t) => t.slug === tab)) redirect(`/dashboard/settings/${DEFAULT_SETTINGS_TAB}`);
  return (
    <div style={{ minWidth: 0, width: "100%" }}>
      <SettingsMain currentTabSlug={tab} />
    </div>
  );
}
