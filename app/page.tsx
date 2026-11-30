"use client";

import HeroSection from "../components/landing/HeroSection";
import IntegrationSection from "../components/landing/IntegrationSection";
import FeaturesSection from "../components/landing/FeaturesSection";
import HowItWorksSection from "../components/landing/HowItWorksSection";
import SecuritySection from "../components/landing/SecuritySection";
import PricingTeaser from "../components/landing/PricingTeaser";
import CTASection from "../components/landing/CTASection";
import FooterSection from "../components/landing/FooterSection";
import LandingNavbar from "../components/landing/LandingNavbar";
import { MotionConfig } from "framer-motion";
import "../components/landing/landing.css";

export default function LandingPage() {
  return (
    // reducedMotion="user": the fade and rise-in animations are skipped for people who ask for less motion.
    <MotionConfig reducedMotion="user">
      <div className="bg-canvas text-text-primary min-h-screen w-full overflow-x-clip selection:bg-[var(--accent-soft)]">
        <LandingNavbar />
        <main>
          <HeroSection />
          <IntegrationSection />
          <FeaturesSection />
          <HowItWorksSection />
          <SecuritySection />
          <PricingTeaser />
          <CTASection />
        </main>
        <FooterSection />
      </div>
    </MotionConfig>
  );
}
