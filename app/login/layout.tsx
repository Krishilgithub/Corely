import type { Metadata } from "next";

export const metadata: Metadata = {
  title: "Sign in — Corely",
  description: "Sign in to your Corely workspace.",
};

export default function Layout({ children }: { children: React.ReactNode }) {
  return children;
}
