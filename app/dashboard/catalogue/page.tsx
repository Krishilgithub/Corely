import Catalogue from "./Catalogue";
import "../agents/agents.css";
import "./catalogue.css";

export const metadata = {
  title: "Catalogue — Noviant",
  description: "Every agent and automation in the workspace: owner, audience, tools, runs, cost, time saved and a pause switch.",
};

export default function CataloguePage() {
  return (
    <main className="db-content">
      <Catalogue />
    </main>
  );
}
