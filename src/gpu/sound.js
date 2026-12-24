// Sound-driven controls (plan neofx-plan-submodes.md §6): the sound analysis of the source (the table of
// ASCII mode: level, bass, mid, high, the beat envelope) moves sliders of Time Map and Slit Scan. Up to 4
// links: source -> target × amount (of the slider's range), smoothed. A frame's values depend on its
// time only (the table at the frame's time), so playback, seeks and the export agree. The engine
// applies them for each frame it draws; the keys of the frames it keeps (Echo, the mosh) are of the
// settings without them.

import { MAPS } from '../maps/builtin.js';

export const SOUND_SOURCES = [['level', 'Level'], ['bass', 'Bass'], ['mid', 'Mid'], ['high', 'High'], ['beat', 'Beat']];
export const SOUND_LINKS = 4;

// The sliders a link can move in this mode: [path, label, min, max, integer]. Only sliders that change
// the render (not the analysis: not the Slit Scan line, not the mosh look).
export function soundTargets(s) {
  const fx = [
    ['echo.amount', 'Echo amount', 0, 0.97], ['echo.zoom', 'Echo zoom', 0.8, 1.25], ['echo.rotate', 'Echo rotate', -10, 10],
    ['echo.x', 'Echo move x', -20, 20], ['echo.y', 'Echo move y', -20, 20],
    ['smear.length', 'Smear length', 0, 8], ['smear.amount', 'Smear amount', 0, 0.97],
    ['diff.gain', 'Difference gain', 1, 8], ['rgbSplit.spread', 'RGB split frames', 0, 60, true], ['rgbSplit.scale', 'RGB split amount', 0, 1],
    ['composite.opacity', 'Opacity', 0, 1],
  ];
  if (s.mode === 'slitscan') {
    return [
      ['slitscan.warp.twist', 'Twist', -720, 720], ['slitscan.warp.drift', 'Drift', -2, 2], ['slitscan.warp.spread', 'Spread', -1, 4],
      ['slitscan.warp.wave', 'Wave', 0, 200], ['slitscan.maxAge', 'Max age', 1, 600, true], ['look.ageBrightness', 'Age brightness', 0, 2],
      ...fx,
    ];
  }
  const M = s.map;
  const spec = M.source === 'builtin' ? MAPS.find((m) => m.id === M.type) : null;
  const own = spec ? spec.params.map(([k, label, min, max, step]) => [`map.params.${M.type}.${k}`, `Map: ${label}`, min, max, step >= 1]) : [];
  return [
    ['timemap.maxDelay', 'Max delay', 0, 600, true], ['timemap.steps', 'Delay steps', 1, 64, true],
    ...own,
    ['map.adjust.black', 'Map black', 0, 1], ['map.adjust.white', 'Map white', 0, 1], ['map.adjust.gamma', 'Map gamma', 0.2, 5],
    ['map.adjust.contrast', 'Map contrast', -1, 1], ['map.adjust.offsetX', 'Map offset x', -1, 1], ['map.adjust.offsetY', 'Map offset y', -1, 1],
    ['look.offset', 'Spatial offset', 0, 64],
    ...fx,
  ];
}

const get = (o, path) => path.split('.').reduce((x, k) => (x == null ? x : x[k]), o);

// A copy of s with the value at path (the objects along the path are copied, the rest shared).
function setCopy(s, path, v) {
  const keys = path.split('.');
  const out = { ...s };
  let o = out;
  for (let i = 0; i < keys.length - 1; i++) {
    o[keys[i]] = Array.isArray(o[keys[i]]) ? [...o[keys[i]]] : { ...o[keys[i]] };
    o = o[keys[i]];
  }
  o[keys[keys.length - 1]] = v;
  return out;
}

// The highest value the links can give the slider at path (the frames of history a link to Max delay
// needs: the player keeps them).
export function soundMax(s, path) {
  const base = Number(get(s, path));
  const L = s && s.sound && s.sound.links;
  if (!L || !L.length) return base;
  const tg = soundTargets(s).find((x) => x[0] === path);
  if (!tg) return base;
  let up = 0;
  for (const l of L) if (l.target === path && l.amount > 0) up += l.amount * (tg[3] - tg[2]);
  return Math.min(tg[3], base + up);
}

export class Sound {
  constructor() {
    this.T = null; // { rowsPerSec, rows, level, bass, mid, high, beat } (each 0..1)
    this.times = null; // the time (s) of each frame, from frame 0
    this.id = 0;
    this.smoothed = new Map(); // `${source}|${smooth}` -> Float32Array
  }

  // The table of a new source (null: no sound).
  set(m) {
    this.id++;
    this.smoothed.clear();
    this.times = m && m.times ? Float64Array.from(m.times) : null;
    if (!m || !m.table) {
      this.T = null;
      return;
    }
    const t = m.table;
    const norm = (a) => {
      let mx = 0;
      for (let i = 0; i < a.length; i++) if (a[i] > mx) mx = a[i];
      const out = new Float32Array(a.length);
      if (mx > 1e-6) for (let i = 0; i < a.length; i++) out[i] = Math.min(1, Math.max(0, a[i] / mx));
      return out;
    };
    this.T = { rowsPerSec: t.rowsPerSec, rows: t.rows, level: norm(t.level), bass: norm(t.bass), mid: norm(t.mid), high: norm(t.high), beat: norm(t.beatEnv) };
  }

  // The source smoothed (a one-pole filter along the whole table: the value of a row depends on the
  // rows before it only, the same for every playback).
  series(source, smooth) {
    const k = `${source}|${smooth}`;
    let a = this.smoothed.get(k);
    if (a) return a;
    const x = this.T[source] || this.T.level;
    a = new Float32Array(x.length);
    const g = 1 - Math.min(0.99, Math.max(0, smooth));
    let y = 0;
    for (let i = 0; i < x.length; i++) a[i] = y += (x[i] - y) * g;
    this.smoothed.set(k, a);
    return a;
  }

  // The source value at frame f (0 past the end of the sound).
  value(source, smooth, f) {
    const T = this.T;
    if (!T || !this.times || f < 0) return 0;
    const t = this.times[Math.min(f, this.times.length - 1)];
    const r = t * T.rowsPerSec;
    const i = Math.floor(r);
    if (i < 0 || i >= T.rows) return 0;
    const a = this.series(source, smooth);
    return i + 1 < T.rows ? a[i] + (a[i + 1] - a[i]) * (r - i) : a[i];
  }

  // The settings of frame f: s with the links applied (s itself when none apply).
  apply(s, f) {
    const L = s && s.sound && s.sound.links;
    if (!this.T || !L || !L.length || s.mode === 'ascii') return s;
    const targets = soundTargets(s);
    let out = s;
    for (const link of L) {
      const tg = targets.find((x) => x[0] === link.target);
      if (!tg || !link.amount) continue;
      const [path, , min, max, int] = tg;
      const base = Number(get(out, path));
      if (!Number.isFinite(base)) continue;
      let v = base + link.amount * (max - min) * this.value(link.source, link.smooth || 0, f);
      v = Math.min(max, Math.max(min, v));
      if (int) v = Math.round(v);
      out = setCopy(out, path, v);
    }
    return out;
  }
}
