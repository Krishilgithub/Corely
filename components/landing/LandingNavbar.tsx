"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { ArrowLeft, ArrowRight, Menu, Moon, Sun, X } from "lucide-react";
import CorelyLogo from "@/components/icons/corely-logo";
import { useTheme } from "@/components/ThemeProvider";
import { useBackToClose } from "@/lib/use-back-to-close";

const NAV_LINKS = [
  { label: "Product", href: "/#modes" },
  { label: "Integrations", href: "/#integrations" },
  { label: "Security", href: "/#security" },
  { label: "Pricing", href: "/pricing" },
  { label: "Changelog", href: "/changelog" },
];

/* Sun / Moon button that flips between light and dark mode. */
function ThemeToggle() {
  const { resolvedTheme, setTheme } = useTheme();
  const isDark = resolvedTheme === "dark";
  return (
    <button
      type="button"
      className="ui-icon-btn max-md:!size-11"
      onClick={() => setTheme(isDark ? "light" : "dark")}
      aria-label={isDark ? "Switch to light mode" : "Switch to dark mode"}
    >
      {isDark ? <Sun className="size-4" /> : <Moon className="size-4" />}
    </button>
  );
}

/*
 * Floating pill navbar for the marketing pages.
 * "home" shows the section links and the sign in / sign up actions.
 * "page" is for inner pages and shows a "Back to Home" link instead.
 * Below 768px the home links move into a sheet that drops down from the bar and fills the
 * screen: large rows, sign in / sign up at the bottom. It closes on a link tap, a route or hash
 * change, Escape, the phone's Back button and a tap on the dimmed page behind it.
 */
export default function LandingNavbar({ variant = "home" }: { variant?: "home" | "page" }) {
  const [menuOpen, setMenuOpen] = useState(false);
  const pathname = usePathname();
  const close = () => setMenuOpen(false);

  // On the home page the bar is see-through, with white text, while it sits over the full-screen hero.
  // Over a dark section (data-nav-dark) it turns dark too.
  const [overHero, setOverHero] = useState(() => variant === "home" && pathname === "/");
  const [overDark, setOverDark] = useState(false);
  useEffect(() => {
    const hero = variant === "home" ? document.querySelector("[data-hero]") : null;
    const darks = variant === "home" ? Array.from(document.querySelectorAll("[data-nav-dark]")) : [];
    if (!hero && darks.length === 0) {
      setOverHero(false);
      setOverDark(false);
      return;
    }
    const update = () => {
      setOverHero(!!hero && hero.getBoundingClientRect().bottom > 64);
      setOverDark(
        darks.some((el) => {
          const r = el.getBoundingClientRect();
          return r.top <= 32 && r.bottom > 32;
        })
      );
    };
    update();
    window.addEventListener("scroll", update, { passive: true });
    window.addEventListener("resize", update);
    return () => {
      window.removeEventListener("scroll", update);
      window.removeEventListener("resize", update);
    };
  }, [variant, pathname]);
  const over = overHero && !menuOpen;
  const home = variant === "home";

  // Back closes the menu instead of leaving the page.
  useBackToClose(menuOpen, close);

  // Section links (#features): close the menu first, then scroll once its history entry is gone.
  // Following the link straight away would race the menu's own history step and be undone.
  const goToSection = (e: React.MouseEvent<HTMLAnchorElement>, href: string) => {
    const hash = href.startsWith("/#") ? href.slice(1) : href;
    if (!hash.startsWith("#") || window.location.pathname !== "/") return close();
    e.preventDefault();
    close();
    window.setTimeout(() => {
      const target = document.getElementById(hash.slice(1));
      if (!target) return;
      const reduce = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
      target.scrollIntoView({ behavior: reduce ? "auto" : "smooth", block: "start" });
      history.replaceState(history.state, "", hash);
    }, 150);
  };

  // A new page, or a jump to a section on this one, closes the menu.
  useEffect(() => {
    setMenuOpen(false);
  }, [pathname]);

  useEffect(() => {
    if (!menuOpen) return;
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && setMenuOpen(false);
    const onHash = () => setMenuOpen(false);
    window.addEventListener("keydown", onKey);
    window.addEventListener("hashchange", onHash);
    // The page behind the sheet does not scroll while it is open.
    const prev = document.documentElement.style.overflow;
    document.documentElement.style.overflow = "hidden";
    return () => {
      window.removeEventListener("keydown", onKey);
      window.removeEventListener("hashchange", onHash);
      document.documentElement.style.overflow = prev;
    };
  }, [menuOpen]);

  // Close the phone menu when the screen grows past the phone breakpoint.
  useEffect(() => {
    const mq = window.matchMedia("(min-width: 768px)");
    const close = () => mq.matches && setMenuOpen(false);
    mq.addEventListener("change", close);
    return () => mq.removeEventListener("change", close);
  }, []);

  return (
    <>
    {/* Dimmed page behind the phone menu; a tap closes it */}
    {variant === "home" && menuOpen && (
      <div
        className="md:hidden fixed inset-0 z-40 bg-black/30 backdrop-blur-[2px] motion-safe:animate-in motion-safe:fade-in motion-safe:duration-150"
        onClick={close}
        aria-hidden="true"
      />
    )}
    <header
      data-over-hero={over || undefined}
      data-tone={home && !over && overDark && !menuOpen ? "dark" : undefined}
      className={
        home
          ? `lp-nav fixed inset-x-0 top-0 z-50 border-b transition-[background-color,border-color,color] duration-300 pt-[env(safe-area-inset-top)] ${
              over ? "border-transparent bg-transparent" : "border-hairline bg-[color-mix(in_srgb,var(--canvas)_82%,transparent)] backdrop-blur-md"
            } ${menuOpen ? "max-md:flex max-md:flex-col max-md:max-h-[100dvh] max-md:bg-surface" : ""}`
          : `fixed top-4 left-1/2 -translate-x-1/2 z-50 w-[90%] max-w-6xl rounded-xl border border-hairline bg-[color-mix(in_srgb,var(--surface)_80%,transparent)] backdrop-blur-md shadow-2xs transition-colors max-[1024px]:top-[max(12px,env(safe-area-inset-top))] max-[1024px]:w-[calc(100%-24px)]`
      }
    >
      <div className={`flex items-center justify-between gap-3 h-16 shrink-0 ${home ? "w-full max-w-[1320px] mx-auto px-5" : "px-3 sm:px-4"}`}>
        {/* Brand */}
        <Link href="/" className="lp-nav__brand flex items-center gap-2.5 rounded-lg p-1 shrink-0 text-text-primary">
          <CorelyLogo size={24} />
          <span className="text-lg font-bold tracking-tight">Noviant</span>
        </Link>

        {variant === "home" ? (
          <>
            <nav className="hidden md:flex items-center gap-1" aria-label="Main">
              {NAV_LINKS.map((link) => (
                <Link
                  key={link.label}
                  href={link.href}
                  className="lp-nav__link px-3 py-2 rounded-md text-sm font-medium text-text-secondary hover:text-text-primary hover:bg-surface-hover transition-colors duration-150"
                >
                  {link.label}
                </Link>
              ))}
            </nav>

            <div className="flex items-center gap-2">
              <ThemeToggle />
              <Link
                href="/login"
                className="lp-nav__link hidden sm:inline-flex items-center h-10 px-4 rounded-md text-sm font-medium text-text-primary hover:bg-surface-hover transition-colors duration-150 active:scale-95"
              >
                Sign in
              </Link>
              <Link
                href="/signup"
                className="lp-nav__cta group hidden sm:inline-flex items-center gap-2 h-10 px-4 rounded-md bg-accent-fill text-accent-fg text-sm font-semibold shadow-2xs hover:bg-[var(--accent-fill-hover)] transition-all duration-150 active:scale-95"
              >
                Sign up
                <ArrowRight className="w-4 h-4 transition-transform duration-200 group-hover:translate-x-0.5" aria-hidden="true" />
              </Link>
              <button
                type="button"
                className="ui-icon-btn md:hidden max-md:!size-11"
                onClick={() => setMenuOpen((open) => !open)}
                aria-label={menuOpen ? "Close menu" : "Open menu"}
                aria-expanded={menuOpen}
                aria-controls="landing-mobile-menu"
              >
                {menuOpen ? <X className="size-5" /> : <Menu className="size-5" />}
              </button>
            </div>
          </>
        ) : (
          <div className="flex items-center gap-2">
            <ThemeToggle />
            <Link
              href="/"
              className="inline-flex items-center gap-2 h-10 max-[1024px]:h-11 px-3 rounded-md text-sm font-medium text-text-secondary hover:text-text-primary hover:bg-surface-hover active:bg-surface-hover transition-colors duration-150"
            >
              <ArrowLeft className="w-4 h-4" aria-hidden="true" />
              Back to Home
            </Link>
          </div>
        )}
      </div>

      {/* Phone menu sheet */}
      {variant === "home" && menuOpen && (
        <nav
          id="landing-mobile-menu"
          aria-label="Main"
          className="md:hidden flex-1 min-h-0 overflow-y-auto overscroll-contain border-t border-hairline px-3 pt-3 pb-[max(12px,env(safe-area-inset-bottom))] flex flex-col gap-1 motion-safe:animate-in motion-safe:fade-in motion-safe:slide-in-from-top-2 motion-safe:duration-150"
        >
          {NAV_LINKS.map((link) => (
            <Link
              key={link.label}
              href={link.href}
              onClick={(e) => goToSection(e, link.href)}
              className="flex items-center justify-between h-14 px-3 rounded-xl text-lg font-medium text-text-primary hover:bg-surface-hover active:bg-surface-hover transition-colors duration-150 [-webkit-tap-highlight-color:transparent]"
            >
              {link.label}
              <ArrowRight className="size-4 text-icon-secondary" aria-hidden="true" />
            </Link>
          ))}
          <div className="flex flex-col gap-2 pt-3 mt-2 border-t border-hairline">
            <Link
              href="/signup"
              onClick={close}
              className="inline-flex items-center justify-center gap-2 h-12 rounded-xl bg-accent-fill text-accent-fg text-base font-semibold hover:bg-[var(--accent-fill-hover)] active:scale-[0.98] motion-reduce:active:scale-100 transition-[transform,background-color] duration-150"
            >
              Sign up
              <ArrowRight className="w-4 h-4" aria-hidden="true" />
            </Link>
            <Link
              href="/login"
              onClick={close}
              className="inline-flex items-center justify-center h-12 rounded-xl border border-hairline bg-surface text-base font-semibold text-text-primary hover:bg-surface-hover active:bg-surface-hover transition-colors duration-150"
            >
              Sign in
            </Link>
          </div>
        </nav>
      )}
    </header>
    </>
  );
}
