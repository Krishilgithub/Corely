"use client";

import { MotionConfig } from "framer-motion";
import LandingNavbar from "../components/landing/LandingNavbar";
import Hero from "../components/landing/Hero";
import ModesSection from "../components/landing/ModesSection";
import TeamsWall from "../components/landing/TeamsWall";
import ConnectorBurst from "../components/landing/ConnectorBurst";
import ControlSection from "../components/landing/ControlSection";
import PricingTeaser from "../components/landing/PricingTeaser";
import FaqSection from "../components/landing/FaqSection";
import ClosingSection from "../components/landing/ClosingSection";
import FooterSection from "../components/landing/FooterSection";
import "../components/landing/landing.css";

export default function LandingPage() {
  return (
    // reducedMotion="user": entrance and swap animations are skipped for people who ask for less motion.
    <MotionConfig reducedMotion="user">
      <div className="bg-canvas text-text-primary min-h-screen w-full overflow-x-clip selection:bg-[var(--accent-soft)]">
        <LandingNavbar />
        <main>
          <Hero />
          <ModesSection />
          <TeamsWall />
          <ConnectorBurst />
          <ControlSection />
          <PricingTeaser />
          <FaqSection />
          <ClosingSection />
        </main>
        <FooterSection />
      </div>
    </MotionConfig>
  );
}
