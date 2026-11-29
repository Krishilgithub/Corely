"use client";

import Link from "next/link";
import { motion } from "framer-motion";
import { ArrowRight } from "lucide-react";
import { ctaArrow, ctaPrimary, ctaSecondary, revealProps } from "./primitives";

export default function CTASection() {
  return (
    <section className="relative py-24 lg:py-32 max-sm:py-16 bg-canvas border-t border-hairline">
      <div className="max-w-6xl mx-auto px-6">
        <div className="relative overflow-hidden rounded-2xl border border-hairline bg-surface px-6 py-16 max-sm:px-5 max-sm:py-12 sm:px-12 lg:py-24">
          {/* Faint grid that fades toward the edges */}
          <div
            className="absolute inset-0 pointer-events-none bg-[linear-gradient(#80808014_1px,transparent_1px),linear-gradient(90deg,#80808014_1px,transparent_1px)] bg-[size:40px_40px] [mask-image:radial-gradient(ellipse_at_center,#000_30%,transparent_75%)]"
            aria-hidden="true"
          />

          <div className="relative z-10 max-w-3xl mx-auto text-center flex flex-col items-center gap-6">
            <motion.h2
              {...revealProps}
              className="text-3xl sm:text-4xl lg:text-5xl font-medium tracking-tight leading-[1.1] text-text-primary"
            >
              Ask your first question <span className="sm:block">in a few minutes.</span>
            </motion.h2>

            <motion.p
              {...revealProps}
              transition={{ ...revealProps.transition, delay: 0.1 }}
              className="text-base sm:text-lg leading-relaxed text-text-secondary max-w-2xl"
            >
              Create a workspace, connect one of your tools, and ask Corely about it. Every answer comes with the sources it used.
            </motion.p>

            <motion.div
              {...revealProps}
              transition={{ ...revealProps.transition, delay: 0.2 }}
              className="w-full sm:w-auto flex flex-col sm:flex-row items-stretch sm:items-center justify-center gap-3 pt-2"
            >
              <Link href="/signup" className={ctaPrimary}>
                Create a workspace
                <ArrowRight className={ctaArrow} aria-hidden="true" />
              </Link>
              <Link href="/contact" className={ctaSecondary}>
                Contact us
              </Link>
            </motion.div>

            <p className="text-sm font-medium text-text-tertiary">
              Free to sign up. Paid plans and billing are not live yet.
            </p>
          </div>
        </div>
      </div>
    </section>
  );
}
