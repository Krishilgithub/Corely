"use client";

/*
 * ScrollHighlight from uibrik (https://uibrik.com, free for commercial use), copied in. Changed to
 * follow the page scroll (the original scrolls its own box) and to take any element and class.
 *
 * Reading, scrubbed by scroll: each word lights up as the paragraph scrolls past the middle of the
 * screen. With reduced motion every word shows at full strength.
 */

import { motion, useReducedMotion, useScroll, useTransform, type MotionValue } from "framer-motion";
import { useRef } from "react";
import { cn } from "@/lib/utils";

export function ScrollHighlight({ text, dim = 0.18, className }: { text: string; /** Opacity of words not yet reached. */ dim?: number; className?: string }) {
  const ref = useRef<HTMLParagraphElement>(null);
  const reduce = useReducedMotion();
  // 0 when the paragraph's top reaches 85% down the screen, 1 when its bottom passes 45%.
  const { scrollYProgress } = useScroll({ target: ref, offset: ["start 0.85", "end 0.45"] });
  const words = text.split(" ");

  return (
    <p ref={ref} className={cn("flex flex-wrap gap-x-[0.26em]", className)}>
      <span className="sr-only">{text}</span>
      {words.map((word, i) => (
        <ScrollWord key={i} word={word} progress={scrollYProgress} range={[i / words.length, (i + 1) / words.length]} dim={reduce ? 1 : dim} />
      ))}
    </p>
  );
}

function ScrollWord({ word, progress, range, dim }: { word: string; progress: MotionValue<number>; range: [number, number]; dim: number }) {
  const opacity = useTransform(progress, range, [dim, 1]);
  return (
    <motion.span aria-hidden style={{ opacity }}>
      {word}
    </motion.span>
  );
}
