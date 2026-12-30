// neofx app: open a file, the preview (GPU engine), seek, play, timeline, the inspector, Mode 1
// (Time Map) and Mode 2 (Slit Scan, with its analysis pass and line handles).

import { checkPlatform, gpuNotes } from './platform.js';
import { Player } from './player.js';
import { GpuClient } from './gpu-client.js';
import { Preview } from './preview.js';
import { workingSize, defaultBudget, isIOS } from '../gpu/store.js';
import { Timeline } from './ui/timeline.js';
import { Inspector } from './ui/inspector.js';
import { DEFAULTS, clone, setPath, migrateSettings } from './settings.js';
import { MAPS } from '../maps/builtin.js';
import { echoRunIn } from '../gpu/post.js';
import { soundMax } from '../gpu/sound.js';
import { loadImageMap, loadVideoMap } from '../maps/mapsource.js';
import { THUMB_W, THUMB_H } from './ui/inspector.js';
import { Analysis } from './analysis.js';
import { LineHandles } from './ui/handles.js';
import { makeWorker } from './player.js';
import { Exporter, cleanExportStorage } from './export.js';
import { ExportDialog } from './ui/exportdialog.js';
import { layerCount } from '../gpu/store.js';
import { History } from './history.js';
import { rng, randomizeSection } from './random.js';
import { PRESETS, PRESET_GROUPS, presetGroup, modePresets, applyPreset, presetFile, parsePresetFile, dataUrlBlob, merge } from './presets.js';
import { initLayout } from './ui/layout.js';
import { initShell } from './ui/shell.js';
import { initZoom } from './ui/zoom.js';
import { Idle } from './ui/idle.js';
import { early } from './boot.js';
import { Camera } from './camera.js';
import { runBench } from './bench.js';
import { MoshPass } from './moshpass.js';
import { MOSH_LOOK, moshSize, lookOf } from '../mosh/look.js';
import { compileKernels } from '../mosh/codec/wasm.js';
import { PREROLL } from '../gpu/moshfx.js';
import { recordBuffers } from '../mosh/splice.js';
import { PreviewAudio } from './audio.js';
import { AsciiMode, analyse, buildPeaks } from '../ascii/ascii.js';
import { asciiTabs, renderItems } from '../ascii/controls.js';
import { decodeTrackMono, decodeTrackBuffer } from '../ascii/source.js';
import { Shared } from '../ascii/neoascii.js';
import { kindOf, loadAudio, loadStill, mixMono, exportAudio } from './sources.js';

const $ = (id) => document.getElementById(id);
const VERSION = '@VERSION@';
const DECODE_WORKER = "@WORKER:io/demux.js,io/timeline.js,io/decode-worker.js";
const GPU_WORKER = "@WORKER:maps/builtin.js,maps/curve.js,modes/slit.js,gpu/store.js,gpu/gl.js,gpu/blend.js,gpu/mapgen.js,gpu/slit.js,mosh/codec/bitio.js,mosh/codec/tables.js,mosh/codec/transform.js,mosh/codec/inter.js,mosh/codec/mvpred.js,mosh/codec/cavlc.js,mosh/codec/intra.js,mosh/codec/headers.js,mosh/codec/color.js,mosh/codec/wasm-none.js,mosh/codec/wasm.js,mosh/codec/decoder.js,mosh/splice.js,gpu/moshfx.js,gpu/post.js,gpu/sound.js,ascii/neoascii.js,ascii/ascii.js,gpu/asciifx.js,gpu/engine.js,gpu/gpu-worker.js";
const ENCODE_WORKER = "@WORKER:io/encode-worker.js";
// The clock of a source with no video frames (an audio file or a still): ASCII mode only.
const CLOCK_WORKER = "@WORKER:io/clock-worker.js";
const STILL_SECONDS = 10; // the length of a still with no audio file
// The mosh analysis pass: the neomosh encoder (the page compiles the WebAssembly codec once and gives it
// to the workers).
const MOSH_WORKER = "@WORKER:mosh/codec/bitio.js,mosh/codec/tables.js,mosh/codec/transform.js,mosh/codec/inter.js,mosh/codec/mvpred.js,mosh/codec/cavlc.js,mosh/codec/intra.js,mosh/codec/headers.js,mosh/codec/color.js,mosh/codec/wasm-none.js,mosh/codec/wasm.js,mosh/codec/decoder.js,mosh/codec/encoder.js,io/demux.js,mosh/splice.js,mosh/mosh-worker.js";

let player, preview, timeline, gpu, inspector, analysis, handles, exportDialog, gpuCaps, platform;
let exporter = null; // the export that runs
let moshPass = null; // the mosh analysis pass (Time Map and Slit Scan with Mosh on)
let kernels = null; // the compiled WebAssembly codec (or null: JavaScript)
const sound = new PreviewAudio(); // the sound of the preview playback
// ASCII mode (plan neofx-plan-ui-rework.md §2): neoascii's engine, the small pictures of the frames,
// and its own canvas on the preview (the GPU engine does not draw in this mode).
const ascii = new AsciiMode();
let asciiJob = 0; // a new file stops the analysis of the old one
Shared.setPicTest(() => ascii.hasVideo && !!ascii.cur() && ascii.cur().media === 'video');
Shared.setStartWidth(window.innerWidth || 1024);
const MUTE_KEY = 'neofx.muted';
let layout = null;
const history = new History();
const locks = new Set(); // the sections that Randomize keeps
let lastSeed = 0;
const LOCAL_KEY = 'neofx.settings';
let currentFile = null; // the video (null: none)
// The other sources (plan neofx-plan-ui-rework.md §3): a separate audio file { name, buffer, aac,
// duration, table } (it replaces the sound of the video) and a still picture { name, canvas, width,
// height } (in place of a video, ASCII only).
let audioSrc = null;
let stillSrc = null;
const settings = clone(DEFAULTS);
// The store state: { short (the preview setting), width, height, n, bytes, budget }.
const store = { short: 540, budget: 0, failAlloc: 0 };
const mapInfo = { mapFrames: 0 };

function showMessage(text) {
  const m = $('message');
  m.textContent = text || '';
  m.hidden = !text;
}

// A call whose failure needs no message here (a GPU restart reports itself).
const quiet = (p) => {
  if (p && p.catch) p.catch(() => {});
  return p;
};

// The 'open' message for a decode worker. For the video that is open, the clean sync samples are
// known from the player's worker, so the new worker does not scan the file again.
const fileKeys = (file) => (file === currentFile && player && player.info ? player.info.cleanKeys : undefined);
const openMsg = (file) => ({ cmd: 'open', file, keys: fileKeys(file) });

// The mute button: on / off, and why there is no sound (no audio track, no decoder).
function muteButton() {
  const b = $('muteBtn');
  const has = sound.available;
  b.disabled = !has;
  const off = sound.muted || !has;
  b.setAttribute('aria-pressed', String(off));
  b.setAttribute('aria-label', has ? (sound.muted ? 'Unmute' : 'Mute') : 'No sound');
  b.title = has ? (sound.muted ? 'Sound off (touch to turn it on)' : 'Sound on (touch to mute)') : sound.reason || 'No sound';
}

function setMuted(m) {
  sound.setMuted(m);
  try {
    localStorage.setItem(MUTE_KEY, m ? '1' : '0');
  } catch { /* no storage */ }
  // Unmuted while the video plays: the sound starts at the playhead.
  if (!m && player && player.playing && player.clock) {
    const now = performance.now();
    sound.start(player.clock.us + (now - player.clock.wall) * 1000, now);
  }
  muteButton();
}

// The state of the page ('start', 'open', 'unsupported'). The example animations of the start
// screen run only there.
let shell = null; // the page around the preview (ui/shell.js)
let zoom = null; // the zoom slider and its bubble (ui/zoom.js)
let camera = null;
let firstOpen = true; // the first file opens in ASCII mode (plan neofx-plan-ui-rework.md §3)
function setState(state) {
  document.body.dataset.state = state;
  if (state === 'start') Idle.start();
  else Idle.stop();
}

// The mode on the page; the Export button needs the encoder of the browser.
function modeChanged() {
  document.body.dataset.mode = settings.mode;
  const open = !!player && !!player.info;
  $('view').hidden = !open;
  const ok = !!player && !!player.info && platform.encoder;
  $('exportBtn').disabled = !ok;
  $('exportBtn').title = ok || !player || !player.info ? '' : 'This browser has no video encoder.';
  // (No picture to show as the original: an audio file alone. A still has one.)
  document.body.classList.toggle('noVideo', open && !currentFile && !stillSrc);
  if (shell) shell.update(settings.mode);
}

// The carousel (plan neofx-plan-ui-rework.md §4.3): Time Map and Slit Scan need a video.
const modeCan = (m) => m === 'ascii' || !!currentFile || !player || !player.info;
function setMode(m) {
  if (m === settings.mode) return;
  if (!modeCan(m)) {
    shell.bubble('Add a video to use Time Map and Slit Scan');
    return;
  }
  change('mode', m, true);
}

// ---- Mosh (Time Map and Slit Scan): the analysis pass encodes the video once at the mosh size.
const moshOn = () => (settings.mode === 'timemap' && !!settings.timemap.mosh) || (settings.mode === 'slitscan' && !!settings.slitscan.mosh && !!settings.slitscan.time);
// The mosh analysis runs for Mosh, and for Motion smear (its motion vectors).
const smearOn = () => !!currentFile && !!(settings.smear && settings.smear.on); // (the motion of a video: not a clock)
const analysisOn = () => moshOn() || smearOn();
const moshDims = () => moshSize(player.info.width, player.info.height, Number(settings.mosh.size));
const moshKey = () => {
  const d = moshDims();
  return JSON.stringify([currentFile && currentFile.name, player.frameCount, d.w, d.h, lookOf(settings.mosh)]);
};
let moshTimer = 0;
function scheduleMosh() {
  clearTimeout(moshTimer);
  if (!analysisOn() || !player || !player.info || !currentFile) return;
  const key = moshKey();
  if (key === moshPass.doneKey || key === moshPass.key) return;
  moshTimer = setTimeout(() => {
    if (!analysisOn() || moshKey() !== key) return;
    const d = moshDims();
    quiet(gpu.call({ cmd: 'moshClear' }));
    // An encode of this look that was made before: no new pass.
    if (moshPass.restore(key)) {
      moshPass.resend(key);
      redrawPaused();
      return;
    }
    moshPass.start(currentFile, player.frameCount, key, fileKeys(currentFile), { w: d.w, h: d.h, settings: lookOf(settings.mosh), rotation: player.info.rotation });
  }, 300);
}

function redrawPaused() {
  if (player && !player.playing && !player.busy && player.vcur >= 0) quiet(gpu.call({ cmd: 'render', index: player.vcur }));
}


// Make the store for the working size (plan §6.4). The store is empty after this.
// saved: a slit history from before an export (slitSave), put back when it is for this size and line.
async function configureStore(saved = null) {
  const info = player.info;
  const { width, height } = workingSize(info.width, info.height, store.short);
  // A clock (an audio file or a still: ASCII only) has no video frames: a store of one frame.
  const clock = !currentFile;
  const r = await gpu.call({ cmd: 'configure', width, height, rotation: info.rotation || 0, budget: clock ? 1 : store.budget || defaultBudget(navigator.userAgent, navigator.maxTouchPoints), failAlloc: store.failAlloc, frames: info.times.length, clock });
  if (clock) {
    Object.assign(store, { width, height, n: r.n, bytes: r.bytes, usedBudget: 0, rows: r.rows });
    player.setStore(0);
    await engineAscii(true);
    sendSound();
    preview.setSize(width, height);
    await applySettings();
    return r;
  }
  Object.assign(store, { width, height, n: r.n, bytes: r.bytes, usedBudget: r.budget, rows: r.rows });
  if (settings.slitscan.maxAge > r.rows) settings.slitscan.maxAge = r.rows;
  if (analysis) analysis.doneKey = ''; // the history is new and empty
  // The engine keeps the mosh packets over a new store; a new engine (a GPU restart) gets them again.
  if (moshPass && moshPass.data) {
    const st = await gpu.call({ cmd: 'moshStatus' });
    if (st.key !== moshPass.data.key) moshPass.resend(moshPass.data.key);
  }
  player.setStore(r.n);
  await engineAscii(true); // (a new engine after a GPU restart has no ASCII sources)
  sendSound(); // (… nor the sound table)
  preview.setSize(width, height);
  // The Max delay cannot be more than N - 1 (plan §6.4).
  clampDelay();
  inspector.build(settings, limits());
  await applySettings();
  updateThumbs();
  handles.update();
  if (saved) {
    const key = slitKey();
    const back = await gpu.call({ ...saved, cmd: 'slitLoad' }, [saved.pixels.buffer]).catch(() => null);
    if (back && back.ok && slitKey() === key) analysis.doneKey = key;
  }
  scheduleAnalysis();
  scheduleMosh();
  return r;
}

// Max delay: what the store holds (N − 1); with Mosh on in the Time Map, the length of the video (the
// moshed blocks take the P-frames of the mosh analysis, not the store).
// The longest delay that can show something: the frames the store holds (with Mosh: any frame of the
// video), and never more than the video (a longer delay reaches only before the start).
const delayLimit = () => {
  const n = player && player.frameCount ? player.frameCount : 0;
  const lim = settings.timemap.mosh && n ? n - 1 : store.n - 1;
  return Math.max(0, n ? Math.min(lim, n - 1) : lim);
};
const limits = () => ({ maxDelay: delayLimit(), maxAge: Math.max(1, store.rows || 1) });
function clampDelay() {
  if (store.n && settings.timemap.maxDelay > delayLimit()) settings.timemap.maxDelay = delayLimit();
}

// Mode 2: the analysis pass fills the slit history for the line (plan §8.3). It runs again when the
// line, the slit width, the working size, or the file changes (300 ms after the last change).
const slitKey = () => {
  const sl = settings.slitscan;
  return JSON.stringify([currentFile && currentFile.name, sl.x, sl.y, sl.angle, sl.flip, sl.width, store.width, store.height]);
};
// When the store can hold the full video, the pass runs once when the file opens, in either mode: it
// puts every frame in the store, and each later line of the Slit Scan is made from there. (A video
// longer than the store needs the line: its pass runs in the Slit Scan.) stored: the file and size of
// the store that the pass filled; after an export (a new store) it is not run again by itself.
let analysisTimer = 0;
let stored = '';
const importPass = { on: true }; // (off in the tests of the frame store, which need frames that are not in it)
const storeKey = () => JSON.stringify([currentFile && currentFile.name, player.frameCount, store.width, store.height]);
const keepAll = () => !player.wrap && store.n >= player.frameCount;
function scheduleAnalysis() {
  clearTimeout(analysisTimer);
  if (!player.info || !currentFile) return;
  if (settings.mode !== 'slitscan' && (!importPass.on || !keepAll() || stored === storeKey())) return;
  const key = slitKey();
  if (key === analysis.doneKey || key === analysis.key) return;
  analysisTimer = setTimeout(async () => {
    if (slitKey() !== key) return;
    if (settings.mode !== 'slitscan') {
      if (!importPass.on || !keepAll() || stored === storeKey() || key === analysis.key) return;
      analysis.start(currentFile, player.frameCount, key, fileKeys(currentFile), true);
      return;
    }
    // Each video is decoded for the history once: when the frame store holds every frame (or the
    // history of this line is in the cache), the engine makes it without a decode.
    if (await historyWithoutDecode(key)) return;
    if (settings.mode !== 'slitscan' || slitKey() !== key || key === analysis.key) return;
    // The pass also fills the frame store when it can hold the full video: then this is the last one.
    analysis.start(currentFile, player.frameCount, key, fileKeys(currentFile), keepAll());
  }, 300);
}

// The history of the slit line with key, from the frames in the store or the cache of the engine.
// Returns true when it is complete (no analysis pass).
async function historyWithoutDecode(key) {
  try {
    let r;
    do {
      r = await gpu.call({ cmd: 'slitRebuild' });
      if (slitKey() !== key || settings.mode !== 'slitscan') return true; // a newer key schedules itself
    } while (!r.done);
    setProgress(null);
    if (!r.complete) return false;
    if (analysis.running) analysis.stop();
    analysis.doneKey = key;
    if (!player.playing && !player.busy && player.vcur >= 0) quiet(gpu.call({ cmd: 'render', index: player.vcur }));
    return true;
  } catch {
    setProgress(null);
    return false; // (the GPU restarts: it schedules again)
  }
}

// The frames that the analysis pass put into the frame store (the mirror of the player).
function analysisStored(index) {
  if (player.n >= player.frameCount && !player.wrap) player.have[index % player.n] = index;
}

// The history that the effect needs: Mode 1, the Max delay (and the frames of the Motion map).
// The frames that the effect needs in the store around the playhead: before it and after it (the
// look-ahead of Time Map: a pixel shows frame t + its delay). effectDepth: both together.
// Time Map, the Motion map: the frames before the playhead that the map reads (t − frames .. t). The
// look-ahead leaves room for them in the store.
function motionBack() {
  const m = settings.map;
  return settings.mode === 'timemap' && m.source === 'builtin' && m.type === 'motion' ? m.params.motion.frames + 1 : 0;
}
function effectAhead() {
  if (settings.view === 'original' || settings.mode !== 'timemap') return 0;
  return Math.min(Math.ceil(soundMax(settings, 'timemap.maxDelay')), Math.max(0, store.n - 1 - motionBack()));
}
function effectDepth(hard = false) {
  if (settings.view === 'original') return 0;
  // Mosh: the frames before a seek, for the frames that the mosh makes first (as many as the store holds).
  const pre = hard ? 0 : Math.max(moshOn() ? PREROLL : 0, echoRunIn(settings));
  if (settings.mode !== 'timemap') return Math.min(pre, Math.max(0, store.n - 1)); // (Slit Scan: else the slit history; ASCII: a frame alone)
  // (the Motion map's thumbnail reads the frames before t too, also with another map: kept when the
  // store has room; only the map in use takes room from the look-ahead)
  const m = settings.map;
  const motion = Math.max(motionBack(), m.source === 'builtin' ? m.params.motion.frames + 1 : 0);
  const ahead = effectAhead();
  // (the look-ahead first; the history before the playhead as far as the store holds it)
  return Math.min(ahead + motion + pre, Math.max(ahead, store.n - 1));
}

// The map thumbnails (plan §12.4): each built-in map with its params, at the current frame.
let thumbTimer = 0;
function updateThumbs(only) {
  clearTimeout(thumbTimer);
  thumbTimer = setTimeout(async () => {
    if (!player.info || settings.map.source !== 'builtin') return;
    const ids = only ? [only] : MAPS.filter((m) => !m.needs).map((m) => m.id);
    const maps = ids.map((id) => ({ ...clone(settings.map), source: 'builtin', type: id, anim: { ...settings.map.anim }, adjust: settings.map.adjust }));
    const r = await gpu.call({ cmd: 'thumbs', maps, t: Math.max(0, player.vcur), width: THUMB_W, height: THUMB_H });
    inspector.drawThumbs(Object.fromEntries(ids.map((id, i) => [id, r.images[i]])));
  }, only ? 120 : 30);
}

// Open a custom map file (plan §7.4).
function openMap(kind) {
  const input = $('mapFileInput');
  // video/*: the iOS picker closes when a video is touched (a list of types gives a picker without
  // a Done button on iPad). The app checks the file itself (MP4 / MOV).
  input.accept = kind === 'image' ? 'image/png,image/jpeg,image/webp' : 'video/*';
  input.multiple = kind === 'video';
  input.dataset.kind = kind;
  input.value = '';
  input.click();
}

async function loadMapFile(file, kind) {
  if (!file) return;
  showMessage('');
  try {
    if (kind === 'image') {
      await loadImageMap(file, gpu);
      settings.map.image.name = file.name;
      // Kept for a preset file and a GPU restart (the file itself: a data URL of it would stay in
      // memory, a third larger; it is made when a preset is saved).
      mapInfo.imageBlob = file;
    } else {
      const caps = await gpu.call({ cmd: 'caps' });
      const r = await loadVideoMap(file, gpu, { workerSrc: DECODE_WORKER, short: Math.min(store.height || 540, 540), maxLayers: caps.maxLayers, onProgress: setProgress });
      settings.map.video.name = file.name;
      gpuState.mapVideoFile = file;
      mapInfo.mapFrames = r.count;
      setProgress(null);
    }
    settings.map.source = kind;
  } catch (e) {
    setProgress(null);
    showMessage(e.message);
    return;
  }
  inspector.build(settings, limits());
  await applySettings();
}

// Send the settings to the engine. When the effect needs more history, a seek decodes it.
async function applySettings() {
  const r = gpu.setSettings(clone(settings));
  quiet(r); // (awaited below; a failure before that is not an unhandled one)
  await syncWrap();
  const depth = effectDepth(), ahead = effectAhead();
  const more = depth > player.depth || ahead > player.ahead;
  const restart = ahead > player.ahead && player.playing; // (the decode must reach further ahead)
  player.depth = depth;
  player.ahead = ahead;
  player.need = motionBack();
  if (more && player.info && player.current >= 0) {
    // (playing: again from the frame on the preview, with the new window)
    if (restart) {
      player.pause();
      player.play();
    } else if (!player.playing) await player.seek(player.current);
  }
  await r;
}

// Loop pixels. Time Map: the frames before the start of the loop come from its end. On a change
// (on / off, the loop range), the store indices change meaning: the engine forgets the store, and
// the frame on the preview is loaded again. Slit Scan: the slit history holds every frame by its real
// index, so the shader wraps the source frame into the loop ([a, a + L − 1]); nothing is loaded
// again. force: send the state again (after the export).
// (Off while Mosh is on: the P-frames are by real frame.)
const wrapOn = () => settings.mode === 'timemap' && !!settings.loopPixels && !settings.timemap.mosh;
const slitLoopOn = () => settings.mode === 'slitscan' && !!settings.loopPixels;
let sentLoop = '';
async function syncWrap(force = false) {
  if (!player || !player.info) return;
  const changed = player.setWrap(wrapOn());
  let loop = null;
  if (slitLoopOn()) {
    const [a, b] = player.range();
    loop = [a, b - a + 1];
  }
  const loopKey = JSON.stringify(loop);
  if (!changed && !force && loopKey === sentLoop) return;
  sentLoop = loopKey;
  await gpu.call({ cmd: 'wrap', cap: player.wrap ? player.wrap.L - 1 : null, forget: changed, loop });
  if (changed && player.current >= 0) await player.seek(player.current);
}

// A setting changed in the UI. final: the end of a drag (the next change is a new undo step).
// The view (and the split divider) is not a look: no undo step.
function change(path, value, final) {
  if (path === 'mode' && value !== 'ascii' && !currentFile && player && player.info) {
    if (shell) shell.bubble('Add a video to use Time Map and Slit Scan');
    return;
  }
  if (path === 'timemap.maxDelay' && store.n) value = Math.max(0, Math.min(Math.round(Number(value) || 0), delayLimit()));
  if (path !== 'view' && path !== 'splitPos' && JSON.stringify(getPathSafe(path)) !== JSON.stringify(value)) {
    history.record(JSON.stringify(settings), path);
    if (final) history.cut();
  }
  setPath(settings, path, value);
  if (path.startsWith('ascii.')) return asciiChanged(final);
  if (path === 'timemap.mosh') clampDelay();
  if (path === 'mode') modeChanged();
  if (path === 'mode' || path === 'loopPixels' || path.startsWith('mosh.') || path.endsWith('.mosh') || path === 'slitscan.time' || path === 'smear.on') scheduleMosh();
  const rebuild = ['timemap.mosh', 'slitscan.mosh', 'map.source', 'map.type', 'mode', 'composite.mode', 'composite.decay', 'look.tint', 'slitscan.time', 'slitscan.rateType', 'echo.on', 'smear.on', 'diff.on', 'rgbSplit.on', 'rgbSplit.mode', 'sound.links'];
  if (rebuild.includes(path) || (path === 'look.offset' && (value > 0) !== !!document.querySelector('[data-key="look.offsetAngle"]'))) {
    inspector.build(settings, limits());
    updateThumbs();
  } else inspector.refresh(settings);
  if (path.startsWith('map.params.')) updateThumbs(path.split('.')[2]);
  else if (path.startsWith('map.adjust.') || path.startsWith('map.anim.')) updateThumbs();
  if (path === 'view') viewChanged();
  handles.update();
  saveLocal();
  undoButtons();
  if (path === 'mode' || path.startsWith('slitscan.')) scheduleAnalysis();
  quiet(applySettings());
}

function setProgress(f) {
  const p = $('progress');
  p.hidden = f === null || f === undefined;
  if (!p.hidden) p.style.width = `${Math.round(f * 100)}%`;
}

// The loading indicator (a file opens; it can take some seconds for a large file).
// onCancel: a Cancel button (the wait for the iOS picker).
// wait: only the wheel (no text, bar or button; a touch anywhere cancels), for the pickers.
function setLoading(text, onCancel = null, wait = false) {
  const el = $('loading');
  el.classList.toggle('wait', !!text && wait);
  el.onclick = text && wait && onCancel ? onCancel : null;
  // On the start screen (the preview is not shown yet): over the whole window.
  const full = !!text && document.body.dataset.state !== 'open';
  el.classList.toggle('full', full);
  if (full && el.parentElement !== document.body) document.body.append(el);
  else if (!full && el.parentElement !== $('preview')) $('preview').append(el);
  el.hidden = !text;
  $('loadingText').textContent = text || '';
  document.body.classList.toggle('loading', !!text);
  const c = $('loadingCancel');
  c.hidden = !onCancel;
  c.onclick = onCancel;
}

// The video pickers. multiple: the iOS photo picker then has an Add button (with one file it has
// none on iPad: the user taps outside). After the pick, iOS copies (and can convert) the video
// before the page gets it, often for many seconds: on a touch device, the loading indicator shows
// from the moment the picker opens, until the file comes (change), the picker is closed without
// a file (cancel), or Cancel is touched.
let pickerWait = null;
function watchPicker(input) {
  input.addEventListener('click', () => {
    if (!(navigator.maxTouchPoints > 0)) return;
    if (input === $('mapFileInput') && input.dataset.kind !== 'video') return;
    const job = (pickerWait = {});
    // (iOS prepares a video from Photos before the page gets it: a long video takes a while.)
    setLoading('…', () => {
      if (pickerWait === job) pickerWait = null;
      setLoading(null);
      Idle.fresh();
    }, true);
  });
  const end = () => {
    if (!pickerWait) return;
    pickerWait = null;
    setLoading(null);
    Idle.fresh(); // (back on the start screen: the orb as at the start)
  };
  input.addEventListener('cancel', end);
  // Before the handlers that open the file (they show their own text).
  input.addEventListener('change', end); // (several files: a video or picture, and an audio file)
}

// The video goes: its analysis, its mosh packets, its sound track.
function dropVideo() {
  timeline.reset();
  if (analysis) analysis.stop();
  clearTimeout(moshTimer);
  moshPass.stop();
  moshPass.data = null;
  moshPass.doneKey = '';
  moshPass.cache.clear();
  stored = '';
  quiet(gpu.call({ cmd: 'moshClear', forget: true }));
  currentFile = null;
  sound.close();
}

// Several files at once: the first video (or picture) and the first audio file, the picture first.
async function openFiles(list) {
  const files = [...(list || [])];
  const pic = files.find((f) => kindOf(f) === 'video') || files.find((f) => kindOf(f) === 'image');
  const snd = files.find((f) => kindOf(f) === 'audio');
  if (!pic && !snd) return openFile(files[0]);
  if (pic) await openFile(pic);
  if (snd) await openFile(snd);
}

// Open a file: a video replaces the video (or the still), an audio file replaces the audio file, a
// still replaces the video (plan neofx-plan-ui-rework.md §3).
async function openFile(file) {
  if (!file) return;
  const kind = kindOf(file);
  if (!kind) {
    showMessage('Open a video (MP4, MOV), an audio file or a picture.');
    return;
  }
  if (kind === 'audio') return openAudio(file);
  if (kind === 'image') return openStill(file);
  showMessage('');
  setLoading(`Opening ${file.name}…`);
  try {
    dropVideo();
    stillSrc = null;
    currentFile = file;
    let info;
    sound.setBuffer(null);
    muteButton();
    try {
      info = await player.open(file);
    } catch (e) {
      currentFile = null;
      if (audioSrc) await openClock().catch(() => {});
      else {
        setState('start');
        $('view').hidden = true;
      }
      showMessage(e.message);
      return;
    }
    setLoading(`Preparing ${file.name}…`);
    opened(info);
    // The sound: its track is read in the background (the picture does not wait for it). An audio
    // file replaces it (from the first frame).
    const soundReady = sound.open(file);
    if (audioSrc) sound.setBuffer(audioSrc.buffer, info.times[0]);
    soundReady.then(() => file === currentFile && muteButton());
    asciiSources(soundReady);
    setState('open');
    $('view').hidden = false;
    modeChanged();
    handles.update();
    try {
      await configureStore();
    } catch (e) {
      showMessage(e.message);
      return;
    }
    await player.seek(0);
  } finally {
    setLoading(null);
  }
}

// An audio file: with a video, it replaces the video's sound (from frame 0; silence after its end,
// cut at the end of the video); with no video, it is the clock (ASCII only).
async function openAudio(file) {
  showMessage('');
  setLoading(`Opening ${file.name}…`);
  try {
    let src;
    try {
      src = await loadAudio(file);
    } catch (e) {
      showMessage(e.message);
      return;
    }
    audioSrc = src;
    if (currentFile && player.info) {
      sound.setBuffer(src.buffer, player.info.times[0]);
      muteButton();
      asciiSources();
      return;
    }
    await openClock();
  } finally {
    setLoading(null);
  }
}

// A still picture: it replaces the video (ASCII only). With an audio file, the clock is its length.
async function openStill(file) {
  showMessage('');
  setLoading(`Opening ${file.name}…`);
  try {
    let st;
    try {
      st = await loadStill(file);
    } catch (e) {
      showMessage(e.message);
      return;
    }
    dropVideo();
    stillSrc = st;
    await openClock();
  } finally {
    setLoading(null);
  }
}

// A source is open: the shape of the preview; the first file of the page opens in ASCII mode, in the
// Result view
// (plan neofx-plan-ui-rework.md §3; window.neofx.keepMode: the tests keep the saved mode).
function opened(info) {
  shell.setAspect(info.width, info.height);
  if (zoom) zoom.reset();
  if (firstOpen && !window.neofx.keepMode) {
    if (settings.mode !== 'ascii') settings.mode = 'ascii';
    // A fresh page starts in the Result view (a saved Original, Split or Map view is not kept).
    settings.view = 'result';
    viewChanged();
    saveLocal();
  }
  firstOpen = false;
  timeline.setPeaks(audioSrc && audioSrc.peaks, audioSrc ? audioSrc.duration : 0, videoSeconds(info));
}

// The player on a clock (no video frames): the length of the audio file, else STILL_SECONDS; 30 fps.
async function openClock(fps = 30) {
  const dur = audioSrc ? audioSrc.duration : STILL_SECONDS;
  const w = stillSrc ? stillSrc.width : 1280, h = stillSrc ? stillSrc.height : 720;
  const name = (stillSrc || audioSrc).name;
  const info = await player.open({ name, durationUs: Math.round(dur * 1e6), fps, width: w, height: h }, CLOCK_WORKER);
  player.setStore(0);
  opened(info);
  await configureStore(); // (the engine draws ASCII: its canvas at the preview size)
  sound.setBuffer(audioSrc ? audioSrc.buffer : null, 0);
  muteButton();
  if (settings.mode !== 'ascii') {
    settings.mode = 'ascii';
    inspector.build(settings, limits());
  }
  setState('open');
  modeChanged();
  asciiSources();
  await player.seek(0);
}

// ASCII mode: the sources of a new file. The picture styles run at once (on a table of silence of
// the video's length); the audio styles when the analysis of the sound is done.
function videoSeconds(info) {
  const T = info.times, n = T.length;
  if (!n) return 1;
  const step = n > 1 ? (T[n - 1] - T[0]) / (n - 1) : 33333;
  return (T[n - 1] - T[0] + step) / 1e6;
}
// The sound of the ASCII styles: the audio file when there is one (its analysis is kept: it runs
// once per file), else the video's track.
async function asciiSources(soundReady = null) {
  const job = ++asciiJob;
  const file = currentFile;
  const duration = player.info ? videoSeconds(player.info) : 1;
  const base = { duration, video: !!(file || stillSrc), still: !file && !!stillSrc };
  if (stillSrc) ascii.setPicture(stillSrc.canvas);
  const cached = audioSrc && audioSrc.table;
  ascii.setSources({ table: cached ? audioSrc.table : null, ...base, peaks: cached ? audioSrc.peaks : null });
  await engineAscii(true);
  sendSound();
  settings.ascii = ascii.state();
  if (settings.mode === 'ascii') {
    inspector.build(settings, limits());
    paintAscii();
  }
  if (cached) return;
  try {
    let mono, rate;
    const src = audioSrc;
    if (src) {
      mono = mixMono(src.buffer);
      rate = src.buffer.sampleRate;
    } else {
      await soundReady;
      if (job !== asciiJob || !file || !sound.track) return;
      const pcm = await decodeTrackMono(file, sound.track, () => job !== asciiJob);
      if (!pcm || job !== asciiJob) return;
      ({ mono, sampleRate: rate } = pcm);
    }
    const table = await analyse(mono, rate, null, () => job !== asciiJob);
    if (!table || job !== asciiJob) return;
    const peaks = buildPeaks(mono, 1400);
    if (src) Object.assign(src, { table, peaks });
    if (player.info) timeline.setPeaks(peaks, mono.length / rate, videoSeconds(player.info));
    // (The video's length leads: the table of the sound keeps its own time, from frame 0.)
    ascii.setSources({ table, ...base, peaks });
    await engineAscii(false);
    sendSound();
    settings.ascii = ascii.state();
    if (settings.mode === 'ascii') {
      inspector.build(settings, limits());
      paintAscii();
    }
  } catch (e) {
    console.warn('ASCII: no sound analysis', e);
  }
}

// ASCII mode runs in the engine (gpu/asciifx.js): its sources (the sound table, the frame times) and a
// still picture. picture: send the still again (a new source).
async function engineAscii(picture) {
  if (!gpu || !player || !player.info) return;
  const base = { duration: videoSeconds(player.info), video: !!(currentFile || stillSrc), still: !currentFile && !!stillSrc };
  const T = ascii.hasAudio ? ascii.T : null;
  const t0 = player.info.times[0] || 0;
  const times = Array.from(player.info.times, (x) => (x - t0) / 1e6);
  if (picture) {
    const bitmap = stillSrc && !currentFile ? await createImageBitmap(stillSrc.canvas) : null;
    await gpu.call({ cmd: 'asciiPicture', bitmap }, bitmap ? [bitmap] : []).catch(() => {});
    if (bitmap) bitmap.close(); // (moved to the worker, which closes it: here a no-op; the main-thread engine has drawn it)
  }
  await gpu.call({ cmd: 'asciiSources', table: T, times, ...base }).catch(() => {});
}

// Sound-driven controls (plan neofx-plan-submodes.md §6): the sound table and the frame times to the
// engine, which moves the linked sliders for each frame (null: no sound).
function sendSound() {
  if (!gpu || !player || !player.info) return;
  const T = ascii.hasAudio ? ascii.T : null;
  const t0 = player.info.times[0] || 0;
  const times = Array.from(player.info.times, (x) => (x - t0) / 1e6);
  const table = T ? { rowsPerSec: T.rowsPerSec, rows: T.rows, level: T.level, bass: T.bass, mid: T.mid, high: T.high, beatEnv: T.beatEnv } : null;
  quiet(gpu.call({ cmd: 'sound', table, times }));
  if (settings.mode !== 'ascii' && document.querySelector('details[data-name="sound"]')) inspector.build(settings, limits());
}


// Draw frame index (default: the frame on the canvas) in ASCII mode. pic: its small picture.
function paintAscii() {
  if (!gpu || !player || !player.info) return false;
  quiet(gpu.call({ cmd: 'settings', settings: clone(settings) })); // (the engine draws its last frame again)
  return true;
}

// A setting of ASCII mode changed (an undo step and the save are done in change()).
function asciiChanged(final) {
  ascii.load(settings.ascii);
  if (final !== false) inspector.build(settings, limits());
  saveLocal();
  undoButtons();
  paintAscii();
}

// Save picture (plan neofx-plan-ui-rework.md §6): the ASCII frame at the playhead as a PNG, at the
// size of the source (long side at most 3840). Returns a Blob.
function savePicture(width = 0, height = 0) {
  if (!player || !player.info) return Promise.reject(new Error('Nothing to save.'));
  const iw = player.info.width, ih = player.info.height, k = Math.min(1, 3840 / Math.max(iw, ih));
  const cv = document.createElement('canvas');
  cv.width = width || Math.round(iw * k);
  cv.height = height || Math.round(ih * k);
  const T = player.info.times, i = Math.max(0, player.current);
  if (stillSrc && !currentFile) ascii.setPicture(stillSrc.canvas);
  ascii.paint(cv, (T[i] - T[0]) / 1e6);
  return new Promise((res, rej) => cv.toBlob((b) => (b ? res(b) : rej(new Error('The picture could not be made.'))), 'image/png'));
}


// The PRESETS tab of ASCII mode: neoascii's looks, Surprise me and Reset (each one undo step).
const asciiApp = {
  change: (path, value, final) => change(path, value, final),
  look: (vals) => asciiReplace(() => Shared.applyLook(vals)),
  random: () => asciiReplace(() => Shared.randomise()),
  reset: () => asciiReplace(() => Shared.reset()),
};
function asciiReplace(fn) {
  history.record(JSON.stringify(settings), 'ascii');
  history.cut();
  ascii.load(settings.ascii);
  fn();
  ascii.merge();
  settings.ascii = ascii.state();
  asciiChanged(true);
}

// Export (plan §11): the engine is made again at the export size, then at the preview size after.
async function exportVideo(opts, onProgress = () => {}) {
  if (!player.info || exporter) throw new Error('Nothing to export.');
  player.pause();
  stopReverse();
  analysis.stop();
  clearTimeout(analysisTimer);
  if (exporter) throw new Error('Nothing to export.');
  const view = settings.view;
  const asciiOnly = settings.mode === 'ascii'; // (no slit history to keep)
  // The history of the line stays on the page over the export (it makes a new store): no new pass after it.
  let saved = null;
  if (!asciiOnly && analysis.doneKey && analysis.doneKey === slitKey()) {
    try {
      saved = await gpu.call({ cmd: 'slitSave' });
      if (!saved.pixels) saved = null;
    } catch {
      saved = null;
    }
  }
  settings.view = 'result'; // the export is the result, whatever the preview shows
  let an = null, rejectAnalysis = null;
  exporter = new Exporter({
    gpu, decodeSrc: currentFile ? DECODE_WORKER : CLOCK_WORKER, encodeSrc: ENCODE_WORKER, settings,
    file: () => currentFile || { name: player.info.name, durationUs: player.info.durationUs, fps: player.info.fps, width: player.info.width, height: player.info.height },
    info: () => player.info,
    // A separate audio file: the export's sound (AAC copied from an M4A, else encoded). The video's own
    // sound when it is not AAC (Opus in an MP4): decoded and encoded to AAC (never Opus in the export).
    audioTrack: audioSrc ? (start, dur, cancelled) => exportAudio(audioSrc, start, dur, { cancelled, encoder: opts.aacEncoder })
      : ownSoundEncoded() ? async (start, dur, cancelled) => {
        const buffer = await decodeTrackBuffer(currentFile, sound.track, cancelled);
        return buffer ? exportAudio({ buffer, aac: null }, start + player.info.times[0] / 1e6, dur, { cancelled, encoder: opts.aacEncoder }) : null;
      } : null,
    configure: async (w, h) => {
      await gpu.call({ cmd: 'settings', settings: clone(settings) });
      const clock = !currentFile;
      const r = await gpu.call({ cmd: 'configure', width: w, height: h, rotation: player.info.rotation || 0, budget: clock ? 1 : store.usedBudget || store.budget || defaultBudget(navigator.userAgent, navigator.maxTouchPoints), frames: player.frameCount, clock });
      await gpu.call({ cmd: 'settings', settings: clone(settings) });
      return r;
    },
    analyse: (onP) => new Promise((resolve, reject) => {
      rejectAnalysis = reject;
      an = new Analysis(DECODE_WORKER, gpu, { onProgress: (f) => f !== null && onP(f), onRows() {}, onDone: resolve, onError: (msg) => reject(new Error(msg || 'The analysis failed.')) });
      an.start(currentFile, player.frameCount, 'export', fileKeys(currentFile));
    }),
    depth: () => effectDepth(),
    hardDepth: () => effectDepth(true),
    ahead: () => effectAhead(),
    back: () => motionBack(),
    wrap: wrapOn,
    slitLoop: slitLoopOn,
    keys: () => fileKeys(currentFile),
  });
  const ex = exporter;
  const cancel = ex.cancel.bind(ex);
  ex.cancel = () => {
    cancel();
    if (an) an.stop();
    if (rejectAnalysis) rejectAnalysis(new Error('Export cancelled'));
  };
  exportLost = false;
  try {
    return await ex.run(opts, onProgress);
  } catch (e) {
    if (exportLost) throw new Error('The browser reset the GPU during the export (most often: not enough memory). Try again, at a lower resolution.');
    throw e;
  } finally {
    settings.view = view;
    exporter = null;
    // The preview again (the engine store is new; the delay cap of the preview loop). After a GPU
    // reset, the restart does it.
    if (!exportLost) {
      await configureStore(saved);
      if (currentFile) await syncWrap(true);
      await player.seek(Math.max(0, player.current));
    }
  }
}

// The video's own sound is not AAC (it is encoded for the export).
const ownSoundEncoded = () => !!(currentFile && player.info && player.info.audio && sound.track && !/^mp4a/.test(player.info.audio.codec));
// The sound of the export, for the export sheet: null (none), or { label, how: 'copied' | 'encoded' }.
function exportSound() {
  if (audioSrc) return audioSrc.aac ? { label: `${audioSrc.name} (AAC, copied)`, how: 'copied' } : { label: `${audioSrc.name} (encoded to AAC)`, how: 'encoded' };
  if (!currentFile || !player.info || !player.info.audio) return null;
  return ownSoundEncoded() ? { label: 'The video’s sound (encoded to AAC)', how: 'encoded' } : { label: 'The video’s sound (AAC, copied)', how: 'copied' };
}

// The export dialog: a warning when the Max delay does not fit the buffer at that size (plan §6.4).
function exportCheck(w, h) {
  if (settings.mode !== 'timemap' || settings.timemap.mosh) return ''; // (Mosh: the P-frames, not the buffer)
  const n = layerCount(store.usedBudget || defaultBudget(navigator.userAgent, navigator.maxTouchPoints), gpuCaps.maxLayers, w, h);
  const depth = settings.timemap.maxDelay;
  return depth > n - 1 ? `The Max delay (${depth} frames) is more than the buffer at ${Math.min(w, h)}p (${n} frames). Choose a lower resolution, or a smaller Max delay.` : '';
}

// The keyboard is off while an export runs or a dialog is open (a seek or playback would put frames
// into the frame store of the export).
const keysOff = () => !!exporter || !!document.querySelector('dialog[open]');

function keys(e) {
  if (!player.info || keysOff() || e.target.closest('input, select, textarea')) return;
  const P = player;
  const k = e.key;
  if (k === ' ') {
    // Space toggles playback when it comes up (Space + drag pans the preview, plan §12.2).
    if (!e.repeat) stopReverse();
  }
  else if (k === '[' || k === ']') shell.step(k === '[' ? -1 : 1);
  else if (k === 'ArrowLeft') P.step(e.shiftKey ? -10 : -1);
  else if (k === 'ArrowRight') P.step(e.shiftKey ? 10 : 1);
  else if (k === 'Home') P.seek(0);
  else if (k === 'End') P.seek(P.frameCount - 1);
  else if ((k === 'e' || k === 'E') && (e.ctrlKey || e.metaKey)) openExport();
  else if ((k === 'z' || k === 'Z') && (e.ctrlKey || e.metaKey)) (e.shiftKey ? redo() : undo());
  else if ((k === 'y' || k === 'Y') && (e.ctrlKey || e.metaKey)) redo();
  else if (k === 'j' || k === 'J') playReverse();
  else if (k === 'k' || k === 'K') stopAll();
  else if (k === 'l' || k === 'L') {
    stopReverse();
    if (!P.playing) P.play();
  } else if (k === '\\') {
    // Hold: the original (plan §12.7).
    if (!e.repeat && holdView === null) {
      holdView = settings.view;
      setView('original');
    }
  } else return;
  e.preventDefault();
}

// J: play backward (a step back at the frame rate, from the frames in the store when they are there).
let reverse = 0;
function playReverse() {
  if (!player.info) return;
  player.pause();
  stopReverse();
  const step = async () => {
    if (!reverse) return;
    if (player.current <= 0) return stopReverse();
    const t0 = performance.now();
    await player.step(-1);
    if (reverse) reverse = setTimeout(step, Math.max(0, 1000 / player.info.fps - (performance.now() - t0)));
  };
  reverse = setTimeout(step, 0);
  document.body.dataset.reverse = '1';
}
function stopReverse() {
  clearTimeout(reverse);
  reverse = 0;
  delete document.body.dataset.reverse;
}
function stopAll() {
  stopReverse();
  player.pause();
}

let holdView = null;
function openExport() {
  exportDialog.open();
}

function keysUp(e) {
  if (e.key === ' ' && player.info && !keysOff() && !e.target.closest('input, select, textarea')) {
    e.preventDefault();
    player.toggle();
    return;
  }
  if (e.key === '\\' && holdView !== null) {
    const v = holdView;
    holdView = null;
    setView(v);
  }
}

// The view without a change of the settings history.
function setView(v) {
  settings.view = v;
  viewChanged();
  handles.update();
  quiet(applySettings());
}

function viewChanged() {
  for (const b of document.querySelectorAll('#viewBar button[data-view]')) b.classList.toggle('on', b.dataset.view === settings.view);
  layout.placeSplit(settings.view === 'split' && player.info ? settings.splitPos : null);
}

const getPathSafe = (path) => {
  try {
    return path.split('.').reduce((x, k) => x[k], settings);
  } catch {
    return undefined;
  }
};

// Put a whole settings object in place (undo, redo, a preset, randomize, the saved settings).
function replaceSettings(next) {
  for (const k of Object.keys(settings)) delete settings[k];
  Object.assign(settings, clone(next));
  if (!currentFile && player && player.info) settings.mode = 'ascii'; // (no video: ASCII only)
  if (!settings.ascii) settings.ascii = ascii.state();
  ascii.load(settings.ascii);
  paintAscii();
  if (player && player.info) clampDelay();
  inspector.build(settings, limits());
  modeChanged();
  scheduleMosh();
  viewChanged();
  handles.update();
  updateThumbs();
  if (player.info) {
    scheduleAnalysis();
  }
  saveLocal();
  undoButtons();
  return applySettings();
}

function undo() {
  const prev = history.undo(JSON.stringify(settings));
  if (prev) return replaceSettings({ ...JSON.parse(prev), view: settings.view, splitPos: settings.splitPos });
}

function redo() {
  const next = history.redo(JSON.stringify(settings));
  if (next) return replaceSettings({ ...JSON.parse(next), view: settings.view, splitPos: settings.splitPos });
}

function undoButtons() {
  $('undoBtn').disabled = !history.canUndo;
  $('redoBtn').disabled = !history.canRedo;
  for (const b of document.querySelectorAll('#menu button[data-act="undo"]')) b.disabled = !history.canUndo;
  for (const b of document.querySelectorAll('#menu button[data-act="redo"]')) b.disabled = !history.canRedo;
}

// The last settings stay in the browser (plan §12.5), with try / catch (private windows, no storage).
let saveTimer = 0;
function saveLocal() {
  clearTimeout(saveTimer);
  saveTimer = setTimeout(() => {
    try {
      localStorage.setItem(LOCAL_KEY, JSON.stringify(settings));
    } catch { /* no storage */ }
  }, 250);
}

function loadLocal() {
  try {
    const t = localStorage.getItem(LOCAL_KEY);
    if (!t) return null;
    const s = merge(DEFAULTS, migrateSettings(JSON.parse(t)));
    // The files of custom maps are not stored: back to the built-in map.
    if (s.map.source !== 'builtin') s.map.source = 'builtin';
    if (s.view === 'split' || s.view === 'mask') s.view = 'result'; // (mask: the removed Mask view)
    return s;
  } catch {
    return null;
  }
}

// Randomize (plan §12.5): the sections of the mode that are not locked (or the given ones), with a
// seed (the same seed gives the same look). One undo step.
const MODE_SECTIONS = { timemap: ['map', 'adjust', 'anim', 'time', 'composite', 'look', 'echo', 'diff', 'rgb'], slitscan: ['source', 'time2', 'composite', 'look', 'echo', 'diff', 'rgb'] };
function randomize(sections, seed) {
  lastSeed = seed ?? Math.floor(Math.random() * 1e6);
  const list = (sections || MODE_SECTIONS[settings.mode]).filter((sec) => sections || !locks.has(sec));
  history.record(JSON.stringify(settings), 'randomize');
  history.cut();
  const next = clone(settings);
  const r = rng(lastSeed);
  for (const sec of list) randomizeSection(next, sec, r, limits());
  return replaceSettings(next);
}

function toggleLock(name) {
  if (locks.has(name)) locks.delete(name);
  else locks.add(name);
  inspector.build(settings, limits());
}

// Reset all the settings to the defaults (one undo step). The view, the Split divider and the map
// files stay (they belong to the footage and the screen, not to the look).
function resetSettings() {
  history.record(JSON.stringify(settings), 'reset');
  history.cut();
  const s = clone(DEFAULTS);
  s.mode = settings.mode; // (the mode stays)
  s.view = settings.view;
  s.splitPos = settings.splitPos;
  s.map.image = clone(settings.map.image);
  s.map.video = clone(settings.map.video);
  return replaceSettings(s);
}

function pickPreset(p) {
  history.record(JSON.stringify(settings), 'preset');
  history.cut();
  return replaceSettings(applyPreset(settings, p));
}

// Presets (plan §12.5): the Presets section of the inspector (its own tab on a phone): Randomize
// all, Reset to defaults, the looks, Save and Load. The thumbnails are made once (cache).
const presetThumbs = new Map(); // preset id -> ImageData
const presetCanvases = new Map(); // preset id -> the canvas of the card now
let presetQueue = null;
function presetPanel(sec) {
  const btn = (text, cls, fn) => {
    const b = Object.assign(document.createElement('button'), { type: 'button', textContent: text });
    if (cls) b.className = cls;
    b.addEventListener('click', fn);
    return b;
  };
  const acts = document.createElement('div');
  acts.className = 'presetActions randomBar';
  const isAscii = settings.mode === 'ascii';
  const rand = btn('Randomize all', 'primary', () => (isAscii ? asciiApp.random() : randomize()));
  rand.id = 'randomizeBtn';
  rand.title = 'A new look for the sections that are not locked';
  const reset = btn('Reset to defaults', '', () => resetSettings());
  reset.id = 'resetBtn';
  const seed = Object.assign(document.createElement('span'), { className: 'seed', textContent: lastSeed ? `Look #${lastSeed}` : '' });
  // Randomize and Reset above the heading of the section (its summary is hidden: the heading follows).
  const title = Object.assign(document.createElement('div'), { className: 'secHead', textContent: 'Presets' });
  acts.append(rand, reset, seed);
  presetCanvases.clear();
  const grids = [];
  const grid = (group) => {
    const g = document.createElement('div');
    g.className = 'presetGrid';
    g.dataset.group = group;
    grids.push(g);
    return g;
  };
  if (isAscii) {
    // ASCII: neoascii's looks, as cards with a thumbnail of the look on the frame shown.
    const g = grid('ascii');
    for (const [name, vals] of Shared.LOOKS) addCard(g, `ascii:${name}`, name.charAt(0) + name.slice(1).toLowerCase(), () => asciiApp.look(vals), asciiThumbs);
  } else {
    // The presets of the mode in use: the presets, then the Mosh and FX ones (with a heading).
    const mine = modePresets(settings.mode);
    for (const [group, name] of PRESET_GROUPS) {
      const list = mine.filter((p) => presetGroup(p) === group);
      if (!list.length) continue;
      if (group !== 'looks') {
        const head = Object.assign(document.createElement('div'), { className: 'presetGroup', textContent: `${name} · ${list.length}` });
        head.dataset.group = group;
        grids.push(head);
      }
      const g = grid(group);
      for (const p of list) addCard(g, p.id, p.name, () => pickPreset(p), presetThumbs);
    }
  }
  function addCard(g, id, name, pick, thumbs) {
    const card = document.createElement('button');
    card.type = 'button';
    card.className = 'presetCard';
    card.dataset.preset = id;
    const c = document.createElement('canvas');
    c.width = 160;
    c.height = 90;
    card.append(c, Object.assign(document.createElement('span'), { textContent: name }));
    card.addEventListener('click', pick);
    g.append(card);
    presetCanvases.set(id, c);
    if (thumbs.has(id)) c.getContext('2d').putImageData(thumbs.get(id), 0, 0);
  }
  const files = document.createElement('div');
  files.className = 'presetFiles';
  const save = btn('Save preset…', '', savePreset);
  save.id = 'presetSave';
  const load = btn('Load preset…', '', () => {
    $('presetFileInput').value = '';
    $('presetFileInput').click();
  });
  load.id = 'presetLoad';
  files.append(save, load);
  const bench = btn('Performance test…', '', openBench);
  bench.dataset.act = 'bench';
  files.append(bench);
  sec.append(acts, title, ...grids, files);
  // The thumbnails are made when the Presets tab shows (inspector.onTab): the GPU work of 57 cards
  // competed with the playback when it ran at each build of the inspector.
}

// The missing thumbnails, one after the other (the GPU makes the map pictures).
// The thumbnails of ASCII's looks: drawn by the engine on the frame shown (made again for another
// frame, another file or another look of the other settings: the key).
const asciiThumbs = new Map();
let asciiThumbKey = '', asciiQueue = null;
function makeAsciiThumbs() {
  if (asciiQueue) return asciiQueue;
  asciiQueue = (async () => {
    for (;;) {
      if (settings.mode !== 'ascii' || !gpu || !player || !player.info) return;
      const key = `${player.current}|${JSON.stringify(settings.ascii)}|${settings.ascii && player.info.width}x${player.info.height}|${currentFile ? currentFile.name : stillSrc ? 'still' : 'clock'}`;
      if (key !== asciiThumbKey) {
        asciiThumbs.clear();
        asciiThumbKey = key;
      }
      const todo = Shared.LOOKS.filter(([name]) => !asciiThumbs.has(`ascii:${name}`)).slice(0, 4);
      if (!todo.length) return;
      // Not while the video plays (or a seek or an export runs): the preview comes first.
      while (player.playing || player.busy || exporter) await sleep(250);
      // The settings of each look (from the settings in use, as a click on it gives).
      const looks = todo.map(([, vals]) => {
        ascii.load(settings.ascii);
        Shared.applyLook(vals);
        ascii.merge();
        return ascii.state();
      });
      ascii.load(settings.ascii);
      let r;
      try {
        r = await gpu.call({ cmd: 'asciiThumbs', looks, width: 160, height: 90 });
      } catch {
        return;
      }
      if (key !== asciiThumbKey) continue; // (the frame changed meanwhile: again)
      todo.forEach(([name], i) => {
        const img = new ImageData(r.images[i], 160, 90);
        asciiThumbs.set(`ascii:${name}`, img);
        const c = presetCanvases.get(`ascii:${name}`);
        if (c) c.getContext('2d').putImageData(img, 0, 0);
      });
    }
  })().finally(() => (asciiQueue = null));
  return asciiQueue;
}

function makePresetThumbs() {
  if (settings.mode === 'ascii') return makeAsciiThumbs();
  if (presetQueue) return presetQueue;
  presetQueue = (async () => {
    // The presets of the mode in use (the gallery shows only those); another mode's when it shows.
    const tried = new Set();
    for (;;) {
      const p = modePresets(settings.mode).find((x) => !presetThumbs.has(x.id) && !tried.has(x.id));
      if (!p) break;
      tried.add(p.id);
      // Not while the video plays (or a seek or an export runs): the preview comes first.
      while (player && (player.playing || player.busy || exporter)) await sleep(250);
      const img = await presetThumb(p);
      if (!img) continue;
      presetThumbs.set(p.id, img);
      const c = presetCanvases.get(p.id);
      if (c) c.getContext('2d').putImageData(img, 0, 0);
    }
  })().finally(() => (presetQueue = null));
  return presetQueue;
}

function openPresets() {
  inspector.showPresets();
}

// A preset thumbnail (ImageData 160 x 90, or null): the map of a Mode 1 preset (GPU), a line and an
// arrow for Mode 2.
async function presetThumb(p) {
  const s = applyPreset(settings, p);
  const c = document.createElement('canvas');
  c.width = 160;
  c.height = 90;
  const ctx = c.getContext('2d');
  // Maps of the frames (Motion, Video luminance) have no picture without them: an icon (a disc and
  // its trail) for those.
  const iconMap = ['motion', 'self', 'edges'].includes(s.map.type);
  if (s.mode === 'timemap' && s.map.source === 'builtin' && !iconMap) {
    try {
      const r = await gpu.call({ cmd: 'thumbs', maps: [s.map], t: Math.max(0, player.vcur), width: 160, height: 90 });
      const y = r.images[0];
      const img = ctx.createImageData(160, 90);
      const px = new Uint32Array(img.data.buffer); // little-endian RGBA: grey, alpha 255
      for (let i = 0; i < y.length; i++) px[i] = 0xff000000 | (y[i] * 0x010101);
      return img;
    } catch {
      return null; // no thumbnail (yet): made again at the next build
    }
  }
  const g = ctx.createLinearGradient(0, 0, 160, 0);
  g.addColorStop(0, '#1a1b1e');
  g.addColorStop(1, '#5c5700');
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, 160, 90);
  if (s.mode === 'timemap') {
    for (let i = 5; i >= 0; i--) {
      ctx.fillStyle = `rgba(255,255,255,${1 - i / 6})`;
      ctx.beginPath();
      ctx.arc(110 - i * 12, 45, 14, 0, 2 * Math.PI);
      ctx.fill();
    }
    return ctx.getImageData(0, 0, 160, 90);
  }
  return slitThumb(ctx, s);
}

// A Slit Scan preset: the trail as lines of equal age (new: bright, old: faint, in the tint colours),
// bent by the rate and the trail shape (twist, drift, spread, wave) as the shader bends it.
function slitThumb(ctx, s) {
  const W = 160, H = 90;
  ctx.fillStyle = '#121316';
  ctx.fillRect(0, 0, W, H);
  const sl = s.slitscan, wp = sl.warp || {};
  // The source point and the scan direction d (the line is along e).
  const L = [sl.x * W, sl.y * H];
  const a = ((sl.angle - 90) * Math.PI) / 180;
  let d = [Math.cos(a), Math.sin(a)];
  if (sl.flip) d = [-d[0], -d[1]];
  const e = [-d[1], d[0]];
  const colors = s.look.tint && s.look.tintColors && s.look.tintColors.length >= 2 ? s.look.tintColors : ['#ffffff', '#eee100'];
  const rgb = (h) => [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16));
  const ramp = (u) => {
    const k = Math.min(colors.length - 1.001, u * (colors.length - 1));
    const i = Math.floor(k), f = k - i;
    const c0 = rgb(colors[i]), c1 = rgb(colors[i + 1]);
    return c0.map((v, j) => Math.round(v + (c1[j] - v) * f));
  };
  const diag = Math.hypot(W, H);
  // The rate: the distance between the lines of equal age.
  const S = [0];
  const M = 24;
  for (let i = 1; i <= M; i++) {
    const u = i / M;
    const r0 = sl.rate, r1 = sl.rateEnd;
    const r = sl.rateType === 'accelerate' ? r0 + (r1 - r0) * u * u : sl.rateType === 'decelerate' ? r0 + (r1 - r0) * (1 - (1 - u) * (1 - u)) : sl.rateType === 'exponential' ? r0 * (r1 / r0) ** u : sl.rateType === 'curve' ? (r0 + r1) / 2 : r0;
    S.push(S[i - 1] + Math.max(0.1, r));
  }
  const scale = 75 / S[M];
  const at = (dist, v) => {
    // The inverse of the shader warp: the place of the sample v (along the line) at distance dist.
    const sp = Math.max(1 + (wp.spread || 0) * (dist / diag), 0.05);
    const u = v * sp + (wp.drift || 0) * dist + (wp.wave || 0) * 0.35 * Math.sin((2 * Math.PI * dist) / Math.max(8, (wp.waveLength || 120) * 0.35));
    let q = [d[0] * dist + e[0] * u, d[1] * dist + e[1] * u];
    const th = ((wp.twist || 0) * Math.PI / 180) * (Math.hypot(q[0], q[1]) / diag);
    q = [Math.cos(th) * q[0] - Math.sin(th) * q[1], Math.sin(th) * q[0] + Math.cos(th) * q[1]];
    return [L[0] + q[0], L[1] + q[1]];
  };
  // The lines of equal age (faint), then the path of each source sample along the trail (the
  // streaks: drift slants them, the wave bends them, twist turns them, spread fans them out).
  const span = 100;
  const steps = sl.time ? M : 10;
  const distOf = (i) => (sl.time ? S[i] * scale : i * 7.5);
  ctx.lineWidth = 1;
  for (let i = steps; i >= 1; i--) {
    const c = ramp(sl.time ? i / steps : 0);
    ctx.strokeStyle = `rgba(${c[0]},${c[1]},${c[2]},0.18)`;
    ctx.beginPath();
    for (let v = -span; v <= span; v += 4) {
      const [x, y] = at(distOf(i), v);
      if (v === -span) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
    }
    ctx.stroke();
  }
  ctx.lineWidth = 1.5;
  for (let v = -span; v <= span; v += 9) {
    for (let i = 0; i < steps * 2; i++) {
      const u0 = i / (steps * 2), u1 = (i + 1) / (steps * 2);
      const d0 = sl.time ? distOf(Math.floor(u0 * steps)) + (distOf(Math.min(steps, Math.floor(u0 * steps) + 1)) - distOf(Math.floor(u0 * steps))) * ((u0 * steps) % 1) : u0 * 75;
      const d1 = sl.time ? distOf(Math.floor(u1 * steps)) + (distOf(Math.min(steps, Math.floor(u1 * steps) + 1)) - distOf(Math.floor(u1 * steps))) * ((u1 * steps) % 1) : u1 * 75;
      const c = ramp(sl.time ? u0 : 0);
      ctx.strokeStyle = `rgba(${c[0]},${c[1]},${c[2]},${sl.time ? 1 - 0.8 * u0 : 0.85})`;
      ctx.beginPath();
      ctx.moveTo(...at(d0, v));
      ctx.lineTo(...at(d1, v));
      ctx.stroke();
    }
  }
  ctx.strokeStyle = '#fff';
  ctx.lineWidth = 2;
  ctx.beginPath();
  ctx.moveTo(L[0] - e[0] * 120, L[1] - e[1] * 120);
  ctx.lineTo(L[0] + e[0] * 120, L[1] + e[1] * 120);
  ctx.stroke();
  return ctx.getImageData(0, 0, W, H);
}

async function savePreset() {
  const assets = {};
  if (settings.map.source === 'image' && mapInfo.imageBlob) {
    const url = await new Promise((resolve) => {
      const fr = new FileReader();
      fr.onload = () => resolve(fr.result);
      fr.onerror = () => resolve(null);
      fr.readAsDataURL(mapInfo.imageBlob);
    });
    if (url) assets.mapImage = url;
  }
  const file = presetFile(settings, VERSION, assets);
  const blob = new Blob([JSON.stringify(file, null, 1)], { type: 'application/json' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = `${(currentFile ? currentFile.name.replace(/\.[^.]+$/, '') : 'neofx')}.neofx.json`;
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 10000);
  return file;
}

async function loadPreset(file) {
  if (!file) return;
  let p;
  try {
    p = parsePresetFile(await file.text());
  } catch (e) {
    showMessage(e.message);
    return;
  }
  history.record(JSON.stringify(settings), 'preset');
  history.cut();
  const s = { ...p.settings, view: settings.view, splitPos: settings.splitPos };
  const notes = [];
  // A video map is stored by its name: ask for the file.
  const video = s.map.source === 'video' ? s.map.video.name : null;
  if (video) s.map.source = 'builtin';
  if (s.map.source === 'image' && !p.assets.mapImage) s.map.source = 'builtin';
  await replaceSettings(s);
  if (p.assets.mapImage && settings.map.source === 'image') {
    try {
      const blob = dataUrlBlob(p.assets.mapImage);
      await loadImageMap(blob, gpu);
      mapInfo.imageBlob = blob;
      await applySettings();
    } catch {
      notes.push('The image map of the preset cannot be read.');
    }
  }
  if (video) {
    notes.unshift(`This preset uses the video map "${video}": open it.`);
    openMap('video');
  }
  showMessage(notes.join(' '));
}

// ---- The GPU engine, and its restart (the browser can reset the GPU: out of memory, a tab in the
// background on iOS). The engine runs in the GPU worker (OffscreenCanvas) where the browser has it,
// but on iOS on the main thread (WebKit's OffscreenCanvas WebGL in a worker is newer, and the page
// flashed there). ?gpu=main forces the main thread.
function makeGpu(canvas) {
  const forceMain = /[?&]gpu=main\b/.test(location.search) || isIOS(navigator.userAgent, navigator.maxTouchPoints);
  // (?gpuFailWorker: tests, a worker that cannot draw: the main thread then)
  const g = new GpuClient(canvas, GPU_WORKER, platform.offscreen && !forceMain, kernels, /[?&]gpuFailWorker\b/.test(location.search));
  g.onLost = () => restartGpu();
  g.onDrawn = () => zoom && zoom.thumb(!(player && player.playing));
  return g;
}

// What the engine holds that is not in the settings: kept here, so a restart can put it back.
const gpuState = { mapVideoFile: null };
const gpuLosses = [];
let restarting = null;
let exportLost = false;

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const visible = () => new Promise((r) => {
  if (!document.hidden) return r();
  const f = () => {
    if (document.hidden) return;
    document.removeEventListener('visibilitychange', f);
    r();
  };
  document.addEventListener('visibilitychange', f);
});

// A new canvas, a new context, a new engine; then the store, the settings, the custom map, the mosh
// packets, and the frame on the preview, as they were. The store
// budget halves (most resets are out of memory).
function restartGpu() {
  if (restarting) return restarting;
  restarting = (async () => {
    const t = Math.max(0, player ? player.current : 0);
    if (player) player.pause();
    stopReverse();
    if (analysis) analysis.stop();
    if (exporter) {
      exportLost = true;
      exporter.cancel();
    }
    const now = Date.now();
    gpuLosses.push(now);
    while (gpuLosses.length && now - gpuLosses[0] > 120000) gpuLosses.shift();
    if (store.usedBudget) store.budget = Math.max(48 * 1048576, Math.floor(store.usedBudget / 2));
    setLoading('The browser reset the GPU. Restoring the preview…');
    try {
      await visible();
      await sleep(300);
      while (exporter) await sleep(100); // the export stops first
      gpu.dispose();
      const old = $('view');
      const c = old.cloneNode(false);
      old.replaceWith(c);
      preview.canvas = c;
      handles.canvas = c;
      gpu = makeGpu(c);
      gpuCaps = await gpu.ready;
      analysis.gpu = gpu;
      window.neofx.gpu = gpu;
      if (player.info) {
        await configureStore();
        player.setWrap(false);
        await syncWrap(true);
        if (settings.map.source === 'image' && mapInfo.imageBlob) await loadImageMap(mapInfo.imageBlob, gpu).catch(() => {});
        if (settings.map.source === 'video' && gpuState.mapVideoFile) await loadMapFile(gpuState.mapVideoFile, 'video');
        await applySettings();
        scheduleAnalysis();
        await player.seek(t);
      } else await gpu.call({ cmd: 'settings', settings: clone(settings) });
      showMessage(gpuLosses.length >= 3
        ? 'The browser has reset the GPU several times (most often: not enough memory). Choose a lower Preview resolution or a shorter Max delay.'
        : 'The browser reset the GPU; the preview was restored.');
    } catch (e) {
      showMessage(`The GPU cannot be restored (${e.message}). Reload the page.`);
    } finally {
      setLoading(null);
      restarting = null;
    }
  })();
  return restarting;
}

// A tab in the background: playback stops (no frames to a GPU that the system can take back).
// Back: the engine is checked (a lost context restarts it), and the frame is drawn again.
function onVisibility() {
  if (document.hidden) {
    if (player) player.pause();
    stopReverse();
    return;
  }
  setTimeout(async () => {
    if (!gpu || restarting || document.hidden) return;
    let lost = false;
    try {
      lost = (await gpu.call({ cmd: 'alive' })).lost;
    } catch {
      lost = true;
    }
    if (lost) restartGpu();
    else if (player && player.info && player.vcur >= 0 && !player.busy) gpu.call({ cmd: 'render', index: player.vcur }).catch(() => {});
  }, 250);
}

// The performance test (phase 12, plan §13.4).
async function benchmark(opts) {
  return runBench({
    player, store, version: VERSION, gpuMode: gpu.mode, gpuName: platform.gl && platform.gl.renderer,
    info: () => player.info,
    settings: () => clone(settings),
    look: (patch) => replaceSettings(merge(settings, patch)),
    restore: (saved) => replaceSettings(saved),
    setShort: async (short) => {
      store.short = short;
      $('resSelect').value = String(short);
      await configureStore();
      await player.seek(0);
    },
    bufferAt: (w, h) => layerCount(store.usedBudget || defaultBudget(navigator.userAgent, navigator.maxTouchPoints), gpuCaps.maxLayers, w, h),
    exportVideo,
    onStep: (t) => ($('benchStep').textContent = t),
  }, opts);
}

function openBench() {
  const d = $('benchDialog');
  $('benchStep').textContent = player.info ? '' : 'Open a video first.';
  $('benchRun').disabled = !player.info;
  d.showModal();
}

// Let a frame paint (the start screen moves while the app loads); at most 100 ms in a hidden tab.
const nextFrame = () => new Promise((r) => {
  requestAnimationFrame(() => setTimeout(r, 0));
  setTimeout(r, 100);
});

async function start() {
  document.title = `neofx ${VERSION}`;
  const p = (platform = await checkPlatform());
  window.neofx = {
    get zoom() { return zoom; }, version: VERSION, platform: p };
  if (!p.ok) {
    setState('unsupported');
    showMessage(p.fatal);
    return;
  }
  if (p.notes.length) showMessage(p.notes.join(' '));
  preview = new Preview($('view'), $('preview'));
  zoom = initZoom(preview, {
    // The canvas the bubble copies; draw the frame again (the main-thread engine cannot be read later).
    source: () => $('view'),
    readLater: () => !!(gpu && gpu.mode === 'worker'),
    redraw: () => {
      if (gpu && player && player.info && !player.playing && !player.busy && player.vcur >= 0) quiet(gpu.call({ cmd: 'render', index: player.vcur }));
    },
  });
  // The WebAssembly codec of the mosh, compiled once (the workers get it); null: JavaScript.
  kernels = await compileKernels();
  await nextFrame();
  gpu = makeGpu($('view'));
  document.addEventListener('visibilitychange', onVisibility);
  try {
    gpuCaps = await gpu.ready;
  } catch (e) {
    // The worker could not draw (an OffscreenCanvas without WebGL2): the engine on the main thread.
    if (gpu.mode !== 'worker') {
      setState('unsupported');
      showMessage(e.message);
      return;
    }
    gpu.dispose();
    const old = $('view'), c = old.cloneNode(false);
    old.replaceWith(c);
    preview.canvas = c;
    platform.offscreen = false;
    try {
      gpu = makeGpu(c);
      gpuCaps = await gpu.ready;
    } catch (e2) {
      setState('unsupported');
      showMessage(e2.message);
      return;
    }
  }
  // (the WebGL2 details: from the engine, not a context on the page)
  platform.gl = { renderer: gpuCaps.renderer, floatTargets: gpuCaps.floatTargets, maxLayers: gpuCaps.maxLayers, maxTexture: gpuCaps.maxTexture };
  const gn = gpuNotes(gpuCaps);
  if (gn.length) showMessage([...p.notes, ...gn].join(' '));
  await nextFrame();
  player = new Player(DECODE_WORKER, {
    consume: (index, frame, show) => {
      if (!frame) return show ? gpu.call({ cmd: 'render', index }) : Promise.resolve(); // (a clock: no video frames)
      return gpu.call({ cmd: 'upload', index, frame, show }, [frame]);
    },
    render: (index) => gpu.call({ cmd: 'render', index }),
    onState: () => {
      timeline.update();
    },
    onThumb: (i, index, bitmap) => timeline.addThumb(i, index, bitmap),
    onError: (msg) => showMessage(msg),
    onProgress: setProgress,
    onPlay: (us) => sound.prepare(us),
    onClock: (c) => sound.start(c.us, c.wall),
    onStop: () => sound.stop(),
  });
  timeline = new Timeline($('transport'), player);
  moshPass = new MoshPass(DECODE_WORKER, MOSH_WORKER, kernels, {
    onProgress: (f) => {
      setProgress(f);
    },
    onPackets: (key, w, h, from, pkts, complete, recs) => {
      const moved = [];
      for (const r of recs || []) if (r) moved.push(...recordBuffers(r));
      quiet(gpu.call({ cmd: 'moshPackets', key, w, h, from, pkts, complete, recs }, moved));
      redrawPaused();
    },
    onDone: () => {
      redrawPaused();
      // Motion smear waited for the motion of the video: its note changes.
      if (smearOn() && document.querySelector('details[data-name="smear"]')) inspector.build(settings, limits());
    },
    onError: (msg) => {
      if (!restarting) showMessage(`The mosh analysis stopped: ${msg}`);
    },
  });
  handles = new LineHandles($('preview'), $('view'), { change, settings });
  analysis = new Analysis(DECODE_WORKER, gpu, {
    onProgress: (f) => {
      setProgress(f);
    },
    // New rows: show them on a paused preview.
    onRows: () => {
      if (!player.playing && !player.busy && player.vcur >= 0) quiet(gpu.call({ cmd: 'render', index: player.vcur }));
    },
    onError: (msg) => {
      if (!restarting) showMessage(`The analysis stopped: ${msg}`);
    },
    onStored: analysisStored,
    onDone: () => {
      if (keepAll()) stored = storeKey();
    },
  });
  await nextFrame();
  inspector = new Inspector($('inspector'), {
    change, openMap, info: () => mapInfo,
    moshPass: () => moshPass,
    hasSound: () => !!ascii.hasAudio,
    hasFile: () => !!currentFile,
    smearReady: () => !!(moshPass && player && player.info && currentFile && moshPass.doneKey === moshKey()),
    moshDefault: () => {
      // One undo step: the encoder look back to the neomosh defaults.
      history.record(JSON.stringify(settings), 'moshDefault');
      history.cut();
      return replaceSettings({ ...settings, mosh: { ...settings.mosh, ...MOSH_LOOK } });
    },
    locks,
    toggleLock,
    randomize: (list) => randomize(list),
    presetPanel,
    asciiTabs: () => asciiTabs(ascii),
    asciiRender: (body, items) => renderItems(body, items, ascii, asciiApp),
  });  inspector.onTab = (id) => id === 'presets' && makePresetThumbs();

  const saved = loadLocal();
  if (saved) {
    for (const k of Object.keys(settings)) delete settings[k];
    Object.assign(settings, saved);
  }
  if (settings.ascii) ascii.load(settings.ascii);
  settings.ascii = ascii.state();
  inspector.build(settings, { maxDelay: 999, maxAge: 600 });
  quiet(gpu.setSettings(clone(settings)));
  for (const b of document.querySelectorAll('#viewBar button[data-view]')) b.addEventListener('click', () => setView(b.dataset.view));
  layout = initLayout({
    split: (pos) => {
      if (pos === null) return;
      settings.splitPos = pos;
      layout.placeSplit(pos);
      applySettings();
    },
  });
  camera = new Camera({ use: (f) => openFile(f), message: (t) => (camera.isOpen ? shell.bubble(t, 4000) : showMessage(t)) });
  early.stop(); // (the shell has the plus now)
  shell = initShell({
    mode: () => settings.mode,
    setMode,
    can: modeCan,
    camera: () => camera.open(),
    files: (list) => openFiles(list),
  });
  if (early.open && document.body.dataset.state === 'start') shell.openSheet(); // (a click on the plus while the app loaded)

  modeChanged();
  // Phones have no view switch (the CSS hides it): the view is Result there, also when the window
  // becomes narrow.
  const phone = window.matchMedia('(max-width:719px)');
  const phoneView = () => phone.matches && settings.view !== 'result' && setView('result');
  phoneView();
  phone.addEventListener('change', phoneView);
  // The preview follows the window (its height is set by the page: the window, or the source's shape).
  new ResizeObserver(() => {
    preview.fit();
    handles.update();
    viewChanged();
  }).observe($('preview'));
  window.addEventListener('resize', () => Idle.resize());
  document.addEventListener('visibilitychange', () => Idle.visibility());
  preview.onChange = () => {
    handles.update();
    viewChanged();
    paintAscii();
  };
  $('undoBtn').addEventListener('click', undo);
  $('redoBtn').addEventListener('click', redo);
  $('presetFileInput').addEventListener('change', (e) => loadPreset(e.target.files[0]));
  document.addEventListener('keyup', keysUp);
  if (document.body.dataset.state === 'start') Idle.start();
  cleanExportStorage(); // a large export of an earlier visit that stayed in the browser storage
  undoButtons();
    exportDialog = new ExportDialog($('exportDialog'), {
    info: () => player.info,
    file: () => currentFile || { name: (stillSrc || audioSrc || { name: 'neofx' }).name },
    hasAudio: () => !!exportSound(),
    sound: exportSound,
    stillOnly: () => !currentFile && !!stillSrc && !audioSrc,
    savePicture: () => savePicture(),
    setFps: async (fps) => {
      await openClock(fps);
      return player.frameCount;
    },
    check: exportCheck,
    run: exportVideo,
    cancel: () => exporter && exporter.cancel(),
  });
  $('exportBtn').addEventListener('click', openExport);
  try {
    sound.setMuted(localStorage.getItem(MUTE_KEY) === '1');
  } catch { /* no storage */ }
  $('muteBtn').addEventListener('click', () => setMuted(!sound.muted));
  // The audio context starts in a user gesture (iOS Safari plays no sound from one made later).
  const unlock = () => {
    if (sound.available && !sound.muted) sound.ensureContext();
  };
  document.addEventListener('pointerdown', unlock, true);
  document.addEventListener('keydown', unlock, true);
  muteButton();
  modeChanged();
  $('benchClose').addEventListener('click', () => $('benchDialog').close());
  $('benchCopy').addEventListener('click', () => {
    const t = $('benchOut');
    t.select();
    if (navigator.clipboard) navigator.clipboard.writeText(t.value).catch(() => document.execCommand('copy'));
    else document.execCommand('copy');
  });
  $('benchRun').addEventListener('click', async () => {
    $('benchRun').disabled = true;
    $('benchClose').disabled = true;
    try {
      const r = await benchmark();
      $('benchOut').value = r.text;
      $('benchOut').hidden = false;
      $('benchCopy').hidden = false;
      $('benchStep').textContent = 'Done. Copy the result into the README (device results).';
      window.neofx.lastBench = r;
    } catch (e) {
      $('benchStep').textContent = e.message;
    } finally {
      $('benchRun').disabled = false;
      $('benchClose').disabled = false;
    }
  });
  Object.assign(window.neofx, { openFiles, savePicture, ascii, paintAscii, sources: () => ({ video: currentFile, audio: audioSrc, still: stillSrc }), sound, setMuted, moshPass, scheduleMosh, cleanExportStorage, restartGpu, benchmark, undo, redo, history, randomize, resetSettings, pickPreset, locks, toggleLock, openPresets, savePreset, loadPreset, PRESETS, setView, playReverse, stopAll, exportVideo, exportDialog, cancelExport: () => exporter && exporter.cancel(), player, preview, timeline, gpu, store, settings, inspector, openFile, configureStore, change, applySettings, loadMapFile, updateThumbs, analysis, handles, slitKey, importPass });
  for (const id of ['fileInput', 'photoInput', 'mapFileInput']) watchPicker($(id));
  $('mapFileInput').addEventListener('change', (e) => loadMapFile(e.target.files[0], e.target.dataset.kind));
  $('resSelect').addEventListener('change', async (e) => {
    store.short = Number(e.target.value);
    if (!player.info) return;
    player.pause();
    const t = Math.max(0, player.current);
    await configureStore();
    await player.seek(t);
  });
  $('fileInput').addEventListener('change', (e) => openFiles(e.target.files));
  document.addEventListener('keydown', keys);
  document.addEventListener('dragover', (e) => {
    e.preventDefault();
    document.body.classList.add('drag');
  });
  document.addEventListener('dragleave', () => document.body.classList.remove('drag'));
  document.addEventListener('drop', (e) => {
    e.preventDefault();
    document.body.classList.remove('drag');
    openFiles(e.dataTransfer.files);
  });
}

start();
