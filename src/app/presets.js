// Presets (plan §12.5): built-in looks of both modes and the mosh, and preset files.
// File: { app: 'neofx', version, settings, assets: { mapImage } } (a PNG data URL). A video
// map is stored by its file name only: at load, the app asks for the file.

import { DEFAULTS, clone, migrateSettings } from './settings.js';

// Deep merge of plain objects (arrays are values).
export function merge(base, over) {
  const out = clone(base);
  const walk = (o, v) => {
    for (const [k, x] of Object.entries(v || {})) {
      if (x && typeof x === 'object' && !Array.isArray(x) && o[k] && typeof o[k] === 'object' && !Array.isArray(o[k])) walk(o[k], x);
      else o[k] = clone(x);
    }
  };
  walk(out, over);
  return out;
}

// (more is merged deeply: { map: { anim } } keeps the map type.)
const m1 = (type, params = {}, time = {}, more = {}) => merge({ mode: 'timemap', map: { source: 'builtin', type, params: { [type]: params } }, timemap: { blend: true, ...time } }, more);
const m2 = (slit = {}, more = {}) => merge({ mode: 'slitscan', slitscan: slit }, more);
// Mosh: a Time Map or Slit Scan look with Mosh on and a Refresh. A preset does not set the encoder look
// (QP, search range, …) or the mosh size: those are the user's, and a new one encodes the video again.
const mt = (type, params, time, refresh, more = {}) => m1(type, params, { ...time, mosh: true }, merge({ mosh: { refresh } }, more));
const ms = (slit, refresh, more = {}) => m2({ time: true, ...slit, mosh: true }, merge({ mosh: { refresh } }, more));
const tint = (colors, amount = 1) => ({ look: { tint: true, tintColors: colors, tintAmount: amount } });

// The gallery shows the presets of the mode in use (each preset is of one mode: p.s.mode), in groups:
// the looks, Mosh, FX.
const fxOn = (s) => !!((s.echo && s.echo.on) || (s.smear && s.smear.on) || (s.diff && s.diff.on) || (s.rgbSplit && s.rgbSplit.on) || (s.sound && s.sound.links && s.sound.links.length));
export const presetGroup = (p) => (p.s.timemap && p.s.timemap.mosh) || (p.s.slitscan && p.s.slitscan.mosh) ? 'mosh' : fxOn(p.s) ? 'fx' : 'looks';
export const PRESET_GROUPS = [['looks', 'Looks'], ['mosh', 'Mosh'], ['fx', 'FX']];
export const modePresets = (mode) => PRESETS.filter((p) => p.s.mode === mode);
// The sub-modes (FX tab).
const echo = (o) => ({ echo: { on: true, ...o } });
const fx = (...parts) => parts.reduce((a, b) => merge(a, b), {});

export const PRESETS = [
  { id: 'wave', name: 'Time wave', s: m1('linear', { angle: 90 }, { maxDelay: 30 }) },
  { id: 'ripple', name: 'Ripple', s: m1('rings', { count: 6, softness: 1 }, { maxDelay: 24 }) },
  { id: 'vortex', name: 'Vortex', s: m1('spiral', { arms: 3, tightness: 6 }, { maxDelay: 40 }) },
  { id: 'shatter', name: 'Shattered time', s: m1('voronoi', { scale: 5 }, { maxDelay: 45, blend: false }) },
  { id: 'blinds', name: 'Blinds', s: m1('stripes', { count: 12, angle: 0 }, { maxDelay: 20, blend: false }) },
  { id: 'fog', name: 'Time fog', s: m1('fbm', { scale: 3, octaves: 4 }, { maxDelay: 60 }, { map: { anim: { phaseSpeed: 0.01 } } }) },
  { id: 'echo', name: 'Motion echo', s: m1('motion', { gain: 6, frames: 2 }, { maxDelay: 20 }, { composite: { mode: 'blend', blend: 'screen', decay: 'linear' } }) },
  { id: 'smear', name: 'Slit smear', s: m2({ time: false, angle: 90, x: 0.5 }) },
  { id: 'timeline', name: 'Slit timeline', s: m2({ time: true, rate: 1, angle: 90, x: 0.3 }) },
  { id: 'accel', name: 'Accelerated scan', s: m2({ time: true, rateType: 'accelerate', rate: 0.5, rateEnd: 6, angle: 0, y: 0.6 }, { look: { tint: true, tintColors: ['#ffffff', '#3060ff'] } }) },
  { id: 'twistscan', name: 'Twisted scan', s: m2({ time: true, rate: 2, angle: 90, x: 0.5, y: 0.5, warp: { twist: 140, drift: 0, spread: 0, wave: 0 } }) },
  { id: 'ribbon', name: 'Wavy ribbon', s: m2({ time: true, rate: 1.5, angle: 90, x: 0.25, warp: { twist: 0, drift: 0, spread: 0.6, wave: 36, waveLength: 220, waveSpeed: 3 } }) },
  // More looks.
  { id: 'kaleido', name: 'Kaleidoscope', s: m1('mirrored', { angle: 45 }, { maxDelay: 36 }, { map: { adjust: { tileX: 3, tileY: 3, mirrorTile: true } } }) },
  { id: 'pulse', name: 'Pulse rings', s: m1('rings', { count: 3, softness: 1 }, { maxDelay: 40 }, { map: { anim: { phaseSpeed: 0.02 } }, look: { tint: true, tintColors: ['#ffffff', '#eee100', '#ff3d7f'], tintAmount: 0.6 } }) },
  { id: 'twister', name: 'Twister', s: m1('angular', { turns: 2 }, { maxDelay: 48 }, { map: { anim: { rotSpeed: 2 } } }) },
  { id: 'liquid', name: 'Liquid time', s: m1('sine', { fx: 3, fy: 2 }, { maxDelay: 40 }, { map: { anim: { phaseSpeed: 0.015 } } }) },
  { id: 'tunnel', name: 'Time tunnel', s: m1('radial', { radius: 0.9 }, { maxDelay: 60 }, { look: { ageBrightness: 0.35 } }) },
  { id: 'mosaic', name: 'Time mosaic', s: m1('blocks', { bw: 48, bh: 48 }, { maxDelay: 60, steps: 8, blend: false }, { map: { anim: { seedEvery: 30 } } }) },
  { id: 'glitch', name: 'Scanline glitch', s: m1('rows', { size: 6 }, { maxDelay: 24, blend: false }, { map: { anim: { seedEvery: 4 } }, look: { offset: 6, offsetAngle: 0 } }) },
  { id: 'dither', name: 'Dither time', s: m1('bayer', { matrix: 3 }, { maxDelay: 16, blend: false }) },
  { id: 'thermal', name: 'Thermal echo', s: m1('self', {}, { maxDelay: 45 }, { look: { tint: true, tintColors: ['#2b00ff', '#ff2d55', '#eee100'] } }) },
  { id: 'finish', name: 'Photo finish', s: m2({ time: true, rate: 2, angle: 90, x: 0.5 }, { look: { tint: true, tintColors: ['#ffffff', '#eee100'], tintAmount: 0.5 } }) },
  { id: 'melt', name: 'Melt', s: m2({ time: true, rateType: 'decelerate', rate: 4, rateEnd: 0.5, angle: 0, y: 0.4 }) },
  // Time Map: more maps and composites.
  { id: 'shutter', name: 'Rolling shutter', s: m1('linear', { angle: 90 }, { maxDelay: 8 }) },
  { id: 'stutter', name: 'Stutter steps', s: m1('linear', { angle: 0 }, { maxDelay: 32, steps: 4, blend: false }) },
  { id: 'diamond', name: 'Diamond time', s: m1('box', { size: 0.6, roundness: 0 }, { maxDelay: 40, steps: 6, blend: false }) },
  { id: 'corners', name: 'Corner clock', s: m1('corners', { tl: 0, tr: 0.33, bl: 0.66, br: 1 }, { maxDelay: 45 }) },
  { id: 'checker', name: 'Checker time', s: m1('checker', { cells: 6 }, { maxDelay: 20, blend: false }) },
  { id: 'smoke', name: 'Ridged smoke', s: m1('ridged', { scale: 3, octaves: 5 }, { maxDelay: 50 }, { map: { anim: { phaseSpeed: 0.008 } }, ...tint(['#ffffff', '#8a7cff'], 0.5) }) },
  { id: 'cells', name: 'Cell echo', s: m1('worley', { scale: 5, metric: 1 }, { maxDelay: 36 }, { map: { anim: { seedEvery: 45 } } }) },
  { id: 'galaxy', name: 'Spiral galaxy', s: m1('spiral', { arms: 5, tightness: 12 }, { maxDelay: 50 }, { map: { anim: { rotSpeed: 1 } }, ...tint(['#ffffff', '#ff7a00', '#5b2bff'], 0.7) }) },
  { id: 'heartbeat', name: 'Heartbeat', s: m1('radial', { radius: 0.8 }, { maxDelay: 30 }, { map: { anim: { pulseAmount: 0.35, pulsePeriod: 30 } } }) },
  { id: 'difference', name: 'Time difference', s: m1('linear', { angle: 0, width: 4 }, { maxDelay: 6 }, { composite: { mode: 'blend', blend: 'difference' } }) },
  { id: 'prism', name: 'Prism', s: m1('radial', { radius: 1 }, { maxDelay: 12 }, { look: { offset: 14, offsetAngle: 0, tint: true, tintColors: ['#ffffff', '#00e5ff', '#ff2bd6'], tintAmount: 0.8 } }) },
  { id: 'exposure', name: 'Long exposure', s: m1('motion', { gain: 10, frames: 4 }, { maxDelay: 40 }, { composite: { mode: 'blend', blend: 'lighten', decay: 'exp' } }) },
  // Slit Scan: rates and trail shapes.
  { id: 'stretch', name: 'Time stretch', s: m2({ time: true, rate: 0.25, angle: 90, x: 0.5, sampling: 'blend' }) },
  { id: 'warpspeed', name: 'Warp speed', s: m2({ time: true, rateType: 'exponential', rate: 0.5, rateEnd: 16, angle: 90, x: 0.5, warp: { spread: 2 } }, tint(['#ffffff', '#3d7bff'], 0.6)) },
  { id: 'spiralscan', name: 'Spiral scan', s: m2({ time: true, rate: 1, angle: 90, x: 0.5, y: 0.5, warp: { twist: 540 } }) },
  { id: 'sidewinder', name: 'Sidewinder', s: m2({ time: true, rate: 1.5, angle: 0, y: 0.35, warp: { drift: 0.6, wave: 20, waveLength: 160, waveSpeed: 2 } }) },
  { id: 'horizon', name: 'Horizon melt', s: m2({ time: true, rate: 1, angle: 0, y: 0.5, sampling: 'blend' }, { composite: { mode: 'blend', blend: 'normal', decay: 'linear' } }) },
  { id: 'diagonal', name: 'Diagonal scan', s: m2({ time: true, rate: 2, angle: 45, x: 0.3, y: 0.3 }, tint(['#ffffff', '#ff7a00'], 0.5)) },
  { id: 'frozen', name: 'Frozen wave', s: m2({ time: false, angle: 90, x: 0.6, warp: { wave: 24, waveLength: 90, waveSpeed: 4 } }) },
  // Mosh: the P-frames (motion and changes) of the delayed times, with no I-frame. Maps where the delay
  // changes across the picture: the motion drags the picture of one time into the blocks of another.
  { id: 'moshrings', name: 'Mosh rings', s: mt('radial', { radius: 0.9 }, { maxDelay: 24 }, 0.03) },
  { id: 'moshmelt', name: 'Pixel melt', s: mt('fbm', { scale: 3, octaves: 3 }, { maxDelay: 30 }, 0.02) },
  { id: 'moshsmear', name: 'Long smear', s: mt('voronoi', { scale: 5 }, { maxDelay: 40, blend: false }, 0.01) },
  { id: 'moshblocks', name: 'Block storm', s: mt('blocks', { bw: 64, bh: 64 }, { maxDelay: 30, blend: false }, 0.05) },
  { id: 'moshcrunch', name: 'Neon stripes', s: mt('stripes', { count: 6, angle: 90 }, { maxDelay: 20, blend: false }, 0.04, tint(['#00ff9c', '#ff2bd6'], 0.35)) },
  { id: 'moshtape', name: 'Lo-fi tape', s: mt('rows', { size: 24 }, { maxDelay: 16, blend: false }, 0.03, { look: { ageBrightness: 0.7 } }) },
  { id: 'moshtrail', name: 'Mosh trail', s: ms({ rate: 2, angle: 90, x: 0.4 }, 0.03) },
  { id: 'moshmelttrail', name: 'Melting trail', s: ms({ rate: 1, angle: 0, y: 0.45 }, 0.02, tint(['#ffffff', '#ff2bd6'], 0.4)) },
  // The new maps.
  { id: 'hextime', name: 'Hex time', s: m1('hexagons', { scale: 7 }, { maxDelay: 40, blend: false }, { map: { anim: { seedEvery: 40 } } }) },
  { id: 'honeycomb', name: 'Honeycomb', s: m1('hexagons', { scale: 4, fill: 1 }, { maxDelay: 24 }) },
  { id: 'maze', name: 'Truchet maze', s: m1('truchet', { cells: 8 }, { maxDelay: 30 }) },
  { id: 'marble', name: 'Marble flow', s: m1('warp', { scale: 2.5, warp: 4 }, { maxDelay: 50 }, { map: { anim: { phaseSpeed: 0.01 } } }) },
  { id: 'plasma', name: 'Plasma time', s: m1('plasma', { scale: 2, complexity: 4 }, { maxDelay: 40 }, { map: { anim: { phaseSpeed: 0.02 } } }) },
  { id: 'flower', name: 'Time flower', s: m1('star', { points: 7, depth: 0.5, size: 0.8 }, { maxDelay: 45 }, { map: { anim: { rotSpeed: 1 } } }) },
  { id: 'web', name: 'Spider web', s: m1('polar', { rings: 5, spokes: 16 }, { maxDelay: 20, blend: false }) },
  { id: 'edgeecho', name: 'Edge echo', s: m1('edges', { strength: 6 }, { maxDelay: 30 }, tint(['#ffffff', '#00e5ff'], 0.6)) },
  // FX: Echo, Motion smear, Difference, RGB time split, sound links.
  { id: 'lighttrails', name: 'Light trails', s: m1('linear', { angle: 90 }, { maxDelay: 0 }, echo({ blend: 'lighten', amount: 0.9, zoom: 1 })) },
  { id: 'feedback', name: 'Feedback tunnel', s: m1('radial', { radius: 0.9 }, { maxDelay: 20 }, echo({ blend: 'mix', amount: 0.75, zoom: 1.04, rotate: 1.5 })) },
  { id: 'darktrails', name: 'Shadow trails', s: m1('linear', { angle: 90 }, { maxDelay: 0 }, echo({ blend: 'darken', amount: 0.85, zoom: 1 })) },
  { id: 'extract', name: 'Motion extraction', s: m1('linear', { angle: 90, width: 4 }, { maxDelay: 4 }, { diff: { on: true, style: 'grey', gain: 3 } }) },
  { id: 'glowtrails', name: 'Glowing motion', s: m1('linear', { angle: 90, width: 4 }, { maxDelay: 3 }, fx({ diff: { on: true, style: 'glow', gain: 4 } }, echo({ blend: 'lighten', amount: 0.85, zoom: 1 }))) },
  { id: 'chroma', name: 'Chroma time', s: m1('radial', { radius: 0.9 }, { maxDelay: 30 }, { rgbSplit: { on: true, mode: 'add', spread: 6 } }) },
  { id: 'chromascan', name: 'Chroma scan', s: m2({ time: true, rate: 1.5, angle: 90, x: 0.4 }, { rgbSplit: { on: true, mode: 'scale', scale: 0.3 } }) },
  { id: 'echoscan', name: 'Echo scan', s: m2({ time: true, rate: 1, angle: 90, x: 0.5, warp: { twist: 60 } }, echo({ blend: 'mix', amount: 0.6, zoom: 1.01 })) },
  { id: 'streaks', name: 'Motion streaks', s: m1('linear', { angle: 90 }, { maxDelay: 0 }, { smear: { on: true, length: 3, amount: 0.85, smooth: 1 } }) },
  { id: 'beattunnel', name: 'Beat tunnel', s: m1('radial', { radius: 0.9 }, { maxDelay: 24 }, fx(echo({ blend: 'mix', amount: 0.7, zoom: 1.02 }), { sound: { links: [{ source: 'beat', target: 'echo.zoom', amount: 0.12, smooth: 0.3 }, { source: 'bass', target: 'echo.rotate', amount: 0.15, smooth: 0.6 }] } })) },
  { id: 'bassdelay', name: 'Bass delay', s: m1('rings', { count: 4, softness: 1 }, { maxDelay: 10 }, { sound: { links: [{ source: 'bass', target: 'timemap.maxDelay', amount: 0.06, smooth: 0.5 }] } }) },
  { id: 'beatscan', name: 'Beat twist', s: m2({ time: true, rate: 1.5, angle: 90, x: 0.5, y: 0.5 }, { sound: { links: [{ source: 'beat', target: 'slitscan.warp.twist', amount: 0.15, smooth: 0.4 }] } }) },
];

// The settings of a preset: on the defaults, keeping the custom maps and the view of the user (a preset
// is a look, not the footage setup).
export function applyPreset(current, preset) {
  const s = merge(DEFAULTS, preset.s);
  s.view = current.view;
  s.loopPixels = !!migrateSettings(clone(current)).loopPixels; // an output choice, not a look
  s.map.image = clone(current.map.image);
  s.map.video = clone(current.map.video);
  // Mosh: the encoder look and the mosh size stay the user's (no new encode of the video); a Mosh
  // preset sets only its Refresh.
  const cm = current.mosh || DEFAULTS.mosh;
  s.mosh = { ...clone(cm), ...(preset.s.mosh && preset.s.mosh.refresh !== undefined ? { refresh: preset.s.mosh.refresh } : {}) };
  return s;
}

export function presetFile(settings, version, assets = {}) {
  return { app: 'neofx', version, settings: clone(settings), assets };
}

// Read a preset file (text). Returns { settings, assets } on the defaults (older or partial files
// get the default of each missing setting), or throws.
export function parsePresetFile(text) {
  let o;
  try {
    o = JSON.parse(text);
  } catch {
    throw new Error('This is not a neofx preset file.');
  }
  if (!o || o.app !== 'neofx' || !o.settings || typeof o.settings !== 'object') throw new Error('This is not a neofx preset file.');
  return { settings: merge(DEFAULTS, migrateSettings(o.settings)), assets: o.assets || {}, version: o.version };
}

// 'data:image/png;base64,...' -> Blob (no network: decode the base64 here).
export function dataUrlBlob(url) {
  const m = /^data:([^;,]+)(;base64)?,(.*)$/.exec(url || '');
  if (!m) throw new Error('Not a data URL.');
  const bin = m[2] ? atob(m[3]) : decodeURIComponent(m[3]);
  const u = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) u[i] = bin.charCodeAt(i);
  return new Blob([u], { type: m[1] });
}
