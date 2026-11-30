import type { Metadata } from "next";

export const metadata: Metadata = {
  title: "Sign in with SSO — Corely",
  description: "Sign in to Corely with your company's identity provider.",
};

export default function Layout({ children }: { children: React.ReactNode }) {
  return children;
}
