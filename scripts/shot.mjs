#!/usr/bin/env node
// Screenshot harness for scene work. Starts its own Vite dev server on a free port (so parallel
// agents never collide), opens headless Chromium, and captures solo renders of one scene.
//
//   node scripts/shot.mjs --scene letters --p 0,0.3,0.6,1 [--t 3] [--vp desktop,mobile] [--out shots]
//   node scripts/shot.mjs --scene growing --p 0.5 --live --perf 4     # live loop, report tick ms for 4 s
//   node scripts/shot.mjs --flow 0,0.25,0.5 --vp mobile               # full page (?skipgate), scroll to fractions of page
//   node scripts/shot.mjs --scene fibers --p 1 --rm                   # reduced motion
//
// Output: <out>/<scene>-<vp>-p<p>.png ; prints console errors and page errors (exit 1 if any).
import { createServer } from 'vite';
import { launchBrowser } from './browser.mjs';
import { mkdirSync } from 'node:fs';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const args = process.argv.slice(2);
const opt = (name, def) => {
  const i = args.indexOf(`--${name}`);
  if (i < 0) return def;
  const v = args[i + 1];
  return v === undefined || v.startsWith('--') ? true : v;
};

const scene = opt('scene', null);
const flow = opt('flow', null);
const ps = String(opt('p', '1')).split(',').map(Number);
const t = Number(opt('t', 2));
const live = !!opt('live', false);
const perf = Number(opt('perf', 0));
const rm = !!opt('rm', false);
const out = resolve(root, String(opt('out', 'shots')));
const vps = String(opt('vp', 'desktop,mobile')).split(',');
const VIEWPORTS = {
  desktop: { viewport: { width: 1440, height: 900 }, deviceScaleFactor: 1 },
  mobile: { viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true },
};

if (!scene && !flow) {
  console.error('need --scene <key> or --flow <fractions>');
  process.exit(2);
}
mkdirSync(out, { recursive: true });

const server = await createServer({ root, logLevel: 'error', server: { port: 0, strictPort: false, host: '127.0.0.1' } });
await server.listen();
const addr = server.httpServer.address();
const base = `http://127.0.0.1:${addr.port}`;
const browser = await launchBrowser();
const errors = [];
const files = [];

try {
  for (const vpName of vps) {
    const ctx = await browser.newContext({ ...VIEWPORTS[vpName], reducedMotion: rm ? 'reduce' : 'no-preference' });
    const page = await ctx.newPage();
    page.on('console', (m) => m.type() === 'error' && errors.push(`[${vpName}] console: ${m.text()}`));
    page.on('pageerror', (e) => errors.push(`[${vpName}] pageerror: ${e.message}`));

    if (scene) {
      for (const p of ps) {
        const q = new URLSearchParams({ solo: scene, p: String(p), t: String(t) });
        if (!live) q.set('freeze', '');
        if (rm) q.set('rm', '1');
        await page.goto(`${base}/?${q}`, { waitUntil: 'load' });
        await page.waitForFunction(() => window.__cf && window.__cf.soloReady, null, { timeout: 60000 });
        if (live) await page.waitForTimeout(Math.max(500, t * 1000));
        const f = `${out}/${scene}-${vpName}-p${p}.png`;
        await page.screenshot({ path: f });
        files.push(f);
        if (perf > 0) {
          await page.evaluate(() => { for (const k in window.__cf.stats) delete window.__cf.stats[k]; });
          const fd = await page.evaluate(async (secs) => {
            const d = [];
            let last = performance.now();
            const end = last + secs * 1000;
            await new Promise((res) => {
              const f = (now) => { d.push(now - last); last = now; now < end ? requestAnimationFrame(f) : res(); };
              requestAnimationFrame(f);
            });
            d.sort((a, b) => a - b);
            return { frames: d.length, avgFrame: d.reduce((a, b) => a + b, 0) / d.length, p95Frame: d[Math.floor(d.length * 0.95)] };
          }, perf);
          const st = await page.evaluate(() => window.__cf.stats);
          const summary = Object.fromEntries(Object.entries(st).map(([k, s]) => [k, { avgTickMs: +(s.sum / s.n).toFixed(2), maxTickMs: +s.max.toFixed(2), over22: s.over22, n: s.n }]));
          console.log(`perf ${scene} ${vpName} p=${p}:`, JSON.stringify({ ...fd, ticks: summary }));
        }
      }
    } else {
      const fr = String(flow).split(',').map(Number);
      await page.goto(`${base}/?skipgate${rm ? '&rm=1' : ''}`, { waitUntil: 'load' });
      await page.waitForTimeout(1500);
      for (const f of fr) {
        await page.evaluate((f) => window.scrollTo(0, f * (document.documentElement.scrollHeight - innerHeight)), f);
        await page.waitForTimeout(t * 1000);
        const file = `${out}/flow-${vpName}-f${f}.png`;
        await page.screenshot({ path: file });
        files.push(file);
      }
    }
    await ctx.close();
  }
} finally {
  await browser.close();
  await server.close();
}

console.log(files.join('\n'));
if (errors.length) {
  console.log('ERRORS:\n' + errors.join('\n'));
  process.exit(1);
} else {
  console.log('no console errors');
}
