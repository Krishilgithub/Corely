"use client";

import Image from "next/image";
import React from "react";
import CorelyLogo from "@/components/icons/corely-logo";
import { SiGithub } from "react-icons/si";
import { SectionHeader } from "./primitives";
import { LIVE_CONNECTORS, PLANNED_CONNECTORS } from "./site";

/* Orbit visual: the six live connectors plus manual file upload. Decorative only. */
const APP_ICONS: { icon: string | React.ReactNode; name: string; radius: number; duration: number; delay: number }[] = [
  { icon: "/slack.png", name: "Slack", radius: 150, duration: 25, delay: 0 },
  { icon: "/drive.png", name: "Google Drive", radius: 150, duration: 25, delay: 12.5 },

  { icon: "/linear.png", name: "Linear", radius: 250, duration: 35, delay: 5 },
  { icon: "/notion.png", name: "Notion", radius: 250, duration: 35, delay: 22.5 },

  { icon: "/gmail.png", name: "Gmail", radius: 350, duration: 45, delay: 0 },
  { icon: <SiGithub />, name: "GitHub", radius: 350, duration: 45, delay: 15 },
  { icon: "/file.svg", name: "PDF and Word upload", radius: 350, duration: 45, delay: 30 },
];

export default function IntegrationSection() {
  return (
    <section id="integrations" className="relative py-24 lg:py-32 max-sm:py-16 bg-canvas overflow-hidden border-t border-hairline scroll-mt-24">
      <div className="max-w-6xl mx-auto px-6">
        <SectionHeader
          eyebrow="Integrations"
          title="Six tools today. More planned."
          description="Connect Notion, Google Drive, Gmail, GitHub, Slack and Linear by signing in with each tool, or upload PDF and Word files. Corely only reads from your tools; it never writes back."
          className="mb-8 lg:mb-12"
        />
      </div>

      {/* Orbit: fades out at the edges, scales down on small screens */}
      <div
        className="relative w-full h-[360px] sm:h-[520px] md:h-[640px] flex items-center justify-center overflow-hidden [mask-image:radial-gradient(ellipse_at_center,#000_45%,transparent_72%)]"
        aria-hidden="true"
      >
        <div className="relative w-[760px] h-[760px] shrink-0 flex items-center justify-center scale-[0.55] sm:scale-75 md:scale-100">
          {/* Orbital rings */}
          <div className="absolute w-[300px] h-[300px] rounded-full border border-dashed border-border-strong" />
          <div className="absolute w-[500px] h-[500px] rounded-full border border-dashed border-hairline" />
          <div className="absolute w-[700px] h-[700px] rounded-full border border-dashed border-hairline" />

          {/* Central Corely mark */}
          <div className="absolute z-20 flex items-center justify-center size-28 rounded-3xl border border-hairline bg-surface shadow-[0_0_0_10px_var(--accent-wash)]">
            <div className="flex items-center justify-center size-16 rounded-2xl border border-hairline bg-surface-secondary text-text-primary">
              <CorelyLogo size={36} />
            </div>
          </div>

          {/* Orbiting apps */}
          <div className="absolute inset-0 flex items-center justify-center pointer-events-none">
            {APP_ICONS.map((app, i) => (
              <div
                key={i}
                className="landing-orbit absolute left-1/2 top-1/2"
                style={{
                  width: `${app.radius * 2}px`,
                  height: `${app.radius * 2}px`,
                  marginLeft: `-${app.radius}px`,
                  marginTop: `-${app.radius}px`,
                  animationDuration: `${app.duration}s`,
                  animationDelay: `-${app.delay}s`,
                }}
              >
                {/* The tile spins the other way so it stays upright */}
                <div
                  className="landing-orbit-counter group absolute top-0 left-1/2 -ml-7 -mt-7 size-14 rounded-2xl border border-hairline bg-white shadow-2xs flex items-center justify-center pointer-events-auto text-neutral-900 transition-colors duration-200 hover:border-border-strong"
                  style={{
                    animationDuration: `${app.duration}s`,
                    animationDelay: `-${app.delay}s`,
                  }}
                >
                  {typeof app.icon === "string" ? (
                    <div className="relative size-6">
                      <Image
                        src={app.icon}
                        alt=""
                        fill
                        className="object-contain grayscale opacity-80 transition duration-200 group-hover:grayscale-0 group-hover:opacity-100"
                      />
                    </div>
                  ) : (
                    <span className="text-2xl opacity-80 transition duration-200 group-hover:opacity-100">{app.icon}</span>
                  )}

                  {/* Tooltip */}
                  <div className="absolute top-full mt-2 px-2 py-1 rounded-md border border-hairline bg-surface text-xs font-semibold text-text-primary shadow-[var(--shadow-popover)] whitespace-nowrap pointer-events-none opacity-0 group-hover:opacity-100 transition-opacity duration-150">
                    {app.name}
                  </div>
                </div>
              </div>
            ))}
          </div>
        </div>
      </div>

      {/* The same information as text: what works today, and what is only planned */}
      <div className="relative max-w-6xl mx-auto px-6 mt-4 grid gap-4 md:grid-cols-2">
        <div className="rounded-2xl border border-hairline bg-surface p-6">
          <h3 className="text-sm font-semibold text-text-primary mb-3">Available now</h3>
          <ul className="flex flex-wrap gap-2">
            {[...LIVE_CONNECTORS, "PDF and Word upload"].map((name) => (
              <li key={name} className="ui-badge ui-badge--success">
                {name}
              </li>
            ))}
          </ul>
        </div>
        <div className="rounded-2xl border border-dashed border-hairline bg-surface p-6">
          <h3 className="text-sm font-semibold text-text-primary mb-1">Planned</h3>
          <p className="text-sm text-text-secondary mb-3">Not available yet, and not scheduled for a specific date.</p>
          <ul className="flex flex-wrap gap-2">
            {PLANNED_CONNECTORS.map((name) => (
              <li key={name} className="ui-badge">
                {name}
              </li>
            ))}
          </ul>
        </div>
      </div>
    </section>
  );
}
