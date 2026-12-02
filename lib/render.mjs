// Renders canvas artboards in headless Chrome (system Chrome through playwright-core, non-persistent context,
// model downloads off) through the local canvas server.
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { startServer, requireRuntime } from './server.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const require = createRequire(import.meta.url);

function loadPlaywright() {
  const tries = [process.env.BOOMERANG_PLAYWRIGHT, 'playwright-core', 'playwright', path.join(process.cwd(), 'node_modules', 'playwright-core')].filter(Boolean);
  // walk up from here looking for a node_modules/playwright-core
  let d = HERE;
  for (let i = 0; i < 8; i++) { tries.push(path.join(d, 'node_modules', 'playwright-core')); d = path.dirname(d); }
  for (const t of tries) { try { return require(t); } catch (e) { /* next */ } }
  throw new Error('playwright-core not found: run npm install in the boomerang folder, or set BOOMERANG_PLAYWRIGHT to its folder');
}

// Transitions and the caret are switched off. Animations are not: an element whose resting look comes from an
// animation (an entrance with fill "forwards" from opacity 0) would vanish. They are settled instead (settleAnimations).
export const FREEZE_CSS = '*,*::before,*::after{transition:none!important;caret-color:transparent!important}';

// Finite animations jump to their end (as the page looks once they have played), infinite ones stop on frame 0.
export async function settleAnimations(page) {
  await page.evaluate(() => {
    for (const a of document.getAnimations()) {
      try {
        const end = a.effect && a.effect.getComputedTiming().endTime;
        if (end === Infinity) { a.pause(); a.currentTime = 0; } else a.finish();
      } catch (e) { try { a.cancel(); } catch (e2) { /* gone */ } }
    }
  });
}

export async function withBrowser(fn) {
  const { chromium } = loadPlaywright();
  const browser = await chromium.launch({
    channel: 'chrome', headless: true,
    args: ['--disable-features=OptimizationGuideModelDownloading,OptimizationHintsFetching,OptimizationTargetPrediction,OptimizationHints',
      '--disable-component-update', '--font-render-hinting=none'],
  });
  try { return await fn(browser); } finally { await browser.close(); }
}

// Opens <root>/project/<file> as the canvas would and returns { page, ctx, port, close }.
export async function openBoard(browser, root, file, w, h) {
  const { server, port } = await startServer({ root });
  const ctx = await browser.newContext({ viewport: { width: Math.round(w), height: Math.round(h) }, deviceScaleFactor: 1 });
  const page = await ctx.newPage();
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  page.on('requestfailed', (r) => errors.push('request failed: ' + r.url()));
  page.on('response', (r) => { if (r.status() >= 400) errors.push(`${r.status()} ${new URL(r.url()).pathname}`); });
  await page.goto(`http://127.0.0.1:${port}/${file}`, { waitUntil: 'networkidle' });
  await page.addStyleTag({ content: FREEZE_CSS });
  await page.waitForFunction(() => document.querySelector('#dc-root [data-dc-tpl]'), null, { timeout: 20000 });
  await page.evaluate(async () => { await document.fonts.ready; await Promise.all([...document.images].map((i) => i.decode().catch(() => {}))); });
  await settleAnimations(page);
  await page.waitForTimeout(250);
  return { page, ctx, port, errors, close: async () => { await ctx.close(); server.close(); } };
}

// Screenshot of the artboard root (the first templated element) at 1x.
export async function shootBoard(page, out) {
  const box = await page.evaluate(() => {
    const r = document.querySelector('#dc-root [data-dc-tpl]').getBoundingClientRect();
    return { x: r.left, y: r.top, width: r.width, height: r.height };
  });
  await page.setViewportSize({ width: Math.max(1, Math.round(page.viewportSize().width)), height: Math.max(Math.round(box.height), 1) });
  await page.screenshot({ path: out, clip: { x: 0, y: 0, width: Math.round(box.width), height: Math.round(box.height) }, fullPage: true });
  return box;
}

export const WALK_JS = fs.readFileSync(path.join(HERE, 'walk.js'), 'utf8');
