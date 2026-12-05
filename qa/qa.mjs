#!/usr/bin/env node
// Independent QA for Coded Flowers. Does not touch src/. Writes screenshots to qa/shots and numbers to qa/results.json.
//
//   node qa/qa.mjs                      # build to qa/dist, serve with vite preview, run everything
//   node qa/qa.mjs --url https://x.vercel.app   # run against a live URL (no build)
//   node qa/qa.mjs --only gate,flow     # subset: static,gate,flow,perf,rm,lh   (default: all)
//   node qa/qa.mjs --skip lh            # skip some
//   node qa/qa.mjs --no-build           # reuse qa/dist
//
// Sections
//   static  asset/meta checks (og.png, music, photos, aria labels, title)
//   gate    REAL gate (no flags), audio unlock/mute/visibility, scroll lock, then walk to the finale: exact
//           line, <em>, aria-label, music swell, replay. Desktop and mobile.
//   flow    ?skipgate full-page walk: >=3 screenshots inside every section + fine sweep for blank frames
//   perf    rAF delta + window.__cf.stats per section, scrolling and idle
//   rm      reduced-motion screenshots + finale line
//   lh      Lighthouse mobile on the preview build
import { build, preview } from 'vite';
import { launchBrowser, browserEnv } from '../scripts/browser.mjs';
import { chromium } from 'playwright';
import sharp from 'sharp';
import { spawn } from 'node:child_process';
import { mkdirSync, writeFileSync, existsSync, readFileSync, rmSync, readdirSync, statSync } from 'node:fs';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import net from 'node:net';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const QA = resolve(root, 'qa');
const SHOTS = resolve(QA, 'shots');
const args = process.argv.slice(2);
const opt = (n, d) => {
  const i = args.indexOf(`--${n}`);
  if (i < 0) return d;
  const v = args[i + 1];
  return v === undefined || v.startsWith('--') ? true : v;
};
const ALL = ['static', 'gate', 'flow', 'perf', 'rm', 'lh'];
let want = opt('only', null) ? String(opt('only')).split(',') : ALL;
if (opt('skip', null)) want = want.filter((x) => !String(opt('skip')).split(',').includes(x));
const LINE = 'None of these flowers come close to your beauty.';

const VPS = {
  desktop: { viewport: { width: 1440, height: 900 }, deviceScaleFactor: 1 },
  mobile: { viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true },
};

mkdirSync(SHOTS, { recursive: true });
mkdirSync(resolve(QA, 'lh'), { recursive: true });
writeFileSync(resolve(QA, '.gitignore'), 'dist/\nlh/\n');

// ------------------------------------------------------------------ results + console collection
const R = { startedAt: new Date().toISOString(), base: null, checks: [], console: { errors: [], warnings: [], pageErrors: [], badResponses: [], failedRequests: [] }, data: {} };
const check = (id, name, pass, detail = '') => {
  R.checks.push({ id, name, pass: !!pass, detail: String(detail) });
  console.log(`${pass ? 'PASS' : 'FAIL'}  [${id}] ${name}${detail ? '  — ' + detail : ''}`);
};
const info = (...a) => console.log('   ', ...a);

function track(page, label) {
  page.on('console', (m) => {
    const t = m.type();
    const loc = m.location();
    const rec = `[${label}] ${m.text()}${loc && loc.url ? ` (${loc.url.replace(/^https?:\/\/[^/]+/, '')}:${loc.lineNumber})` : ''}`;
    if (t === 'error') R.console.errors.push(rec);
    else if (t === 'warning') R.console.warnings.push(rec);
  });
  page.on('pageerror', (e) => R.console.pageErrors.push(`[${label}] ${e.message}`));
  page.on('response', (r) => {
    if (r.status() >= 400) R.console.badResponses.push(`[${label}] ${r.status()} ${r.url().replace(/^https?:\/\/[^/]+/, '')}`);
  });
  page.on('requestfailed', (r) => R.console.failedRequests.push(`[${label}] ${r.url().replace(/^https?:\/\/[^/]+/, '')} ${r.failure() && r.failure().errorText}`));
}

// ------------------------------------------------------------------ server
let server = null;
async function startServer() {
  const url = opt('url', null);
  if (url) return String(url).replace(/\/$/, '');
  const outDir = resolve(QA, 'dist');
  if (!opt('no-build', false) || !existsSync(outDir)) {
    console.log('building to qa/dist ...');
    await build({ root, logLevel: 'warn', build: { outDir, emptyOutDir: true } });
  }
  server = await preview({ root, logLevel: 'error', build: { outDir }, preview: { host: '127.0.0.1', port: 0, strictPort: false } });
  const addr = server.httpServer.address();
  return `http://127.0.0.1:${addr.port}`;
}

// ------------------------------------------------------------------ page helpers
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const NAMES = ['intro', 'letters', 'growing', 'transition', 'fibers', 'finale'];
const SCENE_KEYS = ['letters', 'growing', 'transition', 'fibers', 'finale'];

/** Page geometry: absolute top + height of intro and each track, viewport height, max scroll. */
const geometry = (page) =>
  page.evaluate(() => {
    const abs = (el) => ({ top: el.getBoundingClientRect().top + scrollY, h: el.getBoundingClientRect().height });
    const g = { H: innerHeight, W: innerWidth, max: document.documentElement.scrollHeight - innerHeight, sec: {} };
    g.sec.intro = abs(document.getElementById('intro'));
    for (const k of ['letters', 'growing', 'transition', 'fibers', 'finale']) g.sec[k] = abs(document.getElementById('t-' + k));
    return g;
  });

const yFor = (g, name, p) => Math.round(Math.min(g.max, g.sec[name].top + p * g.sec[name].h));

/** Scroll to y and wait until every scene's scrubbed p has caught up with the scroll position. */
async function scrollSettled(page, g, y, { timeout = 6000, ready = true } = {}) {
  await page.evaluate((y) => window.scrollTo(0, y), y);
  const exp = {};
  for (const k of SCENE_KEYS) exp[k] = Math.max(0, Math.min(1, (Math.min(y, g.max) - g.sec[k].top) / g.sec[k].h));
  const t0 = Date.now();
  while (Date.now() - t0 < timeout) {
    const ok = await page.evaluate(
      ([exp, ready]) => {
        const S = window.__cf && window.__cf.S;
        if (!S) return false;
        for (const k in exp) {
          if (Math.abs(S[k].p - exp[k]) > 0.012) return false;
          // scenes whose track is currently on screen must have finished init
          if (ready && exp[k] > 0 && exp[k] < 1 && !S[k].ready) return false;
        }
        return true;
      },
      [exp, ready],
    );
    if (ok) break;
    await sleep(60);
  }
  await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
  await sleep(220);
}

async function lum(buf) {
  const { data } = await sharp(buf).resize(96, 54, { fit: 'fill' }).greyscale().raw().toBuffer({ resolveWithObject: true });
  let s = 0, lit = 0;
  for (const v of data) { s += v; if (v > 24) lit++; }
  return { mean: s / data.length, lit: lit / data.length, data };
}

function pct(arr, q) {
  const a = [...arr].sort((x, y) => x - y);
  return a[Math.min(a.length - 1, Math.floor(q * a.length))];
}

async function openPage(browser, vpName, url, extra = {}) {
  const ctx = await browser.newContext({ ...VPS[vpName], reducedMotion: extra.rm ? 'reduce' : 'no-preference' });
  const page = await ctx.newPage();
  track(page, `${extra.label || 'run'}:${vpName}`);
  await page.goto(url, { waitUntil: 'load' });
  await page.waitForFunction(() => window.__cf && window.__cf.S, null, { timeout: 30000 });
  return { ctx, page };
}

// ------------------------------------------------------------------ STATIC
async function runStatic(base, browser) {
  console.log('\n== static ==');
  const get = async (p, m = 'GET') => {
    try {
      const r = await fetch(base + p, { method: m });
      return { status: r.status, type: r.headers.get('content-type'), len: +(r.headers.get('content-length') || 0) };
    } catch (e) {
      return { status: 0, type: String(e) };
    }
  };
  const og = await get('/og.png');
  check('S1', 'og:image /og.png exists (spec §8 meta)', og.status === 200 && /image\//.test(og.type || ''), `status ${og.status} ${og.type}`);
  const music = await get('/audio/music.mp3');
  check('S2', 'music.mp3 served', music.status === 200 && /audio/.test(music.type || ''), `status ${music.status} ${music.type} ${music.len}B`);
  for (const f of ['/photos/stargazers.webp', '/photos/stargazers-glow.webp', '/robots.txt']) {
    const r = await get(f);
    check('S3', `${f} served`, r.status === 200, `status ${r.status}`);
  }
  const { ctx, page } = await openPage(browser, 'desktop', base + '/?skipgate', { label: 'static' });
  const meta = await page.evaluate(() => ({
    title: document.title,
    desc: document.querySelector('meta[name=description]')?.content,
    theme: document.querySelector('meta[name=theme-color]')?.content,
    ogimg: document.querySelector('meta[property="og:image"]')?.content,
    lang: document.documentElement.lang,
    canvases: [...document.querySelectorAll('canvas.layer')].map((c) => ({ id: c.id, role: c.getAttribute('role'), label: !!c.getAttribute('aria-label') })),
    bodyBg: getComputedStyle(document.body).backgroundColor,
    htmlBg: getComputedStyle(document.documentElement).backgroundColor,
    h1: document.querySelector('h1')?.textContent,
    muteLabel: document.getElementById('mute')?.getAttribute('aria-label'),
    muteSize: (() => { const r = document.getElementById('mute').getBoundingClientRect(); return [r.width, r.height]; })(),
  }));
  R.data.meta = meta;
  check('S4', 'title "for you ✿", description, theme-color #000', meta.title === 'for you ✿' && !!meta.desc && meta.theme === '#000000', JSON.stringify({ t: meta.title, th: meta.theme }));
  check('S5', 'all scene canvases role=img + aria-label', meta.canvases.length === 5 && meta.canvases.every((c) => c.role === 'img' && c.label), JSON.stringify(meta.canvases.map((c) => c.id)));
  check('S6', 'body/html background pure black', meta.bodyBg === 'rgb(0, 0, 0)' && meta.htmlBg === 'rgb(0, 0, 0)', `${meta.bodyBg} / ${meta.htmlBg}`);
  check('S7', 'mute button >= 44x44', meta.muteSize[0] >= 44 && meta.muteSize[1] >= 44, meta.muteSize.join('x'));
  await ctx.close();
}

// ------------------------------------------------------------------ GATE (+ finale through the real gate)
async function runGate(base, browser, vpName) {
  console.log(`\n== gate + real-gate walk (${vpName}) ==`);
  const id = (s) => `G-${vpName[0]}-${s}`;
  const { ctx, page } = await openPage(browser, vpName, base + '/', { label: 'gate' });
  const A = () => page.evaluate(() => window.__cf.audio.getState());
  const shot = (n) => page.screenshot({ path: `${SHOTS}/gate-${vpName}-${n}.png` });
  const out = (R.data[`gate-${vpName}`] = {});

  await sleep(800);
  await shot('0-closed');
  const pre = await page.evaluate(() => ({
    locked: document.body.classList.contains('is-locked'),
    gateVisible: getComputedStyle(document.getElementById('gate')).display !== 'none',
    text: document.getElementById('gate-btn').innerText.replace(/\s+/g, ' ').trim(),
    sy: scrollY,
  }));
  check(id('1'), 'gate visible, body locked before tap', pre.locked && pre.gateVisible, JSON.stringify(pre));
  await page.mouse.move(200, 300);
  await page.mouse.wheel(0, 800);
  await sleep(300);
  check(id('2'), 'wheel does not scroll while gate is up', (await page.evaluate(() => scrollY)) === 0);

  const tClick = Date.now();
  // background gain sampler (the fade-in is 3 s; other checks below take longer than that)
  const gainLog = [];
  let sampling = true;
  const sampler = (async () => {
    while (sampling) {
      try { gainLog.push([Date.now() - tClick, (await A()).gain]); } catch { /* page closing */ }
      await sleep(120);
    }
  })();
  await page.click('#gate-btn');
  let st = null, tOk = null;
  while (Date.now() - tClick < 6000) {
    st = await A();
    if (st.context === 'running' && st.paused === false) { tOk = Date.now() - tClick; break; }
    await sleep(80);
  }
  out.audioReadyMs = tOk;
  check(id('3'), "AudioContext 'running' and music playing within 5 s of tap", tOk !== null && tOk < 5000, tOk === null ? JSON.stringify(st) : `${tOk} ms, ${JSON.stringify(st)}`);

  // gate fades out over 1.2 s
  await sleep(500);
  await shot('1-fading');
  let gone = null;
  while (Date.now() - tClick < 5000) {
    const d = await page.evaluate(() => getComputedStyle(document.getElementById('gate')).display);
    if (d === 'none') { gone = Date.now() - tClick; break; }
    await sleep(80);
  }
  const post = await page.evaluate(() => ({ locked: document.body.classList.contains('is-locked'), open: document.body.classList.contains('is-open'), inert: document.getElementById('scroll').inert }));
  check(id('4'), 'gate gone ~1.2-1.5 s after tap, body unlocked, scroll not inert', gone !== null && gone < 2500 && !post.locked && !post.inert, `gone at ${gone} ms ${JSON.stringify(post)}`);
  await page.mouse.wheel(0, 500);
  await sleep(600);
  const sy1 = await page.evaluate(() => scrollY);
  check(id('5'), 'wheel scrolls after unlock', sy1 > 0, `scrollY ${sy1}`);
  await page.evaluate(() => scrollTo(0, 0));

  // 3 s fade-in toward 0.7
  { const wait = tClick + 3800 - Date.now(); if (wait > 0) await sleep(wait); }
  sampling = false;
  await sampler;
  const near = (ms) => gainLog.reduce((b, s) => (Math.abs(s[0] - ms) < Math.abs(b[0] - ms) ? s : b), gainLog[0]);
  const samples = [near(300), near(1000), near(2000), near(3000), gainLog[gainLog.length - 1]];
  out.fadeIn = samples;
  const mono = gainLog.every((s, i) => i === 0 || s[1] >= gainLog[i - 1][1] - 0.01);
  const gEnd = samples[4][1];
  check(id('6'), 'music fades in over ~3 s to 0.7 (monotone ramp, ends within 0.66-0.74)', mono && samples[1][1] < 0.45 && samples[1][1] > 0.05 && gEnd > 0.66 && gEnd < 0.74, JSON.stringify(samples));

  // mute
  const btn = page.locator('#mute');
  const ap0 = await btn.getAttribute('aria-pressed');
  await btn.click();
  const ap1 = await btn.getAttribute('aria-pressed');
  await sleep(150);
  const gMid = (await A()).gain;
  await sleep(600);
  const sMuted = await A();
  check(id('7'), 'mute: aria-pressed false->true, gain ramps to ~0', ap0 === 'false' && ap1 === 'true' && sMuted.gain < 0.03 && sMuted.muted && gMid < 0.69, `pressed ${ap0}->${ap1}; gain @150ms ${gMid}, @750ms ${sMuted.gain}`);
  check(id('7b'), 'mute: music element keeps playing (gain-only mute)', sMuted.paused === false);
  await btn.click();
  const ap2 = await btn.getAttribute('aria-pressed');
  await sleep(750);
  const sUn = await A();
  check(id('8'), 'unmute: aria-pressed true->false, gain back to ~0.7', ap2 === 'false' && sUn.gain > 0.62 && !sUn.muted, `pressed ${ap2}; gain ${sUn.gain}`);

  // visibility
  await page.evaluate(() => {
    Object.defineProperty(document, 'hidden', { configurable: true, get: () => true });
    Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => 'hidden' });
    document.dispatchEvent(new Event('visibilitychange'));
  });
  await sleep(500);
  const sHid = await A();
  check(id('9'), 'tab hidden -> music paused (and context suspended)', sHid.paused === true && sHid.context === 'suspended', JSON.stringify(sHid));
  await page.evaluate(() => {
    Object.defineProperty(document, 'hidden', { configurable: true, get: () => false });
    Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => 'visible' });
    document.dispatchEvent(new Event('visibilitychange'));
  });
  let sVis = null;
  for (let i = 0; i < 25; i++) {
    await sleep(100);
    sVis = await A();
    if (sVis.paused === false && sVis.context === 'running') break;
  }
  check(id('10'), 'tab visible again -> music playing again', sVis.paused === false && sVis.context === 'running', JSON.stringify(sVis));

  // ---- walk to the finale through the real gate
  const g = await geometry(page);
  for (const [name, p] of [['intro', 0.5], ['letters', 0.5], ['growing', 0.5], ['transition', 0.5], ['fibers', 0.5], ['fibers', 0.95], ['finale', 0.05]]) {
    await scrollSettled(page, g, yFor(g, name, p));
  }
  await shot('2-before-finale');
  await scrollSettled(page, g, g.max, { timeout: 8000 });
  const tFin = Date.now();
  let lineState = null;
  while (Date.now() - tFin < 25000) {
    const f = await page.evaluate(() => window.__cf.finale());
    lineState = f;
    if (f && f.line === 'done') break;
    await sleep(150);
  }
  out.lineDoneMs = Date.now() - tFin;
  check(id('11'), 'finale line scramble-resolves to done', lineState && lineState.line === 'done', `${out.lineDoneMs} ms after reaching end; state ${JSON.stringify(lineState)}`);
  await page.waitForTimeout(400);
  await shot('3-finale-line');
  const line = await page.evaluate(() => {
    const h = document.getElementById('finale-line');
    const ems = h.querySelectorAll('em');
    const r = h.getBoundingClientRect();
    const cs = getComputedStyle(h);
    const ui = getComputedStyle(document.getElementById('finale-ui'));
    return {
      text: h.textContent,
      aria: h.getAttribute('aria-label'),
      emCount: ems.length,
      emText: ems[0] && ems[0].textContent,
      emStyle: ems[0] && getComputedStyle(ems[0]).fontStyle,
      tag: h.tagName,
      opacity: +cs.opacity,
      uiOpacity: +ui.opacity,
      rect: [r.left, r.top, r.right, r.bottom].map(Math.round),
      font: cs.fontFamily,
      color: cs.color,
      shadow: cs.textShadow,
      vw: innerWidth,
      vh: innerHeight,
      sw: document.documentElement.scrollWidth,
      lockup: [...h.querySelectorAll('.ch')].every((c) => c.textContent.length === 1),
    };
  });
  out.line = line;
  check(id('12'), 'finale #finale-line textContent exactly the sentence', line.text === LINE, JSON.stringify(line.text));
  check(id('13'), '"your" is the only <em> text and is italic', line.emCount === 1 && line.emText === 'your' && line.emStyle === 'italic', `ems ${line.emCount} "${line.emText}" ${line.emStyle}`);
  check(id('14'), 'aria-label equals the full sentence, element is <h2>', line.aria === LINE && line.tag === 'H2', `${line.tag} aria="${line.aria}"`);
  check(id('15'), 'line visible (opacity ~1) and inside viewport, no horizontal overflow', line.opacity > 0.95 && line.uiOpacity > 0.95 && line.rect[0] >= 0 && line.rect[2] <= line.vw && line.rect[3] <= line.vh && line.sw <= line.vw, JSON.stringify({ o: line.opacity, ui: line.uiOpacity, rect: line.rect, vw: line.vw, sw: line.sw }));

  // music swell
  let gs = null;
  for (let i = 0; i < 70; i++) {
    gs = await A();
    if (gs.gain > 0.97) break;
    await sleep(150);
  }
  out.swell = gs;
  check(id('16'), 'music swelled toward 1.0 at finale (level 1, gain > 0.95)', gs.level === 1 && gs.gain > 0.95, JSON.stringify(gs));

  // heart + replay
  let after = null;
  for (let i = 0; i < 40; i++) {
    after = await page.evaluate(() => ({ hidden: document.getElementById('finale-after').hidden, heart: document.getElementById('finale-heart').textContent.trim().length, replay: document.getElementById('finale-replay').getBoundingClientRect().height }));
    if (!after.hidden) break;
    await sleep(150);
  }
  await sleep(500);
  await shot('4-finale-after');
  check(id('17'), 'after the line: ♡ and replay link appear', !after.hidden && after.heart > 20 && after.replay > 0, JSON.stringify(after));
  const rbox = await page.evaluate(() => { const r = document.getElementById('finale-replay').getBoundingClientRect(); return [r.width, r.height]; });
  check(id('17b'), 'replay link tap target >= 24px tall (WCAG 2.2 AA min)', rbox[1] >= 24, `${rbox.map(Math.round).join('x')}`);
  await page.click('#finale-replay');
  let top = null;
  for (let i = 0; i < 40; i++) {
    await sleep(100);
    top = await page.evaluate(() => scrollY);
    if (top === 0) break;
  }
  await sleep(1500);
  const rp = await page.evaluate(() => ({ sy: scrollY, veil: document.getElementById('veil').classList.contains('is-on'), a: window.__cf.audio.getState(), p: Object.fromEntries(Object.entries(window.__cf.S).map(([k, s]) => [k, +s.p.toFixed(3)])), op: Object.fromEntries(Object.entries(window.__cf.S).map(([k, s]) => [k, s.opacity])) }));
  await shot('5-after-replay');
  check(id('18'), 'replay scrolls to top, veil gone, level back to 0.7', rp.sy === 0 && !rp.veil && rp.a.level === 0.7, JSON.stringify(rp));
  const stuck = Object.entries(rp.op).filter(([k, v]) => k !== 'letters' && v > 0.01).map(([k]) => k);
  check(id('18b'), 'after replay no stray scene layers visible', stuck.length === 0, `visible: ${stuck.join(',') || 'none'}; opacity ${JSON.stringify(rp.op)}`);

  // second pass: finale re-arms
  await scrollSettled(page, g, g.max, { timeout: 12000 });
  let again = null;
  const t2 = Date.now();
  while (Date.now() - t2 < 25000) {
    again = await page.evaluate(() => window.__cf.finale());
    if (again && again.line === 'done') break;
    await sleep(150);
  }
  const text2 = await page.evaluate(() => document.getElementById('finale-line').textContent);
  check(id('19'), 'finale re-arms after replay and resolves again', again && again.line === 'done' && text2 === LINE, JSON.stringify(again));
  await ctx.close();
}

// ------------------------------------------------------------------ FLOW (screenshots + blank-frame sweep)
const POS = {
  intro: [0, 0.5, 0.92],
  letters: [0.06, 0.3, 0.55, 0.8, 0.97],
  growing: [0.08, 0.3, 0.55, 0.8, 0.97],
  transition: [0.1, 0.4, 0.7, 0.95],
  fibers: [0.06, 0.3, 0.55, 0.8, 0.97],
  finale: [0.08, 0.3, 0.55, 0.8, 0.97],
};
async function runFlow(base, browser, vpName) {
  console.log(`\n== flow (${vpName}) ==`);
  const { ctx, page } = await openPage(browser, vpName, base + '/?skipgate', { label: 'flow' });
  await sleep(1500);
  const g = await geometry(page);
  R.data[`geometry-${vpName}`] = g;
  const files = [];
  const stats = {};
  for (const name of NAMES) {
    for (const p of POS[name]) {
      const y = yFor(g, name, p);
      await scrollSettled(page, g, y, { timeout: 8000 });
      if (name === 'finale' && p >= 0.3) await sleep(1200); // let the dissolve play a little
      const f = `${SHOTS}/flow-${vpName}-${name}-p${String(Math.round(p * 100)).padStart(2, '0')}.png`;
      const buf = await page.screenshot({ path: f });
      const L = await lum(buf);
      stats[`${name}@${p}`] = { mean: +L.mean.toFixed(2), lit: +L.lit.toFixed(4) };
      files.push(f);
    }
  }
  R.data[`flowShots-${vpName}`] = stats;
  const dark = Object.entries(stats).filter(([, s]) => s.lit < 0.003 && s.mean < 2).map(([k]) => k);
  check(`F-${vpName[0]}-1`, 'no all-black frames at the 27 screenshot positions', dark.length === 0, dark.length ? `black: ${dark.join(', ')}` : `${files.length} shots`);

  // fine sweep, back to top first
  await scrollSettled(page, g, 0);
  mkdirSync(`${SHOTS}/sweep-${vpName}`, { recursive: true });
  const step = Math.round(g.H * 0.06);
  const sweep = [];
  let prev = null;
  let i = 0;
  for (let y = 0; y <= g.max; y += step, i++) {
    await scrollSettled(page, g, y, { timeout: 3500, ready: false });
    const buf = await page.screenshot({ type: 'jpeg', quality: 45, scale: 'css' });
    const L = await lum(buf);
    let diff = 0;
    if (prev) { for (let k = 0; k < L.data.length; k++) diff += Math.abs(L.data[k] - prev[k]); diff /= L.data.length; }
    prev = L.data;
    const sec = NAMES.slice().reverse().find((n) => y >= g.sec[n].top - 1) || 'intro';
    const rec = { i, y, svh: +(y / g.H).toFixed(2), sec, p: +Math.min(1, (y - g.sec[sec].top) / g.sec[sec].h).toFixed(2), mean: +L.mean.toFixed(2), lit: +L.lit.toFixed(4), diff: +diff.toFixed(2) };
    sweep.push(rec);
    writeFileSync(`${SHOTS}/sweep-${vpName}/${String(i).padStart(3, '0')}-${sec}-p${Math.round(rec.p * 100)}.jpg`, buf);
  }
  R.data[`sweep-${vpName}`] = sweep;
  const blanks = sweep.filter((s) => s.lit < 0.003 && s.mean < 2);
  const pops = [...sweep].sort((a, b) => b.diff - a.diff).slice(0, 6);
  check(`F-${vpName[0]}-2`, 'sweep: no all-black frames across the whole page', blanks.length === 0, blanks.length ? blanks.map((s) => `${s.sec}@${s.p}(y${s.y})`).join(', ') : `${sweep.length} samples every 6svh`);
  info('largest frame-to-frame jumps (candidates for pop-ins):', pops.map((s) => `${s.sec}@${s.p} diff ${s.diff}`).join(' | '));
  const jumpy = sweep.filter((s) => s.diff > 28);
  check(`F-${vpName[0]}-3`, 'sweep: no extreme frame-to-frame jumps (mean abs luma diff > 28/255 between 6svh steps)', jumpy.length === 0, jumpy.length ? jumpy.map((s) => `${s.sec}@${s.p} diff ${s.diff}`).join(', ') : `max ${pops[0].diff}`);
  // contact sheets
  const files2 = readdirSync(`${SHOTS}/sweep-${vpName}`).filter((f) => f.endsWith('.jpg')).sort();
  const tw = vpName === 'desktop' ? 240 : 120, th = vpName === 'desktop' ? 150 : 260, cols = vpName === 'desktop' ? 6 : 12, per = cols * (vpName === 'desktop' ? 6 : 4);
  for (let s = 0; s * per < files2.length; s++) {
    const chunk = files2.slice(s * per, (s + 1) * per);
    const rows = Math.ceil(chunk.length / cols);
    const comps = [];
    for (let k = 0; k < chunk.length; k++) {
      const input = await sharp(`${SHOTS}/sweep-${vpName}/${chunk[k]}`).resize(tw, th, { fit: 'fill' }).toBuffer();
      comps.push({ input, left: (k % cols) * (tw + 4), top: Math.floor(k / cols) * (th + 4) });
    }
    await sharp({ create: { width: cols * (tw + 4), height: rows * (th + 4), channels: 3, background: '#303030' } }).composite(comps).png().toFile(`${SHOTS}/sheet-${vpName}-${s}.png`);
  }
  await ctx.close();
}

// ------------------------------------------------------------------ PERF
async function runPerf(base, browser, vpName) {
  console.log(`\n== perf (${vpName}) ==`);
  const { ctx, page } = await openPage(browser, vpName, base + '/?skipgate', { label: 'perf' });
  await sleep(1500);
  const g = await geometry(page);
  const measure = async (mode, y0, y1, ms) => {
    await page.evaluate(() => { for (const k in window.__cf.stats) delete window.__cf.stats[k]; });
    const d = await page.evaluate(
      ({ mode, y0, y1, ms }) =>
        new Promise((res) => {
          const d = [];
          let last = performance.now();
          const t0 = last;
          const f = (now) => {
            d.push(now - last);
            last = now;
            if (mode === 'scroll') scrollTo(0, y0 + (y1 - y0) * Math.min(1, (now - t0) / ms));
            if (now - t0 < ms) requestAnimationFrame(f);
            else res(d);
          };
          requestAnimationFrame(f);
        }),
      { mode, y0, y1, ms },
    );
    const stats = await page.evaluate(() => JSON.parse(JSON.stringify(window.__cf.stats)));
    d.shift();
    const frame = { n: d.length, avg: +(d.reduce((a, b) => a + b, 0) / d.length).toFixed(1), p95: +pct(d, 0.95).toFixed(1), max: +Math.max(...d).toFixed(1), fps: +(1000 / (d.reduce((a, b) => a + b, 0) / d.length)).toFixed(1) };
    const tick = {};
    for (const [k, s] of Object.entries(stats)) if (s.n > 0) tick[k] = { n: s.n, avg: +(s.sum / s.n).toFixed(2), max: +s.max.toFixed(1), over22: s.over22 };
    return { frame, tick };
  };
  const rows = {};
  for (const name of NAMES) {
    const y0 = yFor(g, name, name === 'intro' ? 0 : 0.1), y1 = yFor(g, name, name === 'intro' ? 0.95 : 0.9), yMid = yFor(g, name, 0.5);
    await scrollSettled(page, g, y0, { timeout: 12000 });
    await sleep(500);
    const scroll = await measure('scroll', y0, y1, 6000);
    await scrollSettled(page, g, yMid, { timeout: 8000 });
    await sleep(800);
    const idle = await measure('idle', yMid, yMid, 3000);
    rows[name] = { scroll, idle };
    const worst = (m) => Math.max(0, ...Object.values(m.tick).map((t) => t.avg));
    info(`${name.padEnd(10)} scroll frame avg ${scroll.frame.avg} p95 ${scroll.frame.p95} | idle frame avg ${idle.frame.avg} p95 ${idle.frame.p95} | tick avg ${worst(scroll)} / ${worst(idle)} ` + JSON.stringify({ scroll: scroll.tick, idle: idle.tick }));
  }
  R.data[`perf-${vpName}`] = rows;
  const slowTick = [], slowFrame = [];
  for (const [name, r] of Object.entries(rows))
    for (const mode of ['scroll', 'idle']) {
      for (const [k, t] of Object.entries(r[mode].tick)) if (t.avg > 8) slowTick.push(`${name}/${mode}/${k} avg ${t.avg}ms`);
      if (r[mode].frame.p95 > 33) slowFrame.push(`${name}/${mode} p95 ${r[mode].frame.p95}ms`);
    }
  check(`P-${vpName[0]}-1`, 'avg scene tick <= 8 ms in every section (headless software render)', slowTick.length === 0, slowTick.join('; ') || 'ok');
  check(`P-${vpName[0]}-2`, 'p95 frame time <= 33 ms in every section (headless software render)', slowFrame.length === 0, slowFrame.join('; ') || 'ok');
  await ctx.close();
}

// ------------------------------------------------------------------ REDUCED MOTION
async function runRM(base, browser, vpName) {
  console.log(`\n== reduced motion (${vpName}) ==`);
  const { ctx, page } = await openPage(browser, vpName, base + '/?skipgate', { label: 'rm', rm: true });
  await sleep(1200);
  const flag = await page.evaluate(() => window.__cf.reducedMotion);
  check(`R-${vpName[0]}-0`, 'reducedMotion flag picked up from media query', flag === true);
  const g = await geometry(page);
  const stats = {};
  for (const [name, p] of [['intro', 0.3], ['letters', 0.8], ['growing', 0.97], ['transition', 0.5], ['fibers', 0.85], ['fibers', 0.97], ['finale', 0.05]]) {
    await scrollSettled(page, g, yFor(g, name, p), { timeout: 8000 });
    await sleep(700);
    const f = `${SHOTS}/rm-${vpName}-${name}-p${Math.round(p * 100)}.png`;
    const buf = await page.screenshot({ path: f });
    const L = await lum(buf);
    stats[`${name}@${p}`] = { mean: +L.mean.toFixed(2), lit: +L.lit.toFixed(4) };
  }
  R.data[`rm-${vpName}`] = stats;
  const dark = Object.entries(stats).filter(([, s]) => s.lit < 0.003).map(([k]) => k);
  check(`R-${vpName[0]}-1`, 'reduced motion: each bouquet shows a settled (non-black) frame', dark.length === 0, dark.join(', ') || Object.keys(stats).join(', '));
  await scrollSettled(page, g, g.max, { timeout: 8000 });
  let ls = null;
  for (let i = 0; i < 80; i++) {
    ls = await page.evaluate(() => ({ f: window.__cf.finale(), o: +getComputedStyle(document.getElementById('finale-line')).opacity, ui: +getComputedStyle(document.getElementById('finale-ui')).opacity, text: document.getElementById('finale-line').textContent, anim: [...document.querySelectorAll('#finale-line .ch')].some((c) => c.classList.contains('is-scramble')) }));
    if (ls.o > 0.95 && ls.ui > 0.95) break;
    await sleep(150);
  }
  await sleep(2500);
  await page.screenshot({ path: `${SHOTS}/rm-${vpName}-finale-line.png` });
  check(`R-${vpName[0]}-2`, 'reduced motion: finale line fades in, exact text', ls.o > 0.95 && ls.ui > 0.95 && ls.text === LINE, JSON.stringify({ o: ls.o, ui: ls.ui, text: ls.text, f: ls.f }));
  // does reduced-motion page keep animating canvases? (sample idle tick count of fibers)
  const motion = await page.evaluate(() => new Promise((r) => { const c = document.getElementById('c-finale'); const a = c.toDataURL().length; setTimeout(() => r([a, document.getElementById('c-finale').toDataURL().length]), 1500); }));
  info('finale canvas dataURL length drift over 1.5 s (reduced motion):', motion.join(' -> '));
  await ctx.close();
}

// ------------------------------------------------------------------ LIGHTHOUSE
async function freePort() {
  return new Promise((res) => { const s = net.createServer(); s.listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => res(p)); }); });
}
async function runLH(base) {
  console.log('\n== lighthouse mobile ==');
  const port = await freePort();
  // chrome-launcher fails on this WSL box (Windows temp dir), so run Playwright's Chromium with a debugging port.
  const browser = await chromium.launch({ env: browserEnv(), args: [`--remote-debugging-port=${port}`, '--no-sandbox', '--autoplay-policy=no-user-gesture-required', '--enable-unsafe-swiftshader'] });
  const outFile = `${QA}/lh/${opt('lh-block', false) ? 'mobile-nomusic' : 'mobile'}.json`;
  const code = await new Promise((res) => {
    const p = spawn('npx', ['-y', 'lighthouse@12', base + '/', `--port=${port}`, '--output=json', `--output-path=${outFile}`, '--only-categories=performance,accessibility,best-practices,seo', '--quiet', ...(opt('lh-block', false) ? ['--blocked-url-patterns=*music.mp3'] : [])], { stdio: 'inherit', env: browserEnv() });
    p.on('exit', res);
  });
  await browser.close();
  if (code !== 0 || !existsSync(outFile)) {
    check('L-0', 'lighthouse ran', false, `exit ${code}`);
    return;
  }
  const j = JSON.parse(readFileSync(outFile, 'utf8'));
  const sc = Object.fromEntries(Object.entries(j.categories).map(([k, v]) => [k, Math.round(v.score * 100)]));
  const au = j.audits;
  const metrics = Object.fromEntries(['first-contentful-paint', 'largest-contentful-paint', 'total-blocking-time', 'cumulative-layout-shift', 'speed-index', 'interactive', 'total-byte-weight'].map((k) => [k, au[k] && au[k].displayValue]));
  const failing = Object.values(au).filter((a) => a.score !== null && a.score < 0.9 && a.scoreDisplayMode !== 'informative' && a.scoreDisplayMode !== 'notApplicable' && a.scoreDisplayMode !== 'manual').map((a) => `${a.id} (${Math.round(a.score * 100)}): ${a.title}`);
  R.data.lighthouse = { scores: sc, metrics, failing, fetchTime: j.fetchTime, runWarnings: j.runWarnings };
  check('L-1', 'Lighthouse mobile Performance >= 85', sc.performance >= 85, `${sc.performance}`);
  check('L-2', 'Lighthouse mobile Accessibility >= 95', sc.accessibility >= 95, `${sc.accessibility}`);
  info('scores', JSON.stringify(sc), 'metrics', JSON.stringify(metrics));
  info('audits < 0.9:', failing.join(' | '));
}

// ------------------------------------------------------------------ main
const base = await startServer();
R.base = base;
console.log('base', base, 'sections', want.join(','));
const browser = await launchBrowser();
try {
  if (want.includes('static')) await runStatic(base, browser);
  if (want.includes('gate')) for (const vp of ['desktop', 'mobile']) await runGate(base, browser, vp);
  if (want.includes('flow')) for (const vp of ['desktop', 'mobile']) await runFlow(base, browser, vp);
  if (want.includes('perf')) for (const vp of ['desktop', 'mobile']) await runPerf(base, browser, vp);
  if (want.includes('rm')) for (const vp of ['desktop', 'mobile']) await runRM(base, browser, vp);
} finally {
  await browser.close();
}
if (want.includes('lh')) await runLH(base);

// console summary check
const errs = [...R.console.errors, ...R.console.pageErrors];
check('C-1', 'zero console errors and zero page errors across all runs', errs.length === 0, errs.slice(0, 5).join(' | '));
check('C-2', 'no HTTP >= 400 responses', R.console.badResponses.length === 0, [...new Set(R.console.badResponses)].slice(0, 5).join(' | '));
const uniq = (a) => [...new Set(a.map((s) => s.replace(/^\[[^\]]*\] /, '')))];
console.log('\nwarnings (unique):', uniq(R.console.warnings));
console.log('failed requests:', uniq(R.console.failedRequests));
R.finishedAt = new Date().toISOString();
const only = opt('only', null);
writeFileSync(resolve(QA, only ? `results-${String(only).replace(/,/g, '+')}.json` : 'results.json'), JSON.stringify(R, null, 1));
const failed = R.checks.filter((c) => !c.pass);
console.log(`\n${R.checks.length - failed.length}/${R.checks.length} checks passed`);
for (const c of failed) console.log('FAILED', c.id, c.name, '—', c.detail);
if (server) await server.close();
process.exit(failed.length ? 1 : 0);
