// ASCII mode in the engine (plan neofx-plan-submodes.md §9): neoascii's frame build and its WebGL
// painter run in the GPU worker, on the engine's own context, so the main thread is free and the FX
// stage (Echo, Motion smear) works on ASCII like on the other modes. The picture of a frame is the
// stored frame, drawn small (at most 480 wide) and read back for Asciify (it samples a 2D canvas at the
// grid size); a still comes as an ImageBitmap.

import { AsciiMode } from '../ascii/ascii.js';
import { GLPaint } from '../ascii/neoascii.js';
import { drawQuad } from './gl.js';

const PIC_WIDE = 480;
const newCanvas2d = (w, h) => (typeof OffscreenCanvas !== 'undefined' ? new OffscreenCanvas(w, h) : Object.assign(document.createElement('canvas'), { width: w, height: h }));

export class AsciiDraw {
  constructor(e) {
    this.e = e;
    this.mode = new AsciiMode();
    this.key = ''; // the ASCII settings loaded (JSON)
    this.times = null; // the time (s) of each frame, from frame 0
    this.still = null; // a still picture (a canvas), or null
    this.pic = null; // { cv, cx, tex, fb, w, h }
    this.picIndex = -1; // the frame in the picture canvas
    this.stats = { pictures: 0, paints: 0 };
  }

  // The sources: m = { table (the sound analysis, or null), duration, video, still, times }.
  sources(m) {
    this.times = m.times ? Float64Array.from(m.times) : this.times;
    this.mode.setSources({ table: m.table || null, duration: m.duration || 1, video: !!m.video, still: !!m.still });
    if (!m.still) this.still = null;
    this.picIndex = -1;
    this.key = ''; // (setSources can change the style: load the settings again)
  }

  // A still picture (an ImageBitmap; null: none).
  picture(bitmap) {
    if (!bitmap) {
      this.still = null;
      return;
    }
    const cv = newCanvas2d(bitmap.width, bitmap.height);
    cv.getContext('2d').drawImage(bitmap, 0, 0);
    bitmap.close();
    this.still = cv;
    this.mode.setPicture(cv);
    this.storeStill();
  }

  // The still in layer 0 of the store, for the Original and Split views (the store of a still is one
  // frame at its shape).
  storeStill() {
    const e = this.e;
    this.stillStored = false;
    if (!this.still || !e.n || !e.storeY || typeof VideoFrame === 'undefined') return;
    e.putYuv(new VideoFrame(this.still, { timestamp: 0 }), e.storeY, e.storeC, 0);
    this.stillStored = true;
  }

  load(a) {
    if (!a) return;
    const k = JSON.stringify(a);
    if (k === this.key) return;
    this.key = k;
    this.mode.load(a);
  }

  // The stored frame index as the picture of Asciify (once for each frame).
  framePicture(index) {
    const e = this.e, gl = e.gl;
    const layer = e.layerOf(index);
    if (layer < 0 || index === this.picIndex) return;
    const w = Math.min(PIC_WIDE, e.w), h = Math.max(1, Math.round((e.h * w) / e.w));
    let p = this.pic;
    if (!p || p.w !== w || p.h !== h) {
      if (p) {
        gl.deleteTexture(p.tex);
        gl.deleteFramebuffer(p.fb);
      }
      const tex = gl.createTexture();
      gl.bindTexture(gl.TEXTURE_2D, tex);
      gl.texStorage2D(gl.TEXTURE_2D, 1, gl.RGBA8, w, h);
      const fb = gl.createFramebuffer();
      gl.bindFramebuffer(gl.FRAMEBUFFER, fb);
      gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, tex, 0);
      const cv = newCanvas2d(w, h);
      p = this.pic = { cv, cx: cv.getContext('2d'), tex, fb, w, h, img: new ImageData(w, h) };
    }
    gl.bindFramebuffer(gl.FRAMEBUFFER, p.fb);
    gl.viewport(0, 0, w, h);
    gl.useProgram(e.show.prog);
    e.bindStore(e.show);
    gl.uniform1f(e.show.u.u_layer, layer);
    gl.uniform1i(e.show.u.u_noFlip, 1); // (row 0 = the top of the picture: as ImageData)
    drawQuad(gl);
    gl.uniform1i(e.show.u.u_noFlip, 0);
    gl.readPixels(0, 0, w, h, gl.RGBA, gl.UNSIGNED_BYTE, p.img.data);
    p.cx.putImageData(p.img, 0, 0);
    this.mode.setPicture(p.cv);
    this.picIndex = index;
    this.stats.pictures++;
  }

  // ASCII frame index into the target that bind() binds.
  draw(index, bind, own = false) {
    const e = this.e, gl = e.gl;
    if (!own) this.load(e.settings.ascii);
    if (this.still) this.mode.setPicture(this.still);
    else this.framePicture(index);
    const T = this.times;
    const t = T && T.length ? T[Math.min(Math.max(0, index), T.length - 1)] : index / 30;
    bind();
    GLPaint.setOutput(gl.getParameter(gl.FRAMEBUFFER_BINDING));
    try {
      if (!this.mode.paint(e.canvas, t)) {
        gl.clearColor(0, 0, 0, 1);
        gl.clear(gl.COLOR_BUFFER_BIT);
      }
    } finally {
      GLPaint.setOutput(null);
      // (neoascii's painter leaves its own state: the engine's again)
      gl.bindVertexArray(e.vao);
      gl.pixelStorei(gl.UNPACK_ALIGNMENT, 4);
      gl.disable(gl.BLEND);
    }
    this.stats.paints++;
  }

  // Thumbnails of ASCII looks (the Presets tab): each look (an ASCII settings object) drawn at the
  // preview size on frame index (or the still), the middle w:h of it scaled down. RGBA rows, top first.
  thumbs(looks, index, w, h) {
    const e = this.e, gl = e.gl;
    const W = e.canvas.width, H = e.canvas.height;
    const mk = (tw, th) => {
      const tex = gl.createTexture();
      gl.bindTexture(gl.TEXTURE_2D, tex);
      gl.texStorage2D(gl.TEXTURE_2D, 1, gl.RGBA8, tw, th);
      const fb = gl.createFramebuffer();
      gl.bindFramebuffer(gl.FRAMEBUFFER, fb);
      gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, tex, 0);
      return { tex, fb };
    };
    const big = mk(W, H), small = mk(w, h);
    // The middle of the picture at the shape of the thumbnail.
    let sw = W, sh = Math.round((W * h) / w);
    if (sh > H) {
      sh = H;
      sw = Math.round((H * w) / h);
    }
    const sx = (W - sw) >> 1, sy = (H - sh) >> 1;
    const out = [];
    const px = new Uint8Array(w * h * 4);
    try {
      for (const a of looks) {
        this.load(a);
        this.draw(index, () => {
          gl.bindFramebuffer(gl.FRAMEBUFFER, big.fb);
          gl.viewport(0, 0, W, H);
        }, true);
        gl.bindFramebuffer(gl.READ_FRAMEBUFFER, big.fb);
        gl.bindFramebuffer(gl.DRAW_FRAMEBUFFER, small.fb);
        gl.blitFramebuffer(sx, sy, sx + sw, sy + sh, 0, 0, w, h, gl.COLOR_BUFFER_BIT, gl.LINEAR);
        gl.bindFramebuffer(gl.FRAMEBUFFER, small.fb);
        gl.readPixels(0, 0, w, h, gl.RGBA, gl.UNSIGNED_BYTE, px);
        // (GL rows are bottom first)
        const img = new Uint8ClampedArray(w * h * 4), row = w * 4;
        for (let y = 0; y < h; y++) img.set(px.subarray((h - 1 - y) * row, (h - y) * row), y * row);
        out.push(img);
      }
    } finally {
      gl.bindFramebuffer(gl.FRAMEBUFFER, null);
      for (const t of [big, small]) {
        gl.deleteTexture(t.tex);
        gl.deleteFramebuffer(t.fb);
      }
      this.stats.paints -= looks.length; // (not frames of the preview)
    }
    return out;
  }

  free() {
    const gl = this.e.gl;
    this.stillStored = false; // (a new store)
    if (this.pic) {
      gl.deleteTexture(this.pic.tex);
      gl.deleteFramebuffer(this.pic.fb);
      this.pic = null;
    }
    this.picIndex = -1;
  }
}
