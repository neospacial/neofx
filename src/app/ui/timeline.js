// Transport and timeline (plan §12.2, §12.3, §12.7): buttons, time, frame number, Loop, the
// thumbnail strip with the playhead and the In / Out markers. Drag on the strip to scrub.

// The play / pause icons (SVG: the media symbols are emoji on iOS).
const ICON_PLAY = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M7 4.5v15L19.5 12z"/></svg>';
const ICON_PAUSE = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6.5 5h4v14h-4zM13.5 5h4v14h-4z"/></svg>';

export function formatTime(us) {
  const cs = Math.max(0, Math.floor(us / 10000));
  const m = Math.floor(cs / 6000), s = Math.floor(cs / 100) % 60, c = cs % 100;
  return `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}.${String(c).padStart(2, '0')}`;
}

export class Timeline {
  constructor(root, player) {
    this.root = root;
    this.player = player;
    this.thumbs = [];
    this.$ = (sel) => root.querySelector(sel);
    this.strip = this.$('.strip');
    this.ctx = this.strip.getContext('2d');
    const P = player;
    const on = (sel, fn) => this.$(sel).addEventListener('click', fn);
    on('[data-act=first]', () => P.seek(P.range()[0] === P.current ? 0 : P.range()[0]));
    on('[data-act=prev]', () => P.step(-1));
    on('[data-act=play]', () => P.toggle());
    on('[data-act=next]', () => P.step(1));
    on('[data-act=last]', () => P.seek(P.range()[1] === P.current ? P.frameCount - 1 : P.range()[1]));
    on('[data-act=loop]', () => {
      P.loop = !P.loop;
      this.update();
    });
    if (this.$('[data-act=in]')) on('[data-act=in]', () => this.setIn());
    if (this.$('[data-act=out]')) on('[data-act=out]', () => this.setOut());
    // Scrub: pointer down and move on the strip.
    let drag = false;
    const scrub = (e) => {
      const r = this.strip.getBoundingClientRect();
      const x = Math.max(0, Math.min(1, (e.clientX - r.left) / r.width));
      P.seek(Math.round(x * (P.frameCount - 1)));
    };
    this.strip.addEventListener('pointerdown', (e) => {
      if (!P.info) return;
      drag = true;
      this.strip.setPointerCapture(e.pointerId);
      scrub(e);
    });
    this.strip.addEventListener('pointermove', (e) => drag && scrub(e));
    const end = () => (drag = false);
    this.strip.addEventListener('pointerup', end);
    this.strip.addEventListener('pointercancel', end);
    // The CSS size of the strip is kept: reading it for each shown frame would make a layout
    // (the time text changes just before).
    this.size = null;
    new ResizeObserver((entries) => {
      const r = entries[entries.length - 1].contentRect;
      this.size = [r.width, r.height];
      this.draw();
    }).observe(this.strip);
  }

  setIn() {
    const P = this.player;
    P.inPoint = P.inPoint === P.current ? null : P.current;
    this.update();
    if (this.onRange) this.onRange();
  }

  setOut() {
    const P = this.player;
    P.outPoint = P.outPoint === P.current ? null : P.current;
    this.update();
    if (this.onRange) this.onRange();
  }

  // A new file: the thumbnails of the old one are closed (an ImageBitmap holds memory, on the GPU
  // on some browsers, until it is closed).
  reset() {
    for (const th of this.thumbs) if (th && th.bitmap.close) th.bitmap.close();
    this.thumbs = [];
    this.thumbVersion = (this.thumbVersion || 0) + 1;
    this.update();
  }

  // The waveform of the sound (peaks 0..1 over `seconds`; the timeline is `total` seconds): the whole
  // strip with no pictures, its foot under the pictures. null: none.
  setPeaks(peaks, seconds = 0, total = 0) {
    this.peaks = peaks && peaks.length ? { peaks, k: total > 0 && seconds > 0 ? seconds / total : 1 } : null;
    this.thumbVersion = (this.thumbVersion || 0) + 1;
    this.draw();
  }

  addThumb(i, index, bitmap) {
    const old = this.thumbs[i];
    if (old && old.bitmap.close) old.bitmap.close();
    this.thumbs[i] = { index, bitmap };
    this.thumbVersion = (this.thumbVersion || 0) + 1;
    this.draw();
  }

  update() {
    const P = this.player;
    const info = P.info;
    const t = Math.max(0, P.current);
    const play = this.$('[data-act=play]');
    if (play.dataset.icon !== String(P.playing)) {
      play.dataset.icon = String(P.playing);
      play.innerHTML = P.playing ? ICON_PAUSE : ICON_PLAY;
      play.setAttribute('aria-label', P.playing ? 'Pause' : 'Play');
    }
    const E = this.els || (this.els = { loop: this.$('[data-act=loop]'), time: this.$('.time'), frame: this.$('.frame') });
    E.loop.classList.toggle('on', P.loop);
    E.loop.setAttribute('aria-pressed', String(!!P.loop));
    if (!E.inB) E.inB = this.$('[data-act=in]') || { classList: { toggle() {} } };
    if (!E.outB) E.outB = this.$('[data-act=out]') || { classList: { toggle() {} } };
    E.inB.classList.toggle('on', P.inPoint !== null);
    E.outB.classList.toggle('on', P.outPoint !== null);
    E.time.textContent = info ? `${formatTime(info.times[t])} / ${formatTime(info.durationUs)}` : '00:00.00 / 00:00.00';
    E.frame.textContent = info ? `f ${t}` : 'f –';
    this.draw();
  }

  draw() {
    const c = this.strip;
    const dpr = window.devicePixelRatio || 1;
    const [cw, ch] = this.size || [c.clientWidth, c.clientHeight];
    const w = Math.max(1, Math.round(cw * dpr)), h = Math.max(1, Math.round(ch * dpr));
    if (c.width !== w || c.height !== h) {
      c.width = w;
      c.height = h;
    }
    const ctx = this.ctx;
    const P = this.player;
    const n = P.frameCount;
    if (!n) {
      ctx.fillStyle = '#000';
      ctx.fillRect(0, 0, w, h);
      return;
    }
    // The thumbnails are drawn into a cache when they or the size change; each update (each shown
    // frame in playback) copies it and draws the markers.
    const key = `${w}x${h}:${this.thumbVersion || 0}`;
    if (this.cacheKey !== key) {
      if (!this.cache) this.cache = document.createElement('canvas');
      const cc = this.cache;
      cc.width = w;
      cc.height = h;
      const g = cc.getContext('2d');
      g.fillStyle = '#000';
      g.fillRect(0, 0, w, h);
      const count = this.thumbs.length ? Math.max(this.thumbs.length, 50) : 50;
      const tw = w / count;
      for (let i = 0; i < this.thumbs.length; i++) {
        const th = this.thumbs[i];
        if (!th) continue;
        const b = th.bitmap;
        // Cover the cell, centered.
        const s = Math.max(tw / b.width, h / b.height);
        const sw = tw / s, sh = h / s;
        g.drawImage(b, (b.width - sw) / 2, (b.height - sh) / 2, sw, sh, i * tw, 0, Math.ceil(tw), h);
      }
      if (this.peaks) {
        const { peaks, k } = this.peaks;
        const pics = this.thumbs.some(Boolean);
        const top = pics ? h * 0.6 : 0, hh = h - top, mid = pics ? h : top + hh / 2;
        if (pics) {
          g.fillStyle = 'rgba(0,0,0,.65)';
          g.fillRect(0, top, w, hh);
        }
        g.fillStyle = '#fff';
        // k: the sound's length over the timeline's (longer: cut at the end; shorter: it ends early).
        const span = Math.max(1, w * k), cols = Math.min(w, Math.floor(span));
        for (let x = 0; x < cols; x++) {
          const v = peaks[Math.min(peaks.length - 1, Math.floor((x / span) * peaks.length))];
          const a = Math.max(1, v * (pics ? hh * 0.95 : hh * 0.9));
          g.fillRect(x, pics ? mid - a : mid - a / 2, 1, a);
        }
      }
      this.cacheKey = key;
    }
    ctx.drawImage(this.cache, 0, 0);
    const x = (t) => (n > 1 ? (t / (n - 1)) * (w - 2 * dpr) + dpr : w / 2);
    const [a, b] = P.range();
    if (P.inPoint !== null || P.outPoint !== null) {
      ctx.fillStyle = 'rgba(0,0,0,.6)';
      ctx.fillRect(0, 0, x(a), h);
      ctx.fillRect(x(b), 0, w - x(b), h);
      ctx.fillStyle = '#fff';
      ctx.fillRect(x(a) - dpr, 0, 2 * dpr, h);
      ctx.fillRect(x(b) - dpr, 0, 2 * dpr, h);
    }
    // The playhead: white with a black edge (it shows on the white waveform too).
    const px = x(Math.max(0, P.current));
    ctx.fillStyle = '#000';
    ctx.fillRect(px - 2 * dpr, 0, 4 * dpr, h);
    ctx.fillStyle = '#fff';
    ctx.fillRect(px - dpr, 0, 2 * dpr, h);
  }
}
