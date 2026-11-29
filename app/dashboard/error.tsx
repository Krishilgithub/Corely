"use client";

import Link from "next/link";
import { useEffect } from "react";
import { AlertTriangle, Home, RefreshCw } from "lucide-react";
import { EmptyState } from "@/components/ui/empty-state";

export default function DashboardError({
  error,
  reset,
}: {
  error: Error & { digest?: string };
  reset: () => void;
}) {
  useEffect(() => {
    // Logged to the browser console only; nothing is sent to an error service.
    console.error("Dashboard error:", error);
  }, [error]);

  return (
    <div className="db-content db-route-state" role="alert">
      <EmptyState
        icon={<AlertTriangle />}
        title="This page couldn't load"
        description="Something went wrong while loading this page. Try again, or go back to your dashboard. If it keeps happening, contact support and include the reference below."
        action={
          <div className="db-route-state__actions">
            <button type="button" className="ui-btn ui-btn--primary" onClick={() => reset()}>
              <RefreshCw aria-hidden="true" />
              Try again
            </button>
            <Link href="/dashboard" className="ui-btn ui-btn--secondary">
              <Home aria-hidden="true" />
              Go to dashboard
            </Link>
          </div>
        }
      />
      {error.digest && <p className="type-caption db-route-state__ref">Reference: {error.digest}</p>}
    </div>
  );
}
