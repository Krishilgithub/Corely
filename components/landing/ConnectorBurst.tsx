"use client";

import { motion } from "framer-motion";
import CorelyLogo from "@/components/icons/corely-logo";
import { SourceLogo } from "@/components/ui/source-logo";
import { LANDING_CONNECTORS } from "./connectors";

/* Trig results can differ in the last digits between Node and the browser; round before they reach the markup. */
const r2 = (v: number) => Math.round(v * 100) / 100;

/*
 * Three orbits around Noviant. Radii are a percentage of the stage on each axis, so the orbits are
 * ellipses on the wide stage and circles on the square phone stage. `start` turns each ring so
 * tiles on neighbouring rings don't line up. On phones the whole picture is drawn at PHONE_SCALE so
 * the outer tiles keep clear of the screen edge.
 */
const PHONE_SCALE = 0.88;
const ORBITS = [
  { r: 19, count: 6, start: -90, speed: 14 },
  { r: 32, count: 6, start: -60, speed: 22 },
  { r: 45, count: 9, start: -70, speed: 30 },
];

/*
 * Tiles are spaced by distance along the orbit, not by angle, so they don't bunch at the ends of
 * the wide ellipse. `aspect` is the stage's width over height: 16:9 from the sm breakpoint, 1 on phones.
 */
function placesOnOrbit(r: number, count: number, startDeg: number, aspect: number) {
  const steps = 720;
  const pts: { t: number; len: number }[] = [];
  let len = 0;
  let prev = { x: r * aspect, y: 0 };
  for (let s = 0; s <= steps; s++) {
    const t = (startDeg * Math.PI) / 180 + (s / steps) * Math.PI * 2;
    const p = { x: Math.cos(t) * r * aspect, y: Math.sin(t) * r };
    if (s > 0) len += Math.hypot(p.x - prev.x, p.y - prev.y);
    pts.push({ t, len });
    prev = p;
  }
  return Array.from({ length: count }, (_, k) => {
    const want = (k / count) * len;
    const t = pts.find((p) => p.len >= want)?.t ?? pts[0].t;
    return { x: r2(50 + Math.cos(t) * r), y: r2(50 + Math.sin(t) * r) };
  });
}

const PLACES = ORBITS.flatMap((o, ring) => {
  const first = ORBITS.slice(0, ring).reduce((n, prev) => n + prev.count, 0);
  const wide = placesOnOrbit(o.r, o.count, o.start, 16 / 9);
  const square = placesOnOrbit(o.r, o.count, o.start, 1);
  return wide.flatMap((pos, k) => {
    const c = LANDING_CONNECTORS[first + k];
    return c ? [{ ...c, ...pos, xs: r2(50 + (square[k].x - 50) * PHONE_SCALE), ys: r2(50 + (square[k].y - 50) * PHONE_SCALE), delay: r2(0.25 + ring * 0.18 + k * 0.04) }] : [];
  });
});

/* "Connected to what your team already uses": every connector, orbiting Noviant. */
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
        className="relative mx-auto mt-10 aspect-square w-full max-w-[1100px] sm:aspect-[16/9]"
        initial="hidden"
        whileInView="shown"
        viewport={{ once: true, margin: "-120px" }}
      >
        {/* Orbits, each with a light travelling round it */}
        <svg className="lp-burst__orbits absolute inset-0 size-full" viewBox="0 0 100 100" preserveAspectRatio="none" aria-hidden="true">
          {ORBITS.map((o, i) => (
            <motion.g
              key={o.r}
              variants={{ hidden: { opacity: 0 }, shown: { opacity: 1 } }}
              transition={{ duration: 1, delay: 0.1 + i * 0.15 }}
            >
              <ellipse cx={50} cy={50} rx={o.r} ry={o.r} className="lp-burst__orbit" />
              <ellipse
                cx={50}
                cy={50}
                rx={o.r}
                ry={o.r}
                pathLength={100}
                className="lp-burst__comet"
                style={{ animationDuration: `${o.speed}s`, animationDelay: `${-i * 5}s` }}
              />
            </motion.g>
          ))}
        </svg>

        {/* Noviant in the middle */}
        <div className="absolute left-1/2 top-1/2 z-10 -translate-x-1/2 -translate-y-1/2">
          <span aria-hidden="true" className="lp-burst__pulse" />
          <span aria-hidden="true" className="lp-burst__pulse" style={{ animationDelay: "-2s" }} />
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
          <div
            key={p.type}
            className="lp-burst__place absolute z-10 -translate-x-1/2 -translate-y-1/2"
            style={{ "--x": `${p.x}%`, "--y": `${p.y}%`, "--xs": `${p.xs}%`, "--ys": `${p.ys}%` } as React.CSSProperties}
          >
            <motion.div
              variants={{
                hidden: { opacity: 0, scale: 0.5, x: (50 - p.x) * 6, y: (50 - p.y) * 4 },
                shown: { opacity: 1, scale: 1, x: 0, y: 0 },
              }}
              transition={{ duration: 0.9, delay: p.delay, ease: [0.22, 1, 0.36, 1] }}
            >
              <div className="lp-float group relative" style={{ animationDelay: `${-p.delay * 9}s` }}>
                <span className="lp-burst__tile" title={p.name}>
                  <SourceLogo type={p.type} tile={false} size={26} className="lp-burst__mark" />
                </span>
                <span className="lp-burst__label">{p.name}</span>
              </div>
            </motion.div>
          </div>
        ))}
      </motion.div>

      <p className="relative mx-auto mt-8 max-w-4xl px-5 text-center text-[13px] leading-relaxed text-text-tertiary">
        {LANDING_CONNECTORS.map((c) => c.name).join(" · ")}
      </p>
    </section>
  );
}
