// The controls of ASCII mode, from neoascii's own descriptors (Shared.TABS, GRID_ITEMS, WARP_ITEMS,
// the style's params). The tabs of plan neofx-plan-ui-rework.md §4.4: PRESETS · STYLE · GRID ·
// IMAGE (with a picture) · GLYPH · COLOUR · FX. The export settings of neoascii's OUT tab go to the
// export sheet (§6).
//
// Values are neofx settings paths, so a change is an undo step, is saved, and goes in a preset:
//   ascii.style, ascii.shared.<key> (the shared values), ascii.values.<style>.<key> (a style's own).

import { Shared } from './neoascii.js';
import { GROUPS } from './ascii.js';

// (the acronym ASCII stays in capitals)
const sentence = (s) => (s ? (s.charAt(0) + s.slice(1).toLowerCase()).replace(/\bascii\b/gi, 'ASCII') : s);

// The tabs for the sources of the mode (A: an AsciiMode).
export function asciiTabs(A) {
  const st = A.cur();
  const own = st ? st.params.map((p) => ({ t: 'range', k: p.key, l: p.label, min: p.min, max: p.max, step: p.step, f: p.fmt, own: true })) : [];
  const byId = Object.fromEntries(Shared.TABS.map((tb) => [tb.id, tb]));
  const out = byId.out ? byId.out.items.filter((d) => d.t === 'presets' || d.t === 'btns') : [];
  const tabs = [
    { id: 'presets', name: 'PRESETS', items: [{ t: 'sub', l: 'LOOKS' }, ...out] },
    // STYLE: the style, its own settings, and the colours (a section of it, not a tab).
    { id: 'style', name: 'STYLE', items: [{ t: 'style' }, ...(own.length ? [{ t: 'sub', l: st && st.media === 'video' ? 'SOURCE' : 'WORLD' }] : []), ...own, ...(byId.col ? [{ t: 'sub', l: byId.col.name || 'COLOUR' }, ...byId.col.items] : [])] },
    { id: 'grid', name: 'GRID', items: [...Shared.GRID_ITEMS, ...Shared.WARP_ITEMS] },
  ];
  for (const id of ['img', 'glyph', 'fx']) {
    const tb = byId[id];
    if (!tb) continue;
    if (tb.need === 'pic' && !(st && st.media === 'video')) continue;
    tabs.push(tb);
  }
  return tabs;
}

const opt = (o) => (typeof o === 'function' ? o() : o);

// One control. app: { change(path, value, final), look(values), random(), reset() }.
function control(d, A, app) {
  const el = (tag, cls, txt) => {
    const e = document.createElement(tag);
    if (cls) e.className = cls;
    if (txt != null) e.textContent = txt;
    return e;
  };
  const style = A.style;
  const store = d.own ? A.curValues() : A.V;
  const path = d.own ? `ascii.values.${style}.${d.k}` : `ascii.shared.${d.k}`;
  const set = (v, final) => {
    app.change(path, v, final);
    if (d.after) {
      // (neoascii: typing your own characters selects your own set)
      const before = { ...A.V };
      d.after();
      for (const k of Object.keys(A.V)) if (A.V[k] !== before[k]) app.change(`ascii.shared.${k}`, A.V[k], true);
    }
  };
  const label = (row, l) => row.append(el('span', 'lab', sentence(l)));
  let row;
  if (d.t === 'sub') row = el('h4', 'asub', sentence(d.l));
  else if (d.t === 'note') row = el('p', 'note', d.l);
  else if (d.t === 'style') {
    row = el('label', 'arow');
    label(row, 'STYLE');
    const s = el('select');
    s.dataset.key = 'ascii.style';
    const list = A.styles();
    for (const [g, name] of GROUPS) {
      const og = el('optgroup');
      og.label = name;
      for (const x of list.filter((y) => y.group === g)) {
        const o = el('option', null, x.name);
        o.value = x.id;
        o.disabled = !x.ok;
        if (!x.ok) o.textContent += g === 'audio' ? ' (needs audio)' : g === 'both' ? ' (needs video and audio)' : ' (needs a video)';
        og.append(o);
      }
      s.append(og);
    }
    s.value = A.style;
    s.addEventListener('change', () => app.change('ascii.style', s.value, true));
    row.append(s);
  } else if (d.t === 'presets') {
    row = el('div', 'chips');
    for (const [name, vals] of Shared.LOOKS) {
      const b = el('button', 'chip', name);
      b.type = 'button';
      b.addEventListener('click', () => app.look(vals, name));
      row.append(b);
    }
  } else if (d.t === 'btns') {
    row = el('div', 'chips');
    for (const [name, act] of d.b) {
      const b = el('button', 'chip', name);
      b.type = 'button';
      b.addEventListener('click', () => (act === 'random' ? app.random() : app.reset()));
      row.append(b);
    }
  } else if (d.t === 'range') {
    row = el('label', 'arow');
    label(row, d.l);
    const v = el('output');
    const r = el('input');
    Object.assign(r, { type: 'range', min: d.min, max: d.max, step: d.step, value: store[d.k] });
    r.dataset.key = path;
    const show = () => (v.textContent = d.f ? d.f(Number(r.value)) : String(Number(r.value)));
    show();
    r.addEventListener('input', () => { show(); set(Number(r.value), false); });
    r.addEventListener('change', () => set(Number(r.value), true));
    row.append(r, v);
  } else if (d.t === 'toggle') {
    row = el('label', 'arow tog');
    const c = el('input');
    c.type = 'checkbox';
    c.checked = !!store[d.k];
    c.dataset.key = path;
    c.addEventListener('change', () => set(c.checked, true));
    row.append(c);
    label(row, d.l);
  } else if (d.t === 'select' || d.t === 'seg') {
    row = el('label', 'arow');
    label(row, d.l);
    const s = el('select');
    s.dataset.key = path;
    for (const [val, name] of opt(d.o)) {
      const o = el('option', null, sentence(String(name)));
      o.value = String(val);
      s.append(o);
    }
    s.value = String(store[d.k]);
    const numeric = d.num || typeof store[d.k] === 'number';
    s.addEventListener('change', () => set(numeric ? Number(s.value) : s.value, true));
    row.append(s);
  } else if (d.t === 'text' || d.t === 'color') {
    row = el('label', 'arow');
    label(row, d.l);
    const i = el('input');
    i.type = d.t === 'color' ? 'color' : 'text';
    i.value = store[d.k] ?? '';
    i.dataset.key = path;
    i.addEventListener('input', () => set(i.value, false));
    i.addEventListener('change', () => set(i.value, true));
    row.append(i);
  } else return null;
  return row;
}

// The items of one tab into a container (only those whose show() allows).
export function renderItems(container, items, A, app) {
  container.textContent = '';
  for (const d of items) {
    if (d.show && !d.show()) continue;
    const row = control(d, A, app);
    if (row) container.append(row);
  }
}
