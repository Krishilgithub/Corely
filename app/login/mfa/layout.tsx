import type { Metadata } from "next";

export const metadata: Metadata = {
  title: "Two-factor authentication — Noviant",
  description: "Confirm your sign-in with your authenticator app.",
};

export default function Layout({ children }: { children: React.ReactNode }) {
  return children;
}
