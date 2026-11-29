import { notFound } from "next/navigation";

// Unknown dashboard URLs render the dashboard's own not-found page (inside the
// sidebar and top bar) instead of the site-wide 404.
export default function MissingDashboardPage() {
  notFound();
}
