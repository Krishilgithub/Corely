"use client";

import { motion } from "framer-motion";
import CorelyLogo from "@/components/icons/corely-logo";
import { ConnectorMark, LANDING_CONNECTORS } from "./connectors";

/* Deterministic pseudo-random numbers (an integer hash), so the server and the browser draw the same picture. */
function rand(i: number) {
  let h = Math.imul(i + 1, 2654435761);
  h ^= h >>> 15;
  h = Math.imul(h, 2246822519);
  h ^= h >>> 13;
  return (h >>> 0) / 4294967296;
}

/* Trig results can differ in the last digits between Node and the browser; round before they reach the markup. */
const r2 = (v: number) => Math.round(v * 100) / 100;

/* Rays from the centre: angle, length (as a fraction of the radius) and opacity. */
const RAYS = Array.from({ length: 96 }, (_, i) => ({
  a: (i / 96) * Math.PI * 2 + rand(i) * 0.05,
  l: r2(0.35 + rand(i + 300) * 0.65),
  o: r2(0.25 + rand(i + 600) * 0.6),
}));

/* Connector positions on three loose rings around the centre (percent of the stage). */
const PLACES = LANDING_CONNECTORS.map((c, i) => {
  const ring = i % 3;
  const perRing = Math.ceil(LANDING_CONNECTORS.length / 3);
  const k = Math.floor(i / 3);
  const a = (k / perRing) * Math.PI * 2 + ring * 0.7 + rand(i) * 0.35;
  const r = [0.36, 0.62, 0.88][ring] + (rand(i + 50) - 0.5) * 0.08;
  return { ...c, x: r2(50 + Math.cos(a) * r * 46), y: r2(50 + Math.sin(a) * r * 44), delay: r2(0.15 + rand(i + 90) * 0.5) };
});

/* "Connected to what your team already uses": every connector, bursting out of Corely. */
export default function ConnectorBurst() {
  return (
    <section id="integrations" className="lp-burst relative isolate overflow-hidden py-24 lg:py-32 scroll-mt-16">
      <div aria-hidden="true" className="lp-burst__bg" />

      <div className="relative mx-auto max-w-3xl px-5 text-center">
        <motion.h2
          initial={{ opacity: 0, y: 24 }}
          whileInView={{ opacity: 1, y: 0 }}
          viewport={{ once: true, margin: "-80px" }}
          transition={{ duration: 0.8, ease: [0.22, 1, 0.36, 1] }}
          className="lp-h2"
        >
          Connected to what your team already uses
        </motion.h2>
        <p className="mx-auto mt-5 max-w-xl text-base leading-relaxed text-text-secondary sm:text-lg">
          {LANDING_CONNECTORS.length} connectors today, plus PDF and Word files you upload. Each keeps that tool&apos;s sharing, so
          restricted content stays restricted.
        </p>
      </div>

      <motion.div
        className="relative mx-auto mt-8 aspect-[4/3] w-full max-w-[1100px] sm:aspect-[16/9]"
        initial="hidden"
        whileInView="shown"
        viewport={{ once: true, margin: "-120px" }}
      >
        {/* Rays */}
        <svg className="lp-burst__rays absolute inset-0 size-full" viewBox="-100 -100 200 200" preserveAspectRatio="xMidYMid slice" aria-hidden="true">
          <defs>
            <radialGradient id="lp-ray" cx="0" cy="0" r="100" gradientUnits="userSpaceOnUse">
              <stop offset="0" stopColor="var(--lp-ray)" stopOpacity="1" />
              <stop offset="1" stopColor="var(--lp-ray)" stopOpacity="0" />
            </radialGradient>
          </defs>
          <g className="lp-burst__spin">
            {RAYS.map((r, i) => (
              <motion.line
                key={i}
                x1={0}
                y1={0}
                x2={r2(Math.cos(r.a) * r.l * 100)}
                y2={r2(Math.sin(r.a) * r.l * 100)}
                stroke="url(#lp-ray)"
                strokeWidth={0.25}
                strokeOpacity={r.o}
                variants={{ hidden: { pathLength: 0 }, shown: { pathLength: 1 } }}
                transition={{ duration: 1.2, delay: r2(rand(i + 7) * 0.4), ease: [0.22, 1, 0.36, 1] }}
              />
            ))}
          </g>
        </svg>

        {/* Corely in the middle */}
        <div className="absolute left-1/2 top-1/2 z-10 -translate-x-1/2 -translate-y-1/2">
          <motion.div
            className="lp-burst__core"
            variants={{ hidden: { scale: 0.6, opacity: 0 }, shown: { scale: 1, opacity: 1 } }}
            transition={{ duration: 0.8, ease: [0.22, 1, 0.36, 1] }}
          >
            <CorelyLogo size={34} />
          </motion.div>
        </div>

        {/* Connectors */}
        {PLACES.map((p) => (
          <div key={p.type} className="absolute z-10 -translate-x-1/2 -translate-y-1/2" style={{ left: `${p.x}%`, top: `${p.y}%` }}>
            <motion.div
              variants={{
                hidden: { opacity: 0, scale: 0.4, x: (50 - p.x) * 8, y: (50 - p.y) * 5 },
                shown: { opacity: 1, scale: 1, x: 0, y: 0 },
              }}
              transition={{ duration: 1, delay: p.delay, ease: [0.22, 1, 0.36, 1] }}
            >
              <div className="lp-float group relative" style={{ animationDelay: `${-p.delay * 9}s` }}>
                <ConnectorMark type={p.type} name={p.name} size={22} tileSize={46} className="lp-burst__tile" />
                <span className="lp-burst__label">{p.name}</span>
              </div>
            </motion.div>
          </div>
        ))}
      </motion.div>

      <p className="relative mx-auto mt-6 max-w-4xl px-5 text-center text-[13px] leading-relaxed text-text-tertiary">
        {LANDING_CONNECTORS.map((c) => c.name).join(" · ")}
      </p>
    </section>
  );
}
