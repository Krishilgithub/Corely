import { Skeleton } from "./components/Skeleton";

// Generic loading view for any dashboard page without its own loading.tsx:
// a page header, a row of summary tiles and one large content block.
export default function DashboardLoading() {
  return (
    <div className="db-content" role="status" aria-busy="true" aria-label="Loading page">
      <div className="ui-page-header">
        <div className="ui-page-header__text">
          <Skeleton width={240} height={34} borderRadius={8} style={{ maxWidth: "100%" }} />
          <Skeleton width={360} height={20} style={{ maxWidth: "100%" }} />
        </div>
      </div>

      <div className="db-route-skeleton-tiles">
        <Skeleton height={112} borderRadius={12} />
        <Skeleton height={112} borderRadius={12} />
        <Skeleton height={112} borderRadius={12} />
      </div>

      <Skeleton height={360} borderRadius={16} />
      <span className="sr-only">Loading…</span>
    </div>
  );
}
