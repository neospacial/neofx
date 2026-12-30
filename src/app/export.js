// Export (plan §11.2): probe the encoder, make the engine at the export size (and the Mode 2 analysis
// pass), decode from the warm-up start, render each frame, encode it (VideoEncoder in the encode
// worker, encodeQueueSize <= 8), copy the audio packets of the range, mux (video + audio), and save
// (a Blob, or a file in the Origin Private File System when it is large). Frame times are the source
// times (the source timescale), so VFR and the audio sync stay.

import { makeWorker } from './player.js';
import { demuxMp4 } from '../io/demux.js';
import { muxMp4, DataPacker, readPackets } from '../io/mp4.js';
import { codecCandidates, bitrateFor, exportSizes, chunkSamples, FrameMatcher, checkSamples } from '../io/encoder-config.js';

const MAX_ENCODE_QUEUE = 8;
const OPFS_LIMIT = 1024 * 1048576; // larger files go to the Origin Private File System

// The first supported encoder configuration for a size (plan §3, §11.2), or null.
export async function probeEncoder(w, h, fps, opts = {}) {
  if (typeof VideoEncoder === 'undefined') return null;
  const prefs = opts.hardware === 'software' ? ['prefer-software', 'no-preference'] : ['prefer-hardware', 'no-preference'];
  const bitrate = bitrateFor(w, h, fps, opts.quality ?? 'high', opts.mbps);
  for (const codec of codecCandidates(w, h, fps)) {
    for (const hardwareAcceleration of prefs) {
      const config = { codec, width: w, height: h, bitrate, framerate: fps, hardwareAcceleration, bitrateMode: 'variable', latencyMode: 'quality', avc: { format: 'avc' } };
      try {
        if ((await VideoEncoder.isConfigSupported(config)).supported) return config;
      } catch { /* the next one */ }
    }
  }
  return null;
}

const OPFS_PREFIX = 'neofx-export';
const OPFS_FILE = /^neofx-export.*\.mp4$/;

// Each export file in the OPFS has its own name, and a lock of that name while it is in use (Web
// Locks; a lock ends with its page), so two tabs do not write the same file and a file that is
// still open is not removed. Returns { name, unlock }.
async function exportFileName() {
  if (typeof navigator === 'undefined' || !navigator.locks) return { name: `${OPFS_PREFIX}.mp4`, unlock() {} };
  const name = `${OPFS_PREFIX}-${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}.mp4`;
  const unlock = await new Promise((resolve) => {
    navigator.locks.request(name, () => new Promise((release) => resolve(release))).catch(() => resolve(() => {}));
  });
  return { name, unlock };
}

// Remove the export files that an earlier visit left in the OPFS (the page was closed with the
// finished export open: up to some GB would stay in the browser storage). A file that another tab
// still uses (it holds the lock) stays.
export async function cleanExportStorage() {
  try {
    if (typeof navigator === 'undefined' || !navigator.storage || !navigator.storage.getDirectory) return;
    const dir = await navigator.storage.getDirectory();
    const names = [];
    for await (const name of dir.keys()) if (OPFS_FILE.test(name)) names.push(name);
    for (const name of names) {
      const remove = () => dir.removeEntry(name).catch(() => {});
      if (navigator.locks) await navigator.locks.request(name, { ifAvailable: true }, (lock) => (lock ? remove() : null));
      else await remove();
    }
  } catch { /* no storage */ }
}

// Save the parts of the file: a Blob, or (large, or opts.opfs) a file in the OPFS. release() (OPFS
// only): remove that file, when the result is not needed any more.
export async function saveParts(parts, size, name, opts = {}) {
  const low = typeof navigator !== 'undefined' && navigator.deviceMemory && navigator.deviceMemory <= 4 && size > 256 * 1048576;
  if ((opts.opfs || size > OPFS_LIMIT || low) && navigator.storage && navigator.storage.getDirectory) {
    const f = await exportFileName();
    let dir = null;
    try {
      dir = await navigator.storage.getDirectory();
      const fh = await dir.getFileHandle(f.name, { create: true });
      const w = await fh.createWritable();
      try {
        for (const p of parts) await w.write(p);
        await w.close();
      } catch (e) {
        await w.abort().catch(() => {});
        throw e;
      }
      const file = await fh.getFile();
      let released = false;
      const release = () => {
        if (released) return;
        released = true;
        dir.removeEntry(f.name).catch(() => {}).then(f.unlock);
      };
      return { blob: new File([file], name, { type: 'video/mp4' }), opfs: true, release };
    } catch {
      // (Also a part of a file that did not fit.)
      if (dir) await dir.removeEntry(f.name).catch(() => {});
      f.unlock();
      if (opts.opfs) throw new Error('The browser storage (OPFS) cannot hold the file.');
    }
  }
  return { blob: new File(parts, name, { type: 'video/mp4' }), opfs: false };
}

export class Exporter {
  // app: { gpu, decodeSrc, encodeSrc, file(), info(), settings, configure(w, h) -> reply,
  //        analyse() -> Promise (Mode 2 at the export size), depth() (history frames), restore() }
  constructor(app) {
    this.app = app;
    this.cancelled = false;
    this.workers = [];
  }

  cancel() {
    this.cancelled = true;
    for (const w of this.workers) w.terminate();
    if (this.wake) this.wake();
    if (this.abortDecode) this.abortDecode(); // the decode worker sends nothing more
  }

  check() {
    if (this.cancelled) throw new Error('Export cancelled');
  }

  // opts: { width, height, quality, mbps, keyint (s), range: [a, b], audio (bool), hardware, name, opfs }
  // onProgress({ done, total, fps, eta (s), phase }). Returns { blob, name, size, opfs, config, width, height }.
  async run(opts, onProgress) {
    const A = this.app;
    const info = A.info();
    const file = A.file();
    const [a, b] = opts.range;
    const total = b - a + 1;
    onProgress({ done: 0, total, fps: 0, eta: 0, phase: 'prepare' });
    // 1. The encoder (a lower size when the size is not supported).
    let { width, height } = opts;
    let config = await probeEncoder(width, height, info.fps, opts);
    if (!config) {
      for (const s of exportSizes(info.width, info.height)) {
        if (s.width * s.height >= width * height) continue;
        config = await probeEncoder(s.width, s.height, info.fps, opts);
        if (config) {
          ({ width, height } = s);
          break;
        }
      }
    }
    if (!config) throw new Error('This browser has no H.264 encoder for this video.');
    this.check();
    // The exact frame times (source timescale) and the audio packets. A source with no video frames
    // (io/clock-worker.js: an audio file or a still, ASCII mode): the times of its clock, 90 kHz.
    const clock = !!info.clock;
    const d = clock ? null : await demuxMp4(file);
    const ts = clock ? 90000 : d.timescale;
    const ptsOf = clock ? null : d.samples.map((s) => s.dts + s.cto - d.mediaTime);
    const frameSample = info.frameSamples; // frame index -> sample index
    const pts = clock ? (t) => Math.round((info.times[t] * 9) / 100) : (t) => ptsOf[frameSample[t]];
    const durOf = (t) => (clock ? Math.round(90000 / info.fps) : d.samples[frameSample[t]].duration);
    // ASCII mode draws in the engine like the others (no history of its own, no analysis).
    const ascii = false;
    // 2. The engine at the export size; Mode 2: the analysis pass at that size.
    await A.gpu.call({ cmd: 'exporting', on: true });
    try {
      const conf = ascii ? { n: 1 } : await A.configure(width, height);
      // Perfect loop (Time Map): the history of the first frames is the end of the range. Store
      // indices: the end frames of the range (the pass before) at their frame index, the range at
      // frame index + L. The delay is at most L − 1.
      const wrapL = !ascii && A.wrap && A.wrap() ? total : 0;
      // (The mosh asks for some frames more than the effect needs: as many as the store holds.)
      const want = ascii ? 0 : wrapL ? Math.min(A.depth(), wrapL - 1) : A.depth();
      // Time Map looks ahead (a pixel shows frame t + its delay): frame t is drawn once frame t +
      // ahead is in the store (the last frame at most; with Loop pixels the start of the range again,
      // at frame index + 2L).
      const aheadWant = ascii || !A.ahead ? 0 : Math.min(A.ahead(), want);
      const hard = ascii ? 0 : A.hardDepth ? (wrapL ? Math.min(A.hardDepth(), wrapL - 1) : A.hardDepth()) : want;
      // Loop pixels, Slit Scan: the source frames of the trail wrap into the range (the analysis pass
      // fills the history of every frame).
      const slitLoop = A.slitLoop && A.slitLoop() ? [a, total] : null;
      if (!ascii) await A.gpu.call({ cmd: 'wrap', cap: wrapL ? wrapL - 1 : null, forget: true, loop: slitLoop });
      const win = Math.min(want, conf.n - 1);
      const ahead = Math.min(aheadWant, Math.max(0, win - (A.back ? A.back() : 0))); // (room for the Motion map's frames)
      const depth = win - ahead; // (the history before frame a)
      if (hard > conf.n - 1) throw new Error(`The Max delay (${hard} frames) is more than the buffer at ${Math.min(width, height)}p (${conf.n} frames). Choose a lower resolution.`);
      if (!ascii && A.settings.mode === 'slitscan') {
        onProgress({ done: 0, total, fps: 0, eta: 0, phase: 'analysis' });
        await A.analyse((f) => onProgress({ done: 0, total, fps: 0, eta: 0, phase: 'analysis', analysis: f }));
      }
      this.check();
      // 3. The encoder worker.
      const enc = makeWorker(A.encodeSrc);
      this.workers.push(enc);
      const chunks = [];
      const packer = new DataPacker(32 * 1048576);
      let description = null, queue = 0, failure = null;
      const frames = new FrameMatcher(); // chunk timestamp -> frame index (nearest, not exact)
      // Tests: change the chunk timestamps as Safari does (opts.skewChunks: µs -> µs).
      const skew = typeof opts.skewChunks === 'function' ? opts.skewChunks : null;
      const poke = () => {
        if (this.wake) {
          const f = this.wake;
          this.wake = null;
          f();
        }
      };
      enc.onmessage = (e) => {
        const m = e.data;
        if (m.cmd === 'chunk') {
          if (m.description && !description) description = m.description;
          packer.add(m.data);
          const t = frames.match(skew ? skew(m.timestamp) : m.timestamp);
          if (t < 0) failure = new Error(`The encoder gave a frame with an unknown time (${m.timestamp} µs).`);
          else chunks.push({ pts: pts(t) - pts(a), size: m.data.length, key: m.key });
        } else if (m.cmd === 'queue') queue = m.size;
        else if (m.cmd === 'error') failure = new Error(m.message);
        else if (m.cmd === 'flushed') this.flushed = true;
        poke();
      };
      const waitFor = async (cond) => {
        while (!cond()) {
          if (failure) throw failure;
          this.check();
          await new Promise((r) => (this.wake = r));
        }
      };
      enc.postMessage({ cmd: 'configure', config });
      // 4. Decode from the warm-up start (the history of frame a), render, encode.
      const dec = makeWorker(A.decodeSrc);
      this.workers.push(dec);
      const from = wrapL ? a : Math.max(0, a - depth);
      // Decode jobs: 1 = the end of the range (perfect loop history), 2 = from .. b, 3 = the start of
      // the range again (Loop pixels with the look-ahead: the next pass).
      const firstJob = wrapL && depth > 0 ? 1 : 2;
      const thirdJob = wrapL && ahead > 0;
      // The frames to draw: frame s once the store index need(s) is in the store.
      const need = (s) => (wrapL ? s + wrapL + ahead : Math.min(s + ahead, b));
      let nextOut = a;
      let done = 0, lastKey = -Infinity;
      const t0 = performance.now();
      await new Promise((resolve, reject) => {
        const fail = (err) => reject(err);
        this.abortDecode = () => reject(new Error('Export cancelled'));
        // One message at a time (the frames go to the GPU and the encoder in order).
        let chain = Promise.resolve();
        dec.onmessage = (e) => {
          chain = chain.then(() => handle(e.data));
        };
        const grabOf = (s) => ({
          timestamp: Math.round(((pts(s) - pts(a)) * 1e6) / ts),
          duration: Math.round(((s + 1 < info.times.length ? pts(s + 1) - pts(s) : durOf(s)) * 1e6) / ts),
        });
        // Frame s (drawn) to the encoder. The rendered frame is closed here when it does not get to
        // the encoder (a cancel, an encoder error): a VideoFrame holds its memory until it is closed.
        const encode = async (s, frame) => {
          const us = grabOf(s).timestamp;
          frames.add(us, s);
          const key = us - lastKey >= opts.keyint * 1e6;
          if (key) lastKey = us;
          try {
            await waitFor(() => queue <= MAX_ENCODE_QUEUE);
            queue++;
            enc.postMessage({ cmd: 'frame', frame, key }, [frame]);
          } catch (err) {
            try { frame.close(); } catch { /* closed */ }
            throw err;
          }
          done++;
          nextOut = s + 1;
          const sec = (performance.now() - t0) / 1000;
          const fps = done / Math.max(sec, 1e-3);
          onProgress({ done, total, fps, eta: (total - done) / Math.max(fps, 1e-3), phase: 'encode' });
        };
        // Draw frame s (its store index) with no upload, and encode it.
        const out = async (s) => {
          if (this.cancelled) {
            nextOut = b + 1;
            return;
          }
          const r = await A.gpu.call({ cmd: 'upload', index: s + wrapL, frame: null, show: true, grab: grabOf(s) });
          await encode(s, r.frame);
        };
        const handle = async (m) => {
          try {
            if (m.cmd === 'info') {
              if (firstJob === 1) dec.postMessage({ cmd: 'play', job: 1, from: b - depth + 1, to: b });
              else dec.postMessage({ cmd: 'play', job: 2, from, to: b });
            } else if (m.cmd === 'error') fail(new Error(m.message));
            else if (m.cmd === 'done') {
              if (m.job === 1) dec.postMessage({ cmd: 'play', job: 2, from, to: b });
              else if (m.job === 2 && thirdJob) dec.postMessage({ cmd: 'play', job: 3, from: a, to: a + ahead - 1 });
              else {
                // (frames that the end of the file did not give: drawn with what there is)
                while (nextOut <= b) await out(nextOut, Infinity);
                resolve();
              }
            } else if (m.cmd === 'frame') {
              const t = m.index;
              if (this.cancelled) {
                m.frame.close();
                return;
              }
              const history = m.job === 1;
              const index = history ? t : t + (m.job === 3 ? 2 : 1) * wrapL;
              // The frame that this upload completes (look-ahead 0: this frame, drawn in the same call).
              const now = !history && ahead === 0 && t >= a && t === nextOut;
              // (A clock, ASCII mode: no video frame; the engine draws the frame from its time.)
              const r = await A.gpu.call({ cmd: 'upload', index, frame: m.frame || null, show: now, grab: now ? grabOf(t) : undefined }, m.frame ? [m.frame] : []);
              if (now) await encode(t, r.frame);
              else if (!history) while (nextOut <= b && need(nextOut) <= index) await out(nextOut, index);
              if (history || (index < need(a) && !now)) {
                if (t % 4 === 0) onProgress({ done: 0, total, fps: 0, eta: 0, phase: 'warmup', warm: history ? (t - (b - depth)) / Math.max(1, depth) : (t - from + 1) / Math.max(1, need(a) - from + 1) });
              }
              dec.postMessage({ cmd: 'ack' });
            }
          } catch (err) {
            fail(err);
          }
        };
        dec.onerror = (e) => fail(new Error(e.message || 'Decode worker failed.'));
        enc.onerror = (e) => fail(new Error(e.message || 'Encode worker failed.'));
        dec.postMessage({ cmd: 'open', file, keys: A.keys ? A.keys() : undefined });
      });
      this.check();
      this.flushed = false;
      enc.postMessage({ cmd: 'flush' });
      await waitFor(() => this.flushed);
      if (chunks.length !== total) throw new Error(`The encoder gave ${chunks.length} of ${total} frames.`);
      // 5. Mux: video (the source timescale) + the audio packets of the range (copied, D16).
      const lastDur = durOf(b);
      const { samples, mediaTime } = chunkSamples(chunks, lastDur);
      // Never write a file with broken frame times (it would play too fast, or not at all).
      const bad = checkSamples(samples);
      if (bad) throw new Error(`The export stopped: ${bad}. Please report this with the name of the browser.`);
      const video = { width, height, timescale: ts, avcc: description, samples, mediaTime, dataParts: packer.done() };
      let audio = null;
      const au = d && d.audio;
      const usA = info.times[a], usB = info.times[b] + (info.times[b + 1] !== undefined ? info.times[b + 1] - info.times[b] : (lastDur * 1e6) / ts);
      if (opts.audio && A.audioTrack) {
        // A separate audio file: from the time of frame a (it starts at frame 0), as long as the
        // range; AAC (copied from an M4A, else encoded).
        onProgress({ done, total, fps: 0, eta: 0, phase: 'audio' });
        audio = await A.audioTrack((usA - info.times[0]) / 1e6, (usB - usA) / 1e6, () => this.cancelled);
        this.check();
      } else if (opts.audio && au) {
        // Whole packets of the range; from frame 0, also the priming packets before time 0 (with the
        // source edit list).
        const list = au.samples.filter((s) => (a === 0 || s.us >= usA - 1) && s.us < usB - 1);
        if (list.length) {
          // Read the packets into memory now (a few large reads). Slices of the source file in the
          // result would be read again, one small read for each packet, when the browser saves it
          // (on Android, through the content provider of the picked file: very slow).
          onProgress({ done, total, fps: 0, eta: 0, phase: 'audio' });
          const data = await readPackets(file, list);
          this.check();
          audio = {
            ...au,
            mediaTime: a === 0 ? au.mediaTime : 0,
            samples: list.map((s) => ({ size: s.size, duration: s.duration })),
            dataParts: [data],
          };
        }
      }
      onProgress({ done, total, fps: 0, eta: 0, phase: 'mux' });
      const r = muxMp4(video, { audio });
      const name = opts.name;
      const saved = await saveParts(r.parts, r.size, name, { opfs: opts.opfs });
      return { ...saved, name, size: r.size, config, width, height, frames: chunks.length, audio: !!audio, audioEncoder: audio ? audio.encoder || 'copy' : null };
    } finally {
      for (const w of this.workers) w.terminate();
      this.workers = [];
      await A.gpu.call({ cmd: 'exporting', on: false }).catch(() => {});
    }
  }
}
