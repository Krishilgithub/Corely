import type { Metadata } from "next";

export const metadata: Metadata = {
  title: "Create your workspace — Corely",
  description: "Create a Corely workspace and connect your team's tools.",
};

export default function Layout({ children }: { children: React.ReactNode }) {
  return children;
}
