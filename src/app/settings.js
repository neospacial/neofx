// The settings (plan §7.2 – §7.6). One plain object, so presets and undo (phase 11) can copy it.

import { defaultParams } from '../maps/builtin.js';
import { MOSH_DEFAULTS } from '../mosh/look.js';

export const DEFAULTS = {
  mode: 'timemap', // 'timemap' | 'slitscan' | 'ascii'
  ascii: null, // ASCII mode (src/ascii/ascii.js state(): style, shared, values); null: the defaults
  // Mosh (timemap.mosh, slitscan.mosh): the size of the mosh picture (short side), the neomosh encoder
  // look, and Refresh (src/mosh/look.js).
  mosh: { ...MOSH_DEFAULTS },
  view: 'result', // 'result' | 'original' | 'split' | 'map'
  splitPos: 0.5, // the Split view divider (0..1 of the picture)
  // Loop pixels (Time Map and Slit Scan): a pixel that needs a frame before the start of the loop (the
  // video) shows the frame from the end of the loop, not black: the result loops without
  // a cut. (Was timemap.perfectLoop.)
  loopPixels: false,
  timemap: {
    maxDelay: 30, // frames (white); the store limits it to N - 1
    steps: 1, // 1..64: 1 = smooth (no steps), else the count of delay steps
    blend: true, // frame blend
    mosh: false, // Mosh: each 16 x 16 block takes the P-frame (motion and changes) of its delayed time
  },
  map: {
    source: 'builtin', // 'builtin' | 'image' | 'video'
    type: 'linear', // a MAPS id (maps/builtin.js)
    params: defaultParams(), // the params of each built-in map
    image: { name: '', fit: 'fill', outside: 0, x: 0, y: 0, scale: 1, rotation: 0, flipX: false, flipY: false }, // image and video maps
    video: { name: '', speed: 1, offset: 0, end: 'loop' },
    adjust: { invert: false, black: 0, white: 1, gamma: 1, contrast: 0, curve: 'linear', posterize: 0, blur: 0, tileX: 1, tileY: 1, mirrorTile: false, offsetX: 0, offsetY: 0 },
    anim: { phaseSpeed: 0, rotSpeed: 0, pulseAmount: 0, pulsePeriod: 60, seedEvery: 0 },
  },
  slitscan: {
    x: 0.5, // a point on the line (0..1 of the frame)
    y: 0.5,
    angle: 90, // the direction of the line: 90° = vertical, the scan goes to the right
    flip: false, // turn the scan direction 180°
    width: 1, // slit width (px): the average across the line
    time: true, // Time On: pixels get older with the distance
    rateType: 'constant', // modes/slit.js RATE_TYPES
    rate: 1, // px/frame (at age 0)
    rateEnd: 4, // px/frame at Max age (not Constant)
    curve: 'easeIn', // the rate curve (rateType 'curve')
    maxAge: 600, // frames
    sampling: 'sharp', // 'sharp' (nearest frame) | 'blend' (mix 2 frames)
    mosh: false, // Mosh trail: the P-frames of the video move the trail (Time On)
    // The trail shape (render only: no new analysis). twist: degrees at the distance of the frame
    // diagonal; drift: px along the line for each px of distance; spread: wider (> 0) or narrower
    // with the distance; wave: px, with its length (px) and speed (px/frame).
    warp: { twist: 0, drift: 0, spread: 0, wave: 0, waveLength: 120, waveSpeed: 0 },
  },
  // The sub-modes of Time Map and Slit Scan (plan neofx-plan-submodes.md), in the FX tab.
  // Echo: each output mixed with the last output, zoomed, turned (° a frame) and moved (px a frame).
  echo: { on: false, blend: 'mix', amount: 0.6, zoom: 1.02, rotate: 0, x: 0, y: 0 },
  // Difference: the result against the current frame. style: 'grey' (signed) | 'glow' (absolute).
  diff: { on: false, style: 'grey', gain: 2, color: true },
  // RGB time split: red, green and blue from different times. mode 'add': red delay + spread, blue
  // delay − spread (frames); 'scale': red delay × (1 + scale), blue × (1 − scale). Not with Mosh.
  rgbSplit: { on: false, mode: 'add', spread: 4, scale: 0.2 },
  // Motion smear: the last output read back along the motion of the video (the motion vectors of the
  // mosh analysis, smoothed over smooth blocks); length: × the motion of one frame.
  smear: { on: false, length: 2, amount: 0.7, smooth: 1 },
  // Sound-driven controls (gpu/sound.js): up to 4 links { source, target (a slider path), amount (−1..1 of
  // the slider's range), smooth (0..0.95) }.
  sound: { links: [] },
  composite: {
    mode: 'replace', // effect composite: 'replace' | 'blend' (§10.1)
    blend: 'normal', // gpu/blend.js BLEND_MODES
    opacity: 1,
    linear: false, // blend in linear light
    decay: 'full', // 'full' | 'linear' | 'exp' | 'curve'
    decayLength: 0, // frames; 0 = Max age (exp: the half-life)
    decayCurve: 'linear', // a curve preset (or points): alpha = 1 − curve(age / length)
  },
  look: {
    tint: false,
    tintColors: ['#ffffff', '#ff7a00'], // new -> old, 2..4 colours
    tintAmount: 1,
    ageBrightness: 1, // multiplier at max age
    offset: 0, // Mode 1 spatial offset at white (px)
    offsetAngle: 0,
  },
};

export const clone = (o) => JSON.parse(JSON.stringify(o));

// Older settings (saved in the browser, preset files): the settings of removed features go; the
// renamed ones get their new names.
export function migrateSettings(s) {
  // The Datamosh mode (removed): Time Map with Mosh on, with its look.
  if (s && s.mode === 'datamosh') {
    s.mode = 'timemap';
    s.timemap = { ...(s.timemap || {}), mosh: true };
  }
  if (s && s.mosh) for (const k of ['fps', 'guide', 'preview']) delete s.mosh[k];
  // Delay steps: 0 (smooth) is 1 now (one range 1..64).
  if (s && s.timemap && s.timemap.steps !== undefined) s.timemap.steps = fixSteps(s.timemap.steps);
  // The cutout, the Subject edge source and the Mask view (removed).
  if (s) {
    delete s.cutout;
    delete s.subject;
    if (s.view === 'mask') s.view = 'result';
    if (s.slitscan) for (const k of ['source', 'edgeAngle', 'joinLimit', 'maxAgeEdge']) delete s.slitscan[k];
    if (s.map && (s.map.type === 'subject' || s.map.type === 'subjectdist')) s.map.type = 'radial';
  }
  if (s && s.timemap && 'perfectLoop' in s.timemap) {
    if (s.loopPixels === undefined || s.timemap.perfectLoop) s.loopPixels = !!s.timemap.perfectLoop;
    delete s.timemap.perfectLoop;
  }
  return s;
}

// Read and write a value by a path such as 'timemap.maxDelay'.
export function getPath(o, path) {
  return path.split('.').reduce((x, k) => x[k], o);
}

export function setPath(o, path, v) {
  const keys = path.split('.');
  const last = keys.pop();
  keys.reduce((x, k) => (x[k] ??= {}), o)[last] = v;
}

// The delay steps setting: one range 1..64 (1 = smooth; the old 0 is 1).
export const fixSteps = (v) => Math.max(1, Math.min(64, Math.round(Number(v) || 1)));
