import AgentDetail from "../components/AgentDetail";
import "../agents.css";

export const metadata = {
  title: "Agent — Noviant",
};

export default async function AgentPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  return (
    <main className="db-content">
      <AgentDetail id={id} />
    </main>
  );
}
