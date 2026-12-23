// The preview canvas (plan §12.1, D19). The GPU engine draws into it (from the GPU worker through an
// OffscreenCanvas, or on the main thread). Here: its CSS size and place. The picture always fits the
// area (the full width of the page; the area has the shape of the video): no zoom and no pan.

export const WORKING_SIZES = [360, 540, 720, 1080, 0]; // short side; 0 = source

export class Preview {
  constructor(canvas, area) {
    this.canvas = canvas;
    this.area = area;
    this.w = 0;
    this.h = 0;
    this.onChange = null;
    this.extra = []; // other canvases placed as this one (ASCII mode)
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
    return this.fitScale();
  }

  fit() {
    if (!this.w) return;
    const r = this.area.getBoundingClientRect();
    const s = this.scale();
    if (!(s > 0)) return;
    const cw = this.w * s, ch = this.h * s;
    for (const cv of [this.canvas, ...this.extra]) {
      const st = cv.style;
      st.position = 'absolute';
      st.width = `${Math.round(cw)}px`;
      st.height = `${Math.round(ch)}px`;
      st.left = `${Math.round((r.width - cw) / 2)}px`;
      st.top = `${Math.round((r.height - ch) / 2)}px`;
    }
    if (this.onChange) this.onChange();
  }
}
