// The zoom of the preview: one slider at the right end of the transport (the knob in the middle =
// 100 %, the width of the page). To the left down to 25 %: the preview is lower and the picture
// narrower (black at the sides), so a tall video fits the window. To the right up to 800 %: the
// picture is larger, and a see-through bubble over the preview shows the part in view. Drag the
// window in the bubble (or touch a place in it) to move the part in view; drag the bubble's bar to
// move the bubble. A double click or a double tap on the slider: back to 100 %. The bubble shows the
// frame on the preview (copied from its canvas when a frame is drawn, at most 10 times a second).

export const ZOOM_MIN = 0.25;
export const ZOOM_MAX = 8;

// The slider (-100..100) to the zoom, and back: linear to 25 % on the left, doubling to the right.
export function zoomOf(v) {
  v = Math.max(-100, Math.min(100, Number(v) || 0)) / 100;
  return v < 0 ? 1 + v * (1 - ZOOM_MIN) : Math.pow(ZOOM_MAX, v);
}
export function sliderOf(z) {
  return z < 1 ? Math.round(((z - 1) / (1 - ZOOM_MIN)) * 100) : Math.round((Math.log(z) / Math.log(ZOOM_MAX)) * 100);
}

// app: { source() the canvas to copy, readLater() whether it can be read after the draw, redraw() }
export function initZoom(preview, app = {}) {
  const $ = (id) => document.getElementById(id);
  const slider = $('zoomSlider'), nav = $('zoomNav'), pic = nav.querySelector('.pic'), win = nav.querySelector('.win'), grip = nav.querySelector('.grip');
  const area = preview.area;
  let pos = null; // the bubble's top-left in the area (px); null = the top right corner
  const thumbCv = document.createElement('canvas');
  thumbCv.className = 'thumb';
  pic.insertBefore(thumbCv, win);
  const tctx = thumbCv.getContext('2d');
  let lastThumb = 0, trail = 0;
  // Copy the frame on the preview into the bubble. force: now (a paused frame); else at most every
  // 100 ms while playing (with the worker engine, the last frame of a burst a moment later).
  const thumb = (force) => {
    if (nav.hidden || !app.source) return;
    const now = performance.now();
    // The worker's canvas shows a new frame a moment after the reply: copy again then.
    const later = app.readLater && app.readLater();
    if (later && !trail) trail = setTimeout(() => {
      trail = 0;
      lastThumb = performance.now();
      copy();
    }, 120);
    if (!force && now - lastThumb < 100) return;
    lastThumb = now;
    copy();
  };
  const copy = () => {
    if (nav.hidden) return;
    const src = app.source();
    if (!src || !src.width) return;
    try {
      tctx.drawImage(src, 0, 0, thumbCv.width, thumbCv.height);
    } catch { /* not ready */ }
  };

  const label = () => {
    const pct = `${Math.round(preview.zoom * 100)} %`;
    slider.title = `Zoom ${pct} (double click: 100 %)`;
    slider.setAttribute('aria-valuetext', pct);
  };
  const set = (z) => {
    preview.setZoom(z);
    if (Number(slider.value) !== sliderOf(z)) slider.value = String(sliderOf(z));
    label();
  };

  // The bubble: its size follows the picture's shape; it stays inside the area.
  const draw = () => {
    const on = preview.zoom > 1.001 && preview.w > 0;
    const shown = nav.hidden && on;
    if (nav.hidden === on) nav.hidden = !on;
    if (!on) return;
    const a = area.getBoundingClientRect();
    const w = Math.round(Math.max(90, Math.min(220, a.width * 0.26)));
    const ph = Math.round((w * preview.h) / preview.w);
    pic.style.width = `${w}px`;
    pic.style.height = `${ph}px`;
    const dpr = Math.min(2, window.devicePixelRatio || 1), tw = Math.round(w * dpr), th = Math.round(ph * dpr);
    if (thumbCv.width !== tw || thumbCv.height !== th || shown) {
      thumbCv.width = tw;
      thumbCv.height = th;
      thumb(true);
      if (app.redraw) app.redraw();
    }
    const bw = nav.offsetWidth, bh = nav.offsetHeight;
    const p = pos || [a.width - bw - 10, 10];
    pos = [Math.max(0, Math.min(a.width - bw, p[0])), Math.max(0, Math.min(a.height - bh, p[1]))];
    nav.style.left = `${pos[0]}px`;
    nav.style.top = `${pos[1]}px`;
    const [x, y, vw, vh] = preview.visible();
    win.style.left = `${x * w}px`;
    win.style.top = `${y * ph}px`;
    win.style.width = `${Math.max(6, vw * w)}px`;
    win.style.height = `${Math.max(6, vh * ph)}px`;
  };
  (preview.listeners || (preview.listeners = [])).push(draw);

  // Dragging in the bubble moves the part in view (the window follows the pointer; a touch outside
  // the window first brings it there).
  const drag = (el, onDown, onMove) => {
    el.addEventListener('pointerdown', (e) => {
      if (e.button > 0) return;
      e.preventDefault();
      e.stopPropagation();
      el.setPointerCapture(e.pointerId);
      const st = onDown(e);
      const move = (ev) => {
        ev.stopPropagation();
        onMove(ev, st);
      };
      const up = () => {
        el.removeEventListener('pointermove', move);
        el.removeEventListener('pointerup', up);
        el.removeEventListener('pointercancel', up);
      };
      el.addEventListener('pointermove', move);
      el.addEventListener('pointerup', up);
      el.addEventListener('pointercancel', up);
    });
  };
  const at = (e) => {
    const b = pic.getBoundingClientRect();
    return [(e.clientX - b.left) / b.width, (e.clientY - b.top) / b.height];
  };
  drag(pic, (e) => {
    const p = at(e), [x, y, w, h] = preview.visible();
    const inside = p[0] >= x && p[0] <= x + w && p[1] >= y && p[1] <= y + h;
    const off = inside ? [preview.center[0] - p[0], preview.center[1] - p[1]] : [0, 0];
    if (!inside) preview.setCenter(p);
    return off;
  }, (e, off) => {
    const p = at(e);
    preview.setCenter([p[0] + off[0], p[1] + off[1]]);
  });
  // The bar on top of the bubble moves the bubble.
  drag(grip, (e) => ({ x: e.clientX, y: e.clientY, p: pos.slice() }), (e, st) => {
    pos = [st.p[0] + e.clientX - st.x, st.p[1] + e.clientY - st.y];
    draw();
  });
  for (const t of ['click', 'dblclick', 'wheel']) nav.addEventListener(t, (e) => e.stopPropagation(), { passive: true });

  slider.addEventListener('input', () => set(zoomOf(slider.value)));
  // A double click or a double tap: 100 %.
  slider.addEventListener('dblclick', () => set(1));
  let lastTap = 0;
  slider.addEventListener('pointerdown', (e) => {
    if (e.pointerType !== 'touch') return;
    const now = performance.now();
    if (now - lastTap < 350) {
      e.preventDefault();
      set(1);
      lastTap = 0;
    } else lastTap = now;
  });
  label();
  return {
    set,
    thumb,
    // A new file: the middle of the picture in view (the zoom stays).
    reset() {
      preview.setCenter([0.5, 0.5]);
    },
  };
}
