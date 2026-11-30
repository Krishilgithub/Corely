"use client";

import { motion } from "framer-motion";
import Link from "next/link";
import { ArrowRight, Check } from "lucide-react";
import { AuroraBackground, GlowBorder, GradientText } from "@/components/ui/fx";
import { TRIAL_DAYS, TRIAL_SEATS } from "@/lib/billing/plans";
import ProductPreview from "./ProductPreview";
import { ctaArrow, ctaPrimary, ctaSecondary } from "./primitives";
import { LANDING_CONNECTORS } from "./connectors";

const rise = (delay = 0) => ({
  initial: { opacity: 0, y: 14 },
  animate: { opacity: 1, y: 0 },
  transition: { duration: 0.5, delay, ease: "easeOut" as const },
});

export default function HeroSection() {
  return (
    <section className="relative overflow-hidden pt-32 pb-16 lg:pt-40 lg:pb-24 max-[1024px]:pt-28">
      <AuroraBackground variant="both" pattern="lines" intensity="vivid" focus="top" />

      <div className="relative max-w-6xl mx-auto px-6 flex flex-col items-center text-center">
        <motion.div {...rise()}>
          <Link
            href="#features"
            className="group inline-flex max-w-full items-center gap-2 h-8 pl-1 pr-3 rounded-full border border-hairline bg-[color-mix(in_srgb,var(--surface)_80%,transparent)] backdrop-blur-sm shadow-elev-xs text-sm hover:border-border-strong transition-colors duration-150"
          >
            <span className="inline-flex items-center h-6 px-2 rounded-full bg-accent-soft text-accent-text text-xs font-semibold">New</span>
            <span className="truncate font-medium text-text-secondary group-hover:text-text-primary transition-colors">
              Ask Corely from Slack and Microsoft Teams
            </span>
            <ArrowRight className="size-3.5 shrink-0 text-icon-secondary transition-transform duration-200 group-hover:translate-x-0.5" aria-hidden="true" />
          </Link>
        </motion.div>

        <motion.h1
          {...rise(0.05)}
          className="mt-7 max-w-4xl text-[40px] leading-[1.04] sm:text-6xl lg:text-[76px] font-semibold tracking-[-0.035em] text-text-primary [text-wrap:balance]"
        >
          Your company&apos;s knowledge, <GradientText>answered with sources.</GradientText>
        </motion.h1>

        <motion.p {...rise(0.1)} className="mt-6 max-w-2xl text-base sm:text-lg leading-relaxed text-text-secondary [text-wrap:pretty]">
          Corely connects {LANDING_CONNECTORS.length} of the tools your team works in, from Slack and Google Drive to Jira and
          Salesforce, and answers questions with numbered citations to the original. It respects who can see what, and says so when
          it doesn&apos;t know.
        </motion.p>

        <motion.div {...rise(0.15)} className="mt-9 flex flex-col sm:flex-row items-stretch sm:items-center gap-3 w-full sm:w-auto">
          <Link href="/signup" className={ctaPrimary}>
            Start free trial
            <ArrowRight className={ctaArrow} aria-hidden="true" />
          </Link>
          <Link href="/contact" className={ctaSecondary}>
            Talk to us
          </Link>
        </motion.div>

        <motion.ul {...rise(0.2)} className="mt-6 flex flex-wrap justify-center gap-x-5 gap-y-2 text-[13px] text-text-tertiary">
          {[`${TRIAL_DAYS}-day Team trial for up to ${TRIAL_SEATS} people`, "No card needed", "SSO and SCIM on every plan"].map((t) => (
            <li key={t} className="inline-flex items-center gap-1.5">
              <Check className="size-3.5 text-accent-text" aria-hidden="true" />
              {t}
            </li>
          ))}
        </motion.ul>

        {/* Product visual */}
        <motion.div
          initial={{ opacity: 0, y: 24 }}
          animate={{ opacity: 1, y: 0 }}
          transition={{ duration: 0.7, delay: 0.25, ease: "easeOut" }}
          className="relative mt-16 lg:mt-20 w-full max-w-5xl"
        >
          <div className="absolute -inset-x-10 -top-10 bottom-10 rounded-[40px] bg-[radial-gradient(60%_60%_at_50%_30%,var(--accent-wash),transparent_70%)] blur-2xl pointer-events-none" aria-hidden="true" />
          <GlowBorder radius={18} speed={10} halo>
            <ProductPreview />
          </GlowBorder>
          <p className="relative mt-4 text-center text-xs text-text-tertiary">
            Illustration of the Ask Corely screen. Names and content are examples.
          </p>
        </motion.div>
      </div>
    </section>
  );
}
