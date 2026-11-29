import NotificationsCenter from "./NotificationsCenter";
import "./notifications.css";

export const metadata = {
  title: "Notifications — Corely",
  description: "Every update from your workspace: syncs, team changes and alerts.",
};

export default function NotificationsPage() {
  return <NotificationsCenter />;
}
