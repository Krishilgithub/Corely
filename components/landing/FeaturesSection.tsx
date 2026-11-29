"use client";

import React from "react";
import Image from "next/image";
import { motion } from "framer-motion";
import { Database, Shield, Quote, ShieldCheck, BrainCircuit } from "lucide-react";
import { SiGithub } from "react-icons/si";
import { cn } from "../../lib/utils";
import { IconTile, SectionHeader, revealProps } from "./primitives";

/* The six connectors available today. GitHub has no PNG in /public, so it uses its icon. */
const CONNECTORS: { name: string; src?: string; icon?: React.ReactNode }[] = [
  { name: "Notion", src: "/notion.png" },
  { name: "Slack", src: "/slack.png" },
  { name: "Google Drive", src: "/drive.png" },
  { name: "Gmail", src: "/gmail.png" },
  { name: "GitHub", icon: <SiGithub /> },
  { name: "Linear", src: "/linear.png" },
];

/* Visual for the large card: connector logos and two stacked result cards. */
function KnowledgeGraphVisual() {
  return (
    <div className="relative mt-8 flex flex-col gap-6 md:absolute md:mt-0 md:right-8 md:bottom-8 md:w-[46%] md:max-w-[340px]" aria-hidden="true">
      <div className="flex flex-wrap gap-3">
        {CONNECTORS.map((connector, i) => (
          <motion.div
            key={connector.name}
            initial={{ opacity: 0, y: 10 }}
            whileInView={{ opacity: 1, y: 0 }}
            viewport={{ once: true }}
            transition={{ delay: 0.3 + i * 0.08, duration: 0.4, ease: "easeOut" }}
            className="group/logo size-11 rounded-xl border border-hairline bg-white shadow-2xs flex items-center justify-center p-2.5 text-neutral-900"
          >
            {connector.src ? (
              <Image
                src={connector.src}
                alt={connector.name}
                width={24}
                height={24}
                className="w-full h-full object-contain grayscale opacity-80 transition duration-200 group-hover/logo:grayscale-0 group-hover/logo:opacity-100"
              />
            ) : (
              <span className="text-xl opacity-80 transition duration-200 group-hover/logo:opacity-100">{connector.icon}</span>
            )}
          </motion.div>
        ))}
      </div>

      <div className="flex flex-col gap-3">
        <div className="rounded-xl border border-hairline bg-surface-secondary p-4 flex gap-3">
          <span className="size-9 shrink-0 rounded-lg border border-hairline bg-surface flex items-center justify-center text-icon-secondary">
            <Database className="size-4" />
          </span>
          <div className="flex-1 flex flex-col gap-2 justify-center">
            <div className="h-2.5 w-1/3 rounded-full bg-border-strong" />
            <div className="h-2 w-full rounded-full bg-hairline" />
            <div className="h-2 w-5/6 rounded-full bg-hairline" />
          </div>
        </div>

        <div className="relative rounded-xl border border-border-strong bg-surface p-4 flex gap-3 shadow-sm">
          <span className="ui-badge ui-badge--accent absolute -top-3 right-4">Cited source</span>
          <span className="size-9 shrink-0 rounded-lg border border-hairline bg-surface-secondary flex items-center justify-center text-icon-primary">
            <BrainCircuit className="size-4" />
          </span>
          <div className="flex-1 flex flex-col gap-2">
            <div className="h-2.5 w-1/2 rounded-full bg-text-secondary" />
            <div className="h-2 w-full rounded-full bg-hairline" />
            <div className="h-2 w-full rounded-full bg-hairline" />
            <div className="h-2 w-2/3 rounded-full bg-hairline" />
          </div>
        </div>
      </div>
    </div>
  );
}

interface FeatureItem {
  id?: string;
  title: string;
  description: string;
  icon: React.ReactElement;
  className: string;
  inverse?: boolean;
  visual?: React.ReactNode;
}

const features: FeatureItem[] = [
  {
    title: "One index across your tools",
    description:
      "Corely indexes Notion, Google Drive, Gmail, GitHub, Slack and Linear, plus the PDF and Word files you upload, into one searchable knowledge base. One question can draw on all of them.",
    icon: <Database />,
    className: "md:col-span-2 md:row-span-2 md:min-h-[420px]",
    visual: <KnowledgeGraphVisual />,
  },
  {
    title: "Citations you can check",
    description: "Every answer lists numbered sources, each with a freshness label and a link to the original where one exists.",
    icon: <Quote />,
    className: "md:col-span-1",
  },
  {
    title: "Grounded, not guessed",
    description: "Answers come only from your connected content. If nothing relevant is found, Corely says so.",
    icon: <ShieldCheck />,
    className: "md:col-span-1",
  },
  {
    id: "security",
    title: "Security, stated plainly",
    description:
      "OAuth tokens for connected tools are encrypted at rest with AES. Roles control what each workspace member can do. We don't train models on your content. Corely has not completed a SOC 2 audit, and SSO is on the roadmap.",
    icon: <Shield />,
    className: "md:col-span-3",
    inverse: true,
  },
];

const FeatureCard = ({ feature, index }: { feature: FeatureItem; index: number }) => {
  const inverse = feature.inverse;

  return (
    <motion.div
      id={feature.id}
      {...revealProps}
      transition={{ ...revealProps.transition, delay: index * 0.08 }}
      className={cn(
        "relative overflow-hidden rounded-2xl border p-6 lg:p-8 transition-colors duration-200 scroll-mt-28",
        inverse
          ? "bg-text-primary text-text-inverse border-text-primary"
          : "bg-surface border-hairline hover:border-border-strong",
        feature.className
      )}
    >
      {inverse && (
        <div
          className="absolute inset-0 pointer-events-none opacity-[0.08] bg-[linear-gradient(currentColor_1px,transparent_1px),linear-gradient(90deg,currentColor_1px,transparent_1px)] bg-[size:24px_24px] [mask-image:linear-gradient(to_left,#000,transparent_70%)]"
          aria-hidden="true"
        />
      )}

      <div className={cn("relative z-10 flex flex-col gap-5", feature.visual && "md:max-w-[48%]")}>
        {inverse ? (
          <span className="size-10 shrink-0 inline-flex items-center justify-center rounded-lg border border-[color-mix(in_srgb,var(--text-inverse)_20%,transparent)] [&_svg]:size-5">
            {feature.icon}
          </span>
        ) : (
          <IconTile>{feature.icon}</IconTile>
        )}
        <div className="flex flex-col gap-2">
          <h3 className={cn("text-xl font-semibold tracking-tight", !inverse && "text-text-primary")}>{feature.title}</h3>
          <p className={cn("text-sm sm:text-base leading-relaxed", inverse ? "opacity-80 max-w-2xl" : "text-text-secondary max-w-md")}>
            {feature.description}
          </p>
        </div>
      </div>

      {feature.visual}
    </motion.div>
  );
};

export default function FeaturesSection() {
  return (
    <section id="features" className="relative py-24 lg:py-32 max-sm:py-16 bg-surface border-t border-hairline scroll-mt-24">
      <div className="max-w-6xl mx-auto px-6">
        <SectionHeader
          eyebrow="The product"
          title={
            <>
              Answers you can <span className="block">trace to the source.</span>
            </>
          }
          description="Every answer shows where it came from and how recent its sources are, so your team can trust it or check it."
          className="mb-14 lg:mb-16"
        />

        <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
          {features.map((feature, i) => (
            <FeatureCard key={feature.title} feature={feature} index={i} />
          ))}
        </div>
      </div>
    </section>
  );
}
