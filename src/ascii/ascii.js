// ASCII mode (plan neofx-plan-ui-rework.md §2): the state that neoascii's App held around its engine.
// The audio table, the style list and the values of each style, the merged parameters, and the frame
// build (App.build, unchanged in its maths: a frame is a function of its time only).

import { Core, Grid, Compose, World, Styles, Styles2, Asciify, Combos, Shared, emojiModeOf } from './neoascii.js';

// The order of the styles (neoascii App.ORDER): the picture, the picture moved by the sound, the sound.
export const ORDER = [
  'asciify',
  'curtain', 'tear', 'relief', 'tubeskin',
  'bars', 'spectro', 'rings', 'rain',
  'orbit',
  'ascii', 'skyline', 'tunnel', 'tube',
];
// The groups of the Style dropdown (§2): by what makes the look.
export const GROUPS = [['video', 'Video'], ['both', 'Video + audio'], ['audio', 'Audio only']];

export const ALL_STYLES = [...Styles.audio, ...Styles2.list, Asciify.style, ...Combos.list]
  .sort((a, b) => ORDER.indexOf(a.id) - ORDER.indexOf(b.id));

// What a style needs: 'video' (the picture only), 'both' (the picture and the sound), 'audio'.
export function needs(st) {
  if (st.id === 'asciify') return 'video';
  return st.media === 'video' ? 'both' : 'audio';
}

// A table of silence (neoascii App.stubTable), for a source with no sound.
export function stubTable(dur) {
  const rows = 8, d = Math.max(0.1, dur || 1);
  const z = () => new Float32Array(rows);
  return {
    rows, hop: Core.HOP, sampleRate: 48000, rowsPerSec: rows / d, duration: d,
    level: z(), bass: z(), mid: z(), high: z(), flux: z(), beat: z(), beatEnv: z(), seed: 1, silent: true,
    band: Array.from({ length: Core.NBANDS }, z), nBands: Core.NBANDS,
  };
}

// The peaks of the waveform (neoascii App.buildPeaks), 0..1.
export function buildPeaks(mono, n) {
  const out = new Float32Array(n), block = Math.floor(mono.length / n) || 1;
  for (let i = 0; i < n; i++) {
    const s = i * block, e = Math.min(mono.length, s + block);
    let m = 0;
    for (let j = s; j < e; j += 4) { const v = Math.abs(mono[j]); if (v > m) m = v; }
    out[i] = m;
  }
  let mx = 0;
  for (let i = 0; i < n; i++) if (out[i] > mx) mx = out[i];
  if (mx > 1e-6) for (let i = 0; i < n; i++) out[i] /= mx;
  return out;
}

// The mono mix of an AudioBuffer (neoascii App.loadTrack).
export function monoOf(buf) {
  const n = buf.length, ch = buf.numberOfChannels;
  if (ch === 1) return buf.getChannelData(0).slice();
  const mono = new Float32Array(n);
  for (let c = 0; c < ch; c++) {
    const d = buf.getChannelData(c);
    for (let i = 0; i < n; i++) mono[i] += d[i] / ch;
  }
  return mono;
}

const yieldNow = () => new Promise((r) => setTimeout(r, 0));

// The 24-band analysis of a track (neoascii App.runAnalysis), in steps that leave the page free.
// onProgress(0..1). Returns the table (with its seed).
export async function analyse(mono, sampleRate, onProgress, cancelled = () => false) {
  const an = new Core.Analyzer(mono, sampleRate);
  for (;;) {
    const t0 = performance.now();
    let done = false;
    while (performance.now() - t0 < 32) {
      done = an.step(1200);
      if (done) break;
    }
    if (done) break;
    if (cancelled()) return null;
    if (onProgress) onProgress(an.i / an.rows);
    await yieldNow();
  }
  const T = an.finish();
  T.seed = Core.seedFromTable(T);
  return T;
}

export class AsciiMode {
  constructor() {
    this.T = null; // the audio table (or a table of silence)
    this.seed = 1;
    this.wrows = 0;
    this.peaks = null;
    this.hasVideo = false; // a video or a still is the picture source
    this.hasAudio = false; // the table is a real track
    this.still = false;
    this.style = 'asciify';
    this.values = {}; // the values of each style's own controls, by style id
    this.V = Shared.V; // the shared values (grid, glyph, colour, FX), as neoascii
    this.pm = {};
    this.cam = new Core.Camera();
    this.merge();
  }

  // The sources. table: the analysis of the audio (or null: silence of dur seconds).
  setSources({ table = null, duration = 1, video = false, still = false, peaks = null } = {}) {
    this.hasAudio = !!table;
    this.T = table || stubTable(duration);
    this.seed = table ? table.seed : 1;
    this.wrows = World.rowsOf(this.T);
    this.peaks = peaks;
    this.hasVideo = !!video;
    this.still = !!still;
    if (!this.can(this.style)) this.style = this.defaultStyle();
    this.merge();
  }

  // The picture of a video frame or a still: a canvas, an image or a VideoFrame-backed canvas.
  setPicture(node) {
    Asciify.setSource(node);
  }

  // Whether a style can run on the sources (a still or a silent video: the picture styles only).
  can(id) {
    const st = ALL_STYLES.find((s) => s.id === id);
    if (!st) return false;
    const n = needs(st);
    if (n === 'video') return this.hasVideo;
    if (n === 'both') return this.hasVideo && this.hasAudio && !this.still;
    return this.hasAudio;
  }

  // neoascii's first style: ASCIIFY with a picture, ORBIT with a track only.
  defaultStyle() {
    return this.hasVideo ? 'asciify' : 'orbit';
  }

  styles() {
    return ALL_STYLES.map((st) => ({ id: st.id, name: st.name, group: needs(st), ok: this.can(st.id) }));
  }

  cur() {
    return ALL_STYLES.find((s) => s.id === this.style) || null;
  }

  curValues() {
    const st = this.cur();
    if (!st) return {};
    if (!this.values[st.id]) {
      const v = {};
      for (const p of st.params) v[p.key] = p.def;
      this.values[st.id] = v;
    }
    return this.values[st.id];
  }

  setStyle(id) {
    if (!this.can(id)) return false;
    this.style = id;
    this.merge();
    return true;
  }

  // One object for the frame (neoascii App.merge).
  merge() {
    const st = this.cur();
    const pm = {};
    Object.assign(pm, this.V, this.curValues());
    if (!st || st.media !== 'video') {
      pm.bgImage = 0;
      if (pm.inkMode === 'source') pm.inkMode = 'mono';
    }
    this.pm = pm;
    return pm;
  }

  // The settings of the mode (for neofx's settings, undo and presets).
  state() {
    return { style: this.style, shared: { ...this.V }, values: JSON.parse(JSON.stringify(this.values)) };
  }

  load(s) {
    if (!s) return;
    if (s.shared) for (const k of Object.keys(s.shared)) if (k in this.V) this.V[k] = s.shared[k];
    this.V.mode = emojiModeOf(this.V.mode); // (the old emoji maker effects: one emoji effect now)
    if (s.values) this.values = JSON.parse(JSON.stringify(s.values));
    if (s.style && ALL_STYLES.some((x) => x.id === s.style)) this.style = s.style;
    if (this.T && !this.can(this.style)) this.style = this.defaultStyle();
    this.merge();
  }

  // The frame at time t (s) for a W x H target (neoascii App.build).
  build(t, W, H) {
    const st = this.cur(), T = this.T;
    if (!st || !T) return null;
    const p = this.pm;
    const row = t * T.rowsPerSec;
    const dur = Math.max(0.001, T.duration);
    let tw = t % dur;
    if (tw < 0) tw += dur;
    const s = {
      T, seed: this.seed, cam: this.cam,
      wrow: row / World.TILE_ROWS, wrows: this.wrows,
      t, tw, dur,
      beatEnv: T.silent ? 0 : Core.atf(T.beatEnv, row, T.rows),
      aspect: W / H,
      cols: Math.round(p.cols),
      ph: (w) => Core.phaseOf(w, tw, dur),
    };
    Grid.begin(p.cols, p.aspect, W, H, this.cam, st.depth);
    st.camera(s, p);
    this.cam.update();
    st.grid(s, p);
    Grid.warp(p);
    const gamma = 1 / Math.max(0.2, p.contrast == null ? 1 : p.contrast);
    const lv = Compose.levels(Grid.get(), p, tw, this.seed, gamma);
    const pulse = p.beat > 0 && !T.silent ? Core.pulseAt(T, tw) : 0;
    return { lv, pulse };
  }

  // Paint the frame at t on a canvas (neoascii App.paintTo; WebGL2, or the 2D fallback).
  paint(canvas, t) {
    const W = canvas.width, H = canvas.height;
    this.cam.setViewport(W, H);
    const r = this.build(t, W, H);
    if (!r) return false;
    Compose.paint(canvas, Grid.get(), r.lv, this.pm, r.pulse, W / 1280);
    return true;
  }
}
