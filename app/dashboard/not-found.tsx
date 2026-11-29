import Link from "next/link";
import { Compass, Home, Search } from "lucide-react";
import { EmptyState } from "@/components/ui/empty-state";

export const metadata = {
  title: "Page not found — Corely",
};

export default function DashboardNotFound() {
  return (
    <div className="db-content db-route-state">
      <EmptyState
        icon={<Compass />}
        title="We couldn't find that page"
        description="The link may be wrong, or the item was deleted or moved. Press Cmd/Ctrl+K to search for what you need."
        action={
          <div className="db-route-state__actions">
            <Link href="/dashboard" className="ui-btn ui-btn--primary">
              <Home aria-hidden="true" />
              Go to dashboard
            </Link>
            <Link href="/dashboard/ask-corely" className="ui-btn ui-btn--secondary">
              <Search aria-hidden="true" />
              Ask Corely
            </Link>
          </div>
        }
      />
    </div>
  );
}
