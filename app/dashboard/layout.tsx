import "../globals.css";
// Order matters: these files were split out of one dashboard.css and must load
// in the same order so the cascade stays the same.
import "./dashboard.css";
import "./ask-corely/ask-corely.css";
import "./sources/sources.css";
import "./settings/settings.css";
import "./workflows/workflows-page.css";
import "./dashboard-responsive.css";
import "./settings/settings-layout.css";
import "./components/mobile/mobile-shell.css";
// Desktop shell (sidebar, top bar, page canvas). Last, so it refines the rules above.
import "./components/shell.css";
import "./components/apple.css";
// SaaS polish (Stripe, Vercel, Linear, Attio, Notion lessons). Last, so it refines everything above.
import "./components/polish.css";
import "./components/hig.css";
import Sidebar from "./components/Sidebar";
import Topbar from "./components/Topbar";
import { Toaster } from "sonner";
import { CommandPalette } from "./components/CommandPalette";
import { GlobalShortcuts } from "./components/GlobalShortcuts";
import { ConfirmProvider } from "@/components/ui/confirm";
import MobileTopBar from "./components/mobile/MobileTopBar";
import { MobileChrome, PageShell } from "./components/mobile/MobileShell";

export const metadata = {
  title: "Dashboard — Corely",
  description: "Your enterprise intelligence dashboard",
};

export default function DashboardLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  return (
    <ConfirmProvider>
      <div className="db-layout">
        <a href="#db-main" className="db-skip-link">Skip to content</a>
        <Sidebar />
        <Topbar />
        {/* Phones and small tablets (≤1024px): their own top bar and tab bar replace the two above. */}
        <MobileTopBar />
        <main id="db-main" className="db-page-wrapper" tabIndex={-1}>
          {/* Desktop: pages sit straight on the canvas (no outer card), centred at up to 1360px.
              Phones: the phone shell styles this (mobile-shell.css). */}
          <PageShell>{children}</PageShell>
        </main>
        <MobileChrome />
        <Toaster
          position="bottom-right"
          toastOptions={{
            classNames: {
              toast: "db-toast",
              title: "db-toast-title",
              description: "db-toast-description",
            },
          }}
        />
        <CommandPalette />
        <GlobalShortcuts />
      </div>
    </ConfirmProvider>
  );
}
