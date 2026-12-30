// ASCII mode (plan neofx-plan-ui-rework.md §2): neoascii's engine in neofx.
// - The engine in Node: every audio style gives the same frame at the same time after different
//   histories (neoascii's determinism rule).
// - In the browser, a video with sound: every style once the sound is analysed (in the background); a seek gives the same frame as stepping to it; the export is the ASCII picture, with
//   its frame count and the sound.
// - A video with no sound: the picture styles only.

import { createRequire } from 'node:module';
import fs from 'node:fs';
import path from 'node:path';
import { assert, hasFfmpeg, OUT_DIR, run, probe } from './lib/util.mjs';
import { launch, open } from './playback.test.mjs';
import { AsciiMode, analyse } from '../src/ascii/ascii.js';
import { Grid, Shared } from '../src/ascii/neoascii.js';

let chromium = null;
try {
  chromium = createRequire(import.meta.url)('playwright').chromium;
} catch {
  chromium = null;
}

function clips() {
  const dir = path.join(OUT_DIR, 'ascii');
  fs.mkdirSync(dir, { recursive: true });
  const av = path.join(dir, 'av.mp4'), mute = path.join(dir, 'mute.mp4');
  if (!fs.existsSync(av)) run('ffmpeg', ['-v', 'error', '-y', '-f', 'lavfi', '-i', 'testsrc2=s=320x180:r=30', '-f', 'lavfi', '-i', 'sine=frequency=220:beep_factor=4:sample_rate=48000', '-t', '3', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-g', '30', '-c:a', 'aac', '-shortest', av]);
  if (!fs.existsSync(mute)) run('ffmpeg', ['-v', 'error', '-y', '-f', 'lavfi', '-i', 'testsrc2=s=320x180:r=30', '-t', '2', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-an', mute]);
  return { av, mute };
}

async function withPage(file, fn) {
  if (!chromium || !hasFfmpeg()) return console.log('      (skipped: no Playwright or FFmpeg)');
  const { browser, page, errors } = await launch({ width: 1280, height: 800 }, '', false);
  try {
    await open(page, file);
    await page.evaluate(() => {
      const N = window.neofx;
      window.__wait = (f, ms = 60000) => new Promise((res, rej) => {
        const t0 = performance.now();
        const k = () => (f() ? res() : performance.now() - t0 > ms ? rej(new Error('timeout')) : setTimeout(k, 40));
        k();
      });
      // A hash of the ASCII frame on the preview (its pixels: the engine draws ASCII).
      window.__frame = async (t) => {
        for (let i = 0; i < 10 && (N.player.current !== t || N.player.busy); i++) {
          await N.player.seek(t);
          await new Promise((r) => setTimeout(r, 30));
        }
        await window.__wait(() => !N.player.busy);
        const { pixels } = await N.gpu.call({ cmd: 'read' });
        let h = 0x811c9dc5;
        for (let i = 0; i < pixels.length; i += 7) h = Math.imul(h ^ pixels[i], 16777619);
        return h >>> 0;
      };
    });
    await fn(page);
    assert(!errors.length, errors.join('; '));
  } finally {
    await browser.close();
  }
}

export const tests = [
  {
    name: 'ASCII engine (Node): every audio style gives the same frame at the same time after different histories',
    async fn() {
      const sr = 22050, n = sr * 4, mono = new Float32Array(n);
      for (let i = 0; i < n; i++) mono[i] = Math.sin((i * 2 * Math.PI * 110) / sr) * (i % 11025 < 2000 ? 1 : 0.2) + Math.sin(i * 0.9) * 0.1;
      const A = new AsciiMode();
      A.setSources({ table: await analyse(mono, sr) });
      const same = [], ran = [];
      const flat = (r) => JSON.stringify([Array.from(r.lv.lev), Array.from(r.lv.shade), r.pulse]);
      for (const st of A.styles().filter((s) => s.ok)) {
        A.setStyle(st.id);
        A.build(1.0, 1280, 720);
        A.build(3.3, 1280, 720);
        const a = flat(A.build(2.0, 1280, 720));
        A.build(0.2, 1280, 720);
        const b = flat(A.build(2.0, 1280, 720));
        (a === b ? same : []).push(st.id);
        ran.push(st.id);
        assert(Grid.get().cols > 10, `${st.id}: a grid`);
      }
      console.log(`      | ${same.length} of ${ran.length} audio styles the same after different histories`);
      assert(ran.length === 9 && same.length === 9, `audio styles: ${same.join(',')} of ${ran.join(',')}`);
    },
  },
  {
    name: 'ASCII engine (Node): the grid is the same at 640x360 and 1920x1080; every slider at both ends gives finite levels',
    async fn() {
      const sr = 22050, n = sr * 3, mono = new Float32Array(n);
      for (let i = 0; i < n; i++) mono[i] = Math.sin(i * 0.05) * (i % 7000 < 1500 ? 1 : 0.3);
      const A = new AsciiMode();
      A.setSources({ table: await analyse(mono, sr) });
      const flat = (r) => JSON.stringify([Array.from(r.lv.lev), Array.from(r.lv.shade)]);
      let diff = 0, bad = [], checked = 0;
      const ranges = [...Shared.GRID_ITEMS, ...Shared.WARP_ITEMS, ...Shared.TABS.flatMap((t) => t.items)].filter((d) => d.t === 'range');
      for (const st of A.styles().filter((s) => s.ok)) {
        A.setStyle(st.id);
        const g1 = flat(A.build(1.5, 640, 360)), c1 = Grid.get().cols;
        const g2 = flat(A.build(1.5, 1920, 1080)), c2 = Grid.get().cols;
        if (g1 !== g2 || c1 !== c2) diff++;
        const own = A.cur().params.map((p) => ({ k: p.key, min: p.min, max: p.max, own: true }));
        for (const d of [...own, ...ranges]) {
          const store = d.own ? A.curValues() : A.V;
          const keep = store[d.k];
          for (const v of [d.min, d.max]) {
            store[d.k] = v;
            A.merge();
            const r = A.build(1.2, 960, 540);
            checked++;
            const okv = (a) => a.every((x) => Number.isFinite(x));
            if (!r || !okv(Array.from(r.lv.lev)) || !okv(Array.from(r.lv.shade)) || !Number.isFinite(r.pulse)) bad.push(`${st.id}.${d.k}=${v}`);
          }
          store[d.k] = keep;
          A.merge();
        }
      }
      console.log(`      | ${A.styles().filter((s) => s.ok).length} styles: ${diff} differ between 640x360 and 1920x1080; ${checked} slider ends, ${bad.length} not finite`);
      assert(diff === 0, `${diff} styles differ with the size`);
      assert(!bad.length, `not finite: ${bad.slice(0, 8).join(', ')}`);
    },
  },
  {
    name: 'ASCII mode, a video with sound: every style after the analysis; a seek = stepping to the frame; the export is the ASCII picture with its sound',
    timeout: 300000,
    async fn() {
      const { av } = clips();
      await withPage(av, async (page) => {
        const r = await page.evaluate(async () => {
          const N = window.neofx;
          N.change('mode', 'ascii');
          const early = N.ascii.styles().filter((s) => s.ok).map((s) => s.id);
          await window.__wait(() => N.ascii.hasAudio);
          const all = N.ascii.styles().filter((s) => s.ok).map((s) => s.id);
          const seekStep = {};
          for (const st of ['asciify', 'bars', 'curtain']) {
            N.change('ascii.style', st, true);
            const direct = await window.__frame(45);
            await window.__frame(40);
            for (let i = 0; i < 5; i++) await N.player.step(1);
            const stepped = await window.__frame(45);
            seekStep[st] = direct === stepped;
          }
          N.change('ascii.style', 'asciify', true);
          const ex = await N.exportVideo({ width: 320, height: 180, quality: 'high', keyint: 2, range: [0, 59], audio: true, hardware: 'hardware', name: 'a.mp4' });
          const buf = new Uint8Array(await ex.blob.arrayBuffer());
          let s = '';
          for (let i = 0; i < buf.length; i += 32768) s += String.fromCharCode(...buf.subarray(i, i + 32768));
          return { early, all, seekStep, b64: btoa(s), frames: ex.frames, audio: ex.audio };
        });
        console.log(`      | styles: ${r.all.length}; seek = step: ${JSON.stringify(r.seekStep)}`);
        assert(r.all.length === 14, `after the analysis: ${r.all.length} styles`);
        for (const [k, v] of Object.entries(r.seekStep)) assert(v, `${k}: a seek gives the same frame as stepping`);
        const f = path.join(OUT_DIR, 'ascii', 'export.mp4');
        fs.writeFileSync(f, Buffer.from(r.b64, 'base64'));
        assert(r.frames === 60 && Number(probe(f, 'v:0', 'stream=nb_frames')[0][0]) === 60, `60 frames (${r.frames})`);
        assert(r.audio && probe(f, 'a:0', 'stream=codec_name')[0][0] === 'aac', 'the sound (AAC, copied)');
        // The ASCII picture, not the video: compare with the source frames.
        const gray = (x) => run('ffmpeg', ['-v', 'error', '-i', x, '-frames:v', '60', '-f', 'rawvideo', '-pix_fmt', 'gray', '-']).stdout;
        const a = gray(f), b = gray(av), F = 320 * 180;
        let d = 0, lit = 0;
        for (let i = 30 * F; i < 31 * F; i++) {
          d += Math.abs(a[i] - b[i]);
          lit += a[i];
        }
        console.log(`      | export frame 30: mean |ΔY| to the source ${(d / F).toFixed(1)}, mean Y ${(lit / F).toFixed(1)}`);
        assert(d / F > 20 && lit / F > 5, 'the export is the ASCII picture');
      });
    },
  },
  {
    name: 'ASCII mode, a video with no sound: the picture styles only',
    timeout: 120000,
    async fn() {
      const { mute } = clips();
      await withPage(mute, async (page) => {
        const r = await page.evaluate(async () => {
          const N = window.neofx;
          N.change('mode', 'ascii');
          await new Promise((res) => setTimeout(res, 1500));
          const ok = N.ascii.styles().filter((s) => s.ok).map((s) => s.id);
          const h = await window.__frame(20);
          const st = await N.gpu.call({ cmd: 'asciiStats' });
          return { ok, h, shown: !document.getElementById('view').hidden, st };
        });
        assert(r.ok.join(',') === 'asciify', `styles: ${r.ok}`);
        assert(r.shown && r.st.paints > 0 && r.st.pictures > 0, `the engine draws ASCII on the preview: ${JSON.stringify(r.st)}`);
      });
    },
  },
  {
    name: 'ASCII mode, Emoji: one emoji effect (the device); old maker effects load as it; Scramble shows and changes the picture; the warps change it; the ink controls and Cell gap are hidden',
    timeout: 120000,
    async fn() {
      const { mute } = clips();
      await withPage(mute, async (page) => {
        const r = await page.evaluate(async () => {
          const N = window.neofx;
          N.change('mode', 'ascii');
          await new Promise((res) => setTimeout(res, 800));
          if (!N.settings.ascii) N.settings.ascii = N.ascii.state();
          const keys = async () => {
            const all = new Set();
            for (const b of document.querySelectorAll('.tabBar button')) {
              b.click();
              await new Promise((res) => setTimeout(res, 60));
              for (const e of document.querySelectorAll('#inspector [data-key^="ascii.shared."]')) all.add(e.dataset.key.slice(13));
            }
            return all;
          };
          const sel = () => { for (const b of document.querySelectorAll('.tabBar button')) if (b.dataset.tab === 'glyph') b.click(); return [...document.querySelector('#inspector [data-key="ascii.shared.mode"]').options].map((o) => [o.value, o.textContent]); };
          const options = sel();
          N.change('ascii.shared.mode', 'emojiDevice');
          const k = await keys();
          const h0 = await window.__frame(20);
          N.change('ascii.shared.scramble', 0.6);
          const hs = await window.__frame(21) !== h0 && (await window.__frame(20)) !== h0;
          N.change('ascii.shared.scramble', 0);
          N.change('ascii.shared.polar', 'tunnel');
          const ht = await window.__frame(20);
          N.change('ascii.shared.polar', 'dome');
          const hd = await window.__frame(20);
          N.change('ascii.shared.polar', 'off');
          const s = JSON.parse(JSON.stringify(N.settings.ascii));
          s.shared.mode = 'emojiSamsung';
          N.ascii.load(s);
          return { options, k: [...k], scrambled: hs, warps: [h0, ht, hd], migrated: N.ascii.V.mode };
        });
        const emo = r.options.filter(([v]) => v.startsWith('emoji'));
        assert(emo.length === 1 && emo[0][0] === 'emojiDevice' && emo[0][1] === 'Emoji (device)', `the emoji effects: ${JSON.stringify(emo)}`);
        assert(r.options[0][1] === 'ASCII', `the first effect: ${r.options[0][1]}`);
        for (const want of ['scramble', 'emojiSet', 'polar', 'glyphScale']) assert(r.k.includes(want), `with emoji, ${want} is offered: ${r.k}`);
        for (const not of ['inkMode', 'fg', 'tone', 'gap']) assert(!r.k.includes(not), `with emoji, ${not} is hidden`);
        assert(r.scrambled, 'Scramble changes the emoji picture');
        assert(new Set(r.warps).size === 3, `Into a tunnel and Into a dome change the emoji picture: ${r.warps}`);
        assert(r.migrated === 'emojiDevice', `an old maker effect loads as ${r.migrated}`);
      });
    },
  },
];
