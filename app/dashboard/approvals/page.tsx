import { Suspense } from "react";
import ApprovalsInbox from "./components/ApprovalsInbox";
import "./approvals.css";
import "../workflows/builder.css";

export const metadata = {
  title: "Approvals — Corely",
  description: "Approve or reject the actions Corely will take in your tools.",
};

export default function ApprovalsPage() {
  return (
    <main className="db-content">
      <Suspense fallback={null}>
        <ApprovalsInbox />
      </Suspense>
    </main>
  );
}
