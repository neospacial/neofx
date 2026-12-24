// Sources (plan neofx-plan-ui-rework.md §3, §6): an audio file alone (ASCII only), a still, a video
// with a separate audio file (it replaces the video's sound in the preview and the export: from
// frame 0, cut at the end of the video, silence after its own end). The export's sound is AAC:
// copied from an M4A, else encoded (the browser's encoder, or the built-in one).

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

const DIR = path.join(OUT_DIR, 'sources');
const ff = (...a) => run('ffmpeg', ['-v', 'error', '-y', ...a]);

function clips() {
  fs.mkdirSync(DIR, { recursive: true });
  const f = (n) => path.join(DIR, n);
  if (!fs.existsSync(f('video.mp4'))) ff('-f', 'lavfi', '-i', 'testsrc2=s=320x180:r=30', '-f', 'lavfi', '-i', 'sine=frequency=220:sample_rate=48000', '-t', '3', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-g', '30', '-c:a', 'aac', '-shortest', f('video.mp4'));
  if (!fs.existsSync(f('tone.wav'))) ff('-f', 'lavfi', '-i', 'sine=frequency=660:sample_rate=44100:beep_factor=3', '-t', '2', '-ac', '2', f('tone.wav'));
  if (!fs.existsSync(f('short.wav'))) ff('-f', 'lavfi', '-i', 'sine=frequency=660:sample_rate=44100', '-t', '1', f('short.wav'));
  if (!fs.existsSync(f('long.m4a'))) ff('-f', 'lavfi', '-i', 'sine=frequency=880:sample_rate=48000', '-t', '5', '-c:a', 'aac', '-b:a', '128k', f('long.m4a'));
  if (!fs.existsSync(f('still.png'))) ff('-f', 'lavfi', '-i', 'testsrc2=s=400x300', '-frames:v', '1', f('still.png'));
  return { video: f('video.mp4'), tone: f('tone.wav'), short: f('short.wav'), long: f('long.m4a'), still: f('still.png') };
}

// The sound of a file: mono s16 at 48 kHz; its length (s), RMS and main frequency (zero crossings).
function sound(file) {
  const raw = run('ffmpeg', ['-v', 'error', '-i', file, '-map', '0:a:0', '-ac', '1', '-ar', '48000', '-f', 's16le', '-']).stdout;
  const n = raw.length >> 1;
  let e = 0, z = 0, prev = 0;
  for (let i = 0; i < n; i++) {
    const v = raw.readInt16LE(i * 2);
    e += v * v;
    if ((v >= 0) !== (prev >= 0) && i) z++;
    prev = v;
  }
  return { seconds: n / 48000, rms: Math.sqrt(e / Math.max(1, n)) / 32768, hz: z / 2 / Math.max(1e-9, n / 48000) };
}

async function page(fn) {
  if (!chromium || !hasFfmpeg()) return console.log('      (skipped: no Playwright or FFmpeg)');
  const { browser, page, errors } = await launch({ width: 1280, height: 800 }, '', false);
  try {
    await page.evaluate(() => {
      window.__wait = (f, ms = 60000) => new Promise((res, rej) => {
        const t0 = performance.now();
        const k = () => (f() ? res() : performance.now() - t0 > ms ? rej(new Error('timeout')) : setTimeout(k, 40));
        k();
      });
      window.__export = async (opts) => {
        const ex = await window.neofx.exportVideo({ width: 320, height: 180, quality: 'high', keyint: 2, audio: true, hardware: 'hardware', name: 'a.mp4', ...opts });
        const buf = new Uint8Array(await ex.blob.arrayBuffer());
        let s = '';
        for (let i = 0; i < buf.length; i += 32768) s += String.fromCharCode(...buf.subarray(i, i + 32768));
        return { b64: btoa(s), frames: ex.frames, audio: ex.audio, audioEncoder: ex.audioEncoder };
      };
    });
    await fn(page);
    assert(!errors.length, errors.join('; '));
  } finally {
    await browser.close();
  }
}

const save = (r, name) => {
  const f = path.join(DIR, name);
  fs.writeFileSync(f, Buffer.from(r.b64, 'base64'));
  return f;
};

// Open a file and wait until the page has it (a clock or a video).
const openWait = (p, file) => p.evaluate(async () => 0).then(() => p.setInputFiles('#fileInput', file)).then(() => p.waitForFunction(() => {
  const N = window.neofx;
  return (N.player.info && N.player.current === 0 && !N.player.busy && !document.body.classList.contains('loading')) || !document.getElementById('message').hidden;
}, null, { timeout: 30000 }));

export const tests = [
  {
    name: 'an audio file alone: ASCII only, every audio style, the length of the audio; export: AAC encoded (built-in and auto)',
    timeout: 300000,
    async fn() {
      const c = clips();
      await page(async (p) => {
        await openWait(p, c.tone);
        const r = await p.evaluate(async () => {
          const N = window.neofx;
          await window.__wait(() => N.ascii.hasAudio);
          N.change('mode', 'timemap');
          const mode = N.settings.mode, msg = document.getElementById('bubble').textContent;
          const ok = N.ascii.styles().filter((s) => s.ok).map((s) => s.id);
          return { mode, msg, ok, n: N.player.frameCount, view: !document.getElementById('view').hidden };
        });
        console.log(`      | mode ${r.mode} ("${r.msg}"), ${r.ok.length} styles, ${r.n} frames`);
        assert(r.mode === 'ascii' && /Add a video/.test(r.msg), 'no Time Map without a video');
        assert(r.ok.length === 9 && !r.ok.includes('asciify'), `the audio styles only: ${r.ok}`);
        assert(r.n === 60 && r.view, `60 frames (2 s at 30 fps): ${r.n}`);
        assert(await p.evaluate(() => getComputedStyle(document.getElementById('viewBar')).display === 'none'), 'an audio file alone: no view switch');
        for (const enc of ['builtin', 'auto']) {
          const e = await p.evaluate((enc) => window.__export({ range: [0, 59], aacEncoder: enc }), enc);
          const f = save(e, `audio-only-${enc}.mp4`);
          const s = sound(f);
          console.log(`      | ${enc}: ${e.frames} frames, sound ${e.audioEncoder}, ${s.seconds.toFixed(3)} s, ${s.hz.toFixed(0)} Hz, RMS ${s.rms.toFixed(3)}`);
          assert(e.frames === 60 && Number(probe(f, 'v:0', 'stream=nb_frames')[0][0]) === 60, '60 frames');
          assert(probe(f, 'a:0', 'stream=codec_name')[0][0] === 'aac', 'AAC');
          assert(e.audioEncoder !== 'copy', 'encoded');
          assert(Math.abs(s.seconds - 2) < 0.03, `the sound is 2 s long (${s.seconds})`);
          const src = sound(c.tone); // (the beeps add crossings: compare with the WAV itself)
          assert(s.rms > 0.05 && Math.abs(s.hz - src.hz) < 30, `the tone: ${s.hz} Hz (the WAV: ${src.hz}), RMS ${s.rms}`);
        }
      });
    },
  },
  {
    name: 'a video and a longer M4A: the M4A replaces the sound (copied, cut at the end of the video); Time Map runs',
    timeout: 300000,
    async fn() {
      const c = clips();
      await page(async (p) => {
        await open(p, c.video);
        await openWait(p, c.long);
        const r = await p.evaluate(async () => {
          const N = window.neofx;
          N.change('mode', 'timemap');
          return { mode: N.settings.mode, buffer: !!N.sound.buffer, video: !!N.sources().video };
        });
        assert(r.mode === 'timemap' && r.buffer && r.video, JSON.stringify(r));
        const e = await p.evaluate(() => window.__export({ range: [0, 89] }));
        const f = save(e, 'video-m4a.mp4');
        const s = sound(f);
        console.log(`      | ${e.frames} frames, sound ${e.audioEncoder}, ${s.seconds.toFixed(3)} s, ${s.hz.toFixed(0)} Hz`);
        assert(e.frames === 90 && e.audioEncoder === 'copy', 'copied');
        assert(Math.abs(s.seconds - 3) < 0.03, `cut at the end of the video (${s.seconds} s)`);
        assert(Math.abs(s.hz - 880) < 30, `the M4A's tone, not the video's (${s.hz} Hz)`);
        // In–Out: the sound of the range (from 1 s of the M4A).
        const e2 = await p.evaluate(() => window.__export({ range: [30, 59] }));
        const s2 = sound(save(e2, 'video-m4a-range.mp4'));
        assert(Math.abs(s2.seconds - 1) < 0.03 && Math.abs(s2.hz - 880) < 30, `range: ${s2.seconds} s, ${s2.hz} Hz`);
      });
    },
  },
  {
    name: 'a video and a shorter WAV: encoded, the sound ends with the WAV; the preview plays the WAV',
    timeout: 300000,
    async fn() {
      const c = clips();
      await page(async (p) => {
        await open(p, c.video);
        await openWait(p, c.short);
        const e = await p.evaluate(() => window.__export({ range: [0, 89], aacEncoder: 'builtin' }));
        const s = sound(save(e, 'video-wav.mp4'));
        console.log(`      | sound ${e.audioEncoder}, ${s.seconds.toFixed(3)} s, ${s.hz.toFixed(0)} Hz`);
        assert(e.audioEncoder === 'builtin' && Math.abs(s.seconds - 1) < 0.03 && Math.abs(s.hz - 660) < 30, 'the WAV, 1 s');
        const pl = await p.evaluate(async () => {
          const N = window.neofx;
          N.sound.log = [];
          N.sound.unlock && N.sound.unlock();
          await N.player.seek(0);
          N.player.play();
          await new Promise((r) => setTimeout(r, 800));
          N.player.pause();
          return { log: N.sound.log.length, scheduled: N.sound.stats.scheduled };
        });
        assert(pl.log >= 1, `the WAV plays on the preview: ${JSON.stringify(pl)}`);
      });
    },
  },
  {
    name: 'a still: ASCII only, the picture style; with an audio file, the audio styles too; export of a still with sound',
    timeout: 300000,
    async fn() {
      const c = clips();
      await page(async (p) => {
        await openWait(p, c.still);
        const a = await p.evaluate(() => {
          const N = window.neofx;
          return { mode: N.settings.mode, ok: N.ascii.styles().filter((s) => s.ok).map((s) => s.id), n: N.player.frameCount };
        });
        assert(a.mode === 'ascii' && a.ok.join(',') === 'asciify' && a.n === 300, JSON.stringify(a));
        // The Original view shows the still (it has a view switch; an audio file alone has none).
        const o = await p.evaluate(async () => {
          const N = window.neofx;
          const mean = async () => { const { pixels } = await N.gpu.call({ cmd: 'read' }); let s = 0; for (let i = 0; i < pixels.length; i += 4) s += pixels[i] + pixels[i + 1] + pixels[i + 2]; return s / (pixels.length / 4) / 3; };
          const bar = getComputedStyle(document.getElementById('viewBar')).display !== 'none';
          N.setView('original');
          await N.player.seek(0);
          const orig = await mean();
          N.setView('result');
          await N.player.seek(0);
          return { bar, orig, res: await mean() };
        });
        assert(o.bar && o.orig > 20 && Math.abs(o.orig - o.res) > 5, `the still in the Original view: ${JSON.stringify(o)}`);
        const png = await p.evaluate(async () => {
          const b = await window.neofx.savePicture();
          const bmp = await createImageBitmap(b);
          return [b.type, bmp.width, bmp.height, b.size];
        });
        assert(png[0] === 'image/png' && png[1] === 400 && png[2] === 300 && png[3] > 1000, `Save picture: ${png}`);
        await openWait(p, c.tone);
        const b = await p.evaluate(async () => {
          const N = window.neofx;
          await window.__wait(() => N.ascii.hasAudio);
          return { ok: N.ascii.styles().filter((s) => s.ok).map((s) => s.id), n: N.player.frameCount, still: !!N.sources().still };
        });
        console.log(`      | still: ${a.ok}; still + WAV: ${b.ok.length} styles, ${b.n} frames`);
        assert(b.still && b.ok.includes('asciify') && b.ok.length === 10 && b.n === 60, JSON.stringify(b));
        const e = await p.evaluate(() => {
          window.neofx.change('ascii.style', 'asciify', true);
          return window.__export({ range: [0, 29] });
        });
        const f = save(e, 'still-wav.mp4');
        const gray = run('ffmpeg', ['-v', 'error', '-i', f, '-frames:v', '1', '-f', 'rawvideo', '-pix_fmt', 'gray', '-']).stdout;
        let lit = 0;
        for (const v of gray) lit += v;
        assert(e.frames === 30 && e.audio && lit / gray.length > 5, `30 frames, sound, a picture (${(lit / gray.length).toFixed(1)})`);
        // A video replaces the still: Time Map again.
        await open(p, c.video);
        const v = await p.evaluate(() => {
          const N = window.neofx;
          N.change('mode', 'timemap');
          return { mode: N.settings.mode, still: !!N.sources().still, audio: !!N.sources().audio };
        });
        assert(v.mode === 'timemap' && !v.still && v.audio, `the video replaces the still, the WAV stays: ${JSON.stringify(v)}`);
      });
    },
  },
];
