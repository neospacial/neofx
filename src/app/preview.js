// The preview canvas (plan §12.1, D19). The GPU engine draws into it (from the GPU worker through an
// OffscreenCanvas, or on the main thread). Here: its CSS size and place. The picture always fits the
// area (the full width of the page; the area has the shape of the video). Zoom (the slider of the
// transport, ui/zoom.js): under 1 the area is lower (the picture narrower, black at the sides), over 1
// the picture is larger than the area and `center` (0..1 of the picture) is the point in the middle.

export const WORKING_SIZES = [360, 540, 720, 1080, 0]; // short side; 0 = source

export class Preview {
  constructor(canvas, area) {
    this.canvas = canvas;
    this.area = area;
    this.w = 0;
    this.h = 0;
    this.onChange = null;
    this.extra = []; // other canvases placed as this one (ASCII mode)
    this.zoom = 1;
    this.center = [0.5, 0.5];
    new ResizeObserver(() => this.fit()).observe(area);
  }

  setSize(w, h) {
    this.w = w;
    this.h = h;
    this.fit();
  }

  fitScale() {
    const r = this.area.getBoundingClientRect();
    return Math.min(r.width / this.w, r.height / this.h);
  }

  scale() {
    return this.fitScale() * Math.max(1, this.zoom);
  }

  // The zoom (0.25..8; 1 = the width of the page). Under 1 the area itself is lower (--pz).
  setZoom(z) {
    this.zoom = z;
    this.area.style.setProperty('--pz', String(Math.min(1, z)));
    this.setCenter(this.center);
  }

  // The point of the picture in the middle of the area (0..1), kept so the picture covers the area.
  setCenter(c) {
    const h = 0.5 / Math.max(1, this.zoom);
    this.center = [Math.min(1 - h, Math.max(h, c[0])), Math.min(1 - h, Math.max(h, c[1]))];
    this.fit();
  }

  // The part of the picture in view: [x, y, w, h] in 0..1 of the picture.
  visible() {
    const r = this.area.getBoundingClientRect();
    const s = this.scale(), cw = this.w * s, ch = this.h * s;
    if (!(cw > 0)) return [0, 0, 1, 1];
    const [l, t] = this.place(r, cw, ch);
    const x0 = Math.max(0, -l / cw), y0 = Math.max(0, -t / ch);
    return [x0, y0, Math.min(1, (r.width - l) / cw) - x0, Math.min(1, (r.height - t) / ch) - y0];
  }

  // The top-left of the picture in the area: centred when it fits, else around `center`.
  place(r, cw, ch) {
    const at = (size, area, c) => (size <= area ? (area - size) / 2 : Math.min(0, Math.max(area - size, area / 2 - c * size)));
    return [at(cw, r.width, this.center[0]), at(ch, r.height, this.center[1])];
  }

  fit() {
    if (!this.w) return;
    const r = this.area.getBoundingClientRect();
    const s = this.scale();
    if (!(s > 0)) return;
    const cw = this.w * s, ch = this.h * s;
    const [l, t] = this.place(r, cw, ch);
    for (const cv of [this.canvas, ...this.extra]) {
      const st = cv.style;
      st.position = 'absolute';
      st.width = `${Math.round(cw)}px`;
      st.height = `${Math.round(ch)}px`;
      st.left = `${Math.round(l)}px`;
      st.top = `${Math.round(t)}px`;
    }
    for (const f of this.listeners || []) f();
    if (this.onChange) this.onChange();
  }
}
