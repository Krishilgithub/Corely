import { Suspense } from "react";
import WorkflowsLayout from "./components/WorkflowsLayout";

export const metadata = {
  title: "Automations — Noviant",
  description: "Workflows that run on a schedule or when something happens, with approvals before Noviant acts in your tools.",
};

export default function WorkflowsPage() {
  return (
    <main className="db-content">
      <Suspense fallback={null}>
        <WorkflowsLayout />
      </Suspense>
    </main>
  );
}
