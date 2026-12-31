import type { Metadata } from "next";
import { turnstileSiteKey } from "@/lib/captcha";
import { CaptchaProvider } from "../login/turnstile";

export const metadata: Metadata = {
  title: "Create your workspace — Noviant",
  description: "Create a Noviant workspace and connect your team's tools.",
};

// The CAPTCHA site key is passed down only when CAPTCHA is fully configured (lib/captcha.ts).
export default function Layout({ children }: { children: React.ReactNode }) {
  return <CaptchaProvider siteKey={turnstileSiteKey()}>{children}</CaptchaProvider>;
}
