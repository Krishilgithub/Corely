/* eslint-disable @typescript-eslint/no-require-imports -- plain Node script run outside the app */
// Screenshot helper for the shared dev server (http://localhost:3200), logged in as the seeded admin.
// Usage: node shot.js <path> <out.png> [width=390] [light|dark] [fullpage=0]
//   e.g. node shot.js /dashboard/sources /tmp/.../sources.png 390 dark
// Prints console errors, failed API calls and whether the page scrolls sideways.
const { chromium } = require('playwright');
const [path, out, width = '390', theme = 'light', full = '0'] = process.argv.slice(2);
(async () => {
  const b = await chromium.launch();
  const ctx = await b.newContext({ viewport: { width: +width, height: +width > 600 ? 900 : 844 }, colorScheme: theme, deviceScaleFactor: 1, hasTouch: +width < 1025, isMobile: +width < 1025 });
  const p = await ctx.newPage(); const errs = [];
  p.on('pageerror', e => errs.push('pageerror: ' + e.message.slice(0, 200)));
  p.on('console', m => { if (m.type() === 'error') errs.push('console: ' + m.text().slice(0, 200)); });
  p.on('response', r => { if (r.status() >= 400 && r.url().includes('/api/')) errs.push(`http ${r.status()} ${r.url().replace('http://localhost:3200', '')}`); });
  await p.goto('http://localhost:3200/login', { waitUntil: 'networkidle', timeout: 120000 });
  await p.fill('input[type=email]', 'admin@acme-qa.test'); await p.fill('input[type=password]', 'QaPassw0rd!');
  await p.click('button[type=submit]'); await p.waitForURL('**/dashboard', { timeout: 120000 }); errs.length = 0;
  if (theme === 'dark') await p.evaluate(() => { try { localStorage.setItem('theme', 'dark'); } catch {} document.documentElement.classList.add('dark'); });
  if (path !== '/dashboard') await p.goto('http://localhost:3200' + path, { waitUntil: 'networkidle', timeout: 120000 });
  if (theme === 'dark') await p.evaluate(() => document.documentElement.classList.add('dark'));
  await p.waitForTimeout(+(process.env.SHOT_WAIT || 1200));
  const sw = await p.evaluate(() => document.documentElement.scrollWidth);
  await p.screenshot({ path: out, fullPage: full === '1' });
  console.log(`saved ${out} | sideways overflow: ${sw > +width ? sw + 'px' : 'none'} | ${errs.length ? errs.join(' | ') : 'no errors'}`);
  await b.close();
})().catch(e => { console.error('shot failed:', e.message); process.exit(1); });
