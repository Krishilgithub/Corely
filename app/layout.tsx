import type { Metadata, Viewport } from "next";
import { Geist, Geist_Mono } from "next/font/google";
import "./theme.css";
import "./globals.css";
import "lenis/dist/lenis.css";
import LenisProvider from "./components/LenisProvider";
import { AuthProvider } from "./lib/auth-context";
import { ThemeProvider } from "../components/ThemeProvider";
import { CHUNK_RELOAD_SCRIPT } from "@/lib/chunk-reload";

// Runs before the first paint so the page never flashes the wrong theme or
// sidebar width. Keys match components/ThemeProvider.tsx and the dashboard Sidebar.
const bootScript = `(function(){try{var d=document.documentElement;var t=localStorage.getItem("corely-theme")||"system";var dark=t==="dark"||(t==="system"&&window.matchMedia("(prefers-color-scheme: dark)").matches);if(dark)d.classList.add("dark");if(localStorage.getItem("corely-sidebar")==="collapsed")d.setAttribute("data-sidebar","collapsed");}catch(e){}})();`;

// Geist is the only typeface. Mono is for code and window-chrome labels only.
const geistSans = Geist({
  variable: "--font-geist-sans",
  subsets: ["latin"],
  display: "swap",
});

const geistMono = Geist_Mono({
  variable: "--font-geist-mono",
  subsets: ["latin"],
  display: "swap",
});

export const viewport: Viewport = {
  width: "device-width",
  initialScale: 1,
  // Draw under the notch and home indicator; the phone shell pads with safe-area insets.
  viewportFit: "cover",
  // When the on-screen keyboard opens, shrink the page so sheets and the composer stay above it.
  interactiveWidget: "resizes-content",
  themeColor: [
    { media: "(prefers-color-scheme: dark)", color: "#0A0A0C" },
    { media: "(prefers-color-scheme: light)", color: "#FAFAFA" },
  ],
};

export const metadata: Metadata = {
  applicationName: "Corely",
  appleWebApp: { capable: true, title: "Corely", statusBarStyle: "default" },
  title: "Corely — Answers from your company's tools",
  description:
    "Corely connects Slack, Google Workspace, Microsoft 365, Notion, Jira, Salesforce and 15 more tools, and answers questions about your company with citations you can check.",
  keywords: ["enterprise AI", "knowledge management", "organizational intelligence", "company brain"],
  openGraph: {
    title: "Corely — Answers from your company's tools",
    description: "Ask questions across Notion, Drive, Gmail, GitHub, Slack and Linear. Every answer cites its sources.",
    type: "website",
  },
  icons: {
    icon: [
      { url: "/logo.png", type: "image/png" },
    ],
    shortcut: "/logo.png",
    apple: "/logo.png",
  },
};

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <html lang="en" suppressHydrationWarning className={`${geistSans.variable} ${geistMono.variable} h-full antialiased`}>
      <head>
        <script dangerouslySetInnerHTML={{ __html: bootScript }} />
        {/* After a deploy, reload once instead of showing "Application error" (lib/chunk-reload.ts). */}
        <script dangerouslySetInnerHTML={{ __html: CHUNK_RELOAD_SCRIPT }} />
      </head>
      <body suppressHydrationWarning className="min-h-full flex flex-col font-sans antialiased bg-background text-foreground">
        <ThemeProvider>
          <AuthProvider>
            <LenisProvider>
              {children}
            </LenisProvider>
          </AuthProvider>
        </ThemeProvider>
      </body>
    </html>
  );
}
