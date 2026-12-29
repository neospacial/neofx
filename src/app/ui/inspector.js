// The inspector (plan §12.4): Mode, Map (source, map grid with thumbnails, params, fit and transform,
// adjustments, animation), Time. Settings that do not apply are hidden (§12.1).

import { slider, segmented, toggle, section, select, colors } from './widgets.js';
import { BLEND_MODES, DECAYS } from '../../gpu/blend.js';
import { RATE_TYPES } from '../../modes/slit.js';
import { getPath, fixSteps } from '../settings.js';
import { MAPS } from '../../maps/builtin.js';
import { curveEditor } from './curve.js';
import { RANDOM_SECTIONS } from '../random.js';
import { MOSH_SIZES, MOSH_LOOK, MOSH_DEFAULTS } from '../../mosh/look.js';
import { ECHO_BLENDS } from '../../gpu/post.js';
import { SOUND_SOURCES, SOUND_LINKS, soundTargets } from '../../gpu/sound.js';

// The section tools: grey line icons (not emoji, which are in colour and differ between systems).
const ICON = (d) => `<svg viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">${d}</svg>`;
const DICE = ICON('<rect x="3.5" y="3.5" width="17" height="17" rx="3.5"/><circle cx="8.5" cy="8.5" r="1.9" fill="currentColor" stroke="none"/><circle cx="15.5" cy="15.5" r="1.9" fill="currentColor" stroke="none"/>');
const LOCK_ON = ICON('<rect x="5" y="11" width="14" height="9" rx="2"/><path d="M8 11V8a4 4 0 0 1 8 0v3"/>');
const LOCK_OFF = ICON('<rect x="5" y="11" width="14" height="9" rx="2"/><path d="M8 11V8a4 4 0 0 1 7.5-2"/>');

export const THUMB_W = 72;
export const THUMB_H = 40;

const el = (tag, cls, text) => {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text !== undefined) e.textContent = text;
  return e;
};

export class Inspector {
  // app: { change(path, value), openMap(kind), info() -> { mapName, mapFrames } }
  constructor(root, app) {
    this.root = root;
    this.app = app;
    this.rows = {};
    this.tiles = {}; // map id -> canvas
    this.thumbCache = {}; // map id -> the last thumbnail (luma), drawn again after a rebuild
  }

  // limits: { maxDelay (the store limit, N - 1), maxAge (the slit history rows) }.
  build(settings, limits) {
    const S = settings;
    const r = this.root;
    r.textContent = '';
    this.rows = {};
    this.tiles = {};
    const add = (parent, row) => {
      this.rows[row.dataset.key] = row;
      parent.append(row);
      return row;
    };
    const on = (key) => (v) => this.app.change(key, v);
    // The tab of each section (plan neofx-plan-ui-rework.md §4.4). The sections of a tab are open.
    const TABS = S.mode === 'slitscan'
      ? { presets: 'presets', source: 'line', time2: 'time', warp: 'shape', composite: 'mix', look: 'mix', mosh: 'fx', echo: 'fx', smear: 'fx', diff: 'fx', rgb: 'fx', sound: 'fx' }
      : { presets: 'presets', map: 'map', adjust: 'map', anim: 'map', time: 'time', composite: 'mix', look: 'mix', mosh: 'fx', echo: 'fx', smear: 'fx', diff: 'fx', rgb: 'fx', sound: 'fx' };
    const sec = (name, title) => {
      const d = section(title, true);
      d.dataset.name = name;
      d.dataset.tab = TABS[name] || name.replace(/^a_/, '');
      // Randomize (plan §12.5): a lock keeps the section; the dice changes only it.
      if (RANDOM_SECTIONS.includes(name)) {
        const tools = document.createElement('span');
        tools.className = 'secTools';
        const locked = this.app.locks && this.app.locks.has(name);
        const lock = Object.assign(document.createElement('button'), { type: 'button', className: `lock${locked ? ' on' : ''}`, innerHTML: locked ? LOCK_ON : LOCK_OFF });
        lock.title = 'Lock: Randomize keeps this section';
        lock.dataset.lock = name;
        lock.setAttribute('aria-pressed', String(!!locked));
        lock.addEventListener('click', (e) => {
          e.preventDefault();
          this.app.toggleLock(name);
        });
        const dice = Object.assign(document.createElement('button'), { type: 'button', className: 'dice', innerHTML: DICE });
        dice.title = 'Randomize this section';
        dice.dataset.dice = name;
        dice.addEventListener('click', (e) => {
          e.preventDefault();
          this.app.randomize([name]);
        });
        tools.append(dice, lock);
        d.querySelector('summary').append(tools);
      }
      r.append(d);
      return d;
    };
    const num = (parent, key, label, min, max, step, def, unit) => add(parent, slider({ key, label, min, max, step, value: getPath(S, key), def, unit, onChange: on(key) }));
    const bool = (parent, key, label) => add(parent, toggle({ key, label, value: getPath(S, key), onChange: on(key) }));

    // Presets (plan §12.5): Randomize all, Reset to defaults, the looks, Save and Load.
    // (ASCII too: neoascii's looks as cards with thumbnails, as the other modes)
    if (this.app.presetPanel) this.app.presetPanel(sec('presets', 'Presets', false));

    // ASCII (plan neofx-plan-ui-rework.md §4.4): neoascii's tabs.
    if (S.mode === 'ascii' && this.app.asciiTabs) {
      const tabs = this.app.asciiTabs();
      for (const tb of tabs) {
        if (tb.id === 'presets' && this.app.presetPanel) continue; // (the Presets section above)
        const d = sec(`a_${tb.id}`, tb.name.charAt(0) + tb.name.slice(1).toLowerCase());
        const body = el('div', 'asciiBody');
        body.dataset.tabid = tb.id;
        d.append(body);
        this.app.asciiRender(body, tb.items);
      }
      // Echo and Motion smear (plan neofx-plan-submodes.md §2), in its FX tab (Smear needs a video).
      if (tabs.some((tb) => tb.id === 'fx')) this.fxSections(S, sec, add, num, bool, this.app.hasFile && this.app.hasFile() ? ['echo', 'smear'] : ['echo']);
      this.tabBar(tabs.map((tb) => [tb.id, tb.name]));
      return;
    }

    if (S.mode === 'timemap') {
      // Map.
      const M = S.map;
      const map = sec('map', 'Map');
      add(map, segmented({ key: 'map.source', label: 'Source', options: [['builtin', 'Built-in'], ['image', 'Image'], ['video', 'Video']], value: M.source, onChange: on('map.source') }));
      if (M.source === 'builtin') {
        const grid = el('div', 'mapGrid');
        for (const m of MAPS) {
          const b = el('button', 'mapTile');
          b.type = 'button';
          b.dataset.map = m.id;
          b.title = m.name;
          b.classList.toggle('on', m.id === M.type);
          const c = el('canvas');
          c.width = THUMB_W;
          c.height = THUMB_H;
          this.tiles[m.id] = c;
          b.append(c, el('span', null, m.name));
          b.addEventListener('click', () => this.app.change('map.type', m.id));
          grid.append(b);
        }
        map.append(grid);
      this.drawThumbs({ ...this.thumbCache });
        const spec = MAPS.find((m) => m.id === M.type);
        for (const [k, label, min, max, step, def, unit] of spec.params) num(map, `map.params.${M.type}.${k}`, label, min, max, step, def, unit);
        if (M.type === 'self') map.append(el('p', 'note', 'Bright = old. Use Invert (Adjust) for bright = new.'));
      } else {
        const info = this.app.info();
        const row = el('div', 'setting fileRow');
        const btn = el('button', null, M.source === 'image' ? 'Open image…' : 'Open video…');
        btn.type = 'button';
        btn.dataset.act = `open-${M.source}`;
        btn.addEventListener('click', () => this.app.openMap(M.source));
        const name = M.source === 'image' ? M.image.name : M.video.name;
        row.append(btn, el('span', 'fileName', name ? `${name}${M.source === 'video' && info.mapFrames ? ` · ${info.mapFrames} frames` : ''}` : 'No file'));
        map.append(row);
        add(map, segmented({ key: 'map.image.fit', label: 'Fit', options: [['fill', 'Fill'], ['fit', 'Fit'], ['stretch', 'Stretch']], value: M.image.fit, onChange: on('map.image.fit') }));
        num(map, 'map.image.outside', 'Outside value', 0, 1, 0.01, 0);
        num(map, 'map.image.x', 'Position x', -1, 1, 0.01, 0);
        num(map, 'map.image.y', 'Position y', -1, 1, 0.01, 0);
        num(map, 'map.image.scale', 'Scale', 0.1, 8, 0.01, 1);
        num(map, 'map.image.rotation', 'Rotation', -180, 180, 1, 0, '°');
        bool(map, 'map.image.flipX', 'Flip horizontal');
        bool(map, 'map.image.flipY', 'Flip vertical');
        if (M.source === 'video') {
          num(map, 'map.video.speed', 'Speed', -4, 4, 0.05, 1, '×');
          num(map, 'map.video.offset', 'Offset', -1000, 1000, 1, 0, 'f');
          add(map, segmented({ key: 'map.video.end', label: 'End', options: [['loop', 'Loop'], ['hold', 'Hold last'], ['pingpong', 'Ping-pong']], value: M.video.end, onChange: on('map.video.end') }));
        }
      }

      const adj = sec('adjust', 'Map adjust', false);
      bool(adj, 'map.adjust.invert', 'Invert');
      num(adj, 'map.adjust.black', 'Black point', 0, 1, 0.01, 0);
      num(adj, 'map.adjust.white', 'White point', 0, 1, 0.01, 1);
      num(adj, 'map.adjust.gamma', 'Gamma', 0.1, 5, 0.01, 1);
      num(adj, 'map.adjust.contrast', 'Contrast', -1, 1, 0.01, 0);
      add(adj, curveEditor({ key: 'map.adjust.curve', label: 'Curve', value: M.adjust.curve, onChange: (v, final) => this.app.change('map.adjust.curve', v, final) }));
      num(adj, 'map.adjust.posterize', 'Posterize', 0, 64, 1, 0);
      num(adj, 'map.adjust.blur', 'Blur', 0, 64, 0.5, 0, 'px');
      num(adj, 'map.adjust.tileX', 'Tile x', 1, 16, 1, 1);
      num(adj, 'map.adjust.tileY', 'Tile y', 1, 16, 1, 1);
      bool(adj, 'map.adjust.mirrorTile', 'Mirror tile');
      num(adj, 'map.adjust.offsetX', 'Offset x', -1, 1, 0.01, 0);
      num(adj, 'map.adjust.offsetY', 'Offset y', -1, 1, 0.01, 0);

      if (M.source === 'builtin') {
        const an = sec('anim', 'Map animation', false);
        num(an, 'map.anim.phaseSpeed', 'Phase speed', -0.2, 0.2, 0.001, 0, '/f');
        num(an, 'map.anim.rotSpeed', 'Rotation speed', -10, 10, 0.1, 0, '°/f');
        num(an, 'map.anim.pulseAmount', 'Pulse amount', 0, 1, 0.01, 0);
        num(an, 'map.anim.pulsePeriod', 'Pulse period', 2, 600, 1, 60, 'f');
        num(an, 'map.anim.seedEvery', 'New seed every', 0, 600, 1, 0, 'f');
      }

      const time = sec('time', 'Time');
      const T = S.timemap;
      add(time, slider({ key: 'timemap.maxDelay', label: 'Max delay', min: 0, max: limits.maxDelay, step: 1, value: Math.min(T.maxDelay, limits.maxDelay), def: Math.min(30, limits.maxDelay), unit: 'f', onChange: on('timemap.maxDelay') }));
      add(time, slider({ key: 'timemap.steps', label: 'Delay steps', min: 1, max: 64, step: 1, value: fixSteps(T.steps), def: 1, onChange: (v) => this.app.change('timemap.steps', fixSteps(v)) }));
      add(time, toggle({ key: 'timemap.blend', label: 'Frame blend', value: T.blend, onChange: on('timemap.blend') }));
      add(time, toggle({ key: 'loopPixels', label: 'Loop pixels', value: !!S.loopPixels, onChange: on('loopPixels') }));
      time.append(el('p', 'note', S.timemap.mosh ? 'Loop pixels is off while Mosh is on.' : 'Loop pixels: the delayed pixels at the start take their frames from the end of the video, not black, so the result loops without a cut. The Max delay is at most the loop length − 1.'));
      this.moshSection(S, sec, add, num, bool, 'timemap');
    } else {
      // Mode 2, Slit Scan (§8.5).
      const SL = S.slitscan;
      const src = sec('source', 'Source');
      num(src, 'slitscan.x', 'Line x', 0, 1, 0.001, 0.5);
      num(src, 'slitscan.y', 'Line y', 0, 1, 0.001, 0.5);
      num(src, 'slitscan.angle', 'Line angle', 0, 360, 0.1, 90, '°');
      bool(src, 'slitscan.flip', 'Flip direction');
      num(src, 'slitscan.width', 'Slit width', 1, 16, 1, 1, 'px');
      src.append(Object.assign(document.createElement('p'), { className: 'note', textContent: 'Drag the line on the preview. The round handle turns it (Shift: 15° steps). The arrow flips the direction.' }));
      const time = sec('time2', 'Time');
      bool(time, 'slitscan.time', 'Time');
      if (SL.time) {
        add(time, select({ key: 'slitscan.rateType', label: 'Rate type', options: RATE_TYPES, value: SL.rateType, onChange: on('slitscan.rateType') }));
        num(time, 'slitscan.rate', SL.rateType === 'constant' ? 'Rate' : 'Rate (start)', 0.05, 32, 0.05, 1, 'px/f');
        if (SL.rateType !== 'constant') num(time, 'slitscan.rateEnd', 'Rate at Max age', 0.05, 32, 0.05, 4, 'px/f');
        if (SL.rateType === 'curve') add(time, curveEditor({ key: 'slitscan.curve', label: 'Rate curve', value: SL.curve, onChange: (v, final) => this.app.change('slitscan.curve', v, final) }));
        num(time, 'slitscan.maxAge', 'Max age', 1, limits.maxAge, 1, Math.min(600, limits.maxAge), 'f');
        add(time, segmented({ key: 'slitscan.sampling', label: 'Sampling', options: [['sharp', 'Sharp'], ['blend', 'Blend']], value: SL.sampling, onChange: on('slitscan.sampling') }));
        add(time, toggle({ key: 'loopPixels', label: 'Loop pixels', value: !!S.loopPixels, onChange: on('loopPixels') }));
        time.append(el('p', 'note', 'Loop pixels: the trail pixels at the start take their frames from the end of the video, not black, so the result loops without a cut.'));
      }
      // The trail shape: move, distort and twist the trail (render only: no new analysis).
      const wp = sec('warp', 'Trail shape', false);
      num(wp, 'slitscan.warp.twist', 'Twist', -720, 720, 1, 0, '°');
      num(wp, 'slitscan.warp.drift', 'Drift', -2, 2, 0.01, 0);
      num(wp, 'slitscan.warp.spread', 'Spread', -0.9, 4, 0.01, 0);
      num(wp, 'slitscan.warp.wave', 'Wave', 0, 300, 1, 0, 'px');
      num(wp, 'slitscan.warp.waveLength', 'Wave length', 8, 2000, 1, 120, 'px');
      num(wp, 'slitscan.warp.waveSpeed', 'Wave speed', -40, 40, 0.1, 0, 'px/f');
      wp.append(Object.assign(document.createElement('p'), { className: 'note', textContent: 'Twist turns the trail about the source point, more with the distance. Drift moves it along the line. Spread makes it wider (or narrower) with the distance. Wave bends it; Wave speed moves the wave.' }));
      this.moshSection(S, sec, add, num, bool, 'slitscan');
    }

    // Composite (§10): Replace shows the effect as it is; Blend puts it on the original.
    const Cp = S.composite;
    const comp = sec('composite', 'Composite');
    add(comp, segmented({ key: 'composite.mode', label: 'Effect', options: [['replace', 'Replace'], ['blend', 'Blend']], value: Cp.mode, onChange: on('composite.mode') }));
    if (Cp.mode === 'blend') {
      add(comp, select({ key: 'composite.blend', label: 'Blend mode', options: BLEND_MODES, value: Cp.blend, onChange: on('composite.blend') }));
      add(comp, slider({ key: 'composite.opacity', label: 'Opacity', min: 0, max: 1, step: 0.01, value: Cp.opacity, def: 1, onChange: on('composite.opacity') }));
      add(comp, select({ key: 'composite.decay', label: 'Age decay', options: DECAYS, value: Cp.decay, onChange: on('composite.decay') }));
      if (Cp.decay !== 'full') {
        add(comp, slider({ key: 'composite.decayLength', label: Cp.decay === 'exp' ? 'Half-life' : 'Decay length', min: 0, max: Math.max(1, limits.maxDelay), step: 1, value: Cp.decayLength, def: 0, unit: 'f', onChange: on('composite.decayLength') }));
        comp.append(Object.assign(document.createElement('p'), { className: 'note', textContent: '0 = the Max age.' }));
      }
      if (Cp.decay === 'curve') add(comp, curveEditor({ key: 'composite.decayCurve', label: 'Decay curve', value: Cp.decayCurve, onChange: (v, final) => this.app.change('composite.decayCurve', v, final) }));
      add(comp, toggle({ key: 'composite.linear', label: 'Linear blend', value: Cp.linear, onChange: on('composite.linear') }));
    }

    // Look: age tint, age brightness, spatial offset (Mode 1).
    const L = S.look;
    const look = sec('look', 'Look', false);
    add(look, toggle({ key: 'look.tint', label: 'Age tint', value: L.tint, onChange: on('look.tint') }));
    if (L.tint) {
      add(look, colors({ key: 'look.tintColors', label: 'New → old', value: L.tintColors, onChange: on('look.tintColors') }));
      add(look, slider({ key: 'look.tintAmount', label: 'Tint amount', min: 0, max: 1, step: 0.01, value: L.tintAmount, def: 1, onChange: on('look.tintAmount') }));
    }
    add(look, slider({ key: 'look.ageBrightness', label: 'Age brightness', min: 0, max: 2, step: 0.01, value: L.ageBrightness, def: 1, unit: '×', onChange: on('look.ageBrightness') }));
    if (S.mode === 'timemap') add(look, slider({ key: 'look.offset', label: 'Spatial offset', min: 0, max: 64, step: 0.5, value: L.offset, def: 0, unit: 'px', onChange: on('look.offset') }));
    if (S.mode === 'timemap' && L.offset > 0) add(look, slider({ key: 'look.offsetAngle', label: 'Offset angle', min: 0, max: 360, step: 1, value: L.offsetAngle, def: 0, unit: '°', onChange: on('look.offsetAngle') }));

    // FX (the sub-modes, plan neofx-plan-submodes.md §8): the last tab, as in ASCII.
    this.fxSections(S, sec, add, num, bool);
    this.soundSection(S, sec, add);
    this.tabBar(S.mode === 'slitscan'
      ? [['presets', 'Presets'], ['line', 'Line'], ['time', 'Time'], ['shape', 'Shape'], ['mix', 'Mix'], ['fx', 'FX']]
      : [['presets', 'Presets'], ['map', 'Map'], ['time', 'Time'], ['mix', 'Mix'], ['fx', 'FX']]);
  }

  // The tabs at the bottom of the panel (plan neofx-plan-ui-rework.md §4.2).
  tabBar(list) {
    const tabs = document.createElement('div');
    tabs.className = 'tabBar';
    tabs.setAttribute('role', 'tablist');
    for (const [id, text] of list) {
      const b = Object.assign(document.createElement('button'), { type: 'button', textContent: text });
      b.dataset.tab = id;
      b.setAttribute('role', 'tab');
      b.addEventListener('click', () => this.setTab(id));
      tabs.append(b);
    }
    // One row at the top of the panel, just under the mode switch.
    this.root.prepend(tabs);
    // (A tab that this mode does not have: the second tab, the first after Presets.)
    this.setTab(list.some(([id]) => id === this.tab) ? this.tab : list[Math.min(1, list.length - 1)][0]);
  }

  // Mosh (Time Map and Slit Scan): on / off, and the neomosh encoder look. kind: 'timemap' | 'slitscan'.
  moshSection(S, sec, add, num, bool, kind) {
    const p = (text, cls = 'note') => Object.assign(document.createElement('p'), { className: cls, textContent: text });
    const m = sec('mosh', 'Mosh');
    const sl = S.slitscan;
    const blocked = kind === 'slitscan' && !sl.time;
    bool(m, `${kind}.mosh`, kind === 'timemap' ? 'Mosh' : 'Mosh trail');
    if (blocked) {
      m.append(p('The Mosh trail works with Time On.'));
      return;
    }
    m.append(p(kind === 'timemap'
      ? 'Each 16 × 16 block takes the motion and the changes (the P-frame) of its delayed time and applies them to the picture of now: no I-frames. Where the delay changes across the picture, the motion drags one time into another. One delay everywhere gives the plain Time Map.'
      : 'The motion and the changes of each frame (its P-frame) are applied to the trail before it moves on: the trail is datamoshed by the video.'));
    if (!S[kind].mosh) return;
    const mp = this.app.moshPass ? this.app.moshPass() : null;
    if (mp && mp.running) m.append(p(`Mosh analysis ${Math.round(mp.progress * 100)} % (the video is encoded once for this look).`, 'note moshStatus'));
    const strSel = (key, label, options, numeric) => {
      const row = add(m, select({ key, label, options, value: String(getPath(S, key)), onChange: (v) => this.app.change(key, numeric ? Number(v) : v) }));
      const set = row.setValue;
      row.setValue = (v) => set(String(v));
      return row;
    };
    strSel('mosh.size', 'Mosh size', MOSH_SIZES.map((v) => [String(v), `${v}p`]), true);
    num(m, 'mosh.refresh', 'Refresh', 0, 0.5, 0.005, MOSH_DEFAULTS.refresh);
    num(m, 'mosh.qp', 'Quality (QP)', 16, 44, 1, MOSH_LOOK.qp);
    strSel('mosh.searchRange', 'Search range', [['8', '±8'], ['16', '±16'], ['32', '±32'], ['64', '±64']], true);
    strSel('mosh.precision', 'Motion', [['full', 'Full'], ['half', 'Half'], ['quarter', 'Quarter']]);
    num(m, 'mosh.skipBias', 'Skip bias', 0, 100, 1, MOSH_LOOK.skipBias);
    strSel('mosh.heal', 'Heal', [['off', 'Off'], ['low', 'Low'], ['high', 'High']]);
    strSel('mosh.denoise', 'Denoise', [['off', 'Off'], ['low', 'Low'], ['high', 'High']]);
    const lr = Object.assign(document.createElement('div'), { className: 'toolRow' });
    const b = Object.assign(document.createElement('button'), { type: 'button', textContent: 'Default look' });
    b.dataset.act = 'moshDefault';
    b.addEventListener('click', () => this.app.moshDefault && this.app.moshDefault());
    lr.append(b);
    m.append(lr);
    m.append(p('Refresh: the share of the plain effect that comes back each frame (0: the mosh never clears). Mosh size: the picture of the mosh (blocks of 16 px at this size). QP: high = coarse blocks. Search range: larger = longer smears. Motion: Full = blocky steps, Quarter = a smooth smear. Skip bias: high = more old pixels stay. Heal: some blocks are new pictures. A change of the size or of the encoder look encodes the video again.'));
  }

  // The sub-modes (plan neofx-plan-submodes.md): Echo, Difference, RGB time split (FX tab, after Mosh).
  fxSections(S, sec, add, num, bool, only = null) {
    const want = (k) => !only || only.includes(k);
    const p = (text) => Object.assign(document.createElement('p'), { className: 'note', textContent: text });
    const on = (key) => (v) => this.app.change(key, v);
    const seg = (parent, key, label, options) => add(parent, segmented({ key, label, options, value: getPath(S, key), onChange: on(key) }));
    const E = S.echo;
    const ec = want('echo') ? sec('echo', 'Echo') : null;
    if (ec) bool(ec, 'echo.on', 'Echo');
    if (ec && E.on) {
      seg(ec, 'echo.blend', 'Blend', ECHO_BLENDS);
      num(ec, 'echo.amount', 'Amount', 0, 0.97, 0.01, 0.6);
      num(ec, 'echo.zoom', 'Zoom', 0.8, 1.25, 0.001, 1.02, '×');
      num(ec, 'echo.rotate', 'Rotate', -10, 10, 0.1, 0, '°');
      num(ec, 'echo.x', 'Move x', -20, 20, 0.1, 0, 'px');
      num(ec, 'echo.y', 'Move y', -20, 20, 0.1, 0, 'px');
      ec.append(p('Each frame mixes in the last output, zoomed, turned and moved. Mix: tunnels and feedback. Lighten with zoom 1: light trails (bright things leave streaks). Darken: dark trails.'));
    }
    if (only && !want('diff')) {
      if (want('smear')) this.smearSection(S, sec, num, bool, p);
      return;
    }
    this.smearSection(S, sec, num, bool, p);
    this.otherFx(S, sec, add, num, bool, p, seg);
  }

  smearSection(S, sec, num, bool, p) {
    const Sm = S.smear;
    const sm = sec('smear', 'Motion smear');
    bool(sm, 'smear.on', 'Motion smear');
    if (Sm.on) {
      num(sm, 'smear.length', 'Length', 0, 8, 0.1, 2, '×');
      num(sm, 'smear.amount', 'Amount', 0, 0.97, 0.01, 0.7);
      num(sm, 'smear.smooth', 'Smoothing', 0, 3, 1, 1, 'blocks');
      sm.append(p(this.app.smearReady && !this.app.smearReady()
        ? 'The motion of the video comes from the mosh analysis, which runs now (the bar on the preview); the smear starts when it is done.'
        : 'The picture is dragged along the motion of the video: moving things stretch and streak. Length: how far (× the motion of one frame). Amount: how long the smear stays.'));
    }
  }

  otherFx(S, sec, add, num, bool, p, seg) {
    const D = S.diff;
    const df = sec('diff', 'Difference');
    bool(df, 'diff.on', 'Difference');
    if (D.on) {
      seg(df, 'diff.style', 'Style', [['grey', 'Grey'], ['glow', 'Glow']]);
      num(df, 'diff.gain', 'Gain', 1, 8, 0.1, 2, '×');
      bool(df, 'diff.color', 'Colour');
      df.append(p(S.mode === 'timemap'
        ? 'The result against the frame of now: still areas go flat (grey) or black (glow), and only the change shows: motion extraction, with the delays of the map.'
        : 'The result against the frame of now: only the parts that the scan changed show.'));
    }
    const R = S.rgbSplit;
    const rg = sec('rgb', 'RGB time split');
    const moshOn = S.mode === 'slitscan' ? S.slitscan.mosh && S.slitscan.time : S.timemap.mosh;
    bool(rg, 'rgbSplit.on', 'RGB split');
    if (moshOn) rg.append(p('RGB split is off while Mosh is on.'));
    else if (R.on) {
      seg(rg, 'rgbSplit.mode', 'Spread', [['add', 'Add'], ['scale', 'Scale']]);
      if (R.mode === 'scale') num(rg, 'rgbSplit.scale', 'Amount', 0, 1, 0.01, 0.2);
      else num(rg, 'rgbSplit.spread', 'Frames', 0, 60, 1, 4, 'f');
      rg.append(p(S.mode === 'timemap'
        ? 'Red, green and blue come from different delays: red older, blue newer.'
        : 'Red, green and blue come from different ages of the trail: red older, blue newer.'));
    }
  }

  // Sound-driven controls (plan neofx-plan-submodes.md §6): up to 4 links, source -> slider.
  soundSection(S, sec, add) {
    const p = (text) => Object.assign(document.createElement('p'), { className: 'note', textContent: text });
    const so = sec('sound', 'Sound');
    const links = (S.sound && S.sound.links) || [];
    const targets = soundTargets(S);
    const hasSound = !this.app.hasSound || this.app.hasSound();
    if (!hasSound) so.append(p('No sound: open a video with a sound track, or an audio file, and the links move with it.'));
    links.forEach((L, i) => {
      const box = document.createElement('div');
      box.className = 'soundLink';
      box.dataset.link = String(i);
      const k = `sound.links.${i}`;
      const known = targets.some((t) => t[0] === L.target);
      add(box, select({ key: `${k}.source`, label: `Link ${i + 1}: sound`, options: SOUND_SOURCES, value: L.source, onChange: (v) => this.app.change(`${k}.source`, v) }));
      add(box, select({ key: `${k}.target`, label: 'Moves', options: known ? targets.map((t) => [t[0], t[1]]) : [[L.target, `${L.target} (not in this mode)`], ...targets.map((t) => [t[0], t[1]])], value: L.target, onChange: (v) => this.app.change(`${k}.target`, v) }));
      add(box, slider({ key: `${k}.amount`, label: 'Amount', min: -1, max: 1, step: 0.01, value: L.amount, def: 0.5, onChange: (v) => this.app.change(`${k}.amount`, v) }));
      add(box, slider({ key: `${k}.smooth`, label: 'Smoothing', min: 0, max: 0.95, step: 0.01, value: L.smooth, def: 0.5, onChange: (v) => this.app.change(`${k}.smooth`, v) }));
      const rm = Object.assign(document.createElement('button'), { type: 'button', textContent: 'Remove link' });
      rm.dataset.act = 'soundRemove';
      rm.addEventListener('click', () => this.app.change('sound.links', links.filter((_, j) => j !== i)));
      const row = Object.assign(document.createElement('div'), { className: 'toolRow' });
      row.append(rm);
      box.append(row);
      so.append(box);
    });
    if (links.length < SOUND_LINKS) {
      const b = Object.assign(document.createElement('button'), { type: 'button', textContent: 'Add link' });
      b.dataset.act = 'soundAdd';
      const used = new Set(links.map((l) => l.target));
      const next = (targets.find((t) => !used.has(t[0]) && /echo\.zoom|maxDelay|twist/.test(t[0])) || targets.find((t) => !used.has(t[0])) || targets[0])[0];
      b.addEventListener('click', () => this.app.change('sound.links', [...links, { source: links.length ? 'beat' : 'bass', target: next, amount: 0.5, smooth: 0.5 }]));
      const row = Object.assign(document.createElement('div'), { className: 'toolRow' });
      row.append(b);
      so.append(row);
    }
    so.append(p('Each link moves a slider with the sound: its value + Amount × the slider\'s range × the sound (0..1). Smoothing: slower changes. The same frame always gets the same value (playback, seeks, the export).'));
  }

  // Show the Presets section (the Presets button): its tab, open, in view.
  showPresets() {
    this.setTab('presets');
    const d = this.root.querySelector('details[data-tab="presets"]');
    if (d) d.scrollIntoView({ block: 'start' });
  }

  // The narrow layout shows the sections of one tab.
  setTab(id) {
    this.tab = id;
    this.root.dataset.tab = id;
    for (const b of this.root.querySelectorAll('.tabBar button')) {
      b.classList.toggle('on', b.dataset.tab === id);
      b.setAttribute('aria-selected', String(b.dataset.tab === id));
    }
    for (const d of this.root.querySelectorAll('details[data-tab]')) {
      const shown = d.dataset.tab === id;
      d.classList.toggle('shown', shown);
      if (shown) d.open = true;
    }
    if (this.onTab) this.onTab(id);
  }

  // Draw map thumbnails: images = { id: Uint8Array luma (THUMB_W x THUMB_H) }.
  drawThumbs(images) {
    Object.assign(this.thumbCache, images);
    for (const [id, y] of Object.entries(images)) {
      const c = this.tiles[id];
      if (!c) continue;
      const img = new ImageData(THUMB_W, THUMB_H);
      for (let i = 0; i < y.length; i++) {
        img.data[i * 4] = img.data[i * 4 + 1] = img.data[i * 4 + 2] = y[i];
        img.data[i * 4 + 3] = 255;
      }
      c.getContext('2d').putImageData(img, 0, 0);
    }
  }

  // Show the values of the settings (after a change from outside).
  refresh(settings) {
    for (const [key, row] of Object.entries(this.rows)) {
      const v = getPath(settings, key);
      if (row.classList.contains('curve')) {
        row.setValue(v);
        continue;
      }
      row.setValue(typeof v === 'boolean' ? String(v) : v);
    }
  }
}
