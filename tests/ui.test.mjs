// Phase 11 (plan §14): the UI finish. "Playwright UI tests pass on a desktop and a phone-size viewport."
// Layouts (§12.2, §12.3), the curve editor (§12.6), Randomize, presets, undo / redo (§12.5), the
// keyboard (§12.7), the start screen (§12.9), Split view and zoom.

import { createRequire } from 'node:module';
import fs from 'node:fs';
import { execFileSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';
import path from 'node:path';
import { assert, hasFfmpeg, OUT_DIR } from './lib/util.mjs';
import { grayPng } from './lib/png.mjs';
import { makeFixtures } from '../tools/make-fixtures.mjs';
import { FIX_DIR } from './fixtures.test.mjs';
import { launch, open } from './playback.test.mjs';
import { TEST_PAGE } from '../tools/build.mjs';
import { History } from '../src/app/history.js';
import { rng, randomizeSection, RANDOM_SECTIONS } from '../src/app/random.js';
import { PRESETS, PRESET_GROUPS, presetGroup, modePresets, applyPreset, parsePresetFile, presetFile, merge } from '../src/app/presets.js';
import { MAPS } from '../src/maps/builtin.js';
import { DEFAULTS, clone } from '../src/app/settings.js';
import { monotoneCurve } from '../src/maps/curve.js';

let chromium = null;
try {
  chromium = createRequire(import.meta.url)('playwright').chromium;
} catch {
  chromium = null;
}

const DESKTOP = { width: 1280, height: 800 };
const PHONE = { width: 390, height: 844 };

async function withApp(viewport, fn, opts = {}) {
  if (!chromium || !hasFfmpeg()) return console.log('      (skipped: no Playwright or FFmpeg)');
  const f = makeFixtures(FIX_DIR, ['color.mp4', 'code.mp4']);
  const { browser, page, errors } = await launch(viewport, '', false);
  if (opts.noKeepMode) await page.evaluate(() => (window.neofx.keepMode = false));
  try {
    if (!opts.noFile) await open(page, f[opts.file || 'color.mp4']);
    if (opts.setFile) {
      // The File object, without the change event of the input (the test opens it itself).
      const buf = fs.readFileSync(f['color.mp4']).toString('base64');
      await page.evaluate((b64) => {
        const u = Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
        window.__file = new File([u], 'color.mp4', { type: 'video/mp4' });
      }, buf);
    }
    await fn(page, f);
    if (!opts.allowErrors) assert(!errors.length, errors.join('; '));
  } finally {
    await browser.close();
  }
}

const S = (page) => page.evaluate(() => JSON.parse(JSON.stringify(window.neofx.settings)));
const noOverflow = (page) => page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1);

export const tests = [
  {
    name: 'history, randomize, presets (Node): one step for a drag, undo / redo; seeded random looks; preset files',
    fn() {
      const h = new History();
      h.record('a', 'x', 0);
      assert(!h.record('a2', 'x', 100), 'a fast change of the same path joins');
      h.record('b', 'y', 200);
      assert(h.undo('c') === 'b' && h.undo('b') === 'a' && !h.canUndo && h.redo('a') === 'b', 'undo / redo');
      h.cut();
      assert(h.record('b', 'y', 250), 'after a cut, a new step');
      const lim = { maxDelay: 200, maxAge: 600 };
      for (const sec of RANDOM_SECTIONS) {
        const a = randomizeSection(clone(DEFAULTS), sec, rng(42), lim), b = randomizeSection(clone(DEFAULTS), sec, rng(42), lim);
        assert(JSON.stringify(a) === JSON.stringify(b), `${sec}: the same seed, the same look`);
      }
      const c = randomizeSection(clone(DEFAULTS), 'time', rng(1), lim);
      assert(c.timemap.maxDelay >= 1 && c.timemap.maxDelay <= 120 && JSON.stringify(c.map) === JSON.stringify(DEFAULTS.map), 'one section only, safe range');
      assert(PRESETS.length >= 12 && PRESETS.some((p) => p.s.mode === 'timemap') && PRESETS.some((p) => p.s.mode === 'slitscan'), 'presets cover the modes');
      assert(PRESETS.every((p) => !p.s.cutout && !p.s.subject && !(p.s.slitscan && 'source' in p.s.slitscan)), 'no preset uses the removed cutout');
      // Every Time Map preset names its map (a preset with map options too keeps its map type).
      const badMaps = PRESETS.filter((p) => p.s.mode === 'timemap' && !(p.s.map && p.s.map.type && applyPreset(clone(DEFAULTS), p).map.type === p.s.map.type)).map((p) => p.id);
      assert(!badMaps.length && new Set(PRESETS.map((p) => p.id)).size === PRESETS.length, `preset maps / ids: ${badMaps}`);
      // The old Perfect loop setting (saved settings, preset files) is Loop pixels now.
      const old = parsePresetFile(JSON.stringify({ app: 'neofx', settings: { mode: 'timemap', timemap: { maxDelay: 9, perfectLoop: true } } })).settings;
      assert(old.loopPixels === true && !('perfectLoop' in old.timemap) && old.timemap.maxDelay === 9, `migrated ${JSON.stringify(old.timemap)} ${old.loopPixels}`);
      assert(applyPreset({ ...clone(DEFAULTS), loopPixels: true }, PRESETS[0]).loopPixels === true, 'a preset keeps Loop pixels');
      // Each preset is in a group of the gallery; each preset is a different look.
      assert(PRESETS.every((p) => PRESET_GROUPS.some(([g]) => g === presetGroup(p)) && ['timemap', 'slitscan'].includes(p.s.mode)), 'each preset: a group, a mode');
      assert(['timemap', 'slitscan'].every((m) => modePresets(m).length >= 8) && modePresets('timemap').length + modePresets('slitscan').length === PRESETS.length, 'at least 8 presets in each mode');
      const looks = PRESETS.map((p) => JSON.stringify(applyPreset(clone(DEFAULTS), p)));
      assert(new Set(looks).size === PRESETS.length, 'no two presets give the same settings');
      // The values of the presets are in the ranges of the inspector (the map params of each type).
      for (const p of PRESETS.filter((x) => x.s.mode === 'timemap')) {
        const spec = MAPS.find((m) => m.id === p.s.map.type);
        for (const [k, v] of Object.entries(p.s.map.params[p.s.map.type] || {})) {
          const row = spec.params.find((x) => x[0] === k);
          assert(row && v >= row[2] && v <= row[3], `${p.id}: map param ${k} = ${v}`);
        }
      }
      // A Mosh preset turns Mosh on and sets its Refresh; it keeps the encoder look and the mosh size (no
      // new encode); the other presets keep the mosh look (and turn Mosh off).
      const curM = clone(DEFAULTS);
      Object.assign(curM.mosh, { size: 720, qp: 40 });
      const dm = applyPreset(curM, PRESETS.find((x) => x.id === 'moshmelt'));
      assert(dm.mode === 'timemap' && dm.timemap.mosh && dm.mosh.qp === 40 && dm.mosh.skipBias === DEFAULTS.mosh.skipBias && dm.mosh.size === 720 && dm.mosh.refresh === 0.02, `mosh preset ${JSON.stringify(dm.mosh)}`);
      const tr = applyPreset(curM, PRESETS.find((x) => x.id === 'moshtrail'));
      assert(tr.mode === 'slitscan' && tr.slitscan.mosh, 'the Mosh trail preset');
      const tm = applyPreset(curM, PRESETS.find((x) => x.id === 'wave'));
      assert(tm.mosh.qp === 40 && tm.mosh.size === 720 && !tm.timemap.mosh, 'a Time Map preset keeps the mosh look, Mosh off');
      // Delay steps: one range 1..64 (1 = smooth); an old 0 opens as 1.
      const oldSteps = parsePresetFile(JSON.stringify({ app: 'neofx', settings: { mode: 'timemap', timemap: { steps: 0 } } })).settings;
      assert(DEFAULTS.timemap.steps === 1 && oldSteps.timemap.steps === 1 && parsePresetFile(JSON.stringify({ app: 'neofx', settings: { timemap: { steps: 7 } } })).settings.timemap.steps === 7, `delay steps ${oldSteps.timemap.steps}`);
      for (const sec of RANDOM_SECTIONS) {
        const st = randomizeSection(clone(DEFAULTS), sec, rng(9), lim).timemap.steps;
        assert(st >= 1 && st <= 64, `randomize steps ${st}`);
      }
      // The Datamosh mode (removed): saved settings and preset files open as Time Map with Mosh on.
      const oldDm = parsePresetFile(JSON.stringify({ app: 'neofx', settings: { mode: 'datamosh', mosh: { size: 480, fps: 24, guide: 0.4, preview: true, qp: 36 } } })).settings;
      assert(oldDm.mode === 'timemap' && oldDm.timemap.mosh && oldDm.mosh.qp === 36 && !('guide' in oldDm.mosh) && !('fps' in oldDm.mosh), `migrated ${JSON.stringify(oldDm.mosh)}`);
      // The cutout (removed): old settings and preset files load without it; a subject map becomes Radial,
      // the Mask view the result, the Subject edge source the line.
      const oldCut = parsePresetFile(JSON.stringify({ app: 'neofx', settings: { mode: 'slitscan', view: 'mask', cutout: { mode: 'scan', luma: { on: true } }, subject: { on: true }, map: { type: 'subjectdist' }, slitscan: { source: 'edge', edgeAngle: 90, maxAgeEdge: 60, rate: 2 } } })).settings;
      assert(!('cutout' in oldCut) && !('subject' in oldCut) && oldCut.view === 'result' && oldCut.map.type === 'radial'
        && !('source' in oldCut.slitscan) && !('edgeAngle' in oldCut.slitscan) && !('maxAgeEdge' in oldCut.slitscan) && oldCut.slitscan.rate === 2 && oldCut.mode === 'slitscan', `migrated ${JSON.stringify(oldCut.slitscan)}`);
      const cur = merge(DEFAULTS, { view: 'original' });
      const s = applyPreset(cur, PRESETS.find((p) => p.id === 'twistscan'));
      assert(s.view === 'original' && s.mode === 'slitscan', 'a preset keeps the view');
      const file = presetFile(s, '0.1.0', { mapImage: 'data:image/png;base64,AA==' });
      const back = parsePresetFile(JSON.stringify(file));
      assert(JSON.stringify(back.settings) === JSON.stringify(s) && back.assets.mapImage, 'file round trip');
      const partial = parsePresetFile(JSON.stringify({ app: 'neofx', version: '0.0.1', settings: { mode: 'slitscan' } }));
      assert(partial.settings.timemap.maxDelay === 30 && partial.settings.mode === 'slitscan', 'a partial file gets the defaults');
      let bad = false;
      try {
        parsePresetFile('{"app":"other"}');
      } catch {
        bad = true;
      }
      assert(bad, 'not a neofx file');
    },
  },
  {
    name: 'desktop: the bottom bar, the transport above the preview (one row), the preview the full width (its height from the video), the settings below it (the page scrolls), Split view, no zoom, no horizontal scroll',
    timeout: 180000,
    async fn() {
      await withApp(DESKTOP, async (page) => {
        for (const id of ['openBtn', 'undoBtn', 'redoBtn', 'exportBtn', 'muteBtn']) assert(await page.isVisible(`#${id}`), `${id} visible`);
        for (const id of ['presetsBtn', 'menuBtn', 'sizer', 'inspectorBox', 'topBar']) assert(!(await page.$(`#${id}`)), `no #${id}`);
        // One sheet: the preview is the full width, as tall as the video's shape (color.mp4: 4:3), the
        // picture fills it; the transport and the panel follow.
        const r = await page.evaluate(() => ({ pv: document.getElementById('preview').getBoundingClientRect().toJSON(), v: document.getElementById('view').getBoundingClientRect().toJSON(), tr: document.getElementById('transport').getBoundingClientRect().toJSON(), pa: document.getElementById('panel').getBoundingClientRect().toJSON(), w: innerWidth, sh: document.documentElement.scrollHeight, h: innerHeight }));
        assert(Math.abs(r.pv.width - r.w) < 1 && Math.abs(r.pv.height - r.w * 0.75) < 2, `the preview is the full width, 4:3 ${JSON.stringify(r.pv)}`);
        assert(Math.abs(r.v.width - r.pv.width) < 2 && Math.abs(r.v.height - r.pv.height) < 2, `the picture fills it ${JSON.stringify(r.v)}`);
        assert(r.tr.top >= -1 && r.pv.top >= r.tr.bottom - 1 && r.pa.top >= r.pv.bottom - 1 && r.sh > r.h + 200, `the transport above the preview, the settings below, the page scrolls ${JSON.stringify(r)}`);
        // Wide: one row (the timeline, the view switch and the zoom in it).
        const row = await page.evaluate(() => ['#transport .strip', '#viewBar', '#zoomSlider', '[data-act=play]'].map((q) => Math.round(document.querySelector(q).getBoundingClientRect().top + document.querySelector(q).getBoundingClientRect().height / 2)));
        assert(Math.max(...row) - Math.min(...row) < 4, `one row ${row}`);
        // The drawer is as tall as its controls (no scroll inside it); the tabs: one row at its top,
        // under the mode switch, above the first section.
        const dr = await page.evaluate(() => {
          const p = document.getElementById('panel'), t = document.querySelector('.tabBar').getBoundingClientRect();
          const ins = document.getElementById('inspector').getBoundingClientRect(), mb = document.getElementById('modeBar').getBoundingClientRect();
          const first = [...document.querySelectorAll('#inspector details')].find((d) => d.offsetParent !== null).getBoundingClientRect();
          const inner = [p, document.getElementById('inspector')].some((e) => e.scrollHeight > e.clientHeight + 1 && /auto|scroll/.test(getComputedStyle(e).overflowY));
          const rows = new Set([...document.querySelectorAll('.tabBar button')].map((b) => Math.round(b.getBoundingClientRect().top))).size;
          return { inner, top: t.top - ins.top, under: t.top >= mb.bottom - 1, above: t.bottom <= first.top + 1, rows, sticky: getComputedStyle(document.querySelector('.tabBar')).position };
        });
        assert(!dr.inner && dr.top >= 0 && dr.top < 8 && dr.under && dr.above && dr.rows === 1 && dr.sticky === 'static', `the drawer: ${JSON.stringify(dr)}`);
        // No status line; no In / Out buttons (the keys I and O still set the range).
        assert(!(await page.$('#status')) && !(await page.$('[data-act=in]')) && !(await page.$('[data-act=out]')), 'no status line, no I / O buttons');
        // Split view: the left of the divider is the original, the right the result.
        await page.evaluate(async () => {
          const N = window.neofx;
          N.change('timemap.maxDelay', 30);
          N.change('map.type', 'radial');
          await N.applySettings();
          await N.player.seek(80);
        });
        const grab = (view) => page.evaluate(async (view) => {
          const N = window.neofx;
          N.setView(view);
          await N.applySettings();
          const r = await N.gpu.call({ cmd: 'read' });
          return Array.from(r.pixels);
        }, view);
        const res = await grab('result'), orig = await grab('original');
        await page.click('#viewBar button[data-view="split"]');
        assert(await page.isVisible('#splitLine'), 'the divider shows');
        const line = await page.locator('#splitLine').boundingBox();
        const view = await page.locator('#view').boundingBox();
        const ly = Math.max(line.y, 0) + 80; // (the preview can be taller than the window)
        await page.mouse.move(line.x + line.width / 2, ly);
        await page.mouse.down();
        await page.mouse.move(view.x + view.width * 0.25, ly, { steps: 3 });
        await page.mouse.up();
        const pos = await page.evaluate(() => window.neofx.settings.splitPos);
        assert(Math.abs(pos - 0.25) < 0.02, `split at ${pos}`);
        const sp = await page.evaluate(async () => Array.from((await window.neofx.gpu.call({ cmd: 'read' })).pixels));
        const W2 = 320; // color.mp4 is 320 x 240
        let leftBad = 0, rightBad = 0, leftDiff = 0, rightDiff = 0;
        for (let y = 0; y < 240; y++) for (let x = 0; x < W2; x++) {
          if (Math.abs(x - 80) < 3) continue;
          const i = (y * W2 + x) * 4;
          const same = (a, b2) => a[i] === b2[i] && a[i + 1] === b2[i + 1] && a[i + 2] === b2[i + 2];
          if (same(orig, res)) continue;
          if (x < 80) {
            leftDiff++;
            if (!same(sp, orig)) leftBad++;
          } else {
            rightDiff++;
            if (!same(sp, res)) rightBad++;
          }
        }
        assert(leftDiff > 100 && rightDiff > 100 && leftBad === 0 && rightBad === 0, `split: left ${leftBad} of ${leftDiff}, right ${rightBad} of ${rightDiff} wrong`);
        // No zoom: neither Ctrl + wheel nor a plain wheel changes the picture.
        const vb = await page.locator('#view').boundingBox();
        await page.mouse.move(vb.x + vb.width / 2, Math.max(vb.y, 0) + 100);
        await page.keyboard.down('Control');
        await page.mouse.wheel(0, -400);
        await page.keyboard.up('Control');
        const zb = await page.locator('#view').boundingBox();
        assert(Math.abs(zb.width - vb.width) < 1, `no zoom: ${vb.width} -> ${zb.width}`);
        assert(await noOverflow(page), 'no horizontal scroll');
      });
    },
  },
  {
    name: 'undo / redo: a slider drag is one step; buttons and Ctrl+Z / Shift+Ctrl+Z; a preset and Randomize are one step each',
    timeout: 180000,
    async fn() {
      await withApp(DESKTOP, async (page) => {
        assert(await page.isDisabled('#undoBtn'), 'nothing to undo at first');
        // Drag the Max delay slider (many input events): one step. (It is in the Time tab.)
        await page.click('.tabBar button[data-tab="time"]');
        const slider = page.locator('[data-key="timemap.maxDelay"] input[type=range]');
        await slider.scrollIntoViewIfNeeded();
        const b = await slider.boundingBox();
        await page.mouse.move(b.x + 5, b.y + b.height / 2);
        await page.mouse.down();
        for (let i = 1; i <= 10; i++) await page.mouse.move(b.x + 5 + i * 12, b.y + b.height / 2);
        await page.mouse.up();
        const after = (await S(page)).timemap.maxDelay;
        assert(after !== 30 && (await page.evaluate(() => window.neofx.history.past.length)) === 1, `one step for the drag (Max delay ${after})`);
        await page.click('#undoBtn');
        assert((await S(page)).timemap.maxDelay === 30, 'undo');
        assert(Number(await page.inputValue('[data-key="timemap.maxDelay"] input[type=number]')) === 30, 'the inspector shows the undone value');
        await page.keyboard.press('Shift+Control+z');
        assert((await S(page)).timemap.maxDelay === after, 'redo (Shift+Ctrl+Z)');
        await page.keyboard.press('Control+z');
        assert((await S(page)).timemap.maxDelay === 30, 'undo (Ctrl+Z)');
        // A preset: one step.
        await page.click('.tabBar button[data-tab="presets"]');
        await page.click('.presetCard[data-preset="vortex"]');
        let s = await S(page);
        assert(s.map.type === 'spiral' && s.timemap.maxDelay === 40, 'the Vortex preset');
        await page.keyboard.press('Control+z');
        s = await S(page);
        assert(s.map.type === 'linear', 'undo the preset');
        // Randomize: one step; the same seed gives the same look; a locked section stays.
        await page.evaluate(() => window.neofx.toggleLock('time'));
        const before = await S(page);
        await page.evaluate(() => window.neofx.randomize(undefined, 1234));
        const r1 = await S(page);
        assert(JSON.stringify(r1.timemap) === JSON.stringify(before.timemap), 'the locked section (Time) stays');
        assert(JSON.stringify(r1.map) !== JSON.stringify(before.map), 'the map changed');
        assert((await page.textContent('.randomBar .seed')) === 'Look #1234', 'the seed shows');
        await page.keyboard.press('Control+z');
        assert(JSON.stringify(await S(page)) === JSON.stringify(before), 'undo returns the last look');
        await page.evaluate(() => window.neofx.randomize(undefined, 1234));
        assert(JSON.stringify(await S(page)) === JSON.stringify(r1), 'the same seed, the same look');
        // The dice of one section (the Look section, in the Mix tab).
        await page.evaluate(() => window.neofx.toggleLock('time'));
        await page.click('.tabBar button[data-tab="mix"]');
        const t0 = await S(page);
        await page.click('[data-dice="look"]');
        const t1 = await S(page);
        assert(JSON.stringify(t1.map) === JSON.stringify(t0.map) && JSON.stringify(t1.look) !== JSON.stringify(t0.look), 'the dice changes only its section');
      });
    },
  },
  {
    name: 'curve editor: drag a point, add a point on the line, remove it (double-click), presets; the map uses the curve',
    timeout: 180000,
    async fn() {
      await withApp(DESKTOP, async (page) => {
        await page.evaluate(() => {
          document.querySelector('details[data-name="adjust"]').open = true;
          window.neofx.setView('map');
        });
        const cv = page.locator('[data-key="map.adjust.curve"] canvas');
        await cv.scrollIntoViewIfNeeded();
        const b = await cv.boundingBox();
        const px = (x, y) => [b.x + (8 + x * 204) * (b.width / 220), b.y + (112 - y * 104) * (b.height / 120)];
        // Add a point on the line at x = 0.5 (y = 0.5), drag it to y = 0.8.
        await page.mouse.move(...px(0.5, 0.5));
        await page.mouse.down();
        await page.mouse.move(...px(0.5, 0.65), { steps: 3 });
        await page.mouse.move(...px(0.5, 0.8), { steps: 3 });
        await page.mouse.up();
        let c = (await S(page)).map.adjust.curve;
        assert(Array.isArray(c) && c.length === 3 && Math.abs(c[1][0] - 0.5) < 0.03 && Math.abs(c[1][1] - 0.8) < 0.03, `curve ${JSON.stringify(c)}`);
        // The map (linear, vertical) uses the curve: row y has the value curve((y + 0.5) / H).
        const px2 = await page.evaluate(async () => {
          await window.neofx.applySettings();
          const r = await window.neofx.gpu.call({ cmd: 'read' });
          return [40, 120, 200].map((y) => r.pixels[((239 - y) * 320 + 160) * 4]);
        });
        const f = monotoneCurve(c);
        [40, 120, 200].forEach((y, i) => assert(Math.abs(px2[i] - 255 * f((y + 0.5) / 240)) < 3, `map row ${y}: ${px2[i]}, want ${(255 * f((y + 0.5) / 240)).toFixed(1)}`));
        // Double-click the point: removed.
        await page.mouse.dblclick(...px(c[1][0], c[1][1]));
        c = (await S(page)).map.adjust.curve;
        assert(Array.isArray(c) && c.length === 2, `after the double-click ${JSON.stringify(c)}`);
        await page.click('[data-key="map.adjust.curve"] button[data-value="sCurve"]');
        assert((await S(page)).map.adjust.curve === 'sCurve', 'preset S-curve');
        // The curve drag is one undo step.
        assert((await page.evaluate(() => window.neofx.history.past.length)) <= 4, 'undo steps');
      });
    },
  },
  {
    name: 'presets: the Presets section (the looks of the mode in use, thumbnails; Randomize all, Reset to defaults), Save (a .neofx.json file with the image map), Load (and a video map asks for its file)',
    timeout: 240000,
    async fn() {
      await withApp(DESKTOP, async (page) => {
        // The thumbnails are made when the Presets tab opens.
        await page.click('.tabBar button[data-tab="presets"]');
        // The GPU thumbnails come one after the other.
        await page.waitForFunction(() => [...document.querySelectorAll('.presetCard canvas')].every((c) => c.getContext('2d').getImageData(0, 0, 160, 90).data.some((v, i) => i % 4 !== 3 && v > 0)), null, { timeout: 30000 }).catch(() => {});
        const g = await page.evaluate(() => [...document.querySelectorAll('.presetCard')].map((c) => ({ id: c.dataset.preset, drawn: c.querySelector('canvas').getContext('2d').getImageData(0, 0, 160, 90).data.some((v, i) => i % 4 !== 3 && v > 0) })));
        // Only the presets of the mode in use (Time Map), in groups: the looks, Mosh, FX.
        const tm = modePresets('timemap').map((p) => p.id);
        assert(g.length === tm.length && g.length >= 30 && g.every((x) => tm.includes(x.id) && x.drawn), `gallery ${JSON.stringify(g.filter((x) => !x.drawn || !tm.includes(x.id)))}`);
        const heads = await page.evaluate(() => [...document.querySelectorAll('.presetGroup')].map((h) => h.dataset.group));
        assert(heads.join() === 'mosh,fx', `groups (no heading for the plain presets) ${heads}`);
        // Randomize all and Reset to defaults above the heading of the section.
        const order = await page.evaluate(() => {
          const d = document.querySelector('details[data-name="presets"]');
          const at = (q) => d.querySelector(q).getBoundingClientRect().top;
          return { acts: at('.presetActions'), head: at('.secHead'), grid: at('.presetGrid'), summary: d.querySelector('summary').offsetParent !== null };
        });
        assert(order.acts < order.head && order.head < order.grid && !order.summary, `the order ${JSON.stringify(order)}`);
        // A Mosh preset: Mosh on and its Refresh; the encoder look stays.
        await page.click('.presetCard[data-preset="moshblocks"]');
        const dm = await S(page);
        assert(dm.mode === 'timemap' && dm.timemap.mosh && dm.mosh.precision === 'quarter' && dm.mosh.qp === 30 && dm.mosh.refresh === 0.05, `mosh preset ${JSON.stringify(dm.mosh)}`);
        // Slit Scan: only its presets (their thumbnails are made when they show).
        await page.evaluate(() => window.neofx.change('mode', 'slitscan', true));
        await page.click('.tabBar button[data-tab="presets"]');
        const sl = await page.evaluate(() => [...document.querySelectorAll('.presetCard')].map((c) => c.dataset.preset));
        const sm = modePresets('slitscan').map((p) => p.id);
        assert(sl.length === sm.length && sl.every((id) => sm.includes(id)), `the Slit Scan gallery ${sl}`);
        await page.waitForFunction(() => [...document.querySelectorAll('.presetCard canvas')].every((c) => c.getContext('2d').getImageData(0, 0, 160, 90).data.some((v, i) => i % 4 !== 3 && v > 0)), null, { timeout: 30000 });
        // ASCII: its looks as cards too, with thumbnails (the engine draws each look on the frame shown);
        // a card applies the look (one undo step); Reset to defaults keeps the mode.
        await page.evaluate(() => window.neofx.change('mode', 'ascii', true));
        await page.click('.tabBar button[data-tab="presets"]');
        await page.waitForFunction(() => {
          const c = [...document.querySelectorAll('.presetCard canvas')];
          return c.length >= 8 && c.every((x) => x.getContext('2d').getImageData(0, 0, 160, 90).data.some((v, i) => i % 4 !== 3 && v > 0));
        }, null, { timeout: 30000 });
        const ac = await page.evaluate(() => [...document.querySelectorAll('.presetCard')].map((c) => c.dataset.preset));
        assert(ac.every((id) => id.startsWith('ascii:')) && !(await page.$('.presetGroup')), `the ASCII cards ${ac}`);
        const before = await page.evaluate(() => JSON.stringify(window.neofx.settings.ascii));
        await page.click('.presetCard[data-preset="ascii:MATRIX RAIN"]');
        const after = await page.evaluate(() => window.neofx.settings.ascii);
        assert(JSON.stringify(after) !== before && after.shared.charset === 'katakana', `the Matrix rain look ${JSON.stringify(after.shared).slice(0, 120)}`);
        await page.click('.tabBar button[data-tab="presets"]');
        await page.click('#resetBtn');
        assert((await S(page)).mode === 'ascii', 'Reset to defaults keeps the mode');
        await page.evaluate(() => window.neofx.change('mode', 'timemap', true));
        await page.click('.tabBar button[data-tab="presets"]');
        await page.click('.presetCard[data-preset="wave"]');
        assert(await page.isVisible('#randomizeBtn') && await page.isVisible('#resetBtn'), 'Randomize all and Reset in the Presets section');
        // Reset to defaults: one undo step; the view stays.
        await page.evaluate(() => {
          window.neofx.change('timemap.maxDelay', 9);
          window.neofx.change('look.ageBrightness', 0.5);
        });
        const changed = await page.evaluate(() => JSON.stringify(window.neofx.settings));
        await page.click('#resetBtn');
        const rs = await page.evaluate(() => window.neofx.settings);
        assert(rs.timemap.maxDelay === 30 && rs.look.ageBrightness === 1 && rs.mode === 'timemap', 'the defaults');
        await page.keyboard.press('Control+z');
        assert((await page.evaluate(() => JSON.stringify(window.neofx.settings))) === changed, 'undo the reset');
        // Randomize all (the button).
        await page.click('#randomizeBtn');
        assert(/^Look #\d+$/.test(await page.textContent('.randomBar .seed')), 'Randomize all');
        // A new look: the card.
        await page.click('.presetCard[data-preset="kaleido"]');
        const k = await page.evaluate(() => window.neofx.settings);
        assert(k.map.type === 'mirrored' && k.map.adjust.tileX === 3, `the Kaleidoscope preset ${JSON.stringify([k.map.type, k.map.adjust, k.mode])}`);
        // An image map, then Save.
        const png = path.join(OUT_DIR, 'ui_map.png');
        fs.writeFileSync(png, grayPng(32, 32, (x) => x * 8));
        await page.evaluate(() => (document.getElementById('mapFileInput').dataset.kind = 'image'));
        await page.setInputFiles('#mapFileInput', png);
        await page.waitForFunction(() => window.neofx.settings.map.source === 'image');
        await page.evaluate(() => window.neofx.change('timemap.maxDelay', 17));
        await page.click('.tabBar button[data-tab="presets"]');
        const [dl] = await Promise.all([page.waitForEvent('download'), page.click('#presetSave')]);
        assert(/\.neofx\.json$/.test(dl.suggestedFilename()), dl.suggestedFilename());
        const file = path.join(OUT_DIR, 'ui_preset.neofx.json');
        await dl.saveAs(file);
        const j = JSON.parse(fs.readFileSync(file, 'utf8'));
        assert(j.app === 'neofx' && j.version === '0.1.0' && j.settings.timemap.maxDelay === 17, 'the file');
        assert(/^data:image\/png;base64,/.test(j.assets.mapImage) && !j.assets.matte, 'the image map as a PNG data URL');
        // Change things, then Load: the settings and the image map come back.
        await page.evaluate(async () => {
          const N = window.neofx;
          N.change('map.source', 'builtin');
          N.change('timemap.maxDelay', 5);
        });
        await page.setInputFiles('#presetFileInput', file);
        await page.waitForFunction(() => window.neofx.settings.timemap.maxDelay === 17 && window.neofx.settings.map.source === 'image');
        // A preset with a video map: the app asks for the file.
        j.settings.map.source = 'video';
        j.settings.map.video.name = 'clouds.mp4';
        delete j.assets.mapImage;
        const vfile = path.join(OUT_DIR, 'ui_video.neofx.json');
        fs.writeFileSync(vfile, JSON.stringify(j));
        const chooser = page.waitForEvent('filechooser');
        await page.setInputFiles('#presetFileInput', vfile);
        await chooser;
        const msg = await page.textContent('#message');
        assert(/clouds\\.mp4|clouds.mp4/.test(msg) && (await S(page)).map.video.name === 'clouds.mp4', `message: ${msg}`);
      });
    },
  },
  {
    name: 'keyboard: Space, J / K / L, \\\\ (hold: the original), I / O, Ctrl+E; the settings stay after a reload',
    timeout: 180000,
    async fn() {
      await withApp(DESKTOP, async (page) => {
        await page.evaluate(() => window.neofx.player.seek(60));
        await page.keyboard.press('j');
        await page.waitForTimeout(400);
        await page.keyboard.press('k');
        const cur = await page.evaluate(() => window.neofx.player.current);
        assert(cur < 60 && cur > 40, `J played backward to ${cur}`);
        await page.keyboard.press('l');
        await page.waitForFunction(() => window.neofx.player.playing);
        await page.keyboard.press('k');
        await page.waitForFunction(() => !window.neofx.player.playing);
        await page.keyboard.press(' ');
        await page.waitForFunction(() => window.neofx.player.playing);
        await page.keyboard.press(' ');
        await page.keyboard.down('\\');
        assert((await S(page)).view === 'original', 'hold \\: the original');
        await page.keyboard.up('\\');
        assert((await S(page)).view === 'result', 'release: back');
        // No In / Out: I does nothing.
        await page.keyboard.press('i');
        assert((await page.evaluate(() => window.neofx.player.range().join())) === `0,${await page.evaluate(() => window.neofx.player.frameCount - 1)}`, 'no In / Out range');
        await page.keyboard.press('Control+e');
        await page.waitForSelector('#exportDialog[open]');
        await page.keyboard.press('Escape');
        // The settings stay in the browser.
        await page.evaluate(() => window.neofx.change('timemap.maxDelay', 23));
        await page.waitForTimeout(400);
        await page.reload();
        await page.waitForFunction(() => window.neofx && window.neofx.settings);
        assert((await S(page)).timemap.maxDelay === 23, 'restored after a reload');
        await page.evaluate(() => localStorage.clear());
      });
    },
  },
  {
    name: 'start-up: the start field moves before the app is ready (no long task); a click on the plus while it loads opens the sheet; a GPU worker that cannot draw: the main thread',
    timeout: 120000,
    async fn() {
      const { chromium } = createRequire(import.meta.url)('playwright');
      const browser = await chromium.launch({ args: ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader'] });
      try {
        const page = await browser.newPage({ viewport: DESKTOP });
        const errors = [];
        page.on('pageerror', (e) => errors.push(String(e)));
        await page.addInitScript(() => {
          const T = (window.__t = { long: 0 });
          new PerformanceObserver((l) => { for (const e of l.getEntries()) T.long = Math.max(T.long, e.duration); }).observe({ type: 'longtask', buffered: true });
          const poll = () => {
            const el = document.getElementById('idle');
            if (!T.field && el && el.textContent.length > 100) {
              T.field = performance.now();
              T.readyAtField = !!(window.neofx && window.neofx.player);
              // A click on the plus while the app loads.
              document.getElementById('addBtn').click();
            }
            if (!T.field) requestAnimationFrame(poll);
          };
          requestAnimationFrame(poll);
        });
        await page.goto(pathToFileURL(path.join(process.cwd(), 'dist', TEST_PAGE)).href);
        await page.waitForFunction(() => window.neofx && window.neofx.player);
        const t = await page.evaluate(() => ({ ...window.__t, sheet: !document.getElementById('sheet').hidden }));
        assert(t.field && !t.readyAtField, `the field moves before the app is ready: ${JSON.stringify(t)}`);
        assert(t.long < 50, `no long task at start-up: ${t.long} ms`);
        assert(t.sheet, 'the early click opened the sheet');
        assert(!errors.length, errors.join('; '));
        await page.close();
      } finally {
        await browser.close();
      }
      // The GPU worker cannot draw (an OffscreenCanvas without WebGL2): the engine on the main thread.
      const { browser: b2, page: p2, errors: e2 } = await launch(DESKTOP, '?gpuFailWorker');
      try {
        makeFixtures(FIX_DIR, ['color.mp4']);
        const r = await open(p2, path.join(FIX_DIR, 'color.mp4'));
        const m = await p2.evaluate(() => ({ mode: window.neofx.gpu.mode }));
        assert(m.mode === 'main' && r.n > 0, `the main thread: ${JSON.stringify(m)} ${JSON.stringify(r).slice(0, 80)}`);
        assert(!e2.length, e2.join('; '));
      } finally {
        await b2.close();
      }
    },
  },
  {
    name: 'start screen (desktop and phone): the plus over the moving field, no scroll; the sheet (Files, Cancel, Esc, the backdrop); a picture or audio alone opens in ASCII',
    timeout: 120000,
    async fn() {
      for (const vp of [DESKTOP, PHONE]) {
        await withApp(vp, async (page, f) => {
          assert(await page.isVisible('#addBtn') && !(await page.isVisible('#app')), 'only the start screen');
          const snap = () => page.evaluate(() => document.getElementById('idle').textContent);
          const a = await snap();
          await page.waitForTimeout(600);
          assert(a.length > 100 && a !== (await snap()), 'the field moves');
          const ov = await page.evaluate(() => [document.documentElement.scrollHeight <= innerHeight + 1, document.documentElement.scrollWidth <= innerWidth + 1]);
          assert(ov[0] && ov[1], `no scroll on the start screen ${ov}`);
          // The sheet: the plus opens it; Cancel, Esc and the backdrop close it.
          await page.click('#addBtn');
          assert(await page.isVisible('#optFiles') && await page.isVisible('#optCancel'), 'the sheet');
          await page.click('#optCancel');
          assert(!(await page.isVisible('#sheet')), 'Cancel');
          await page.click('#addBtn');
          await page.keyboard.press('Escape');
          assert(!(await page.isVisible('#sheet')), 'Esc');
          await page.click('#addBtn');
          await page.mouse.click(5, 5);
          assert(!(await page.isVisible('#sheet')), 'the backdrop');
          // Files: the file picker.
          await page.click('#addBtn');
          const [fc] = await Promise.all([page.waitForEvent('filechooser'), page.click('#optFiles')]);
          assert(fc.isMultiple(), 'several files at once');
          await page.evaluate(() => (window.neofx.settings.view = 'split')); // (as if saved from an earlier visit)
          await fc.setFiles(f['color.mp4']);
          await page.waitForFunction(() => document.body.dataset.state === 'open' && window.neofx.player.info, null, { timeout: 30000 });
          // The first file opens in ASCII; the field stops.
          const r = await page.evaluate(() => [window.neofx.settings.mode, document.getElementById('startScreen').hidden || getComputedStyle(document.getElementById('startScreen')).display === 'none']);
          assert(r[0] === 'ascii' && r[1], `the first open: ${r}`);
          // A fresh page starts in the Result view, whatever view was saved.
          const v = await page.evaluate(() => [window.neofx.settings.view, document.querySelector('#viewBar button.on').dataset.view]);
          assert(v[0] === 'result' && v[1] === 'result', `the first view on ${vp.width}: ${v}`);
          await page.waitForTimeout(700); // (the fade)
          const i1 = await snap();
          await page.waitForTimeout(700);
          assert(i1 === (await snap()), 'the field stopped');
        }, { noFile: true, noKeepMode: true });
      }
    },
  },
  {
    name: 'phone: the transport (the timeline on top; mute, play, loop, time, zoom; no view switch), the preview, the panel (one sheet); the mode carousel (arrows, dashes, a swipe on the selector, [ ]); tabs (one group at a time, one row at the top of the panel); 44 px touch targets (the tabs 34 px); no pinch zoom; fine slider steps',
    timeout: 180000,
    async fn() {
      await withApp(PHONE, async (page) => {
        assert(await noOverflow(page), 'no horizontal scroll');
        const order = await page.evaluate(() => ['transport', 'preview', 'panel', 'bottomBar'].map((id) => document.getElementById(id).getBoundingClientRect().top));
        assert(order[0] < order[1] && order[1] < order[2] && order[2] < order[3], `transport, preview, panel, bottom bar: ${order}`);
        // The transport: the timeline on top; below it mute, play, loop, the time, zoom; no view switch.
        const bar = await page.evaluate(() => ['#transport .strip', '#muteBtn', '[data-act=play]', '[data-act=loop]', '#transport .time', '#zoomSlider'].map((q) => { const b = document.querySelector(q).getBoundingClientRect(); return [Math.round(b.left), Math.round(b.top + b.height / 2)]; }));
        const second = bar.slice(1);
        assert(bar[0][1] < second[0][1] - 20 && second.every((p) => Math.abs(p[1] - second[0][1]) < 4), `two rows ${JSON.stringify(bar)}`);
        assert(second.every((p, i) => i === 0 || p[0] > second[i - 1][0]), `mute, play, loop, time, zoom ${JSON.stringify(second)}`);
        const fill = await page.evaluate(() => { const t = document.querySelector('#transport .controls').getBoundingClientRect(), z = document.getElementById('zoomSlider').getBoundingClientRect(); return [Math.round(t.right - z.right), Math.round(z.width)]; });
        assert(fill[0] <= 12 && fill[1] > 78, `the zoom slider fills the rest of the row ${fill}`);
        assert(!(await page.isVisible('#viewBar')), 'no view switch on a phone');
        // A wider window shows the switch; back at phone width the view goes back to Result.
        await page.setViewportSize({ width: 800, height: 844 });
        await page.click('#viewBar button[data-view="split"]');
        await page.setViewportSize(PHONE);
        await page.waitForFunction(() => window.neofx.settings.view === 'result', null, { timeout: 3000 }).catch(() => {});
        assert((await page.evaluate(() => window.neofx.settings.view)) === 'result', 'a phone shows Result');
        // The carousel: the arrows, the title, the dots.
        assert((await S(page)).mode === 'timemap', 'the test opens in Time Map');
        await page.click('#modeNext');
        assert((await S(page)).mode === 'slitscan', 'the next arrow');
        assert(await page.isDisabled('#modeNext'), 'no next after the last');
        await page.keyboard.press('[');
        assert((await S(page)).mode === 'timemap', '[');
        // A swipe on the preview does nothing; on the mode selector (a quick drag to the left): the next mode.
        const swipe = (id) => page.evaluate((id) => {
          const el = document.getElementById(id);
          const b = el.getBoundingClientRect();
          const ev = (type, x) => el.dispatchEvent(new PointerEvent(type, { pointerId: 7, pointerType: 'touch', isPrimary: true, clientX: x, clientY: b.y + b.height / 2, bubbles: true }));
          ev('pointerdown', b.x + b.width * 0.8);
          ev('pointermove', b.x + b.width * 0.5);
          ev('pointerup', b.x + b.width * 0.2);
        }, id);
        await swipe('preview');
        assert((await S(page)).mode === 'timemap', 'a swipe on the preview: no change');
        await swipe('modeBar');
        assert((await S(page)).mode === 'slitscan', 'a swipe on the selector to the left: the next mode');
        await page.click('#modePrev');
        const dots = await page.evaluate(() => [...document.querySelectorAll('#modeDots i')].map((d) => d.classList.contains('on')));
        assert(dots.join() === 'false,true,false', `the dots ${dots}`);
        // Tabs: one group at a time; two rows of them on a phone.
        await page.click('.tabBar button[data-tab="mix"]');
        const vis = await page.evaluate(() => [...document.querySelectorAll('#inspector details')].filter((d) => d.offsetParent !== null).map((d) => d.dataset.name));
        assert(vis.join() === 'composite,look', `the Mix tab: ${vis}`);
        // Time Map: 5 tabs, FX the last (the Mosh section in it); no Look tab.
        const tabs = await page.evaluate(() => [...document.querySelectorAll('.tabBar button')].map((b) => b.dataset.tab));
        assert(tabs.join() === 'presets,map,time,mix,fx', `the tabs ${tabs}`);
        await page.click('.tabBar button[data-tab="map"]');
        const vis2 = await page.evaluate(() => [...document.querySelectorAll('#inspector details')].filter((d) => d.offsetParent !== null).map((d) => d.dataset.name));
        assert(vis2.includes('map') && !vis2.includes('composite'), `the Map tab: ${vis2}`);
        // One row of tabs on a phone too, the labels whole (6 tabs in Slit Scan and ASCII).
        for (const m of ['timemap', 'slitscan', 'ascii']) {
          await page.evaluate((m) => window.neofx.change('mode', m, true), m);
          await page.waitForTimeout(200);
          const t = await page.evaluate(() => {
            const b = [...document.querySelectorAll('.tabBar button')];
            return { rows: new Set(b.map((x) => Math.round(x.getBoundingClientRect().top))).size, cut: b.filter((x) => x.scrollWidth > x.clientWidth + 1).map((x) => x.textContent), n: b.length };
          });
          assert(t.rows === 1 && !t.cut.length, `${m}: one row of tabs, whole labels ${JSON.stringify(t)}`);
        }
        await page.evaluate(() => window.neofx.change('mode', 'timemap', true));
        await page.click('.tabBar button[data-tab="map"]');
        // The transport: SVG icons (the media symbols are emoji on iOS).
        const icons = await page.evaluate(() => [...document.querySelectorAll('#transport .controls button')].filter((b) => b.offsetParent !== null && /^(first|prev|play|next|last)$/.test(b.dataset.act)).map((b) => !!b.querySelector('svg') && !b.textContent.trim()));
        assert(icons.length >= 1 && icons.every(Boolean), `transport icons ${icons}`);
        // Touch targets.
        const small = await page.evaluate(() => [...document.querySelectorAll('#bottomBar button, #transport button, #modePrev, #modeNext')].filter((b) => b.offsetParent !== null && b.getBoundingClientRect().height < 44).map((b) => b.id || b.textContent));
        assert(!small.length, `buttons under 44 px: ${small}`);
        // The tabs are smaller (one row): 34 px.
        const tabH = await page.evaluate(() => Math.min(...[...document.querySelectorAll('.tabBar button')].map((b) => b.getBoundingClientRect().height)));
        assert(tabH >= 33, `the tabs: ${tabH} px`);
        // No pinch zoom: two touch pointers do not change the picture.
        await page.evaluate(() => window.scrollTo(0, 0));
        const z = await page.evaluate(() => {
          const area = document.getElementById('preview');
          const v = document.getElementById('view').getBoundingClientRect();
          const cx = v.left + v.width / 2, cy = v.top + v.height / 2;
          const ev = (type, id, x, y) => area.dispatchEvent(new PointerEvent(type, { pointerId: id, pointerType: 'touch', clientX: x, clientY: y, bubbles: true }));
          ev('pointerdown', 11, cx - 20, cy);
          ev('pointerdown', 12, cx + 20, cy);
          ev('pointermove', 11, cx - 60, cy);
          ev('pointermove', 12, cx + 60, cy);
          ev('pointerup', 11, cx - 60, cy);
          ev('pointerup', 12, cx + 60, cy);
          return [v.width, document.getElementById('view').getBoundingClientRect().width];
        });
        assert(Math.abs(z[1] - z[0]) < 1, `no pinch zoom ${z[0]} -> ${z[1]}`);
        assert((await S(page)).mode === 'timemap', 'a pinch is not a swipe');
        // Fine steps: a long press, then a drag moves the value at a tenth of the speed.
        await page.click('.tabBar button[data-tab="time"]');
        const fine = await page.evaluate(() => {
          const row = document.querySelector('[data-key="timemap.maxDelay"]');
          return [row.fineAt(30, 100), Number(row.querySelector('input[type=range]').max)];
        });
        const w = (await page.locator('[data-key="timemap.maxDelay"] input[type=range]').boundingBox()).width;
        assert(Math.abs(fine[0] - (30 + Math.round(((100 / w) * fine[1]) / 10))) <= 1, `fine step ${fine[0]}`);
      });
    },
  },
  {
    name: 'opening a file: the loading indicator shows until the preview is there; the file input takes video, audio and pictures',
    timeout: 120000,
    async fn() {
      await withApp(DESKTOP, async (page, f) => {
        const acc = await page.evaluate(() => [document.getElementById('fileInput').accept, !!document.getElementById('maskFileInput')]);
        assert(/^video\/\*,audio\/\*,image\/\*/.test(acc[0]) && acc[1] === false, `accept ${acc}`);
        const r = await page.evaluate(async () => {
          const N = window.neofx;
          const seen = [];
          const obs = new MutationObserver(() => seen.push(!document.getElementById('loading').hidden ? document.getElementById('loadingText').textContent : ''));
          obs.observe(document.getElementById('loading'), { attributes: true, subtree: true, childList: true, characterData: true });
          const input = document.getElementById('fileInput');
          await N.openFile(input.files[0] || window.__file);
          obs.disconnect();
          return { seen, hidden: document.getElementById('loading').hidden, state: document.body.dataset.state };
        });
        void f;
        assert(r.hidden && r.state === 'open', `after the open: ${JSON.stringify(r)}`);
        assert(r.seen.some((t) => /^Opening .*color\.mp4…$/.test(t)) && r.seen.some((t) => /^Preparing /.test(t)), `the indicator showed: ${JSON.stringify(r.seen)}`);
      }, { noFile: true, setFile: true });
    },
  },
  {
    name: 'iOS picker: multiple (an Add button), the wait for the video (only the wheel) shows from the picker on (touch), a touch cancels; the iPad budget; a GPU reset restarts the engine (main thread on iOS) and keeps the edit',
    timeout: 120000,
    async fn() {
      await withApp(PHONE, async (page, f) => {
        assert(await page.evaluate(() => document.getElementById('fileInput').multiple), 'multiple');
        // An iPad: Safari gives a Mac user agent, with touch points.
        await page.evaluate(() => {
          Object.defineProperty(Navigator.prototype, 'maxTouchPoints', { get: () => 5 });
          Object.defineProperty(Navigator.prototype, 'userAgent', { get: () => 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Safari/605.1.15' });
        });
        // Open, then Cancel on the indicator.
        await page.click('#addBtn');
        assert(await page.isVisible('#optPhotos'), 'Photos on a touch screen');
        let [fc] = await Promise.all([page.waitForEvent('filechooser'), page.click('#optFiles')]);
        // Only the wheel (no text, bar or button), under the orb; a touch on it cancels.
        const w = await page.evaluate(() => { const l = document.getElementById('loading'), s = l.querySelector('.spinner').getBoundingClientRect(), o = document.getElementById('addBtn').getBoundingClientRect(); return { vis: !l.hidden, wait: l.classList.contains('wait'), text: l.querySelector('p').offsetParent !== null, bar: l.querySelector('.loadBar').offsetParent !== null, btn: document.getElementById('loadingCancel').offsetParent !== null, below: s.top > o.bottom }; });
        assert(w.vis && w.wait && !w.text && !w.bar && !w.btn && w.below, `only the wheel under the orb ${JSON.stringify(w)}`);
        await page.mouse.click(10, 10);
        assert(!(await page.isVisible('#loading')), 'a touch cancels the wait');
        assert((await page.evaluate(() => document.getElementById('addBtn').className)).includes('orbOn'), 'the orb is back');
        // Open, then a file: the indicator goes on to the open, then away.
        await page.click('#addBtn');
        [fc] = await Promise.all([page.waitForEvent('filechooser'), page.click('#optPhotos')]);
        assert(await page.isVisible('#loading'), 'the wait shows');
        await fc.setFiles(f['color.mp4']);
        await page.waitForFunction(() => document.body.dataset.state === 'open' && document.getElementById('loading').hidden && window.neofx.player.info, null, { timeout: 30000 });
        // The iPad (a Mac user agent with touch): the iOS budget.
        const b = await page.evaluate(() => window.neofx.store.usedBudget);
        assert(b <= 256 * 1048576, `budget ${b}`);
        // A GPU reset during a loop: a new engine (on the main thread: an iPad), the edit stays
        // (settings, the frame), the budget halves.
        await page.evaluate(() => {
          const N = window.neofx;
          N.change('timemap.maxDelay', 12);
          N.change('map.type', 'spiral');
        });
        await page.waitForTimeout(600);
        await page.evaluate(() => window.neofx.player.seek(20));
        await page.click('[data-act=loop]');
        await page.click('[data-act=play]');
        const old = await page.evaluate(() => (window.__oldGpu = window.neofx.gpu, window.neofx.gpu.mode));
        const r = await page.evaluate(() => window.neofx.gpu.call({ cmd: 'loseContext' }));
        assert(r.ok, 'WEBGL_lose_context');
        await page.waitForFunction(() => window.neofx.gpu !== window.__oldGpu && /restored/.test(document.getElementById('message').textContent) && document.getElementById('loading').hidden, null, { timeout: 30000 });
        const after = await page.evaluate(async () => {
          const N = window.neofx;
          const px = await N.gpu.call({ cmd: 'read' });
          return { mode: N.gpu.mode, playing: N.player.playing, cur: N.player.current, delay: N.settings.timemap.maxDelay, map: N.settings.map.type, drawn: px.pixels.some((v, i) => i % 4 !== 3 && v > 0), budget: N.store.usedBudget, view: document.getElementById('view') === N.preview.canvas };
        });
        assert(old === 'worker' && after.mode === 'main', `the engine: ${old} -> ${after.mode}`);
        assert(!after.playing && after.delay === 12 && after.map === 'spiral' && after.drawn && after.view, `after the restart ${JSON.stringify(after)}`);
        assert(after.budget <= 128 * 1048576, `the budget halves: ${after.budget}`);
      }, { noFile: true, allowErrors: true });
    },
  },
  {
    name: 'GPU resets: a tab in the background pauses, the restart waits until it is back; a reset during an export: a clear error, then the preview is restored',
    timeout: 180000,
    async fn() {
      await withApp(DESKTOP, async (page) => {
        const hide = (h) => page.evaluate((h) => {
          Object.defineProperty(document, 'hidden', { configurable: true, get: () => h });
          Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => (h ? 'hidden' : 'visible') });
          document.dispatchEvent(new Event('visibilitychange'));
        }, h);
        await page.click('[data-act=play]');
        await hide(true);
        assert(!(await page.evaluate(() => window.neofx.player.playing)), 'hidden: paused');
        await page.evaluate(() => (window.__oldGpu = window.neofx.gpu, window.neofx.gpu.call({ cmd: 'loseContext' })));
        await page.waitForTimeout(1000);
        assert(await page.evaluate(() => window.neofx.gpu === window.__oldGpu && !document.getElementById('loading').hidden), 'the restart waits for the tab');
        await hide(false);
        await page.waitForFunction(() => window.neofx.gpu !== window.__oldGpu && document.getElementById('loading').hidden && /restored/.test(document.getElementById('message').textContent), null, { timeout: 30000 });
        // Back with a live GPU: the frame is drawn again, no restart.
        await hide(true);
        await hide(false);
        await page.waitForTimeout(500);
        assert(await page.evaluate(() => document.getElementById('loading').hidden), 'no restart for a live GPU');
        // A reset during an export.
        const r = await page.evaluate(async () => {
          const N = window.neofx;
          window.__oldGpu = N.gpu;
          let lost = false;
          const p = N.exportVideo({ width: 320, height: 240, quality: 'high', keyint: 2, range: [0, 89], audio: false, hardware: 'hardware', name: 'l.mp4' }, (pr) => {
            if (!lost && pr.done > 10) {
              lost = true;
              N.gpu.call({ cmd: 'loseContext' });
            }
          }).then(() => 'finished', (e) => e.message);
          return p;
        });
        assert(/reset the GPU during the export/.test(r), r);
        await page.waitForFunction(() => window.neofx.gpu !== window.__oldGpu && document.getElementById('loading').hidden && window.neofx.player.vcur >= 0, null, { timeout: 30000 });
        const px = await page.evaluate(async () => {
          const N = window.neofx;
          await N.player.seek(40); // (frame 0 is black: nothing is online yet)
          const r = await N.gpu.call({ cmd: 'read' });
          return { drawn: r.pixels.some((v, i) => i % 4 !== 3 && v > 0), cur: N.player.current, vcur: N.player.vcur, n: N.store.n, msg: document.getElementById('message').textContent, w: r.width };
        });
        assert(px.drawn, `the preview after the restart ${JSON.stringify(px)}`);
      }, { allowErrors: true });
    },
  },
  {
    name: 'performance test (phase 12): preview fps for each mode at 540p, export fps at 1080p (or the source size), buffer limits; the settings come back',
    timeout: 240000,
    async fn() {
      await withApp(DESKTOP, async (page) => {
        await page.evaluate(() => window.neofx.change('timemap.maxDelay', 17));
        const before = await S(page);
        await page.click('.tabBar button[data-tab="presets"]');
        await page.click('#inspector button[data-act="bench"]');
        await page.click('#benchRun');
        await page.waitForFunction(() => !document.getElementById('benchOut').hidden || /Error|cannot/i.test(document.getElementById('benchStep').textContent), null, { timeout: 200000 });
        const r = await page.evaluate(() => ({ text: document.getElementById('benchOut').value, b: window.neofx.lastBench }));
        console.log(r.text.split('\n').map((l) => `      | ${l}`).join('\n'));
        assert(r.b && Object.keys(r.b.preview).length === 2 && Object.values(r.b.preview).every((p) => p.fps > 0), 'preview fps');
        assert(r.b.export && r.b.export.fps > 0 && r.b.export.frames > 0, 'export fps');
        assert(r.b.buffer[540].n > 0 && r.b.buffer[1080].n > 0, 'buffer');
        assert(/Preview 540p, Time Map/.test(r.text) && /Export \d+×\d+: /.test(r.text), r.text);
        const after = await S(page);
        assert(JSON.stringify(after) === JSON.stringify(before), 'the settings come back');
        await page.click('#benchClose');
      });
    },
  },
  {
    name: 'phone landscape (844 × 390): the transport above, the preview the full width (its height from the video), the settings below (the page scrolls)',
    timeout: 120000,
    async fn() {
      await withApp({ width: 844, height: 390 }, async (page) => {
        const r = await page.evaluate(() => ['preview', 'transport', 'panel'].map((id) => document.getElementById(id).getBoundingClientRect()).map((b) => [b.top, b.bottom]));
        assert(r[1][0] >= -1 && r[0][0] >= r[1][1] - 1 && r[2][0] >= r[0][1] - 1, `one sheet: the transport, the preview, the settings ${JSON.stringify(r)}`);
        assert(Math.abs(r[0][1] - r[0][0] - 844 * 0.75) < 2, `the preview is 4:3 of the width: ${r[0][1] - r[0][0]}`);
        assert(await noOverflow(page), 'no horizontal scroll');
      });
    },
  },
  {
    name: 'robustness: settings messages join while one is at the GPU worker (the order stays); playback ends when the decoder has no more frames; the keyboard is off under a dialog; Esc cancels a running export; the start animations stop',
    timeout: 180000,
    async fn() {
      await withApp(DESKTOP, async (page) => {
        // 1. Many settings at once: fewer messages, the last one wins, and a call after them sees it.
        const r = await page.evaluate(async () => {
          const N = window.neofx;
          const copy = () => JSON.parse(JSON.stringify(N.settings));
          await N.change('view', 'result');
          await N.applySettings();
          const post = N.gpu.wk.postMessage.bind(N.gpu.wk);
          let sent = 0;
          N.gpu.wk.postMessage = (msg, tr) => {
            if (msg.msg && msg.msg.cmd === 'settings') sent++;
            post(msg, tr);
          };
          const ps = [];
          for (let i = 0; i < 40; i++) {
            const s = copy();
            s.look.ageBrightness = 1;
            s.view = i === 39 ? 'original' : 'result';
            s.timemap.maxDelay = 0;
            s.look.tint = true;
            s.look.tintColors = ['#000000', '#000000'];
            s.composite.opacity = i / 40;
            ps.push(N.gpu.setSettings(s));
          }
          const last = await N.gpu.call({ cmd: 'read' }); // sent after the settings that wait
          await Promise.all(ps);
          N.gpu.wk.postMessage = post;
          await N.gpu.setSettings({ ...copy(), view: 'original' });
          const want = await N.gpu.call({ cmd: 'read' });
          await N.applySettings();
          let same = last.pixels.length === want.pixels.length;
          for (let i = 0; same && i < want.pixels.length; i += 97) same = last.pixels[i] === want.pixels[i];
          return { sent, same };
        });
        assert(r.sent >= 1 && r.sent <= 3, `40 settings changes made ${r.sent} messages`);
        assert(r.same, 'the call after them sees the last settings');
        // 2. The decoder ends before the last frame that playback waits for: playback stops.
        const ended = await page.evaluate(async () => {
          const P = window.neofx.player;
          await P.seek(0);
          P.play();
          P.playTo = P.frameCount + 5; // frames that never come
          const t0 = performance.now();
          while (P.playing && performance.now() - t0 < 15000) await new Promise((res) => setTimeout(res, 50));
          return { playing: P.playing, current: P.current, n: P.frameCount };
        });
        assert(!ended.playing && ended.current === ended.n - 1, `playback ended at the last frame: ${JSON.stringify(ended)}`);
        // A render that fails (a GPU reset) ends its seek: the next seek runs.
        const again = await page.evaluate(async () => {
          const P = window.neofx.player;
          await P.seek(4);
          const render = P.opts.render;
          P.opts.render = () => Promise.reject(new Error('The GPU context was lost.'));
          await P.seek(3); // in the store: a render only
          const busy = P.busy;
          P.opts.render = render;
          const ok = await Promise.race([P.seek(2).then(() => true), new Promise((res) => setTimeout(() => res(false), 5000))]);
          document.getElementById('message').hidden = true;
          return { busy, ok, current: P.current };
        });
        assert(!again.busy && again.ok && again.current === 2, `a failed render does not block the next seek: ${JSON.stringify(again)}`);
        // 3. The start field does not run while a video is open.
        const snap = () => page.evaluate(() => document.getElementById('idle').textContent);
        const d1 = await snap();
        await page.waitForTimeout(400);
        assert(d1 === (await snap()), 'the start field stopped');
        // 4. Under the export dialog, the keyboard does not move the playhead.
        await page.evaluate(() => window.neofx.player.seek(3));
        await page.click('#exportBtn');
        await page.waitForSelector('#exportDialog[open] #exportGo');
        await page.keyboard.press('ArrowRight');
        await page.keyboard.press('End');
        await page.waitForTimeout(200);
        assert((await page.evaluate(() => window.neofx.player.current)) === 3, 'the keys are off under the dialog');
        // 5. Esc while the export runs: it is cancelled, the dialog stays and tells it.
        await page.click('#exportGo');
        await page.waitForFunction(() => /frames ·/.test(document.querySelector('.exportText').textContent), null, { timeout: 60000 });
        await page.keyboard.press('Escape');
        await page.waitForFunction(() => /cancel/i.test(document.querySelector('.exportText').textContent), null, { timeout: 30000 });
        assert(await page.evaluate(() => document.getElementById('exportDialog').open), 'the dialog stays open');
        await page.waitForFunction(() => !window.neofx.player.busy && window.neofx.store.height === 240, null, { timeout: 30000 });
        await page.click('#exportCancel');
        assert(!(await page.evaluate(() => document.getElementById('exportDialog').open)), 'Close closes it');
        // The preview works again.
        await page.evaluate(() => window.neofx.player.seek(5));
        assert((await page.evaluate(() => window.neofx.player.current)) === 5, 'the preview is back');
      });
    },
  },
  {
    name: 'camera (a fake camera): record a few seconds with sound, Save (an MP4 with H.264 and AAC), Use opens it in the app',
    timeout: 120000,
    async fn() {
      if (!chromium) return console.log('      (skipped: no Playwright)');
      const browser = await chromium.launch({ args: ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream'] });
      try {
        const page = await browser.newPage({ viewport: DESKTOP });
        const errors = [];
        page.on('pageerror', (e) => errors.push(String(e)));
        await page.goto(pathToFileURL(path.join(process.cwd(), 'dist', TEST_PAGE)).href);
        await page.waitForFunction(() => window.neofx && window.neofx.player);
        await page.click('#addBtn');
        assert(await page.isVisible('#optCamera'), 'the Camera choice');
        await page.click('#optCamera');
        await page.waitForFunction(() => { const v = document.getElementById('camVideo'); return v.videoWidth > 0 && !v.paused; }, null, { timeout: 20000 });
        if ((await page.getAttribute('#camSound', 'aria-pressed')) !== 'true') await page.click('#camSound');
        await page.click('#camRec');
        await page.waitForTimeout(2500);
        await page.click('#camRec');
        await page.waitForFunction(() => !document.getElementById('camDone').hidden, null, { timeout: 30000 });
        const [dl] = await Promise.all([page.waitForEvent('download'), page.click('#camSave')]);
        assert(/^camera-\d{8}-\d{6}\.mp4$/.test(dl.suggestedFilename()), dl.suggestedFilename());
        const file = path.join(OUT_DIR, 'ui_camera.mp4');
        await dl.saveAs(file);
        const probe = execFileSync('ffprobe', ['-v', 'error', '-show_entries', 'stream=codec_name,codec_type,duration', '-of', 'csv=p=0', file]).toString().trim().split('\n');
        console.log(`      | ${probe.join(' | ')}`);
        const v = probe.find((l) => /^h264,video/.test(l)), a = probe.find((l) => /^aac,audio/.test(l));
        assert(v && a, `H.264 and AAC: ${probe}`);
        const dur = Number(v.split(',')[2]);
        assert(dur > 1.5 && dur < 4, `about 2.5 s: ${dur}`);
        execFileSync('ffmpeg', ['-v', 'error', '-i', file, '-f', 'null', '-']); // it decodes
        // Use: the recording opens in the app (the first open: ASCII).
        await page.click('#camUse');
        await page.waitForFunction(() => document.body.dataset.state === 'open' && window.neofx.player.info && document.getElementById('camera').hidden, null, { timeout: 30000 });
        const r = await page.evaluate(() => [window.neofx.player.info.width, window.neofx.player.frameCount, window.neofx.settings.mode]);
        assert(r[0] > 0 && r[1] > 20 && r[2] === 'ascii', `opened ${r}`);
        assert(!errors.length, errors.join('; '));
      } finally {
        await browser.close();
      }
    },
},
];
