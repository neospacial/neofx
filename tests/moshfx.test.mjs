// Mosh in Time Map and Slit Scan (src/gpu/moshfx.js): the P-frames of the video (the mosh analysis pass,
// the neomosh encoder) on the picture of the frame before, with no I-frame.
// - Time Map: one delay everywhere is the plain Time Map (up to the error of the codec); a radial map
//   on a panning video is a different picture (the mosh); Refresh brings it closer to the plain one; a
//   seek gives (nearly) the same picture as the playback; the analysis runs once for each look.
// - Slit Scan, Mosh trail: on a still video it is the plain trail (the trail moves on through the trail
//   shape, twist and wave, as the plain one), on a panning video a different one; Refresh 1 is the plain
//   trail.
// - The export with Mosh on.

import { createRequire } from 'node:module';
import fs from 'node:fs';
import path from 'node:path';
import { assert, hasFfmpeg, OUT_DIR, run, probe } from './lib/util.mjs';
import { launch, open } from './playback.test.mjs';

let chromium = null;
try {
  chromium = createRequire(import.meta.url)('playwright').chromium;
} catch {
  chromium = null;
}

// The test videos (FFmpeg): a detailed background that pans, with a disc that moves the other way; and
// the same background still.
function clips() {
  const dir = path.join(OUT_DIR, 'mosh');
  fs.mkdirSync(dir, { recursive: true });
  const bg = path.join(dir, 'bg.png'), pan = path.join(dir, 'pan.mp4'), still = path.join(dir, 'still.mp4');
  if (!fs.existsSync(bg)) run('ffmpeg', ['-v', 'error', '-y', '-f', 'lavfi', '-i', 'mandelbrot=size=1200x400:rate=1:start_scale=0.05:end_scale=0.05', '-frames:v', '1', bg]);
  if (!fs.existsSync(pan)) {
    run('ffmpeg', ['-v', 'error', '-y', '-loop', '1', '-i', bg, '-f', 'lavfi', '-i', "color=c=white:s=48x48,format=rgba,geq=lum='p(X,Y)':a='if(lt(hypot(X-24,Y-24),22),255,0)'",
      '-filter_complex', "[0]crop=320:176:x='mod(t*60,880)':y=100,format=rgba[b];[1]format=rgba[d];[b][d]overlay=x='20+t*55':y='60+30*sin(t*2)':shortest=1,format=yuv420p",
      '-t', '3', '-r', '30', '-c:v', 'libx264', '-crf', '14', '-g', '30', pan]);
  }
  if (!fs.existsSync(still)) run('ffmpeg', ['-v', 'error', '-y', '-loop', '1', '-i', bg, '-vf', 'crop=320:176:200:100,format=yuv420p', '-t', '2', '-r', '30', '-c:v', 'libx264', '-crf', '14', still]);
  const long = path.join(dir, 'panlong.mp4');
  if (!fs.existsSync(long)) {
    run('ffmpeg', ['-v', 'error', '-y', '-loop', '1', '-i', bg, '-vf', "crop=320:176:x='mod(t*40,880)':y=100,format=yuv420p", '-t', '10', '-r', '30', '-c:v', 'libx264', '-crf', '14', '-g', '30', long]);
  }
  return { pan, still, long };
}

async function withMosh(file, fn) {
  if (!chromium || !hasFfmpeg()) return console.log('      (skipped: no Playwright or FFmpeg)');
  const { browser, page, errors } = await launch({ width: 1280, height: 800 }, '', false);
  try {
    await open(page, file);
    await page.evaluate(() => {
      const N = window.neofx;
      window.__wait = (f, ms = 60000) => new Promise((res, rej) => {
        const t0 = performance.now();
        const k = () => (f() ? res() : performance.now() - t0 > ms ? rej(new Error('timeout')) : setTimeout(k, 40));
        setTimeout(k, 350);
      });
      window.__set = async (v) => {
        for (const [k, x] of Object.entries(v)) N.change(k, x);
        await N.applySettings();
      };
      // The luma of the picture at frame t (the canvas, top row first, every 2nd pixel).
      window.__luma = async (t) => {
        // (A settings change seeks to the frame on the preview, later: it can replace this seek.)
        for (let i = 0; i < 10 && (N.player.current !== t || N.player.busy); i++) {
          await N.player.seek(t);
          await new Promise((res) => setTimeout(res, 30));
        }
        await N.gpu.call({ cmd: 'render', index: N.player.vcur });
        const r = await N.gpu.call({ cmd: 'read' });
        const out = [];
        for (let y = r.height - 1; y >= 0; y -= 2) for (let x = 0; x < r.width; x += 2) {
          const i = (y * r.width + x) * 4;
          out.push(Math.round(0.2126 * r.pixels[i] + 0.7152 * r.pixels[i + 1] + 0.0722 * r.pixels[i + 2]));
        }
        return out;
      };
      // The decoder picture of the mosh at frame t (a hash of Y, U, V), after a seek to t.
      window.__hashAt = async (t) => {
        for (let i = 0; i < 10 && (N.player.current !== t || N.player.busy); i++) {
          await N.player.seek(t);
          await new Promise((res) => setTimeout(res, 30));
        }
        await N.gpu.call({ cmd: 'render', index: N.player.vcur });
        return N.gpu.call({ cmd: 'moshHash' });
      };
      // Play in order from frame 0 (each frame the next one); the hashes of the frames in want.
      window.__inOrder = async (want) => {
        const out = {};
        await window.__hashAt(0);
        for (let t = 0; t < N.player.frameCount; t++) {
          if (t > 0) await N.player.step(1);
          if (want.includes(t)) out[t] = await N.gpu.call({ cmd: 'moshHash' });
        }
        return out;
      };
      window.__passes = 0;
      const start = N.moshPass.start.bind(N.moshPass);
      N.moshPass.start = (...a) => {
        window.__passes++;
        return start(...a);
      };
    });
    await fn(page);
    assert(!errors.length, errors.join('; '));
  } finally {
    await browser.close();
  }
}

const mad = (a, b) => a.reduce((n, v, i) => n + Math.abs(v - b[i]), 0) / a.length;
const moshReady = (page) => page.evaluate(() => window.__wait(() => !!window.neofx.moshPass.doneKey && !window.neofx.moshPass.running));

export const tests = [
  {
    name: 'Mosh, Time Map: one delay everywhere ≈ the plain Time Map; a radial map on a pan is the mosh (a different picture); Refresh brings it back; a seek ≈ the playback; the analysis runs once for each look',
    timeout: 300000,
    async fn() {
      const { pan } = clips();
      await withMosh(pan, async (page) => {
        const r = await page.evaluate(async () => {
          const N = window.neofx;
          const out = {};
          // One delay everywhere (Four corners, all 0.5): Max delay 20 -> 10 frames.
          await window.__set({ 'map.type': 'corners', 'map.params.corners.tl': 0.5, 'map.params.corners.tr': 0.5, 'map.params.corners.bl': 0.5, 'map.params.corners.br': 0.5, 'timemap.maxDelay': 20, 'timemap.blend': false });
          const flatPlain = await window.__luma(60);
          await window.__set({ 'timemap.mosh': true, 'mosh.refresh': 0 });
          await window.__wait(() => !!N.moshPass.doneKey);
          const flatMosh = await window.__luma(60);
          // The radial map: the plain Time Map and the mosh.
          await window.__set({ 'timemap.mosh': false, 'map.type': 'radial' });
          const radPlain = await window.__luma(60);
          await window.__set({ 'timemap.mosh': true });
          const radMosh = await window.__luma(60);
          await window.__set({ 'mosh.refresh': 0.15 });
          const radRefresh = await window.__luma(60);
          // A seek (made from 30 frames before) and the playback (from frame 0) of frame 70.
          await N.player.seek(0);
          for (let t = 1; t <= 70; t++) await N.player.step(1);
          await N.gpu.call({ cmd: 'render', index: N.player.vcur });
          const r1 = await N.gpu.call({ cmd: 'read' });
          await N.player.seek(20);
          const seek = await window.__luma(70);
          const lum = [];
          for (let y = r1.height - 1; y >= 0; y -= 2) for (let x = 0; x < r1.width; x += 2) {
            const i = (y * r1.width + x) * 4;
            lum.push(Math.round(0.2126 * r1.pixels[i] + 0.7152 * r1.pixels[i + 1] + 0.0722 * r1.pixels[i + 2]));
          }
          const passes1 = window.__passes;
          // The map, the delay, Refresh: no new pass. The QP: a new one.
          await window.__set({ 'map.type': 'spiral', 'timemap.maxDelay': 12, 'mosh.refresh': 0.05 });
          await new Promise((res) => setTimeout(res, 600));
          const passes2 = window.__passes;
          await window.__set({ 'mosh.qp': 40 });
          await window.__wait(() => !!N.moshPass.doneKey && !N.moshPass.running);
          Object.assign(out, { flatPlain, flatMosh, radPlain, radMosh, radRefresh, play: lum, seek, passes1, passes2, passes3: window.__passes, st: await N.gpu.call({ cmd: 'moshStatus' }) });
          return out;
        });
        const m = (a, b) => mad(r[a], r[b]);
        const flat = m('flatMosh', 'flatPlain'), rad = m('radMosh', 'radPlain'), ref = m('radRefresh', 'radPlain'), seek = m('seek', 'play');
        console.log(`      | mean |ΔY|: one delay ${flat.toFixed(1)}, radial ${rad.toFixed(1)}, radial with Refresh 0.15 ${ref.toFixed(1)}, seek vs playback ${seek.toFixed(1)}`);
        assert(flat < 5, `one delay everywhere is the plain Time Map: ${flat.toFixed(2)}`);
        assert(rad > 12 && rad > 3 * flat, `the radial map is moshed: ${rad.toFixed(2)}`);
        assert(ref < rad * 0.7, `Refresh: ${ref.toFixed(2)} < ${rad.toFixed(2)}`);
        assert(seek < 4, `a seek is nearly the playback: ${seek.toFixed(2)}`);
        assert(r.passes1 === 1 && r.passes2 === 1 && r.passes3 === 2, `analysis passes: ${r.passes1}, ${r.passes2}, ${r.passes3}`);
        assert(r.st.w === 320 && r.st.h === 176 && r.st.count === 90, `the packets: ${JSON.stringify(r.st)}`);
      });
    },
  },
  {
    name: 'Mosh trail (Slit Scan): on a still video the plain trail (also turned and waved: the step follows the trail shape); on a pan a different trail; Refresh 1 is the plain trail',
    timeout: 300000,
    async fn() {
      const { pan, still } = clips();
      const trail = async (page, shape) => page.evaluate(async (shape) => {
        const N = window.neofx;
        await window.__set({ mode: 'slitscan', 'slitscan.x': 0.3, 'slitscan.rate': 1, 'slitscan.maxAge': 120, 'slitscan.sampling': 'sharp', ...shape });
        await window.__wait(() => N.analysis.doneKey === N.slitKey() && !N.analysis.running);
        const plain = await window.__luma(55);
        await window.__set({ 'slitscan.mosh': true, 'mosh.refresh': 0 });
        await window.__wait(() => !!N.moshPass.doneKey && !N.moshPass.running);
        // In order from frame 0 (the trail of every frame).
        await N.player.seek(0);
        for (let t = 1; t <= 55; t++) await N.player.step(1);
        const mosh = await window.__luma(55);
        await window.__set({ 'mosh.refresh': 1 });
        const full = await window.__luma(55);
        await window.__set({ 'slitscan.mosh': false, 'mosh.refresh': 0.03 });
        return { plain, mosh, full };
      }, shape);
      let stillD = [], panD;
      await withMosh(still, async (page) => {
        // (A strong twist turns parts of the trail from outside the picture into it: the moshed picture has
        // no pixels there, so the test turns it less.)
        for (const shape of [{}, { 'slitscan.warp.twist': 45, 'slitscan.warp.wave': 10, 'slitscan.warp.waveLength': 80, 'slitscan.warp.drift': 0.3 }]) {
          const r = await trail(page, shape);
          stillD.push([mad(r.mosh, r.plain), mad(r.full, r.plain)]);
        }
      });
      await withMosh(pan, async (page) => {
        const r = await trail(page, {});
        panD = [mad(r.mosh, r.plain), mad(r.full, r.plain)];
      });
      if (!panD) return;
      console.log(`      | mean |ΔY| from the plain trail: still ${stillD[0][0].toFixed(1)}, still turned and waved ${stillD[1][0].toFixed(1)}, pan ${panD[0].toFixed(1)}; Refresh 1: ${stillD[0][1].toFixed(1)} / ${panD[1].toFixed(1)}`);
      assert(stillD[0][0] < 4 && stillD[1][0] < 6, `a still video: the plain trail ${stillD.map((d) => d[0].toFixed(2))}`);
      assert(panD[0] > 10, `a pan: a moshed trail ${panD[0].toFixed(2)}`);
      assert(stillD[0][1] < 3 && panD[1] < 3, `Refresh 1: the plain trail ${stillD[0][1].toFixed(2)}, ${panD[1].toFixed(2)}`);
    },
  },
  {
    name: 'Mosh export (Time Map): every frame, in order, the moshed pictures (not the plain ones)',
    timeout: 300000,
    async fn() {
      const { pan } = clips();
      await withMosh(pan, async (page) => {
        const r = await page.evaluate(async () => {
          const N = window.neofx;
          await window.__set({ 'map.type': 'radial', 'timemap.maxDelay': 20, 'timemap.mosh': true, 'mosh.refresh': 0.02 });
          await window.__wait(() => !!N.moshPass.doneKey && !N.moshPass.running);
          const ex = async () => {
            const r = await N.exportVideo({ width: 320, height: 176, quality: 'veryhigh', keyint: 2, range: [0, 59], audio: false, hardware: 'hardware', name: 'm.mp4' });
            const buf = new Uint8Array(await r.blob.arrayBuffer());
            let s = '';
            for (let i = 0; i < buf.length; i += 32768) s += String.fromCharCode(...buf.subarray(i, i + 32768));
            return { b64: btoa(s), frames: r.frames };
          };
          const mosh = await ex();
          await window.__set({ 'timemap.mosh': false });
          const plain = await ex();
          return { mosh, plain };
        });
        const files = {};
        for (const k of ['mosh', 'plain']) {
          files[k] = path.join(OUT_DIR, `mosh_export_${k}.mp4`);
          fs.writeFileSync(files[k], Buffer.from(r[k].b64, 'base64'));
          assert(r[k].frames === 60 && Number(probe(files[k], 'v:0', 'stream=nb_frames')[0][0]) === 60, `${k}: 60 frames`);
        }
        const gray = (f) => run('ffmpeg', ['-v', 'error', '-i', f, '-f', 'rawvideo', '-pix_fmt', 'gray', '-']).stdout;
        const a = gray(files.mosh), b = gray(files.plain), F = 320 * 176;
        const at = (t) => {
          let n = 0;
          for (let i = t * F; i < (t + 1) * F; i++) n += Math.abs(a[i] - b[i]);
          return n / F;
        };
        console.log(`      | export, mosh vs plain mean |ΔY|: frame 5 ${at(5).toFixed(1)}, 30 ${at(30).toFixed(1)}, 59 ${at(59).toFixed(1)}`);
        assert(at(45) > 8 && at(59) > 8, 'the export is moshed');
      });
    },
  },
  {
    name: 'Mosh, Time Map: the Max delay goes up to the video length, past the frame store (the preview and the export); Mosh off: back to the store limit',
    timeout: 300000,
    async fn() {
      const { pan } = clips();
      await withMosh(pan, async (page) => {
        const r = await page.evaluate(async () => {
          const N = window.neofx;
          // A store of about 20 frames (the video has 90).
          N.store.budget = 20 * 320 * 176 * 1.5;
          await N.configureStore();
          const n = N.store.n;
          await window.__set({ 'map.type': 'radial', 'timemap.mosh': true, 'mosh.refresh': 0 });
          await window.__wait(() => !!N.moshPass.doneKey && !N.moshPass.running);
          const slider = () => Number(document.querySelector('#inspector [data-key="timemap.maxDelay"] input[type=range]').max);
          const limitOn = slider();
          await window.__set({ 'timemap.maxDelay': 80 });
          const deep = await window.__luma(8); // (early: t + d reaches past the store, not past the end)
          const st = await N.gpu.call({ cmd: 'moshStatus' });
          await window.__set({ 'timemap.maxDelay': n - 1 });
          const shallow = await window.__luma(8);
          await window.__set({ 'timemap.maxDelay': 80 });
          const ex = await N.exportVideo({ width: 320, height: 176, quality: 'high', range: [0, 89], audio: false, name: 'deep.mp4' });
          const after = N.settings.timemap.maxDelay;
          await window.__set({ 'timemap.mosh': false });
          return { n, limitOn, limitOff: slider(), delayOff: N.settings.timemap.maxDelay, deepDelays: Math.max(...st.delays), diff: deep.reduce((a, v, i) => a + Math.abs(v - shallow[i]), 0) / deep.length, frames: ex.frames, after };
        });
        console.log(`      | store ${r.n} frames; limit with Mosh ${r.limitOn}, off ${r.limitOff}; delay 80 vs ${r.n - 1}: mean |ΔY| ${r.diff.toFixed(1)}`);
        assert(r.n < 30 && r.limitOn === 89, `the limit with Mosh: ${r.limitOn} (store ${r.n})`);
        assert(r.deepDelays > r.n, `block delays past the store: ${r.deepDelays}`);
        assert(r.diff > 3, `a delay past the store is a different picture: ${r.diff.toFixed(2)}`);
        assert(r.frames === 90 && r.after === 80, `the export: ${r.frames} frames, Max delay ${r.after}`);
        assert(r.limitOff === r.n - 1 && r.delayOff === r.n - 1, `Mosh off: limit ${r.limitOff}, Max delay ${r.delayOff}`);
      });
    },
  },
  {
    name: 'Mosh checkpoints: a seek (back, forward past the catch-up, to 0, 29, 30, 31, the last frame) gives the same Y, U, V bytes as playing from frame 0; Time Map and the Mosh trail',
    timeout: 300000,
    async fn() {
      const { pan } = clips();
      const order = [89, 31, 29, 0, 30, 70, 45, 31, 89, 60];
      const want = [...new Set(order)];
      for (const [name, set] of [
        ['Time Map', { 'map.type': 'radial', 'timemap.maxDelay': 20, 'timemap.mosh': true, 'mosh.refresh': 0.15 }],
        ['Mosh trail', { mode: 'slitscan', 'slitscan.time': true, 'slitscan.rate': 2, 'slitscan.mosh': true, 'mosh.refresh': 0.05 }],
      ]) {
        await withMosh(pan, async (page) => {
          const r = await page.evaluate(async ([set, order, want]) => {
            const N = window.neofx;
            await window.__set(set);
            await window.__wait(() => !!N.moshPass.doneKey && !N.moshPass.running);
            await new Promise((res) => setTimeout(res, 300));
            const ref = await window.__inOrder(want);
            const s0 = await N.gpu.call({ cmd: 'moshStatus' });
            const seeks = [];
            for (const t of order) {
              const h = await window.__hashAt(t);
              const st = await N.gpu.call({ cmd: 'moshStatus' });
              seeks.push({ t, h, seekMs: st.seekMs, unpackMs: st.unpackMs });
            }
            const s1 = await N.gpu.call({ cmd: 'moshStatus' });
            return { ref, seeks, s0, s1 };
          }, [set, order, want]);
          for (const t of want) assert(r.ref[t].t === t && r.ref[t].exact, `${name}: the playback at ${t}: ${JSON.stringify(r.ref[t])}`);
          for (const s of r.seeks) assert(s.h.t === s.t && s.h.exact && s.h.hash === r.ref[s.t].hash, `${name}: seek to ${s.t}: ${JSON.stringify(s.h)} (playback ${r.ref[s.t].hash})`);
          assert(r.s1.fallbacks === r.s0.fallbacks && r.s1.restores > r.s0.restores, `${name}: restores ${r.s0.restores} -> ${r.s1.restores}, fallbacks ${r.s1.fallbacks}`);
          assert(r.s0.cps.join() === '0,30,60', `${name}: checkpoints ${r.s0.cps}`);
          const ms = r.seeks.map((s) => s.seekMs);
          console.log(`      | ${name}: ${r.seeks.length} seeks exact; seek ${Math.min(...ms).toFixed(0)}–${Math.max(...ms).toFixed(0)} ms (decompress ${Math.max(...r.seeks.map((s) => s.unpackMs)).toFixed(1)} ms); checkpoints ${(r.s1.cpPacked / 1024).toFixed(0)} KB of ${(r.s1.cpRaw / 1024).toFixed(0)} KB raw (${((100 * r.s1.cpPacked) / r.s1.cpRaw).toFixed(0)} %)`);
        });
      }
    },
  },
  {
    name: 'Mosh checkpoints: under the memory limit on a long clip (every other one goes, the spacing doubles, frame 0 stays); a seek with no store history falls back (counted)',
    timeout: 300000,
    async fn() {
      const { long } = clips();
      await withMosh(long, async (page) => {
        const r = await page.evaluate(async () => {
          const N = window.neofx;
          await window.__set({ 'map.type': 'radial', 'timemap.maxDelay': 20, 'timemap.mosh': true, 'mosh.refresh': 0.05 });
          await window.__wait(() => !!N.moshPass.doneKey && !N.moshPass.running, 120000);
          const raw = 320 * 176 * 1.5;
          const limit = Math.round(raw * 1.2); // (a few compressed pictures)
          await N.gpu.call({ cmd: 'moshConfig', cpLimit: limit });
          await window.__inOrder([]);
          await new Promise((res) => setTimeout(res, 800)); // (the last compressions)
          const st = await N.gpu.call({ cmd: 'moshConfig' });
          const h = await window.__hashAt(150);
          // A store too small for the history: the fallback.
          N.store.budget = 12 * 320 * 176 * 1.5;
          await N.configureStore();
          await window.__set({ 'timemap.maxDelay': 10 });
          await window.__hashAt(250);
          const s2 = await N.gpu.call({ cmd: 'moshStatus' });
          await window.__hashAt(100);
          const s3 = await N.gpu.call({ cmd: 'moshStatus' });
          return { limit, st, h, s2, s3, frames: N.player.frameCount };
        });
        console.log(`      | ${r.frames} frames, limit ${(r.limit / 1024).toFixed(0)} KB: ${r.st.cps.length} checkpoints (${r.st.cps.join(', ')}), ${(r.st.cpBytes / 1024).toFixed(0)} KB, spacing ${r.st.cpEvery}`);
        assert(r.st.cpBytes <= r.limit && r.st.cps[0] === 0 && r.st.cpEvery > 30, `under the limit: ${JSON.stringify([r.st.cpBytes, r.st.cps, r.st.cpEvery])}`);
        assert(r.st.cps.every((k) => k % r.st.cpEvery === 0), `the spacing: ${r.st.cps}`);
        assert(r.h.exact, 'a seek on the thinned checkpoints is still exact (the history is in the store)');
        assert(r.s3.fallbacks > r.s2.fallbacks || r.s2.fallbacks > r.st.fallbacks, `a fallback: ${r.st.fallbacks}, ${r.s2.fallbacks}, ${r.s3.fallbacks}`);
      });
    },
  },
];
