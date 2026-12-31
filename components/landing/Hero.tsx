"use client";

import Link from "next/link";
import { motion } from "framer-motion";
import { ArrowRight, ChevronsDown } from "lucide-react";
import CorelyLogo from "@/components/icons/corely-logo";
import { TRIAL_DAYS } from "@/lib/billing/plans";
import FluidBackdrop from "./FluidBackdrop";

const ease = [0.22, 1, 0.36, 1] as const;

/* One word of the headline: rises out of a blur, one after another. */
function Word({ children, i }: { children: string; i: number }) {
  return (
    <motion.span
      className="inline-block"
      initial={{ opacity: 0, y: 18, filter: "blur(10px)" }}
      animate={{ opacity: 1, y: 0, filter: "blur(0px)" }}
      transition={{ duration: 0.9, delay: 0.15 + i * 0.06, ease }}
    >
      {children}
    </motion.span>
  );
}

const LINE_1 = ["Your", "company's", "knowledge,"];
const LINE_2 = ["answered", "with", "sources."];

/*
 * Full-screen hero: a flowing violet field, the wordmark, one large headline, two short lines and one
 * primary action. Everything else waits further down the page.
 */
export default function Hero() {
  return (
    <section id="top" data-hero className="lp-hero relative isolate flex min-h-[100svh] flex-col items-center justify-center overflow-hidden px-5 text-center text-white">
      <FluidBackdrop className="absolute inset-0 -z-10" />

      <motion.div
        initial={{ opacity: 0, scale: 0.94 }}
        animate={{ opacity: 1, scale: 1 }}
        transition={{ duration: 0.8, ease }}
        className="lp-on-dark flex items-center gap-3"
      >
        <CorelyLogo size={34} />
        <span className="text-[34px] font-semibold tracking-[-0.03em]">Noviant</span>
      </motion.div>

      <h1 className="mt-8 max-w-[15ch] text-[44px] leading-[1.02] font-medium tracking-[-0.035em] sm:max-w-none sm:text-[64px] lg:text-[84px] [text-wrap:balance]">
        <span className="flex flex-wrap justify-center gap-x-[0.24em]">
          {LINE_1.map((w, i) => (
            <Word key={w} i={i}>{w}</Word>
          ))}
        </span>
        <span className="flex flex-wrap justify-center gap-x-[0.24em]">
          {LINE_2.map((w, i) => (
            <Word key={w} i={i + LINE_1.length}>{w}</Word>
          ))}
        </span>
      </h1>

      <motion.p
        initial={{ opacity: 0, y: 10 }}
        animate={{ opacity: 1, y: 0 }}
        transition={{ duration: 0.8, delay: 0.7, ease }}
        className="mt-7 max-w-2xl text-[17px] leading-relaxed text-white/80 sm:text-xl"
      >
        Connected to the tools your team works in.
        <br className="hidden sm:block" /> Every answer cites the original, and only uses what you can open.
      </motion.p>

      <motion.div
        initial={{ opacity: 0, y: 10 }}
        animate={{ opacity: 1, y: 0 }}
        transition={{ duration: 0.8, delay: 0.85, ease }}
        className="mt-10 flex w-full flex-col items-center gap-3 sm:w-auto sm:flex-row"
      >
        <Link href="/signup" className="lp-btn lp-btn--light group w-full sm:w-auto">
          Start free trial
          <ArrowRight className="size-4 transition-transform duration-200 group-hover:translate-x-0.5" aria-hidden="true" />
        </Link>
        <Link href="/contact" className="lp-btn lp-btn--glass w-full sm:w-auto">
          Talk to us
        </Link>
      </motion.div>
      <motion.p
        initial={{ opacity: 0 }}
        animate={{ opacity: 1 }}
        transition={{ duration: 0.8, delay: 1 }}
        className="mt-5 text-[13px] text-white/60"
      >
        {TRIAL_DAYS}-day Team trial. No card needed.
      </motion.p>

      <a
        href="#modes"
        aria-label="Scroll to the product"
        className="lp-scroll-cue absolute bottom-7 left-1/2 -translate-x-1/2 inline-flex size-11 items-center justify-center rounded-full text-white/70 hover:text-white"
      >
        <ChevronsDown className="size-5" aria-hidden="true" />
      </a>
    </section>
  );
}
