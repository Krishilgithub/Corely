"use client";

import React from "react";
import FooterSection from "./FooterSection";
import LandingNavbar from "./LandingNavbar";
import { AuroraBackground } from "@/components/ui/fx";

/*
 * Shell for the inner marketing pages (about, blog, legal, contact...).
 * Floating navbar, a left-aligned title block, then long-form content.
 */
export default function SimplePageLayout({ title, description, children }: { title: string; description: string; children: React.ReactNode }) {
  return (
    <div className="relative bg-canvas text-text-primary min-h-screen flex flex-col selection:bg-[var(--accent-soft)]">
      {/* Soft brand wash and grid behind the title block */}
      <div className="absolute inset-x-0 top-0 h-[420px] overflow-hidden pointer-events-none" aria-hidden="true">
        <AuroraBackground variant="both" pattern="lines" intensity="subtle" focus="top" />
      </div>
      <LandingNavbar variant="page" />

      <main className="relative flex-1 max-w-3xl mx-auto w-full px-6 pt-36 pb-24 max-[1024px]:pt-28 max-[1024px]:pb-16 max-[1024px]:px-[max(1.5rem,env(safe-area-inset-left))]">
        <div className="mb-10 pb-10 max-[1024px]:mb-8 max-[1024px]:pb-8 border-b border-hairline flex flex-col gap-4">
          <h1 className="text-[36px] sm:text-[48px] font-semibold tracking-[-0.03em] leading-[1.1] text-text-primary [text-wrap:balance]">{title}</h1>
          <p className="text-base sm:text-lg leading-relaxed text-text-secondary">{description}</p>
        </div>
        <div className="prose prose-zinc dark:prose-invert max-w-none max-[1024px]:break-words prose-headings:font-semibold prose-headings:tracking-tight prose-headings:text-text-primary prose-h2:text-xl prose-h2:mt-10 prose-h2:mb-3 prose-p:text-text-secondary prose-p:leading-7 prose-li:text-text-secondary prose-strong:text-text-primary prose-a:text-[var(--accent-text)] prose-a:font-medium prose-a:underline-offset-4">
          {children}
        </div>
      </main>

      <FooterSection />
    </div>
  );
}
