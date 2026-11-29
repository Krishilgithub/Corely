import { auth } from "@/lib/auth-server";
import DashboardClient from "./DashboardClient";
import { getDashboardData, parseDateRange, type DashboardData } from "./dashboard-data";

export const dynamic = 'force-dynamic';

export default async function DashboardPage(props: { searchParams?: Promise<{ dateRange?: string }> }) {
  const { user, workspace } = await auth();

  // Extract search params dynamically in Next 15+ compatible way
  const searchParams = props.searchParams ? await props.searchParams : {};
  const dateRange = parseDateRange(searchParams.dateRange);

  // Every number on the home page comes from real rows (see dashboard-data.ts).
  // A failed load shows an error with a retry, never an empty or zeroed page.
  let initialData: DashboardData | null = null;
  try {
    initialData = await getDashboardData({
      userId: user.id,
      userName: user.name,
      workspaceId: workspace.id,
      permissions: user.workspaceRole?.permissions,
      dateRange,
    });
  } catch (error) {
    console.error("Dashboard home failed to load:", error);
  }

  return <DashboardClient initialData={initialData} dateRange={dateRange} userName={user.name} />;
}
