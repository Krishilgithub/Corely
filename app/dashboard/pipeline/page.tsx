import { Suspense } from "react";
import PipelineBoard from "./PipelineBoard";
import "./pipeline.css";

export const metadata = {
  title: "Pipeline — Corely",
  description: "Watch knowledge move through Corely: connect, sync, index, ask, remember and act.",
};

export default function PipelinePage() {
  return (
    <main className="db-content">
      <Suspense fallback={null}>
        <PipelineBoard />
      </Suspense>
    </main>
  );
}
