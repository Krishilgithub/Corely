/* eslint-disable @typescript-eslint/no-require-imports -- plain Node script run outside the app */
// Like shot.js, but runs a few steps before the screenshot (click, fill, scroll), for dialogs.
// Usage: node shot-steps.js <path> <out.png> <width> <light|dark> '<steps JSON>' [email] [scale]
//   steps: [{ "click": "text=Slack" }, { "fill": ["#asx-tool", "Gong"] }, { "scroll": [".asx-detail", 600] }, { "wait": 800 }]
const { chromium } = require('playwright');
const [path, out, width = '1440', theme = 'light', stepsJson = '[]', email = 'admin@acme-qa.test', scale = '1'] = process.argv.slice(2);
(async () => {
  const b = await chromium.launch();
  const phone = +width < 700;
  const ctx = await b.newContext({ viewport: { width: +width, height: phone ? 844 : 900 }, colorScheme: theme, deviceScaleFactor: +scale, hasTouch: phone, isMobile: phone });
  const p = await ctx.newPage(); const errs = [];
  p.on('pageerror', e => errs.push('pageerror: ' + e.message.slice(0, 200)));
  p.on('console', m => { if (m.type() === 'error') errs.push('console: ' + m.text().slice(0, 200)); });
  p.on('response', r => { if (r.status() >= 400 && r.url().includes('/api/')) errs.push(`http ${r.status()} ${r.url().replace('http://localhost:3200', '')}`); });
  await p.goto('http://localhost:3200/login', { waitUntil: 'networkidle', timeout: 120000 });
  await p.fill('input[type=email]', email); await p.fill('input[type=password]', 'QaPassw0rd!');
  await p.click('button[type=submit]'); await p.waitForURL('**/dashboard', { timeout: 120000 }); errs.length = 0;
  if (theme === 'dark') await p.evaluate(() => { try { localStorage.setItem('theme', 'dark'); } catch {} });
  await p.goto('http://localhost:3200' + path, { waitUntil: 'networkidle', timeout: 120000 });
  if (theme === 'dark') await p.evaluate(() => document.documentElement.classList.add('dark'));
  await p.waitForTimeout(1500);
  for (const s of JSON.parse(stepsJson)) {
    if (s.click) await p.locator(s.click).first().click();
    if (s.fill) await p.locator(s.fill[0]).first().fill(s.fill[1]);
    if (s.press) await p.keyboard.press(s.press);
    if (s.scroll) await p.locator(s.scroll[0]).first().evaluate((el, y) => { el.scrollTop = y; }, s.scroll[1]);
    await p.waitForTimeout(s.wait ?? 500);
  }
  await p.waitForTimeout(600);
  await p.screenshot({ path: out });
  console.log(`saved ${out} | ${errs.length ? errs.join(' | ') : 'no errors'}`);
  await b.close();
})().catch(e => { console.error('shot failed:', e.message); process.exit(1); });
