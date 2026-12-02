"use client";

import Link from "next/link";
import { ArrowRight, Check } from "lucide-react";
import { motion } from "framer-motion";
import { PLANS, PLAN_ORDER, TRIAL_DAYS, planLimitLines } from "@/lib/billing/plans";
import { cn } from "@/lib/utils";

/* Plans and prices from lib/billing/plans.ts: the same numbers the app enforces. Full detail on /pricing. */
export default function PricingTeaser() {
  return (
    <section id="pricing" className="relative bg-canvas py-24 lg:py-32 scroll-mt-16">
      <div className="mx-auto max-w-[1320px] px-5">
        <motion.h2
          initial={{ opacity: 0, y: 24 }}
          whileInView={{ opacity: 1, y: 0 }}
          viewport={{ once: true, margin: "-80px" }}
          transition={{ duration: 0.8, ease: [0.22, 1, 0.36, 1] }}
          className="lp-h2 text-center"
        >
          Start free. Pay per seat
          <br className="hidden sm:block" /> when you grow.
        </motion.h2>
        <p className="mx-auto mt-5 max-w-xl text-center text-base leading-relaxed text-text-secondary sm:text-lg">
          Every plan includes every connector, citations, SSO, SCIM and two-factor sign-in.
        </p>

        <div className="mt-14 grid overflow-hidden rounded-3xl border border-hairline bg-surface sm:grid-cols-2 lg:grid-cols-4">
          {PLAN_ORDER.map((id, i) => {
            const plan = PLANS[id];
            const featured = id === "team";
            const price = plan.priceAnnualMonthlyUsd;
            return (
              <motion.div
                key={id}
                initial={{ opacity: 0, y: 16 }}
                whileInView={{ opacity: 1, y: 0 }}
                viewport={{ once: true, margin: "-60px" }}
                transition={{ duration: 0.6, delay: i * 0.06, ease: [0.22, 1, 0.36, 1] }}
                className={cn(
                  "relative flex flex-col p-7 lg:p-8",
                  i > 0 && "border-t border-hairline sm:border-t-0",
                  i % 2 === 1 && "sm:border-l",
                  i >= 2 && "sm:border-t lg:border-t-0",
                  i > 0 && "lg:border-l",
                  "border-hairline",
                  featured && "lp-plan-featured"
                )}
              >
                <div className="flex items-center justify-between gap-2">
                  <h3 className="text-base font-semibold text-text-primary">{plan.name}</h3>
                  {featured && <span className="ui-badge ui-badge--accent">{TRIAL_DAYS}-day trial</span>}
                </div>
                <div className="mt-6 flex items-baseline gap-1.5">
                  {price === null ? (
                    <span className="text-[40px] font-medium leading-none tracking-[-0.03em] text-text-primary">Custom</span>
                  ) : (
                    <>
                      <span className="text-[40px] font-medium leading-none tracking-[-0.03em] tabular-nums text-text-primary">${price}</span>
                      {price > 0 && <span className="text-xs text-text-tertiary">/seat/mo, yearly</span>}
                    </>
                  )}
                </div>
                <p className="mt-3 min-h-10 text-sm text-text-secondary">{plan.tagline}</p>
                <ul className="mt-6 flex flex-col gap-2.5 border-t border-hairline-soft pt-6">
                  {planLimitLines(plan)
                    .slice(0, 4)
                    .map((line) => (
                      <li key={line} className="flex items-start gap-2 text-[13px] text-text-secondary">
                        <Check className="mt-0.5 size-3.5 shrink-0 text-accent-text" aria-hidden="true" />
                        {line}
                      </li>
                    ))}
                </ul>
              </motion.div>
            );
          })}
        </div>

        <div className="mt-8 flex justify-center">
          <Link href="/pricing" className="group inline-flex h-11 items-center gap-1.5 rounded-full px-4 text-sm font-medium text-text-primary hover:bg-surface-hover transition-colors">
            Compare plans and limits
            <ArrowRight className="size-4 transition-transform duration-200 group-hover:translate-x-0.5" aria-hidden="true" />
          </Link>
        </div>
      </div>
    </section>
  );
}
