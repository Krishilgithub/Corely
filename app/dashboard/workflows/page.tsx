import { Suspense } from "react";
import WorkflowsLayout from "./components/WorkflowsLayout";

export const metadata = {
  title: "Automations — Corely",
  description: "Workflows that run on a schedule or when something happens, with approvals before Corely acts in your tools.",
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
