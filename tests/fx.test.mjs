// The sub-modes of Time Map and Slit Scan (plan neofx-plan-submodes.md): Echo, Difference, RGB time split.

import { createRequire } from 'node:module';
import path from 'node:path';
import { assert, hasFfmpeg } from './lib/util.mjs';
import { makeFixtures } from '../tools/make-fixtures.mjs';
import { FIX_DIR } from './fixtures.test.mjs';
import { launch, open } from './playback.test.mjs';
import { echoRunIn, motionField } from '../src/gpu/post.js';
import { DEFAULTS, clone } from '../src/app/settings.js';

let chromium = null;
try {
  chromium = createRequire(import.meta.url)('playwright').chromium;
} catch {
  chromium = null;
}
const ok = () => chromium && hasFfmpeg();

// In the page: helpers on window (read the canvas, compare).
async function helpers(page) {
  await page.evaluate(() => {
    const N = window.neofx;
    window.__px = async () => (await N.gpu.call({ cmd: 'read' })).pixels;
    window.__maxDiff = (a, b) => { let m = 0; for (let i = 0; i < a.length; i++) m = Math.max(m, Math.abs(a[i] - b[i])); return m; };
    window.__chan = (a, b, c) => { let n = 0; for (let i = c; i < a.length; i += 4) if (a[i] !== b[i]) n++; return n; };
    window.__set = async (o) => { for (const [k, v] of Object.entries(o)) N.change(k, v); await N.applySettings(); };
  });
}

async function withVideo(file, fn, query = '') {
  const f = makeFixtures(FIX_DIR, [file]);
  const { browser, page, errors } = await launch({ width: 1280, height: 800 }, query, false);
  try {
    await open(page, path.join(FIX_DIR, f[file] ? file : file));
    await helpers(page);
    await fn(page);
    assert(!errors.length, `page errors: ${errors.join(' | ')}`);
  } finally {
    await browser.close();
  }
}

export const tests = [
  {
    name: 'Echo: the frames of the run-in (amount^k < 1/512, at most 60 in the preview); old settings get the defaults',
    fn() {
      const s = clone(DEFAULTS);
      assert(echoRunIn(s) === 0, 'off: no run-in');
      s.echo.on = true;
      s.echo.amount = 0.6;
      assert(echoRunIn(s) === 13, `0.6: ${echoRunIn(s)}`);
      s.echo.amount = 0.9;
      assert(echoRunIn(s) === 60, `0.9: ${echoRunIn(s)}`);
      s.echo.amount = 0.97;
      assert(echoRunIn(s) === 60 && echoRunIn(s, Infinity) === 205, `0.97: ${echoRunIn(s, Infinity)}`);
      assert(DEFAULTS.echo.on === false && DEFAULTS.diff.on === false && DEFAULTS.rgbSplit.on === false, 'off by default');
    },
  },
  {
    name: 'Echo (both GPU paths): off = the same pixels; a seek = playing in order (to 1 of 255); the export plays in order (steps, no run-ins)',
    timeout: 240000,
    async fn() {
      if (!ok()) return;
      for (const q of ['', '?gpu=main']) {
        await withVideo('color.mp4', async (page) => {
          const r = await page.evaluate(async () => {
            const N = window.neofx;
            await window.__set({ mode: 'timemap' });
            await N.player.seek(40);
            const off = await window.__px();
            await window.__set({ 'echo.on': true, 'echo.amount': 0.8, 'echo.zoom': 1.03, 'echo.rotate': 2 });
            for (let t = 0; t <= 50; t++) await N.player.seek(t);
            const inOrder = await window.__px();
            await N.player.seek(3);
            await N.player.seek(50);
            const seek = await window.__px();
            await N.player.seek(40);
            const on40 = await window.__px();
            await window.__set({ 'echo.on': false });
            await N.player.seek(40);
            const back = await window.__px();
            await window.__set({ 'echo.on': true });
            const s0 = await N.gpu.call({ cmd: 'postStats' });
            const ex = await N.exportVideo({ width: 320, height: 180, quality: 'low', keyint: 2, range: [0, 29], audio: false, hardware: 'hardware', name: 'e.mp4' });
            const s1 = await N.gpu.call({ cmd: 'postStats' });
            return { seek: window.__maxDiff(inOrder, seek), changed: window.__maxDiff(off, on40) > 20, back: window.__maxDiff(off, back), frames: ex.frames, steps: s1.steps - s0.steps, runIns: s1.runIns - s0.runIns };
          });
          assert(r.changed, 'Echo changes the picture');
          assert(r.back === 0, `Echo off: the same pixels (${r.back})`);
          assert(r.seek <= 1, `a seek = playing in order: ${r.seek}`);
          assert(r.frames === 30 && r.steps >= 29 && r.runIns <= 1, `the export: ${JSON.stringify(r)}`);
        }, q);
      }
    },
  },
  {
    name: 'Difference: Max delay 0 = flat grey (Grey) or black (Glow); a moving video shows its motion',
    timeout: 120000,
    async fn() {
      if (!ok()) return;
      await withVideo('color.mp4', async (page) => {
        const r = await page.evaluate(async () => {
          const N = window.neofx;
          const share = (px, f) => { let n = 0; for (let i = 0; i < px.length; i += 4) if (f(px[i], px[i + 1], px[i + 2])) n++; return n / (px.length / 4); };
          await window.__set({ mode: 'timemap', 'timemap.maxDelay': 0, 'diff.on': true });
          await N.player.seek(30);
          const grey = share(await window.__px(), (r, g, b) => Math.abs(r - 128) <= 1 && Math.abs(g - 128) <= 1 && Math.abs(b - 128) <= 1);
          await window.__set({ 'diff.style': 'glow' });
          await N.player.seek(31);
          const black = share(await window.__px(), (r, g, b) => r + g + b <= 3);
          await window.__set({ 'timemap.maxDelay': 20 });
          await N.player.seek(40);
          const moving = share(await window.__px(), (r, g, b) => r + g + b > 30);
          return { grey, black, moving };
        });
        assert(r.grey > 0.99, `flat grey: ${r.grey}`);
        assert(r.black > 0.99, `black: ${r.black}`);
        assert(r.moving > 0.05, `motion shows: ${r.moving}`);
      });
    },
  },
  {
    name: 'RGB time split (Time Map, Slit Scan): spread 0 = off; a spread changes red and blue, not green',
    timeout: 180000,
    async fn() {
      if (!ok()) return;
      await withVideo('color.mp4', async (page) => {
        const r = await page.evaluate(async () => {
          const N = window.neofx, out = {};
          for (const mode of ['timemap', 'slitscan']) {
            await window.__set({ mode, 'rgbSplit.on': false });
            if (mode === 'slitscan') await new Promise((res) => { const k = () => (N.analysis && !N.analysis.running ? res() : setTimeout(k, 100)); setTimeout(k, 300); });
            await N.player.seek(60);
            const off = await window.__px();
            await window.__set({ 'rgbSplit.on': true, 'rgbSplit.spread': 0 });
            await N.player.seek(60);
            const zero = await window.__px();
            await window.__set({ 'rgbSplit.spread': 12 });
            await N.player.seek(60);
            const on = await window.__px();
            await window.__set({ 'rgbSplit.mode': 'scale', 'rgbSplit.scale': 0.4 });
            await N.player.seek(60);
            const sc = await window.__px();
            await window.__set({ 'rgbSplit.mode': 'add' });
            out[mode] = { zero: window.__maxDiff(off, zero), r: window.__chan(off, on, 0), g: window.__chan(off, on, 1), b: window.__chan(off, on, 2), scaleG: window.__chan(off, sc, 1), scaleR: window.__chan(off, sc, 0) };
          }
          return out;
        });
        for (const [m, x] of Object.entries(r)) {
          assert(x.zero === 0, `${m}: spread 0 = off (${x.zero})`);
          assert(x.r > 100 && x.b > 100 && x.g === 0, `${m}: red and blue change, green not ${JSON.stringify(x)}`);
          assert(x.scaleR > 100 && x.scaleG === 0, `${m}: Scale ${JSON.stringify(x)}`);
        }
      });
    },
  },
  {
    name: 'Motion smear: the motion field (Node): the motion of a block is minus its vector, scaled; smoothing averages the blocks',
    fn() {
      const rec = { mvx: Int16Array.from([8, 0, 0, 0]), mvy: Int16Array.from([-4, 0, 0, 0]) };
      const a = motionField(rec, 2, 2, 2, 1, 0);
      assert(a[0] === -4 && a[1] === 1 && a[2] === 0, `scaled ${Array.from(a)}`);
      const b = motionField(rec, 2, 2, 2, 1, 1);
      assert(Math.abs(b[0] + 1) < 1e-6 && Math.abs(b[6] + 1) < 1e-6, `smoothed ${Array.from(b)}`);
      assert(motionField(null, 2, 2, 1, 1, 0) === null, 'no P-frame: none');
    },
  },
  {
    name: 'Motion smear: it waits for the mosh analysis (also with Mosh off), then drags the picture; a seek = playing in order',
    timeout: 180000,
    async fn() {
      if (!ok()) return;
      await withVideo('color.mp4', async (page) => {
        const r = await page.evaluate(async () => {
          const N = window.neofx;
          await window.__set({ mode: 'timemap', 'timemap.maxDelay': 0 });
          await N.player.seek(60);
          const plain = await window.__px();
          await window.__set({ 'smear.on': true, 'smear.amount': 0.85, 'smear.length': 3 });
          const waiting = /analysis/.test(document.querySelector('details[data-name="smear"]').textContent);
          const n = N.player.frameCount;
          await new Promise((res) => { const k = async () => ((await N.gpu.call({ cmd: 'moshStatus' })).count >= n ? res() : setTimeout(k, 200)); setTimeout(k, 300); });
          for (let t = 20; t <= 60; t++) await N.player.seek(t);
          const inOrder = await window.__px();
          await N.player.seek(4);
          await N.player.seek(60);
          const seek = await window.__px();
          let moved = 0;
          for (let i = 0; i < plain.length; i++) if (Math.abs(plain[i] - inOrder[i]) > 8) moved++;
          return { waiting, moved: moved / plain.length, seek: window.__maxDiff(inOrder, seek), mosh: N.settings.timemap.mosh };
        });
        assert(r.waiting && r.mosh === false, `waits for the analysis, Mosh off: ${JSON.stringify(r)}`);
        assert(r.moved > 0.02, `the smear changes the picture: ${r.moved}`);
        assert(r.seek <= 1, `a seek = playing in order: ${r.seek}`);
      });
    },
  },
  {
    name: 'ASCII in the engine: Echo and Motion smear on ASCII (a seek = playing in order), Difference stays off; the FX tab has Echo and Smear',
    timeout: 180000,
    async fn() {
      if (!ok()) return;
      await withVideo('color.mp4', async (page) => {
        const r = await page.evaluate(async () => {
          const N = window.neofx;
          await window.__set({ mode: 'ascii', 'diff.on': true });
          await N.player.seek(40);
          const plain = await window.__px(); // (Difference on: not in ASCII)
          await window.__set({ 'diff.on': false });
          const plain2 = await window.__px();
          await window.__set({ 'echo.on': true, 'echo.blend': 'mix', 'echo.amount': 0.7, 'echo.zoom': 1.05 });
          for (let t = 25; t <= 40; t++) await N.player.seek(t);
          const inOrder = await window.__px();
          await N.player.seek(3);
          await N.player.seek(40);
          const seek = await window.__px();
          await window.__set({ 'echo.on': false, 'smear.on': true, 'smear.amount': 0.85, 'smear.length': 3 });
          const n = N.player.frameCount;
          await new Promise((res) => { const k = async () => ((await N.gpu.call({ cmd: 'moshStatus' })).count >= n ? res() : setTimeout(k, 200)); setTimeout(k, 300); });
          await N.player.seek(40);
          const smear = await window.__px();
          await N.player.seek(41);
          const smear41 = await window.__px();
          let moved = 0, echoed = 0;
          for (let i = 0; i < plain2.length; i++) {
            if (Math.abs(plain2[i] - inOrder[i]) > 8) echoed++;
            if (Math.abs(plain2[i] - smear[i]) > 8) moved++;
          }
          N.change('smear.on', true);
          const fx = [...document.querySelectorAll('details[data-tab="fx"]')].map((d) => d.dataset.name);
          return { diffOff: window.__maxDiff(plain, plain2), echoed: echoed / plain2.length, seek: window.__maxDiff(inOrder, seek), moved: moved / plain2.length, fx, smear41: window.__maxDiff(smear, smear41) };
        });
        assert(r.diffOff === 0, `Difference is not in ASCII: ${r.diffOff}`);
        assert(r.echoed > 0.02 && r.seek <= 1, `Echo on ASCII, seek = in order: ${JSON.stringify(r)}`);
        assert(r.moved > 0.01, `Smear on ASCII: ${r.moved}`);
        assert(r.fx.includes('echo') && r.fx.includes('smear') && !r.fx.includes('diff'), `the FX tab: ${r.fx}`);
      });
    },
  },
  {
    name: 'ASCII views: Original = the source frame (as in Time Map), Split = the original left and the ASCII picture right; Map shows the ASCII picture',
    timeout: 120000,
    async fn() {
      if (!ok()) return;
      await withVideo('color.mp4', async (page) => {
        const r = await page.evaluate(async () => {
          const N = window.neofx;
          const at = async (o) => { await window.__set(o); await N.player.seek(30); return window.__px(); };
          const tmOrig = await at({ mode: 'timemap', view: 'original' });
          const asOrig = await at({ mode: 'ascii', view: 'original' });
          const asRes = await at({ view: 'result' });
          const asMap = await at({ view: 'map' });
          const split = await at({ view: 'split', splitPos: 0.5 });
          const { width: w, height: h } = await N.gpu.call({ cmd: 'read' });
          let left = 0, right = 0;
          for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
            const i = (y * w + x) * 4;
            if (x < w * 0.45) left = Math.max(left, Math.abs(split[i] - asOrig[i]));
            if (x > w * 0.55) right = Math.max(right, Math.abs(split[i] - asRes[i]));
          }
          return { orig: window.__maxDiff(tmOrig, asOrig), notAscii: window.__maxDiff(asOrig, asRes), map: window.__maxDiff(asMap, asRes), left, right };
        });
        assert(r.orig === 0 && r.notAscii > 50, `Original = the source: ${JSON.stringify(r)}`);
        assert(r.left === 0 && r.right === 0, `Split: ${JSON.stringify(r)}`);
        assert(r.map === 0, `Map in ASCII = its picture: ${r.map}`);
      });
    },
  },
  {
    name: 'Sound links: a link moves its slider with the sound (a test tone), per frame; the same frame the same picture after other playback; no sound: no change',
    timeout: 180000,
    async fn() {
      if (!ok()) return;
      await withVideo('code_aac.mp4', async (page) => {
        await page.waitForFunction(() => window.neofx.ascii && window.neofx.ascii.hasAudio, null, { timeout: 30000 });
        const r = await page.evaluate(async () => {
          const N = window.neofx;
          await window.__set({ mode: 'timemap', 'timemap.maxDelay': 10, 'map.type': 'radial' });
          await N.player.seek(45);
          const plain = await window.__px();
          N.change('sound.links', [{ source: 'level', target: 'timemap.maxDelay', amount: 0.05, smooth: 0 }]);
          await N.applySettings();
          const at = (await N.gpu.call({ cmd: 'soundAt', index: 45 })).settings.timemap.maxDelay;
          await N.player.seek(45);
          const a = await window.__px();
          for (const t of [80, 3, 60, 45]) await N.player.seek(t);
          const b = await window.__px();
          const panel = !!document.querySelector('details[data-name="sound"] [data-key="sound.links.0.amount"]');
          return { at, changed: window.__maxDiff(plain, a) > 20, again: window.__maxDiff(a, b), base: N.settings.timemap.maxDelay, panel };
        });
        assert(r.base === 10 && r.at > 30 && r.at <= 40, `the tone moves Max delay: ${r.at}`);
        assert(r.changed && r.again === 0, `the picture: ${JSON.stringify(r)}`);
        assert(r.panel, 'the link is in the Sound section');
      });
      await withVideo('color.mp4', async (page) => {
        const at = await page.evaluate(async () => {
          const N = window.neofx;
          N.change('sound.links', [{ source: 'level', target: 'timemap.maxDelay', amount: 0.5, smooth: 0 }]);
          await N.applySettings();
          return (await N.gpu.call({ cmd: 'soundAt', index: 30 })).settings.timemap.maxDelay;
        });
        assert(at === 30, `no sound: no change (${at})`);
      });
    },
  },
  {
    name: 'the FX tab: Mosh, Echo, Motion smear, Difference, RGB split; a switch shows its controls; RGB split is off with Mosh',
    timeout: 120000,
    async fn() {
      if (!ok()) return;
      await withVideo('color.mp4', async (page) => {
        await page.evaluate(() => window.neofx.change('mode', 'timemap', true));
        await page.click('.tabBar button[data-tab="fx"]');
        const vis = await page.evaluate(() => [...document.querySelectorAll('#inspector details')].filter((d) => d.offsetParent !== null).map((d) => d.dataset.name));
        assert(vis.join() === 'mosh,echo,smear,diff,rgb,sound', `the FX tab: ${vis}`);
        await page.click('[data-key="echo.on"] button[data-value="true"]');
        await page.waitForSelector('[data-key="echo.amount"]');
        await page.evaluate(() => window.neofx.change('timemap.mosh', true));
        const note = await page.textContent('details[data-name="rgb"]');
        assert(/off while Mosh is on/.test(note), note);
      });
    },
  },
];
