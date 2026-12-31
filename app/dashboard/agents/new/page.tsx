import { Suspense } from "react";
import NewAgent from "../components/NewAgent";
import "../agents.css";

export const metadata = {
  title: "New agent — Noviant",
  description: "Describe what an agent should do in one sentence; Noviant drafts it, tests it on recent data and asks before publishing.",
};

export default function NewAgentPage() {
  return (
    <main className="db-content">
      <Suspense fallback={null}>
        <NewAgent />
      </Suspense>
    </main>
  );
}
