import WorkflowsLayout from "./components/WorkflowsLayout";

export const metadata = {
  title: "Automations — Corely",
  description: "Plan the workflows your team wants to automate. Workflows are saved definitions and do not run yet.",
};

export default function WorkflowsPage() {
  return (
    <main className="db-content">
      <WorkflowsLayout />
    </main>
  );
}
