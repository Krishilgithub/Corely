"use client";

import Link from "next/link";
import { motion } from "framer-motion";
import { ArrowRight } from "lucide-react";
import { AuroraBackground, GradientText } from "@/components/ui/fx";
import { TRIAL_DAYS, TRIAL_SEATS } from "@/lib/billing/plans";
import Particles from "@/components/ui/reactbits/Particles";
import StarBorder from "@/components/ui/reactbits/StarBorder";
import { useIsDark, useThemeColors } from "@/components/ui/reactbits/use-theme-colors";
import { ctaArrow, ctaPrimary, revealProps } from "./primitives";

export default function CTASection() {
  const dark = useIsDark();
  const c = useThemeColors(
    { brand: "--brand", alt: "--brand-alt", soft: "--brand-300", track: "--hairline" },
    { brand: "#6D28D9", alt: "#0EA5E9", soft: "#C4B7FF", track: "#E7E7EA" }
  );
  return (
    <section className="relative py-24 lg:py-32 max-sm:py-16 bg-canvas border-t border-hairline">
      <div className="max-w-6xl mx-auto px-6">
        <div className="relative overflow-hidden rounded-[24px] border border-hairline bg-surface px-6 py-16 max-sm:px-5 max-sm:py-12 sm:px-12 lg:py-24">
          <AuroraBackground variant="both" pattern="dots" intensity="vivid" focus="center" />
          {/* Slow brand-coloured particles that drift away from the pointer (React Bits Particles, WebGL). */}
          <Particles
            particleColors={[c.brand, c.alt, c.soft]}
            particleCount={140}
            particleSpread={12}
            speed={0.06}
            particleBaseSize={70}
            alphaParticles
            moveParticlesOnHover
            hoverEffect="repel"
            clickBurst={false}
            lightMode={!dark}
            opacity={dark ? 0.8 : 0.55}
            className="!absolute inset-0 pointer-events-none"
          />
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
              {/* A point of light runs around the border (React Bits StarBorder). */}
              <StarBorder
                as={Link}
                href="/contact"
                theme={dark ? "dark" : "light"}
                color={c.brand}
                radius={6}
                duration={5}
                backgroundColor="var(--surface)"
                textColor="var(--text-primary)"
                borderColor={c.track}
                className="h-11 !py-0 px-5 text-sm !font-semibold max-[1024px]:h-12 max-[1024px]:text-base"
              >
                Talk to us
              </StarBorder>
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
