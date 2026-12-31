import type { Metadata } from "next";

export const metadata: Metadata = {
  title: "Reset password — Noviant",
  description: "Choose a new password for your Noviant account.",
};

export default function Layout({ children }: { children: React.ReactNode }) {
  return children;
}
