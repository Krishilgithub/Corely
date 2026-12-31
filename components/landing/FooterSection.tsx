"use client";

import React from "react";
import Link from "next/link";
import CorelyLogo from "@/components/icons/corely-logo";
import { CONTACT_EMAIL } from "./site";
import { ConnectorMark, LANDING_CONNECTORS } from "./connectors";

/* Connector marks scattered over the curve of a globe behind the big wordmark (percent positions). */
const GLOBE = LANDING_CONNECTORS.map((c, i) => {
  const n = LANDING_CONNECTORS.length;
  const t = (i + 0.5) / n;
  const row = i % 2;
  const a = Math.PI * (1.08 + t * 0.84);
  const r = row ? 0.86 : 1;
  return { ...c, x: Math.round((50 + Math.cos(a) * 46 * r) * 100) / 100, y: Math.round((100 + Math.sin(a) * 80 * r) * 100) / 100 };
});

/* On phones each link is a 44px tall row, so it is easy to tap; the list gap shrinks to match. */
const linkClass =
  "text-sm text-text-secondary hover:text-text-primary transition-colors duration-150 max-[1024px]:inline-flex max-[1024px]:items-center max-[1024px]:min-h-11 max-[1024px]:text-[15px] active:text-text-primary";
const listClass = "flex flex-col gap-3 max-[1024px]:gap-0 max-[1024px]:-my-2.5";

export default function FooterSection() {
  return (
    <footer className="relative overflow-hidden bg-canvas border-t border-hairline pt-16 max-[1024px]:pt-12">
      <div className="max-w-[1320px] mx-auto px-5 max-[1024px]:px-[max(1.25rem,env(safe-area-inset-left))]">
        <div className="grid grid-cols-2 md:grid-cols-5 gap-10 mb-14 max-md:gap-x-6 max-md:gap-y-12 max-md:mb-10">
          {/* Brand column */}
          <div className="col-span-2">
            <div className="flex items-center gap-2.5 mb-5 text-text-primary">
              <CorelyLogo size={24} />
              <span className="text-lg font-bold tracking-tight">Noviant</span>
            </div>
            <p className="text-sm leading-relaxed text-text-secondary max-w-sm mb-4">
              Noviant connects your team&apos;s tools and answers questions about them, with citations to the source.
            </p>
            <p className="text-sm text-text-secondary">
              Contact: <a href={`mailto:${CONTACT_EMAIL}`} className="font-medium text-text-primary underline-offset-4 hover:underline max-[1024px]:inline-block max-[1024px]:py-2.5">{CONTACT_EMAIL}</a>
            </p>
          </div>

          {/* Link columns */}
          <div>
            <h3 className="text-xs font-semibold uppercase tracking-[0.12em] text-text-tertiary mb-4">Product</h3>
            <ul className={listClass}>
              <li><Link href="/#modes" className={linkClass}>Features</Link></li>
              <li><Link href="/#integrations" className={linkClass}>Integrations</Link></li>
              <li><Link href="/pricing" className={linkClass}>Pricing</Link></li>
              <li><Link href="/changelog" className={linkClass}>Changelog</Link></li>
              <li><Link href="/#security" className={linkClass}>Security</Link></li>
            </ul>
          </div>

          <div>
            <h3 className="text-xs font-semibold uppercase tracking-[0.12em] text-text-tertiary mb-4">Company</h3>
            <ul className={listClass}>
              <li><Link href="/about" className={linkClass}>About Us</Link></li>
              <li><Link href="/careers" className={linkClass}>Careers</Link></li>
              <li><Link href="/blog" className={linkClass}>Blog</Link></li>
              <li><Link href="/contact" className={linkClass}>Contact</Link></li>
            </ul>
          </div>

          <div>
            <h3 className="text-xs font-semibold uppercase tracking-[0.12em] text-text-tertiary mb-4">Legal</h3>
            <ul className={listClass}>
              <li><Link href="/privacy" className={linkClass}>Privacy Policy</Link></li>
              <li><Link href="/terms" className={linkClass}>Terms of Service</Link></li>
              <li><Link href="/cookie" className={linkClass}>Cookie Policy</Link></li>
              <li><Link href="/dpa" className={linkClass}>DPA</Link></li>
            </ul>
          </div>
        </div>

        <div className="pt-8 border-t border-hairline">
          <p className="text-sm text-text-tertiary">
            © {new Date().getFullYear()} Noviant. All rights reserved.
          </p>
        </div>
      </div>

      {/* The wordmark, rising over a globe of the tools Noviant connects to */}
      <div className="lp-globe relative mx-auto mt-4 h-[180px] max-w-[1320px] overflow-hidden sm:h-[300px]" aria-hidden="true">
        <svg className="absolute inset-0 size-full" viewBox="0 0 100 100" preserveAspectRatio="none">
          {[1, 0.86, 0.72].map((r) => (
            <ellipse key={r} cx="50" cy="100" rx={46 * r} ry={80 * r} className="lp-globe__line" />
          ))}
          {[0.22, 0.5, 0.76].map((k) => (
            <ellipse key={k} cx="50" cy="100" rx={46 * k} ry={80} className="lp-globe__line" />
          ))}
          <line x1="50" y1="20" x2="50" y2="100" className="lp-globe__line" />
        </svg>
        {GLOBE.map((c) => (
          <span key={c.type} className="absolute -translate-x-1/2 -translate-y-1/2 opacity-60 grayscale-[0.4]" style={{ left: `${c.x}%`, top: `${c.y}%` }}>
            <ConnectorMark type={c.type} name={c.name} size={13} tileSize={26} />
          </span>
        ))}
        <span className="lp-globe__word">Noviant</span>
      </div>
    </footer>
  );
}
