// Edge cases and resource checks: the page does no needless work (no DOM writes while paused, only
// the time, the frame and the timeline while playing); a 1-frame video; files that cannot open; the
// Max delay limit; repeated opens, mode switches and exports leave no growth (DOM nodes, listeners,
// workers, object URLs, image bitmaps).

import { createRequire } from 'node:module';
import fs from 'node:fs';
import path from 'node:path';
import { assert, hasFfmpeg, OUT_DIR, run } from './lib/util.mjs';
import { launch } from './playback.test.mjs';
import { TEST_PAGE } from '../tools/build.mjs';

let chromium = null;
try {
  chromium = createRequire(import.meta.url)('playwright').chromium;
} catch {
  chromium = null;
}

const DIR = path.join(OUT_DIR, 'edge');
const ff = (...a) => run('ffmpeg', ['-v', 'error', '-y', ...a]);
function clips() {
  fs.mkdirSync(DIR, { recursive: true });
  const f = (n) => path.join(DIR, n);
  if (!fs.existsSync(f('video.mp4'))) ff('-f', 'lavfi', '-i', 'testsrc2=s=320x180:r=30', '-f', 'lavfi', '-i', 'sine=frequency=220:sample_rate=48000', '-t', '3', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-g', '30', '-c:a', 'aac', '-shortest', f('video.mp4'));
  if (!fs.existsSync(f('one.mp4'))) ff('-f', 'lavfi', '-i', 'testsrc2=s=320x240:r=30', '-frames:v', '1', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', f('one.mp4'));
  if (!fs.existsSync(f('tone.wav'))) ff('-f', 'lavfi', '-i', 'sine=frequency=660:sample_rate=44100', '-t', '1', f('tone.wav'));
  if (!fs.existsSync(f('still.png'))) ff('-f', 'lavfi', '-i', 'testsrc2=s=400x300', '-frames:v', '1', f('still.png'));
  if (!fs.existsSync(f('clip.webm'))) fs.writeFileSync(f('clip.webm'), Buffer.from([0x1a, 0x45, 0xdf, 0xa3, 0, 0, 0, 0]));
  if (!fs.existsSync(f('bad.wav'))) fs.writeFileSync(f('bad.wav'), Buffer.alloc(20000, 7));
  return Object.fromEntries(['video.mp4', 'one.mp4', 'tone.wav', 'still.png', 'clip.webm', 'bad.wav'].map((n) => [n, f(n)]));
}

const openWait = async (page, files) => {
  await page.setInputFiles('#fileInput', [].concat(files));
  await page.waitForFunction(() => window.neofx.player.info && document.body.dataset.state === 'open' && document.getElementById('loading').hidden, null, { timeout: 30000 });
};
const message = (page) => page.evaluate(() => [document.getElementById('message'), document.getElementById('bubble')].filter((e) => !e.hidden).map((e) => e.textContent).join(' / '));

async function withPage(fn) {
  const { browser, page, errors } = await launch({ width: 1280, height: 800 }, '', false);
  try {
    await fn(page);
    assert(!errors.length, errors.join('; '));
  } finally {
    await browser.close();
  }
}

export const tests = [
  {
    name: 'redraws: nothing in the page changes while paused (every mode); while playing, only the time, the frame and the timeline',
    timeout: 120000,
    async fn() {
      if (!chromium || !hasFfmpeg()) return console.log('      (skipped: no Playwright or FFmpeg)');
      const f = clips();
      await withPage(async (page) => {
        await openWait(page, f['video.mp4']);
        const watch = (ms) => page.evaluate(async (ms) => {
          const seen = new Map();
          const mo = new MutationObserver((list) => {
            for (const m of list) {
              const t = m.target.nodeType === 3 ? m.target.parentElement : m.target;
              const k = `${t.id || t.className || t.tagName}:${m.type}${m.attributeName ? '.' + m.attributeName : ''}`;
              seen.set(k, (seen.get(k) || 0) + 1);
            }
          });
          mo.observe(document.body, { subtree: true, childList: true, attributes: true, characterData: true });
          await new Promise((r) => setTimeout(r, ms));
          mo.disconnect();
          return [...seen];
        }, ms);
        for (const mode of ['ascii', 'timemap', 'slitscan']) {
          await page.evaluate((m) => window.neofx.change('mode', m, true), mode);
          await page.waitForTimeout(1500);
          const idle = await watch(1500);
          assert(!idle.length, `${mode}, paused: ${JSON.stringify(idle)}`);
          await page.evaluate(() => { const P = window.neofx.player; P.loop = true; P.play(); });
          const play = await watch(1500);
          await page.evaluate(() => window.neofx.player.pause());
          const other = play.filter(([k]) => !/^(time|frame):childList$/.test(k));
          assert(!other.length, `${mode}, playing: only the time and the frame change: ${JSON.stringify(other)}`);
        }
      });
    },
  },
  {
    name: 'a 1-frame video (every mode, export); Max delay is limited to the video and the frame store, also through change()',
    timeout: 120000,
    async fn() {
      if (!chromium || !hasFfmpeg()) return console.log('      (skipped: no Playwright or FFmpeg)');
      const f = clips();
      await withPage(async (page) => {
        await openWait(page, f['one.mp4']);
        const r = await page.evaluate(async () => {
          const N = window.neofx, P = N.player;
          for (const m of ['timemap', 'slitscan', 'ascii']) {
            N.change('mode', m, true);
            await N.applySettings();
            P.play();
            await new Promise((res) => setTimeout(res, 200));
            P.pause();
            P.step(1);
            await P.seek(0);
          }
          N.change('mode', 'timemap', true);
          const ex = await N.exportVideo({ width: 320, height: 240, quality: 'high', keyint: 2, range: [0, 0], audio: false, hardware: 'hardware', name: 'o.mp4' });
          return { n: P.frameCount, frames: ex.frames, max: Number(document.querySelector('[data-key="timemap.maxDelay"] input[type=range]').max), delay: N.settings.timemap.maxDelay };
        });
        assert(r.n === 1 && r.frames === 1 && r.max === 0 && r.delay === 0, JSON.stringify(r));
        await openWait(page, f['video.mp4']);
        const d = await page.evaluate(async () => {
          const N = window.neofx;
          N.change('timemap.maxDelay', 99999);
          const plain = N.settings.timemap.maxDelay;
          N.change('timemap.mosh', true);
          N.change('timemap.maxDelay', 99999);
          const mosh = N.settings.timemap.maxDelay;
          N.change('timemap.mosh', false);
          return { plain, mosh, n: N.player.frameCount, store: N.store.n };
        });
        assert(d.plain === Math.min(d.store, d.n) - 1 && d.mosh === d.n - 1, `Max delay limit ${JSON.stringify(d)}`);
      });
    },
  },
  {
    name: 'files that cannot open: a WebM (refused), a corrupt WAV (a message; the video and its sound stay)',
    timeout: 120000,
    async fn() {
      if (!chromium || !hasFfmpeg()) return console.log('      (skipped: no Playwright or FFmpeg)');
      const f = clips();
      await withPage(async (page) => {
        await page.setInputFiles('#fileInput', f['clip.webm']);
        await page.waitForTimeout(800);
        const m1 = await message(page);
        assert(/Open a video \(MP4, MOV\)/.test(m1) && (await page.evaluate(() => document.body.dataset.state)) !== 'open', `WebM: ${m1}`);
        await openWait(page, f['video.mp4']);
        await page.setInputFiles('#fileInput', f['bad.wav']);
        await page.waitForFunction(() => document.getElementById('loading').hidden && !document.getElementById('message').hidden, null, { timeout: 15000 });
        const m2 = await message(page);
        const s = await page.evaluate(() => { const x = window.neofx.sources(); return [!!x.video, !!x.audio]; });
        assert(/bad\.wav/.test(m2) && s[0] && !s[1], `bad WAV: ${m2} ${s}`);
      });
    },
  },
  {
    name: 'zoom: the slider at the right end of the transport; out (the preview lower, black at the sides), in (the bubble with the frame; drag its window to move the view; drag its bar to move it); a double click: 100 %',
    timeout: 120000,
    async fn() {
      if (!chromium || !hasFfmpeg()) return console.log('      (skipped: no Playwright or FFmpeg)');
      const f = clips();
      await withPage(async (page) => {
        await openWait(page, f['video.mp4']);
        const R = (sel) => page.evaluate((sel) => { const r = document.querySelector(sel).getBoundingClientRect(); return { x: r.left, y: r.top, w: r.width, h: r.height, r: r.right, b: r.bottom }; }, sel);
        const tr = await R('#transport'), sl = await R('#zoomSlider');
        assert(Math.abs(tr.r - sl.r) < 16, `the slider at the right end ${JSON.stringify([tr, sl])}`);
        const set = (v) => page.evaluate((v) => { const s = document.getElementById('zoomSlider'); s.value = v; s.dispatchEvent(new Event('input')); }, v);
        const full = await R('#preview');
        await set(-100);
        const out = { pv: await R('#preview'), v: await R('#view'), nav: await page.evaluate(() => document.getElementById('zoomNav').hidden) };
        assert(Math.abs(out.pv.h - full.h * 0.25) < 2 && Math.abs(out.v.w - full.w * 0.25) < 2 && Math.abs(out.v.x - full.w * 0.375) < 2 && out.nav, `zoomed out ${JSON.stringify(out)}`);
        await set(50);
        const zin = { pv: await R('#preview'), v: await R('#view'), nav: await page.evaluate(() => document.getElementById('zoomNav').hidden) };
        assert(Math.abs(zin.pv.h - full.h) < 2 && zin.v.w > full.w * 2.5 && !zin.nav, `zoomed in ${JSON.stringify(zin)}`);
        // The bubble shows the frame: after a seek, its thumbnail follows (testsrc2: bright colours; at
        // the last frame most of the Time Map is past the end: black).
        const lum = () => page.evaluate(() => { const c = document.querySelector('#zoomNav .thumb'); const d = c.getContext('2d').getImageData(0, 0, c.width, c.height).data; let t = 0; for (let i = 0; i < d.length; i += 4) t += d[i] + d[i + 1] + d[i + 2]; return t / (d.length / 4); });
        await page.evaluate(() => window.neofx.player.seek(40));
        await page.waitForTimeout(500);
        const t40 = await lum();
        await page.evaluate(() => window.neofx.player.seek(window.neofx.player.frameCount - 1));
        await page.waitForTimeout(500);
        const t2 = await lum();
        assert(t40 > 100 && Math.abs(t40 - t2) > 20, `the thumbnail shows the frame and follows a seek: ${t40} -> ${t2}`);
        // Drag the window of the bubble to its bottom-left corner: the view moves there.
        const w = await R('#zoomNav .win'), pic = await R('#zoomNav .pic');
        await page.mouse.move(w.x + w.w / 2, w.y + w.h / 2);
        await page.mouse.down();
        await page.mouse.move(pic.x, pic.b, { steps: 4 });
        await page.mouse.up();
        const v = await page.evaluate(() => window.neofx.preview.visible());
        assert(v[0] < 0.01 && v[1] + v[3] > 0.99, `the view at the bottom left ${v}`);
        // Drag the bar: the bubble moves; the view does not.
        const g = await R('#zoomNav .grip'), n0 = await R('#zoomNav');
        await page.mouse.move(g.x + g.w / 2, g.y + g.h / 2);
        await page.mouse.down();
        await page.mouse.move(g.x + g.w / 2 - 200, g.y + g.h / 2 + 50, { steps: 4 });
        await page.mouse.up();
        const n1 = await R('#zoomNav'), v2 = await page.evaluate(() => window.neofx.preview.visible());
        assert(Math.abs(n1.x - (n0.x - 200)) < 2 && Math.abs(n1.y - (n0.y + 50)) < 2 && v2.join() === v.join(), `the bubble moved ${JSON.stringify([n0, n1])}`);
        // A double click on the slider: 100 %, the bubble hides.
        await page.dblclick('#zoomSlider');
        const r = await page.evaluate(() => [window.neofx.preview.zoom, document.getElementById('zoomSlider').value, document.getElementById('zoomNav').hidden]);
        const back = await R('#view');
        assert(r[0] === 1 && r[1] === '0' && r[2] && Math.abs(back.w - full.w) < 1 && Math.abs(back.x) < 1, `reset ${JSON.stringify([r, back])}`);
      });
    },
  },
  {
    name: 'leaks: repeated opens (video, audio, picture, both), mode switches, presets and exports: DOM nodes, listeners, workers, object URLs and image bitmaps do not grow',
    timeout: 300000,
    async fn() {
      if (!chromium || !hasFfmpeg()) return console.log('      (skipped: no Playwright or FFmpeg)');
      const f = clips();
      const browser = await chromium.launch({ args: ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader'] });
      try {
        const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
        const errors = [];
        page.on('pageerror', (e) => errors.push(String(e)));
        page.on('console', (m) => (m.type() === 'error' || /garbage collected/.test(m.text())) && errors.push(m.text()));
        await page.addInitScript(() => {
          const C = (window.__count = { workers: 0, ended: 0, urls: 0, revoked: 0, bitmaps: 0, closed: 0 });
          const W = window.Worker;
          window.Worker = function (...a) {
            const w = new W(...a);
            C.workers++;
            const t = w.terminate.bind(w);
            w.terminate = () => { C.ended++; t(); };
            return w;
          };
          window.Worker.prototype = W.prototype;
          const cu = URL.createObjectURL, ru = URL.revokeObjectURL;
          URL.createObjectURL = (o) => { C.urls++; return cu(o); };
          URL.revokeObjectURL = (u) => { C.revoked++; return ru(u); };
          const cib = window.createImageBitmap;
          window.createImageBitmap = async (...a) => {
            const bm = await cib(...a);
            C.bitmaps++;
            const cl = bm.close.bind(bm);
            bm.close = () => { C.closed++; cl(); };
            return bm;
          };
        });
        const cdp = await page.context().newCDPSession(page);
        await cdp.send('Performance.enable');
        await page.goto(new URL(`../dist/${TEST_PAGE}`, import.meta.url).href);
        await page.waitForFunction(() => window.neofx && window.neofx.player);
        await page.evaluate(() => (window.neofx.keepMode = true));
        const snap = async () => {
          for (let i = 0; i < 2; i++) {
            await cdp.send('HeapProfiler.collectGarbage');
            await page.waitForTimeout(200);
          }
          const m = Object.fromEntries((await cdp.send('Performance.getMetrics')).metrics.map((x) => [x.name, x.value]));
          const c = await page.evaluate(() => window.__count);
          return { nodes: m.Nodes, listeners: m.JSEventListeners, liveWorkers: c.workers - c.ended, urls: c.urls - c.revoked, bitmaps: c.bitmaps - c.closed };
        };
        const round = async () => {
          await openWait(page, f['video.mp4']);
          await page.evaluate(async () => {
            const N = window.neofx;
            for (let i = 0; i < 9; i++) {
              N.change('mode', ['timemap', 'slitscan', 'ascii'][i % 3], true);
              await new Promise((r) => setTimeout(r, 50));
            }
            N.change('mode', 'timemap', true);
            for (let i = 0; i < 3; i++) N.randomize(undefined, 7 + i);
            await N.applySettings();
            N.player.play();
            await new Promise((r) => setTimeout(r, 500));
            N.player.pause();
            const r = await N.exportVideo({ width: 160, height: 90, quality: 'low', keyint: 2, range: [0, 14], audio: true, hardware: 'hardware', name: 'x.mp4' });
            if (r && r.release) r.release();
          });
          await openWait(page, f['tone.wav']);
          await openWait(page, f['still.png']);
          await openWait(page, [f['still.png'], f['tone.wav']]);
          await openWait(page, [f['video.mp4'], f['tone.wav']]);
        };
        await round();
        await round();
        const a = await snap();
        for (let i = 0; i < 3; i++) await round();
        const b = await snap();
        console.log(`      | after 2 rounds ${JSON.stringify(a)}; after 5 ${JSON.stringify(b)}`);
        assert(b.nodes <= a.nodes + 20 && b.listeners <= a.listeners + 10, `DOM ${JSON.stringify([a, b])}`);
        assert(b.liveWorkers === a.liveWorkers && b.urls === a.urls && b.bitmaps === a.bitmaps, `resources ${JSON.stringify([a, b])}`);
        assert(!errors.length, errors.join('; '));
      } finally {
        await browser.close();
      }
    },
  },
];
