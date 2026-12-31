"use client";

import Link from "next/link";
import { motion } from "framer-motion";
import { ArrowRight } from "lucide-react";
import { TRIAL_DAYS, TRIAL_SEATS } from "@/lib/billing/plans";
import FluidBackdrop from "./FluidBackdrop";

/* The closing call to action, on the same flowing field as the hero. */
export default function ClosingSection() {
  return (
    <section className="px-3 pb-3 sm:px-5 sm:pb-5 bg-canvas">
      <div data-nav-dark className="relative isolate overflow-hidden rounded-[28px] px-5 py-24 text-center text-white sm:py-32">
        <FluidBackdrop className="absolute inset-0 -z-10" seed={3.7} />
        <motion.h2
          initial={{ opacity: 0, y: 24, filter: "blur(8px)" }}
          whileInView={{ opacity: 1, y: 0, filter: "blur(0px)" }}
          viewport={{ once: true, margin: "-80px" }}
          transition={{ duration: 0.9, ease: [0.22, 1, 0.36, 1] }}
          className="lp-h2 mx-auto max-w-3xl text-white"
        >
          Ask your first question in a few minutes
        </motion.h2>
        <p className="mx-auto mt-5 max-w-xl text-base leading-relaxed text-white/75 sm:text-lg">
          Create a workspace, connect one tool and ask Noviant about it. Every answer comes with the sources it used.
        </p>
        <div className="mt-10 flex flex-col items-center justify-center gap-3 sm:flex-row">
          <Link href="/signup" className="lp-btn lp-btn--light group w-full sm:w-auto">
            Start free trial
            <ArrowRight className="size-4 transition-transform duration-200 group-hover:translate-x-0.5" aria-hidden="true" />
          </Link>
          <Link href="/contact" className="lp-btn lp-btn--glass w-full sm:w-auto">
            Talk to us
          </Link>
        </div>
        <p className="mt-5 text-[13px] text-white/60">
          {TRIAL_DAYS}-day Team trial for up to {TRIAL_SEATS} people. No card needed, and Free stays free.
        </p>
      </div>
    </section>
  );
}
