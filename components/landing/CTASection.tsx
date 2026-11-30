"use client";

import Link from "next/link";
import { motion } from "framer-motion";
import { ArrowRight } from "lucide-react";
import { AuroraBackground, GradientText } from "@/components/ui/fx";
import { TRIAL_DAYS, TRIAL_SEATS } from "@/lib/billing/plans";
import { ctaArrow, ctaPrimary, ctaSecondary, revealProps } from "./primitives";

export default function CTASection() {
  return (
    <section className="relative py-24 lg:py-32 max-sm:py-16 bg-canvas border-t border-hairline">
      <div className="max-w-6xl mx-auto px-6">
        <div className="relative overflow-hidden rounded-[24px] border border-hairline bg-surface px-6 py-16 max-sm:px-5 max-sm:py-12 sm:px-12 lg:py-24">
          <AuroraBackground variant="both" pattern="dots" intensity="vivid" focus="center" />
          <div className="relative max-w-3xl mx-auto text-center flex flex-col items-center gap-6">
            <motion.h2
              {...revealProps}
              className="text-3xl sm:text-[40px] lg:text-[52px] font-semibold tracking-[-0.03em] leading-[1.1] text-text-primary [text-wrap:balance]"
            >
              Ask your first question <GradientText>in a few minutes.</GradientText>
            </motion.h2>
            <motion.p
              {...revealProps}
              transition={{ ...revealProps.transition, delay: 0.08 }}
              className="text-base sm:text-lg leading-relaxed text-text-secondary max-w-2xl"
            >
              Create a workspace, connect one tool and ask Corely about it. Every answer comes with the sources it used.
            </motion.p>
            <motion.div
              {...revealProps}
              transition={{ ...revealProps.transition, delay: 0.16 }}
              className="w-full sm:w-auto flex flex-col sm:flex-row items-stretch sm:items-center justify-center gap-3 pt-2"
            >
              <Link href="/signup" className={ctaPrimary}>
                Start free trial
                <ArrowRight className={ctaArrow} aria-hidden="true" />
              </Link>
              <Link href="/contact" className={ctaSecondary}>
                Talk to us
              </Link>
            </motion.div>
            <p className="text-sm font-medium text-text-tertiary">
              {TRIAL_DAYS}-day Team trial for up to {TRIAL_SEATS} people. No card needed, and Free stays free.
            </p>
          </div>
        </div>
      </div>
    </section>
  );
}
