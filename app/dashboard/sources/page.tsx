import SourcesMain from "./components/SourcesMain";
import { SourcesProvider } from "./components/SourcesData";

export const metadata = {
  title: "Sources — Noviant Enterprise",
  description: "Connect, manage, and monitor all your data sources",
};

export default function SourcesPage() {
  return (
    <main className="db-content">
      {/* One shared source list (and one poller) for the main column and the rail. */}
      <SourcesProvider>
        {/* Header and KPIs span the page; the list and the overview rail sit side by side below. */}
        <SourcesMain />
      </SourcesProvider>
    </main>
  );
}
