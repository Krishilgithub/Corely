import type { Metadata } from "next";

export const metadata: Metadata = {
  title: "Reset password — Corely",
  description: "Choose a new password for your Corely account.",
};

export default function Layout({ children }: { children: React.ReactNode }) {
  return children;
}
