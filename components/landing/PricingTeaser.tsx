"use client";

import Link from "next/link";
import { ArrowRight, Check } from "lucide-react";
import { motion } from "framer-motion";
import { PLANS, PLAN_ORDER, planLimitLines } from "@/lib/billing/plans";
import { cn } from "@/lib/utils";
import GlareHover from "@/components/ui/reactbits/GlareHover";
import { SectionHeader, ctaArrow, revealProps } from "./primitives";

/* Plans and prices from lib/billing/plans.ts: the same numbers the app enforces. Full detail on /pricing. */
export default function PricingTeaser() {
  return (
    <section id="pricing" className="relative py-24 lg:py-32 max-sm:py-16 border-t border-hairline bg-surface scroll-mt-24">
      <div className="max-w-6xl mx-auto px-6">
        <SectionHeader
          eyebrow="Pricing"
          title="Start free. Pay per seat when you grow."
          description="Every plan includes every connector, citations, SSO, SCIM and two-factor sign-in."
          className="mb-12 lg:mb-14"
        />
        <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
          {PLAN_ORDER.map((id, i) => {
            const plan = PLANS[id];
            const featured = id === "team";
            const price = plan.priceAnnualMonthlyUsd;
            return (
              <motion.div key={id} {...revealProps} transition={{ ...revealProps.transition, delay: i * 0.05 }} className="flex">
                {/* A soft brand glare sweeps across the card on hover (React Bits GlareHover). */}
                <GlareHover
                  width="100%"
                  borderRadius="16px"
                  glareColor="var(--brand-300)"
                  glareOpacity={0.28}
                  glareSize={180}
                  blendMode="normal"
                  className="!grid !place-items-stretch"
                >
                  <div
                    className={cn(
                      "relative flex h-full flex-col rounded-2xl border bg-surface p-6",
                      featured ? "border-accent-border shadow-[inset_0_0_0_3px_var(--accent-wash)]" : "border-hairline"
                    )}
                  >
                    {featured && <span className="ui-badge ui-badge--accent absolute top-5 right-5">Free trial</span>}
                    <h3 className="text-base font-semibold text-text-primary">{plan.name}</h3>
                    <div className="mt-3 flex items-baseline gap-1">
                      {price === null ? (
                        <span className="text-3xl font-semibold tracking-tight text-text-primary">Custom</span>
                      ) : (
                        <>
                          <span className="text-3xl font-semibold tracking-tight tabular-nums text-text-primary">${price}</span>
                          {price > 0 && <span className="text-xs font-medium text-text-tertiary">/seat/mo, yearly</span>}
                        </>
                      )}
                    </div>
                    <p className="mt-2 text-sm text-text-secondary min-h-10">{plan.tagline}</p>
                    <ul className="mt-5 flex flex-col gap-2.5">
                      {planLimitLines(plan)
                        .slice(0, 3)
                        .map((line) => (
                          <li key={line} className="flex items-start gap-2 text-[13px] text-text-secondary">
                            <Check className="mt-0.5 size-3.5 shrink-0 text-accent-text" aria-hidden="true" />
                            {line}
                          </li>
                        ))}
                    </ul>
                  </div>
                </GlareHover>
              </motion.div>
            );
          })}
        </div>
        <div className="mt-8 flex justify-center">
          <Link href="/pricing" className="group inline-flex items-center gap-1.5 h-11 px-3 rounded-md text-sm font-semibold text-accent-text hover:bg-accent-soft transition-colors">
            Compare plans and limits
            <ArrowRight className={ctaArrow} aria-hidden="true" />
          </Link>
        </div>
      </div>
    </section>
  );
}
