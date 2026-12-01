"use client";

import { motion } from "framer-motion";
import Link from "next/link";
import { ArrowRight, Check } from "lucide-react";
import { AuroraBackground, GlowBorder } from "@/components/ui/fx";
import { TRIAL_DAYS, TRIAL_SEATS } from "@/lib/billing/plans";
import ProductPreview from "./ProductPreview";
import { ctaArrow, ctaPrimary, ctaSecondary } from "./primitives";
import { ConnectorMark, LANDING_CONNECTORS } from "./connectors";
import BlurText from "@/components/ui/reactbits/BlurText";
import ShinyText from "@/components/ui/reactbits/ShinyText";
import Magnet from "@/components/ui/reactbits/Magnet";
import LogoLoop, { type LogoItem } from "@/components/ui/reactbits/LogoLoop";
import { useThemeColors } from "@/components/ui/reactbits/use-theme-colors";

const rise = (delay = 0) => ({
  initial: { opacity: 0, y: 14 },
  animate: { opacity: 1, y: 0 },
  transition: { duration: 0.5, delay, ease: "easeOut" as const },
});

/* Every connector a workspace can connect, as marks for the "Works with" loop. */
const LOOP_LOGOS: LogoItem[] = LANDING_CONNECTORS.map((c) => ({
  node: <ConnectorMark type={c.type} name={c.name} size={20} tileSize={40} />,
  title: c.name,
  ariaLabel: c.name,
}));

export default function HeroSection() {
  const shine = useThemeColors({ base: "--text-secondary", bright: "--brand-text" }, { base: "#525252", bright: "#6D28D9" });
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
            <ShinyText
              text="Ask Corely from Slack and Microsoft Teams"
              color={shine.base}
              shineColor={shine.bright}
              speed={2.6}
              delay={2.4}
              className="truncate font-medium"
            />
            <ArrowRight className="size-3.5 shrink-0 text-icon-secondary transition-transform duration-200 group-hover:translate-x-0.5" aria-hidden="true" />
          </Link>
        </motion.div>

        {/* Each word sharpens in from a blur (React Bits BlurText); the second line keeps the brand gradient. */}
        <h1 className="mt-7 max-w-5xl text-[40px] leading-[1.04] sm:text-6xl lg:text-[76px] font-semibold tracking-[-0.035em] text-text-primary">
          <BlurText as="span" text="Your company's knowledge," trigger="load" delay={70} blur={12} distance={28} className="justify-center" />
          <BlurText
            as="span"
            text="answered with sources."
            trigger="load"
            delay={70}
            blur={12}
            distance={28}
            className="justify-center"
            pieceClassName="fx-gradient-text pb-[0.08em]"
          />
        </h1>

        <motion.p {...rise(0.1)} className="mt-6 max-w-2xl text-base sm:text-lg leading-relaxed text-text-secondary [text-wrap:pretty]">
          Corely connects {LANDING_CONNECTORS.length} of the tools your team works in, from Slack and Google Drive to Jira and
          Salesforce, and answers questions with numbered citations to the original. It respects who can see what, and says so when
          it doesn&apos;t know.
        </motion.p>

        <motion.div {...rise(0.15)} className="mt-9 flex flex-col sm:flex-row items-stretch sm:items-center gap-3 w-full sm:w-auto">
          <Magnet padding={60} magnetStrength={6} wrapperClassName="max-sm:!block" innerClassName="max-sm:!block">
            <Link href="/signup" className={`${ctaPrimary} w-full`}>
              Start free trial
              <ArrowRight className={ctaArrow} aria-hidden="true" />
            </Link>
          </Magnet>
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

        {/* Every connector, on a slow loop that pauses on hover (React Bits LogoLoop). */}
        <motion.div {...rise(0.25)} className="mt-12 w-full max-w-4xl">
          <p className="text-xs font-semibold uppercase tracking-[0.12em] text-text-tertiary">
            Works with {LANDING_CONNECTORS.length} tools your team already uses
          </p>
          <LogoLoop
            logos={LOOP_LOGOS}
            speed={40}
            logoHeight={40}
            gap={28}
            pauseOnHover
            scaleOnHover
            fadeOut
            labels="hover"
            ariaLabel="Tools Corely connects to"
            className="mt-1"
          />
        </motion.div>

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
