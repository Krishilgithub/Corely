/**
 * UI check: signs in, opens every main page in light, dark and phone views, and for each one
 *   - saves a screenshot (OUT_DIR/<page>-<view>.png),
 *   - records uncaught page errors and failed API calls,
 *   - checks the page doesn't scroll sideways,
 *   - runs axe-core (WCAG 2 A and AA rules) and records violations by impact.
 * Writes OUT_DIR/report.json and OUT_DIR/report.md, and exits 1 when a page throws, scrolls
 * sideways or has a "critical" accessibility violation. "Serious" ones are reported, not blocking,
 * until the current list is fixed (see report.md).
 *
 * Usage (needs a running app with a seeded workspace, see scripts/qa/seed-qa.ts):
 *   BASE_URL=http://localhost:3200 QA_EMAIL=admin@acme-qa.test QA_PASSWORD=… node scripts/qa/ui-check.mjs
 * Optional: OUT_DIR (default ui-check), CHROMIUM_PATH (a Chromium binary), PAGES (comma list of paths).
 */
import { chromium } from "playwright";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import path from "node:path";

const require = createRequire(import.meta.url);
const BASE_URL = (process.env.BASE_URL || "http://localhost:3200").replace(/\/$/, "");
const EMAIL = process.env.QA_EMAIL || "admin@acme-qa.test";
const PASSWORD = process.env.QA_PASSWORD;
const OUT_DIR = process.env.OUT_DIR || "ui-check";
if (!PASSWORD) {
  console.error("Set QA_PASSWORD (the seeded admin's password).");
  process.exit(2);
}

const DASHBOARD_PAGES = [
  "/dashboard",
  "/dashboard/ask-corely",
  "/dashboard/projects",
  "/dashboard/memory",
  "/dashboard/insights",
  "/dashboard/sources",
  "/dashboard/teams",
  "/dashboard/workflows",
  "/dashboard/approvals",
  "/dashboard/notifications",
  "/dashboard/settings/workspace",
  "/dashboard/settings/members",
  "/dashboard/settings/ai",
  "/dashboard/settings/billing",
  "/dashboard/settings/audit-logs",
  "/dashboard/profile",
];
const PUBLIC_PAGES = ["/", "/pricing", "/login"];
const VIEWS = [
  { name: "light", width: 1280, height: 900, colorScheme: "light" },
  { name: "dark", width: 1280, height: 900, colorScheme: "dark" },
  { name: "phone", width: 390, height: 844, colorScheme: "light", isMobile: true, hasTouch: true },
];

const only = process.env.PAGES?.split(",").map((p) => p.trim()).filter(Boolean);
const pages = [...PUBLIC_PAGES, ...DASHBOARD_PAGES].filter((p) => !only || only.includes(p));
const axeSource = await readFile(require.resolve("axe-core/axe.min.js"), "utf8");
const slug = (p) => (p === "/" ? "home-public" : p.replace(/^\//, "").replace(/\//g, "-"));

await mkdir(OUT_DIR, { recursive: true });
const browser = await chromium.launch(process.env.CHROMIUM_PATH ? { executablePath: process.env.CHROMIUM_PATH } : {});
const results = [];

for (const view of VIEWS) {
  const ctx = await browser.newContext({
    viewport: { width: view.width, height: view.height },
    colorScheme: view.colorScheme,
    isMobile: !!view.isMobile,
    hasTouch: !!view.hasTouch,
    reducedMotion: "reduce",
  });
  // The app reads the theme from localStorage; set it before any page script runs.
  await ctx.addInitScript((theme) => {
    try {
      localStorage.setItem("theme", theme);
    } catch {
      /* storage blocked */
    }
  }, view.colorScheme);
  const page = await ctx.newPage();
  page.setDefaultTimeout(60_000);

  await page.goto(`${BASE_URL}/login`, { waitUntil: "networkidle" });
  await page.fill("input[type=email]", EMAIL);
  await page.fill("input[type=password]", PASSWORD);
  await page.click("button[type=submit]");
  await page.waitForURL("**/dashboard", { timeout: 120_000 });

  for (const route of pages) {
    const errors = [];
    const onError = (e) => errors.push(`page error: ${e.message.slice(0, 200)}`);
    const onResponse = (r) => {
      if (r.status() >= 500 && r.url().includes("/api/")) errors.push(`HTTP ${r.status()} ${r.url().replace(BASE_URL, "")}`);
    };
    page.on("pageerror", onError);
    page.on("response", onResponse);
    // /login while signed in redirects; check it signed out in its own context.
    const target = route === "/login" ? await ctx.browser().newContext({ viewport: { width: view.width, height: view.height }, colorScheme: view.colorScheme, isMobile: !!view.isMobile, hasTouch: !!view.hasTouch, reducedMotion: "reduce" }).then((c) => c.newPage()) : page;
    if (target !== page) {
      target.on("pageerror", onError);
      target.on("response", onResponse);
    }
    try {
      await target.goto(`${BASE_URL}${route}`, { waitUntil: "networkidle", timeout: 120_000 });
      await target.waitForTimeout(800);
      const overflow = await target.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
      const file = path.join(OUT_DIR, `${slug(route)}-${view.name}.png`);
      await target.screenshot({ path: file });
      await target.addScriptTag({ content: axeSource });
      const axe = await target.evaluate(async () => {
        const r = await axe.run(document, { runOnly: { type: "tag", values: ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"] }, resultTypes: ["violations"] });
        return r.violations.map((v) => ({ id: v.id, impact: v.impact, help: v.help, nodes: v.nodes.length, sample: v.nodes[0]?.target?.join(" ") ?? "" }));
      });
      results.push({ route, view: view.name, screenshot: file, errors, overflow: overflow > 1 ? overflow : 0, axe });
    } catch (e) {
      results.push({ route, view: view.name, screenshot: null, errors: [...errors, `check failed: ${e.message.slice(0, 200)}`], overflow: 0, axe: [] });
    } finally {
      page.off("pageerror", onError);
      page.off("response", onResponse);
      if (target !== page) await target.context().close();
    }
    const last = results.at(-1);
    const crit = last.axe.filter((v) => v.impact === "critical").length;
    console.log(`${route} [${view.name}] errors:${last.errors.length} overflow:${last.overflow}px axe critical:${crit} serious:${last.axe.filter((v) => v.impact === "serious").length}`);
  }
  await ctx.close();
}
await browser.close();

const failing = results.filter((r) => r.errors.length || r.overflow || r.axe.some((v) => v.impact === "critical"));
const byRule = new Map();
for (const r of results) for (const v of r.axe) {
  const key = `${v.impact}|${v.id}`;
  const row = byRule.get(key) ?? { impact: v.impact, id: v.id, help: v.help, pages: new Set(), sample: v.sample };
  row.pages.add(`${r.route} (${r.view})`);
  byRule.set(key, row);
}
const order = { critical: 0, serious: 1, moderate: 2, minor: 3 };
const rules = [...byRule.values()].sort((a, b) => (order[a.impact] ?? 9) - (order[b.impact] ?? 9) || b.pages.size - a.pages.size);

const md = [
  `# UI check`,
  ``,
  `${results.length} page views checked (${pages.length} pages × ${VIEWS.length} views). ${failing.length} failing.`,
  ``,
  `## Failing (blocks CI)`,
  ``,
  failing.length
    ? failing.map((r) => `- ${r.route} (${r.view}): ${[...r.errors, r.overflow ? `scrolls sideways by ${r.overflow}px` : "", ...r.axe.filter((v) => v.impact === "critical").map((v) => `axe ${v.id}`)].filter(Boolean).join("; ")}`).join("\n")
    : "None.",
  ``,
  `## Accessibility rules that fail somewhere`,
  ``,
  rules.length ? `| Impact | Rule | Pages | Example element |\n| --- | --- | --- | --- |\n${rules.map((r) => `| ${r.impact} | ${r.id}: ${r.help} | ${r.pages.size} | \`${r.sample.replace(/\|/g, "\\|").slice(0, 80)}\` |`).join("\n")}` : "None.",
  ``,
].join("\n");
await writeFile(path.join(OUT_DIR, "report.json"), JSON.stringify(results, null, 2));
await writeFile(path.join(OUT_DIR, "report.md"), md);
console.log(`\nReport: ${path.join(OUT_DIR, "report.md")}`);
process.exit(failing.length ? 1 : 0);
