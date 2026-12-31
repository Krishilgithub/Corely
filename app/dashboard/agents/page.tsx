import AgentsList from "./components/AgentsList";
import "./agents.css";

export const metadata = {
  title: "Agents — Noviant",
  description: "Agents that read what your teams know, decide, and act in your tools within the limits you set.",
};

export default function AgentsPage() {
  return (
    <main className="db-content">
      <AgentsList />
    </main>
  );
}
