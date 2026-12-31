import type { Metadata } from "next";
import { turnstileSiteKey } from "@/lib/captcha";
import { CaptchaProvider } from "./turnstile";

export const metadata: Metadata = {
  title: "Sign in — Noviant",
  description: "Sign in to your Noviant workspace.",
};

// The CAPTCHA site key is passed down only when CAPTCHA is fully configured (lib/captcha.ts).
export default function Layout({ children }: { children: React.ReactNode }) {
  return <CaptchaProvider siteKey={turnstileSiteKey()}>{children}</CaptchaProvider>;
}
