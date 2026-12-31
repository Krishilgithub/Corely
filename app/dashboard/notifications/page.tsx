import NotificationsCenter from "./NotificationsCenter";
import "./notifications.css";

export const metadata = {
  title: "Notifications — Noviant",
  description: "Every update from your workspace: syncs, team changes and alerts.",
};

export default function NotificationsPage() {
  return <NotificationsCenter />;
}
