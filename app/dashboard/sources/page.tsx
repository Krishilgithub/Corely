import SourcesMain from "./components/SourcesMain";
import SourcesRightSidebar from "./components/SourcesRightSidebar";
import { SourcesProvider } from "./components/SourcesData";

export const metadata = {
  title: "Sources — Corely Enterprise",
  description: "Connect, manage, and monitor all your data sources",
};

export default function SourcesPage() {
  return (
    <main className="db-content">
      {/* One shared source list (and one poller) for the main column and the rail. */}
      <SourcesProvider>
        <div className="src-page-grid">
          <SourcesMain />
          <SourcesRightSidebar />
        </div>
      </SourcesProvider>
    </main>
  );
}
