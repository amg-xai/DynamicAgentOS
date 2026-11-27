// README captures of the Agent Command Deck, taken from the isolated OFFLINE DEMO only
// (fixtures, no keys, nothing personal). Start the demo backend first:
//
//   .venv-runtime/Scripts/python.exe -m agentos serve --demo --port 8011
//   node frontend/control/scripts/capture.mjs [http://127.0.0.1:8011] [path/to/chrome]
//
// The script seeds a few offline missions, then saves JPEGs to docs/images/screens/.
// It never approves or rejects anything. Browser: pass a Chrome/Chromium path, or set
// CHROME_PATH; otherwise the Playwright Chromium cache is searched.
import { existsSync, mkdirSync, readdirSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright-core';

const BASE = process.argv[2] ?? 'http://127.0.0.1:8011';
const OUT = resolve(dirname(fileURLToPath(import.meta.url)), '../../../docs/images/screens');

function findChrome() {
  if (process.argv[3]) return process.argv[3];
  if (process.env.CHROME_PATH) return process.env.CHROME_PATH;
  const roots = [process.env.PLAYWRIGHT_BROWSERS_PATH, join(process.env.LOCALAPPDATA ?? '', 'ms-playwright'), join(homedir(), '.cache/ms-playwright'), '/opt/pw-browsers'].filter(Boolean);
  for (const root of roots) {
    if (!existsSync(root)) continue;
    for (const dir of readdirSync(root).filter((d) => d.startsWith('chromium-')).sort().reverse()) {
      for (const exe of ['chrome-win64/chrome.exe', 'chrome-win/chrome.exe', 'chrome-linux64/chrome', 'chrome-linux/chrome', 'chrome-mac/Chromium.app/Contents/MacOS/Chromium']) {
        if (existsSync(join(root, dir, exe))) return join(root, dir, exe);
      }
    }
  }
  throw new Error('No Chrome found: pass its path as the second argument or set CHROME_PATH');
}

async function api(path, body) {
  const res = await fetch(`${BASE}${path}`, body === undefined ? {} : { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
  if (!res.ok) throw new Error(`${path}: ${res.status} ${await res.text()}`);
  return res.json();
}

const day = (n) => new Date(Date.now() + n * 86_400_000).toISOString().slice(0, 10);
const MISSIONS = [
  ['/workflows/scheduler', { goal: 'Plan my exam revision', settings: { start_date: day(1) }, subjects: [
    { id: 'maths', name: 'Maths', exam_date: day(20), difficulty: 4, weight: 5, material: '- Calculus\n- Algebra' },
    { id: 'physics', name: 'Physics', exam_date: day(16), difficulty: 3 },
  ] }],
  ['/workflows/mail', { goal: 'Triage my inbox' }],
  ['/workflows/shopping', { goal: 'Find the best noise cancelling headphones under 10k', must_have: ['anc'] }],
  ['/workflows/home', { goal: 'Bedtime routine and chores', routine: 'bedtime', allowed_entities: ['light.living_room', 'light.bedroom', 'light.kitchen', 'switch.geyser', 'switch.tv_plug', 'fan.bedroom', 'climate.bedroom_ac'], chores: [{ name: 'Water plants', every_days: 3 }], appliances: [{ name: 'Kitchen RO', kind: 'water_purifier' }] }],
  ['/workflows/trip', { goal: '4-day Jaipur trip', destination: 'Jaipur', origin: 'Delhi', start_date: day(11), days: 4, interests: ['fort'], budget_max: 20000 }],
];

const status = await api('/status');
if (status.execution_mode !== 'demo') throw new Error(`Refusing to capture: ${BASE} is not the offline demo (execution_mode=${status.execution_mode}). Start it with --demo.`);
const ids = {};
for (const [path, body] of MISSIONS) {
  const m = await api(path, body);
  await api(`/missions/${m.id}/run`, { expected_version: m.version });
  ids[m.role_id] = m.id;
  console.log(`seeded ${m.role_id} ${m.id}`);
}

mkdirSync(OUT, { recursive: true });
const browser = await chromium.launch({ executablePath: findChrome(), args: ['--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist'] });
const page = await browser.newPage({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 1, colorScheme: 'dark' });
// Software rendering in a headless browser is slow; keep the 3D effects on for the captures
// (in this throwaway browser profile only) instead of the app's automatic performance mode.
await page.addInitScript(() => localStorage.setItem('agentos.control.performance', '0'));
const shot = async (name, target = page) => {
  // Fixed bars (top bar, dock) would cover a panel: hide them while a panel is captured.
  const hidden = target === page ? [] : await page.evaluate(() => {
    const els = [...document.querySelectorAll('body *')].filter((el) => getComputedStyle(el).position === 'fixed');
    els.forEach((el) => (el.style.visibility = 'hidden'));
    return els.length;
  });
  await target.screenshot({ path: join(OUT, `${name}.jpg`), type: 'jpeg', quality: 82 });
  if (hidden) await page.evaluate(() => document.querySelectorAll('body *').forEach((el) => el.style.visibility === 'hidden' && (el.style.visibility = '')));
  console.log(`saved ${name}.jpg`);
};
const panel = (title) => page.locator('section, div').filter({ has: page.getByRole('heading', { name: title, exact: false }) }).last();

async function focus(role) {
  await page.goto(`${BASE}/app/control/#/deck`);
  await page.waitForSelector('#deck-focus');
  await page.selectOption('#deck-focus', ids[role]);
  await page.waitForTimeout(3500);
}

// 1. The deck with the trip mission (task graph above the crew) and the approval waiting.
await focus('trip');
await shot('deck-trip');
// 2. Its timeline and route showcase.
await panel('Timeline').scrollIntoViewIfNeeded();
await shot('timeline', panel('Timeline'));
await shot('showcase-trip', panel('Trip ·'));
// 3. The approval moment: the card shows the exact evidence. Closed with Escape, never decided.
await page.evaluate(() => window.scrollTo(0, 0));
const review = page.getByRole('button', { name: /Review here/ });
if (await review.count()) {
  await review.click();
  await page.waitForTimeout(1800);
  await shot('approval');
  await page.keyboard.press('Escape');
}
// 4. Role showcases from the other offline runs.
for (const [role, title] of [['student', 'Scheduler ·'], ['mail', 'Mail ·'], ['shopping', 'Shopping ·'], ['home', 'Home ·']]) {
  await focus(role);
  await panel(title).scrollIntoViewIfNeeded();
  await page.waitForTimeout(1200);
  await shot(`showcase-${role === 'student' ? 'scheduler' : role}`, panel(title));
}
// 5. The labelled DEMO replay mid-flight.
await page.goto(`${BASE}/app/control/#/deck`);
await page.getByRole('button', { name: /Play demo mission/ }).click();
await page.waitForTimeout(7000);
await shot('deck-demo');

await browser.close();
console.log(`done: ${OUT}`);
