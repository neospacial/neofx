// The GPU engine (plan §5.1, §6.3, §6.4). It owns the WebGL2 context of the preview canvas and the
// frame store. It runs in the GPU worker (OffscreenCanvas), or on the main thread as the fallback.
//
// handle(msg) -> a reply object (or null). Messages:
//   { cmd: 'configure', width, height, rotation, budget, failAlloc } -> { cmd: 'configured', n, budget, bytes }
//   { cmd: 'upload', index, frame, show, grab } put the frame into the store; show: render it; grab
//                                          { timestamp, duration }: also a VideoFrame of the canvas (export)
//                                                                                          -> { cmd: 'uploaded', index, frame? }
//   { cmd: 'exporting', on }               the export runs (no preview GPU-time limit)
//   { cmd: 'render', index }               render frame index (the view of the settings)    -> { cmd: 'rendered', index }
//   { cmd: 'render', index, delay }        tests: the stored frame index - delay            -> { cmd: 'rendered', index }
//   { cmd: 'settings', settings }          the effect settings; renders the last frame again -> { cmd: 'rendered' }
//   { cmd: 'read' }                        render again and read the canvas (tests)         -> { cmd: 'pixels', width, height, pixels }
//   { cmd: 'mapImage', bitmap }                       custom map: an image (luma)        -> { cmd: 'map', w, h, count }
//   { cmd: 'mapVideoBegin', width, height, count }    custom map: a video of count frames -> { cmd: 'map', ... }
//   { cmd: 'mapVideoFrame', i, frame, rotation }      one frame of it                     -> { cmd: 'map', ... }
//   { cmd: 'mapClear' }
//   { cmd: 'thumbs', maps, t, width, height }  map thumbnails (luma bytes)                -> { cmd: 'thumbs', images }
//   { cmd: 'slitFrame', index, frame, store }  analysis pass: the slit history row of a frame (store: the
//                                          frame also goes into the frame store, which holds the full video) -> { cmd: 'slit', filled, rows }
//   { cmd: 'slitRebuild' }                 the history of the current line without a decode:
//                                          from the store (when it holds every frame) or the cache of histories
//                                          -> { cmd: 'slit', filled, rows, done, complete }
//   { cmd: 'slitStatus' }                                                                   -> { cmd: 'slit', filled, rows }
//   { cmd: 'caps' }                                                                         -> { cmd: 'caps', ... }

import { createContext, program, texParams, drawQuad } from './gl.js';
import { layerCount, frameBytes } from './store.js';
import { MapGen } from './mapgen.js';
import { isDynamic } from '../maps/builtin.js';
import { curveTable, CURVE_PRESETS } from '../maps/curve.js';
import { BLEND_INDEX, DECAY_INDEX, hexRgb, splitUniforms } from './blend.js';
import { Slit } from './slit.js';
import { MoshFx, PREROLL } from './moshfx.js';
import { Post, postOn } from './post.js';
import { Sound, soundMax } from './sound.js';
import { AsciiDraw } from './asciifx.js';

const QUAD_VERT = "@GLSL:gpu/glsl/quad.vert";
const UPLOAD_FRAG = "@GLSL:gpu/glsl/upload.frag";
const STORE_GLSL = "@GLSL:gpu/glsl/store.glsl";
const SHOW_FRAG = "@GLSL:gpu/glsl/show.frag";
const TIMEMAP_FRAG = "@GLSL:gpu/glsl/timemap.frag";
const COMPOSITE_GLSL = "@GLSL:gpu/glsl/composite.glsl";
const AGE_GLSL = "@GLSL:gpu/glsl/age.glsl";
const COMPTEST_FRAG = "@GLSL:gpu/glsl/comptest.frag";
const HEAD = '#version 300 es\nprecision highp float;\nprecision highp int;\n';
const VIEWS = { result: 0, original: 1, map: 2 };


function renderer(gl) {
  try {
    const dbg = gl.getExtension('WEBGL_debug_renderer_info');
    return String(dbg ? gl.getParameter(dbg.UNMASKED_RENDERER_WEBGL) : gl.getParameter(gl.RENDERER));
  } catch {
    return '';
  }
}

export class Engine {
  constructor(canvas) {
    this.canvas = canvas;
    const gl = (this.gl = createContext(canvas));
    this.caps = {
      maxLayers: gl.getParameter(gl.MAX_ARRAY_TEXTURE_LAYERS),
      maxTexture: gl.getParameter(gl.MAX_TEXTURE_SIZE),
      floatTargets: !!gl.getExtension('EXT_color_buffer_float'),
      renderer: renderer(gl),
    };
    this.upload = program(gl, QUAD_VERT, UPLOAD_FRAG);
    this.show = program(gl, QUAD_VERT, `#version 300 es\nprecision highp float;\n${STORE_GLSL}\n${SHOW_FRAG}`);
    this.timemap = program(gl, QUAD_VERT, `${HEAD}${STORE_GLSL}\n${COMPOSITE_GLSL}\n${AGE_GLSL}\n${TIMEMAP_FRAG}`);
    this.comptest = null; // made on the first test call
    this.decayTex = gl.createTexture();
    this.decayKey = '';
    this.mapgen = new MapGen(this);
    this.slit = new Slit(this);
    this.mosh = new MoshFx(this);
    this.post = new Post(this);
    this.sound = new Sound();
    this.ascii = null; // ASCII mode (made on its first use)
    this.baseSettings = null; // while a frame is drawn with the sound links: the settings without them
    this.mapTex = null;
    this.mapKey = '';
    this.layersTex = null;
    this.settings = null;
    this.vao = gl.createVertexArray();
    gl.bindVertexArray(this.vao);
    this.src = null; // the frames of the store (immutable storage, made for each frame size)
    this.srcKey = '';
    this.src2 = gl.createTexture(); // other pictures (map images and videos): any size
    this.fb = gl.createFramebuffer();
    this.storeY = this.storeC = null;
    this.n = 0;
    this.layerFrame = null; // the frame index in each layer, -1 = empty
    this.last = { index: -1, delay: undefined };
    this.lost = false;
    this.depthCap = Infinity; // Loop pixels (Time Map): the loop length − 1
    this.loop = null; // Loop pixels (Slit Scan): { a, L }
    this.one = new Int32Array(1); // scratch arrays (no new array for each frame)
    this.tintFlat = new Float32Array(12);
    this.mapJson = { map: null, text: '' };
    canvas.addEventListener('webglcontextlost', (e) => {
      e.preventDefault();
      this.lost = true;
      if (this.onLost) this.onLost();
    });
  }

  // A message as it comes in (before the ones in front of it are done): the draws are counted, so that a
  // draw that waited (a checkpoint of the mosh being decompressed) and has a newer one behind it does
  // not draw.
  stamp(m) {
    if (m.cmd === 'render' || m.cmd === 'settings') m.drawSeq = this.drawSeq = (this.drawSeq || 0) + 1;
  }

  // A message, async: the messages are run one after the other (the GPU worker and the main thread
  // chain them through one promise), and a seek of the mosh first decompresses its checkpoint.
  async run(m) {
    if (this.mosh && this.settings && this.n && !['configure', 'caps', 'moshClear', 'moshPackets'].includes(m.cmd)) {
      let t = m.cmd === 'render' || (m.cmd === 'upload' && m.show) ? m.index : this.last.index;
      // Echo: the draw runs in from an earlier frame; the mosh is made from there.
      if (t >= 0 && m.delay === undefined && postOn(m.cmd === 'settings' ? m.settings : this.settings)) {
        const keep = this.settings;
        if (m.cmd === 'settings') this.settings = m.settings;
        try {
          t = this.post.runInFrom(t);
        } finally {
          this.settings = keep;
        }
      }
      const p = t >= 0 && m.delay === undefined && this.moshActive(m.cmd === 'settings' ? m.settings : this.settings) ? this.mosh.prepare(t) : null;
      if (p) {
        await p;
        if (m.drawSeq && m.drawSeq !== this.drawSeq) {
          // A newer draw is behind this one: no draw (the settings are kept).
          if (m.cmd === 'settings') this.settings = m.settings;
          return { cmd: 'rendered', index: m.cmd === 'render' ? m.index : this.last.index, skipped: true };
        }
      }
    }
    return this.handle(m);
  }

  // The mosh makes the picture with these settings.
  moshActive(s) {
    if (!s) return false;
    if (s.mode === 'slitscan') return !!(s.slitscan.mosh && s.slitscan.time && this.slit.active());
    return s.mode === 'timemap' && !!s.timemap.mosh;
  }

  // Time Map: the store index of the last frame; −1 with Loop pixels (the store indices go on into the
  // next pass: the frames after the end are the start of the loop).
  get endIndex() {
    return this.depthCap !== Infinity ? -1 : Math.max(0, (this.frameCount || 1) - 1);
  }

  // The frame store holds frame f (frames before 0 and after the last are black: there).
  hasFrame(f) {
    return f < 0 || (this.endIndex >= 0 && f > this.endIndex) || this.clock || (this.layerFrame && this.n > 0 && this.layerFrame[f % this.n] === f); // (a clock: no frames, all there)
  }

  // The store holds the frames that the mode's draws of frames a .. b read.
  readsStored(a, b) {
    const [back, ahead] = this.framesNeed();
    return this.storedRange(a - back, b + ahead);
  }

  // The store holds every frame of a .. b.
  storedRange(a, b) {
    for (let f = Math.max(0, a); f <= b; f++) if (!this.hasFrame(f)) return false;
    return true;
  }

  // The frames that the mode's draw of frame t reads from the store: [back, ahead] (t − back .. t +
  // ahead). Time Map: the delay looks ahead (t + d); the Motion map reads frames before t.
  framesNeed() {
    const s = this.settings;
    if (!s || s.mode !== 'timemap') return [0, 0];
    const motion = this.motionBack();
    return [motion, Math.min(Math.ceil(soundMax(s, 'timemap.maxDelay')), this.aheadMax())];
  }

  // Time Map, the Motion map: the frames before t that the map reads.
  motionBack() {
    const M = this.settings && this.settings.map;
    return M && this.settings.mode === 'timemap' && M.source === 'builtin' && M.type === 'motion' ? M.params.motion.frames + 1 : 0;
  }

  // The largest look-ahead the store can hold: the store (or the loop) less the Motion map's frames.
  aheadMax() {
    return Math.max(0, Math.min(this.n - 1, this.depthCap) - this.motionBack());
  }

  handle(m) {
    if (m.cmd === 'caps') return { cmd: 'caps', ...this.caps };
    if (m.cmd === 'configure') return this.configure(m);
    if (m.cmd === 'upload') {
      if (m.frame) this.put(m.index, m.frame); // (none: a clock, an audio file or a still in ASCII mode)
      // (showIndex: another frame to draw: Time Map draws frame t after frame t + Max delay came)
      if (m.show) this.render(m.showIndex ?? m.index);
      if (m.show && m.grab) {
        // The canvas as a VideoFrame for the encoder, at once (the drawing buffer is not kept).
        const frame = new VideoFrame(this.canvas, { timestamp: m.grab.timestamp, duration: m.grab.duration, alpha: 'discard' });
        return { cmd: 'uploaded', index: m.index, frame };
      }
      return { cmd: 'uploaded', index: m.index };
    }
    if (m.cmd === 'render') {
      this.render(m.index, m.delay);
      return { cmd: 'rendered', index: m.index };
    }
    if (m.cmd === 'settings') {
      this.settings = m.settings;
      if (this.n && this.last.index >= 0) this.render(this.last.index, this.last.delay);
      return { cmd: 'rendered', index: this.last.index };
    }
    if (m.cmd === 'read') return this.read();
    if (m.cmd === 'compositeTest') return this.compositeTest(m);
    if (m.cmd === 'slitFrame') {
      // When the store holds the full video, the frames of the pass go into it: a later line
      // is made from the store, with no new decode of the video.
      if (m.store && this.n >= this.frameCount) this.put(m.index, m.frame);
      else this.slit.analysisFrame(m.index, m.frame);
      return this.slitStatus();
    }
    if (m.cmd === 'slitRebuild') return this.slitRebuild();
    if (m.cmd === 'slitStatus') return this.slitStatus();
    if (m.cmd === 'slitSave') return { cmd: 'slitSaved', ...(this.slit.save() || {}) };
    if (m.cmd === 'slitLoad') return this.rerender({ cmd: 'slitLoaded', ok: this.slit.load(m), ...this.slitStatus() });
    if (m.cmd === 'exporting') {
      this.exporting = !!m.on;
      return { cmd: 'exporting', on: this.exporting };
    }
    if (m.cmd === 'wrap') {
      // Perfect loop on / off (m.cap: the largest delay, the loop length − 1). forget: the store
      // indices change meaning: the store is empty for the shaders.
      this.depthCap = m.cap ?? Infinity;
      // Slit Scan: the loop [a, a + L − 1] (Loop pixels), or null.
      this.loop = m.loop && m.loop[1] > 0 ? { a: m.loop[0], L: m.loop[1] } : null;
      if (this.n && this.last.index >= 0 && !m.forget) this.render(this.last.index, this.last.delay);
      if (m.forget && this.layerFrame) {
        this.post.forget();
        this.layerFrame.fill(-1);
        const gl = this.gl;
        gl.bindTexture(gl.TEXTURE_2D, this.layersTex);
        gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, this.n, 1, gl.RED_INTEGER, gl.INT, this.layerFrame);
        this.last = { index: -1, delay: undefined };
      }
      return { cmd: 'wrap' };
    }
    if (m.cmd === 'alive') return { cmd: 'alive', lost: this.lost || this.gl.isContextLost() };
    if (m.cmd === 'loseContext') {
      // Tests: a GPU reset.
      const ext = this.gl.getExtension('WEBGL_lose_context');
      if (ext) ext.loseContext();
      return { cmd: 'lost', ok: !!ext };
    }
    if (m.cmd === 'mapImage') {
      const b = m.bitmap;
      const s = Math.min(1, 2048 / Math.max(b.width, b.height));
      const c = this.mapgen.beginCustom(Math.max(1, Math.round(b.width * s)), Math.max(1, Math.round(b.height * s)), 1);
      this.mapgen.putCustom(0, b, 0);
      b.close();
      return this.mapChanged(c);
    }
    if (m.cmd === 'mapVideoBegin') return this.mapChanged(this.mapgen.beginCustom(m.width, m.height, m.count));
    if (m.cmd === 'mapVideoFrame') {
      try {
        this.mapgen.putCustom(m.i, m.frame, m.rotation);
      } finally {
        m.frame.close();
      }
      return this.mapChanged(this.mapgen.custom);
    }
    if (m.cmd === 'mapClear') {
      this.mapgen.clearCustom();
      return this.mapChanged(null);
    }
    if (m.cmd === 'moshPackets') return this.mosh.setPackets(m);
    if (m.cmd === 'moshClear') return (m.forget ? this.mosh.forget() : this.mosh.clear(), { cmd: 'mosh' });
    if (m.cmd === 'moshStatus') return { cmd: 'mosh', ...this.mosh.status() };
    if (m.cmd === 'postStats') return { cmd: 'post', ...this.post.stats };
    if (m.cmd === 'sound') {
      // The sound table (sound-driven controls) and the time of each frame; null: no sound.
      this.sound.set(m);
      return this.rerender({ cmd: 'sound', on: !!this.sound.T });
    }
    if (m.cmd === 'asciiSources') {
      this.asciiDraw().sources(m);
      this.post.forget();
      return this.rerender({ cmd: 'ascii' });
    }
    if (m.cmd === 'asciiPicture') {
      this.asciiDraw().picture(m.bitmap);
      this.post.forget();
      return this.rerender({ cmd: 'ascii' });
    }
    if (m.cmd === 'asciiStats') return { cmd: 'ascii', ...(this.ascii ? this.ascii.stats : {}) };
    if (m.cmd === 'soundAt') {
      // Tests: the settings of frame m.index with the sound links.
      return { cmd: 'soundAt', settings: this.sound.apply(this.settings, m.index) };
    }
    if (m.cmd === 'moshHash') return { cmd: 'mosh', ...this.mosh.hash() };
    if (m.cmd === 'moshConfig') {
      // Tests: the checkpoint limit (bytes).
      if (m.cpLimit) this.mosh.cpLimit = m.cpLimit;
      this.mosh.trimCps();
      return { cmd: 'mosh', ...this.mosh.status() };
    }
    if (m.cmd === 'thumbs') return { cmd: 'thumbs', images: this.mapgen.thumbs(m.maps, m.t, m.width, m.height) };
    // Thumbnails of ASCII looks on the frame shown (the Presets tab of ASCII).
    if (m.cmd === 'asciiThumbs') return { cmd: 'thumbs', images: this.asciiDraw().thumbs(m.looks, this.last.index, m.width, m.height) };
    return null;
  }

  // Make the store for the working size. The budget halves until the allocation works (plan §6.4).
  configure(m) {
    const gl = this.gl;
    const { width: w, height: h } = m;
    this.w = w;
    this.h = h;
    this.rot = m.rotation || 0;
    this.clock = !!m.clock; // an audio file or a still (ASCII): no video frames
    this.canvas.width = w;
    this.canvas.height = h;
    let budget = m.budget;
    let fails = m.failAlloc || 0; // tests: act as if the first allocations ran out of memory
    for (;;) {
      this.free();
      const n = layerCount(budget, this.caps.maxLayers, w, h);
      while (gl.getError() !== gl.NO_ERROR) { /* clear old errors */ }
      this.storeY = gl.createTexture();
      gl.bindTexture(gl.TEXTURE_2D_ARRAY, this.storeY);
      gl.texStorage3D(gl.TEXTURE_2D_ARRAY, 1, gl.R8, w, h, n);
      texParams(gl, gl.TEXTURE_2D_ARRAY);
      this.storeC = gl.createTexture();
      gl.bindTexture(gl.TEXTURE_2D_ARRAY, this.storeC);
      gl.texStorage3D(gl.TEXTURE_2D_ARRAY, 1, gl.RG8, w / 2, h / 2, n);
      texParams(gl, gl.TEXTURE_2D_ARRAY);
      // Touch the last layer, so that the driver must commit the memory now.
      this.n = n;
      this.clearLayer(n - 1);
      const err = gl.getError();
      const failed = fails > 0 || err === gl.OUT_OF_MEMORY || gl.isContextLost();
      if (!failed) break;
      fails--;
      if (n === 1 || gl.isContextLost()) {
        if (gl.isContextLost()) throw new Error('The GPU context was lost.');
        break;
      }
      budget = Math.floor(budget / 2);
    }
    this.layerFrame = new Int32Array(this.n).fill(-1);
    this.last = { index: -1, delay: undefined };
    // The frame index of each layer, for the shaders (R32I, N x 1).
    if (this.layersTex) gl.deleteTexture(this.layersTex);
    this.layersTex = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, this.layersTex);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.R32I, this.n, 1, 0, gl.RED_INTEGER, gl.INT, this.layerFrame);
    texParams(gl, gl.TEXTURE_2D, gl.NEAREST);
    // The map (R32F when float targets exist, so long delays keep their precision; else RGBA8).
    if (this.mapTex) gl.deleteTexture(this.mapTex);
    this.mapTex = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, this.mapTex);
    if (this.caps.floatTargets) gl.texStorage2D(gl.TEXTURE_2D, 1, gl.R32F, w, h);
    else gl.texStorage2D(gl.TEXTURE_2D, 1, gl.RGBA8, w, h);
    texParams(gl, gl.TEXTURE_2D, gl.NEAREST);
    this.mapKey = '';
    this.frameCount = m.frames || 1;
    this.mosh.lastT = null; // (the store is new)
    this.post.forget();
    if (this.ascii) this.ascii.free();
    this.slit.cacheBudget = Math.min(96 * 1048576, Math.floor((m.budget || 0) / 4)); // kept histories of other lines
    const slit = this.slit.configure(w, h, m.frames || 1);
    gl.viewport(0, 0, w, h);
    gl.clearColor(0, 0, 0, 1);
    gl.clear(gl.COLOR_BUFFER_BIT);
    return { cmd: 'configured', n: this.n, budget, bytes: this.n * frameBytes(w, h), rows: slit.rows };
  }

  free() {
    const gl = this.gl;
    if (this.storeY) gl.deleteTexture(this.storeY);
    if (this.storeC) gl.deleteTexture(this.storeC);
    this.storeY = this.storeC = null;
  }

  target(tex, layer, w, h) {
    const gl = this.gl;
    gl.bindFramebuffer(gl.FRAMEBUFFER, this.fb);
    gl.framebufferTextureLayer(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, tex, 0, layer);
    gl.viewport(0, 0, w, h);
  }

  clearLayer(layer) {
    const gl = this.gl;
    this.target(this.storeY, layer, this.w, this.h);
    gl.clearColor(0, 0, 0, 1);
    gl.clear(gl.COLOR_BUFFER_BIT);
    this.target(this.storeC, layer, this.w / 2, this.h / 2);
    gl.clearColor(0.5, 0.5, 0, 1);
    gl.clear(gl.COLOR_BUFFER_BIT);
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
  }

  // Convert a VideoFrame (turned, scaled to the working size) to YUV in layer `layer` of the arrays
  // Y and C (plan §6.3), then close it.
  putYuv(frame, Y, C, layer) {
    const gl = this.gl;
    try {
      gl.activeTexture(gl.TEXTURE0);
      gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
      // A large source: mipmaps, so the scale down does not alias.
      const turned = this.rot % 180 !== 0;
      const fw = frame.displayWidth, fh = frame.displayHeight;
      const sw = turned ? fh : fw;
      const mip = sw > 2 * this.w;
      // The source texture is made once for each frame size (immutable storage), then each frame
      // goes into it: no new texture memory for each frame (WebKit keeps the old memory for a while,
      // and a long playback ran out of memory on iPad).
      const key = `${fw}x${fh}x${mip ? 1 : 0}`;
      if (this.srcKey !== key) {
        if (this.src) gl.deleteTexture(this.src);
        this.src = gl.createTexture();
        gl.bindTexture(gl.TEXTURE_2D, this.src);
        gl.texStorage2D(gl.TEXTURE_2D, mip ? Math.floor(Math.log2(Math.max(fw, fh))) + 1 : 1, gl.RGBA8, fw, fh);
        this.srcKey = key;
      } else gl.bindTexture(gl.TEXTURE_2D, this.src);
      gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, fw, fh, gl.RGBA, gl.UNSIGNED_BYTE, frame);
      if (mip) gl.generateMipmap(gl.TEXTURE_2D);
      texParams(gl, gl.TEXTURE_2D, gl.LINEAR, mip ? gl.LINEAR_MIPMAP_LINEAR : gl.LINEAR);
    } finally {
      frame.close();
    }
    gl.useProgram(this.upload.prog);
    gl.uniform1i(this.upload.u.u_src, 0);
    gl.uniform1i(this.upload.u.u_rot, this.rot);
    gl.uniform1i(this.upload.u.u_mode, 0);
    this.target(Y, layer, this.w, this.h);
    drawQuad(gl);
    gl.uniform1i(this.upload.u.u_mode, 1);
    this.target(C, layer, this.w / 2, this.h / 2);
    drawQuad(gl);
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
  }

  // Upload a VideoFrame into layer index mod N of the store (and its slit history row in Mode 2).
  put(index, frame) {
    const gl = this.gl;
    const layer = index % this.n;
    this.putYuv(frame, this.storeY, this.storeC, layer);
    this.layerFrame[layer] = index;
    if (this.settings && isDynamic(this.settings.map)) this.mapKey = ''; // self / motion read the store
    gl.bindTexture(gl.TEXTURE_2D, this.layersTex);
    this.one[0] = index;
    gl.texSubImage2D(gl.TEXTURE_2D, 0, layer, 0, 1, 1, gl.RED_INTEGER, gl.INT, this.one);
    if (this.slit.active()) {
      this.slit.update();
      this.slit.writeRow(index, this.storeY, this.storeC, layer);
    }
  }

  // Every frame of the video is in the store (at its own layer).
  allStored() {
    const F = this.frameCount || 0;
    if (!F || this.n < F) return false;
    for (let t = 0; t < F; t++) if (this.layerFrame[t] !== t) return false;
    return true;
  }

  // The history of the current line without a decode (see the message list): from the store, when it
  // holds the video, or the cache of the slit.
  slitRebuild() {
    const done = true;
    let complete = false;
    if (this.slit.active()) {
      this.slit.update();
      complete = this.slit.filled() >= Math.min(this.frameCount, this.slit.H);
    }
    if (done) this.rerender(null);
    return { ...this.slitStatus(), done, complete };
  }

  slitStatus() {
    return { cmd: 'slit', filled: this.slit.filled(), rows: this.slit.H };
  }

  // Render the last frame again, then give the reply.
  rerender(reply) {
    if (this.n && this.last.index >= 0) this.render(this.last.index, this.last.delay);
    return reply;
  }

  // The luma of a picture (ImageBitmap or VideoFrame), turned, into layer i (w x h) of an R8 array.
  lumaInto(tex, i, w, h, source, rotation) {
    const gl = this.gl;
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, this.src2);
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, gl.RGBA, gl.UNSIGNED_BYTE, source);
    gl.generateMipmap(gl.TEXTURE_2D);
    texParams(gl, gl.TEXTURE_2D, gl.LINEAR, gl.LINEAR_MIPMAP_LINEAR);
    gl.useProgram(this.upload.prog);
    gl.uniform1i(this.upload.u.u_src, 0);
    gl.uniform1i(this.upload.u.u_rot, rotation || 0);
    gl.uniform1i(this.upload.u.u_mode, 0);
    this.target(tex, i, w, h);
    drawQuad(gl);
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
  }

  mapChanged(c) {
    this.mapKey = '';
    return { cmd: 'map', ...(c ? { w: c.w, h: c.h, count: c.count, layers: c.layers } : { count: 0 }) };
  }

  // The map of frame t: rendered again when its settings change, and for each frame when it is
  // dynamic (animation, self, motion, video map).
  updateMap(t) {
    if (!this.settings) return;
    const map = this.settings.map;
    // The text of the map settings is made once for each settings object (not for each frame).
    const mj = this.mapJson;
    if (mj.map !== map) {
      mj.map = map;
      mj.text = JSON.stringify(map);
    }
    const key = mj.text + (isDynamic(map) ? `@${t}` : '');
    if (key === this.mapKey) return;
    this.mapgen.run(map, t, this.mapTex, this.w, this.h);
    this.mapKey = key;
  }

  // The layer of frame t, or -1 when it is not in the store (or t < 0).
  layerOf(t) {
    if (t < 0 || !this.n) return -1;
    const l = t % this.n;
    return this.layerFrame[l] === t ? l : -1;
  }

  bindStore(prog) {
    const gl = this.gl;
    gl.activeTexture(gl.TEXTURE1);
    gl.bindTexture(gl.TEXTURE_2D_ARRAY, this.storeY);
    gl.activeTexture(gl.TEXTURE2);
    gl.bindTexture(gl.TEXTURE_2D_ARRAY, this.storeC);
    gl.uniform1i(prog.u.u_storeY, 1);
    gl.uniform1i(prog.u.u_storeC, 2);
  }

  // The store layer of the source picture of frame index (Original and Split views): a still (ASCII)
  // is in layer 0; an audio file alone has none (-1: black).
  originalLayer(index) {
    if (this.clock) return this.ascii && this.ascii.still && this.ascii.stillStored ? 0 : -1;
    return this.layerOf(index);
  }

  asciiDraw() {
    if (!this.ascii) this.ascii = new AsciiDraw(this);
    return this.ascii;
  }

  // Render frame index to the canvas. delay (tests): show the stored frame index - delay.
  render(index, delay) {
    const gl = this.gl;
    // The Map view is Time Map's: ASCII shows its picture there.
    if (delay === undefined && this.settings && this.settings.mode === 'ascii' && this.settings.view === 'map') {
      const saved = this.settings;
      this.settings = { ...saved, view: 'result' };
      try {
        this.render(index);
      } finally {
        this.settings = saved;
      }
      return;
    }
    // Split view (plan §12.2): the result, and the original on the left of the divider.
    if (delay === undefined && this.settings && this.settings.view === 'split') {
      const saved = this.settings;
      this.settings = { ...saved, view: 'result' };
      try {
        this.render(index);
      } finally {
        this.settings = saved;
      }
      this.last = { index, delay };
      const x = Math.round(Math.min(1, Math.max(0, saved.splitPos ?? 0.5)) * this.w);
      gl.enable(gl.SCISSOR_TEST);
      gl.scissor(0, 0, x, this.h);
      gl.useProgram(this.show.prog);
      this.bindStore(this.show);
      gl.uniform1f(this.show.u.u_layer, this.originalLayer(index));
      drawQuad(gl);
      gl.disable(gl.SCISSOR_TEST);
      return;
    }
    this.last = { index, delay };
    const s0 = this.settings;
    if (delay !== undefined || !s0) this.updateMap(index);
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    gl.viewport(0, 0, this.w, this.h);
    if (delay !== undefined || !this.settings) {
      gl.useProgram(this.show.prog);
      this.bindStore(this.show);
      gl.uniform1f(this.show.u.u_layer, this.layerOf(index - (delay || 0)));
      drawQuad(gl);
      return;
    }
    const s = this.settings;
    // ASCII, the Original view: the source frame (or the still).
    if (s.mode === 'ascii' && s.view === 'original') {
      gl.useProgram(this.show.prog);
      this.bindStore(this.show);
      gl.uniform1f(this.show.u.u_layer, this.originalLayer(index));
      drawQuad(gl);
      return;
    }
    // The FX stage (Echo, Difference: plan neofx-plan-submodes.md §2), in the Result view.
    if (s.view !== 'original' && s.view !== 'map' && postOn(s)) {
      this.post.frame(index, (f, bind) => this.drawMode(f, bind));
      return;
    }
    this.atFrame(index, () => this.drawMode(index, () => {
      gl.bindFramebuffer(gl.FRAMEBUFFER, null);
      gl.viewport(0, 0, this.w, this.h);
    }));
  }

  // Run fn with the settings of frame f (the sound links applied; plan neofx-plan-submodes.md §6).
  atFrame(f, fn) {
    const base = this.settings;
    const eff = this.sound.apply(base, f);
    if (eff === base) return fn();
    this.baseSettings = base;
    this.settings = eff;
    try {
      return fn();
    } finally {
      this.settings = base;
      this.baseSettings = null;
    }
  }

  // The mode's picture of frame index; bind() binds the target (after the mosh, which draws into its
  // own targets).
  drawMode(index, bind) {
    const s = this.settings;
    if (s.mode === 'ascii') {
      this.asciiDraw().draw(index, bind);
      return;
    }
    if (s.mode === 'slitscan') {
      const sl = s.slitscan;
      const mosh = sl.mosh && sl.time && this.slit.active() && this.moshSlit(index);
      bind();
      this.slit.render(index, mosh ? 3 : 0);
      return;
    }
    this.updateMap(index);
    // Mosh on: the moshed picture of this frame first (it draws into its own targets).
    const mosh = s.timemap.mosh && this.moshTimemap(index);
    if (mosh) this.updateMap(index); // (the mosh drew other frames' maps)
    bind();
    this.drawTimemap(index, false, mosh);
  }

  // The Time Map of frame index into the bound target. raw: the plain effect only (for the mosh).
  // mosh: the delayed pixels are the moshed picture.
  drawTimemap(index, raw, mosh) {
    const gl = this.gl;
    const s = this.settings;
    const p = this.timemap;
    gl.useProgram(p.prog);
    this.bindStore(p);
    gl.uniform1i(p.u.u_raw, raw ? 1 : 0);
    gl.uniform1i(p.u.u_mosh, mosh ? 1 : 0);
    gl.activeTexture(gl.TEXTURE10);
    gl.bindTexture(gl.TEXTURE_2D, this.mosh.tex ? this.mosh.tex.out : this.emptyTex());
    gl.uniform1i(p.u.u_moshTex, 10);
    gl.activeTexture(gl.TEXTURE3);
    gl.bindTexture(gl.TEXTURE_2D, this.mapTex);
    gl.activeTexture(gl.TEXTURE4);
    gl.bindTexture(gl.TEXTURE_2D, this.layersTex);
    gl.uniform1i(p.u.u_map, 3);
    gl.uniform1i(p.u.u_layers, 4);
    gl.uniform1i(p.u.u_n, this.n);
    gl.uniform1i(p.u.u_t, index);
    gl.uniform1i(p.u.u_end, this.endIndex);
    // The moshed picture: delays up to the video length (the P-frames, not the store); the plain
    // effect (and Refresh toward it): what the store holds.
    const max = mosh ? this.moshMaxDelay() : Math.min(s.timemap.maxDelay, this.aheadMax());
    gl.uniform1f(p.u.u_max, max);
    gl.uniform1i(p.u.u_steps, s.timemap.steps);
    gl.uniform1i(p.u.u_blend, s.timemap.blend ? 1 : 0);
    gl.uniform1i(p.u.u_view, VIEWS[s.view] ?? 0);
    splitUniforms(gl, p, s);
    this.compositeUniforms(p, s, max);
    const L = s.look;
    const a = (L.offsetAngle * Math.PI) / 180;
    gl.uniform2f(p.u.u_shift, (L.offset * Math.cos(a)) / this.w, (L.offset * Math.sin(a)) / this.h);
    drawQuad(gl);
  }

  // A 1 x 1 texture for samplers that are not used.
  emptyTex() {
    if (!this.empty1) {
      const gl = this.gl;
      this.empty1 = gl.createTexture();
      gl.bindTexture(gl.TEXTURE_2D, this.empty1);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, 1, 1, 0, gl.RGBA, gl.UNSIGNED_BYTE, new Uint8Array(4));
    }
    return this.empty1;
  }

  // The settings that change the moshed Time Map picture (not the view, the composite or the look).
  moshKeyTimemap() {
    const s = this.baseSettings || this.settings; // (the sound links move values each frame: not a new state)
    const M = s.mosh || {};
    return JSON.stringify([s.map, s.timemap.maxDelay, s.timemap.steps, s.timemap.blend, s.look.offset, s.look.offsetAngle, M.refresh, this.n, this.w, this.h]);
  }

  // The Max delay of the moshed Time Map: up to the length of the video (the blocks take the P-frames of
  // the mosh analysis, which has every frame; the frame store is only for the plain effect).
  moshMaxDelay() {
    return Math.max(0, Math.min(this.settings.timemap.maxDelay, (this.frameCount || 1) - 1));
  }

  // The moshed Time Map of frame index in mosh.tex.out. False when there are no packets yet.
  moshTimemap(index) {
    const s = this.settings;
    const mf = this.mosh;
    const maxDelay = this.moshMaxDelay();
    const motion = this.motionBack();
    return mf.ensure(index, {
      key: this.moshKeyTimemap(),
      span: maxDelay,
      last: this.endIndex,
      need: motion,
      ahead: Math.min(s.timemap.maxDelay, this.aheadMax()),
      has: (f) => this.hasFrame(f),
      refresh: (s.mosh && s.mosh.refresh) || 0,
      draw: (t, tex, w, h) => {
        this.updateMap(t);
        mf.target(tex, w, h);
        this.drawTimemap(t, true, false);
      },
      step: (t) => {
        const d = mf.blockDelays(t, maxDelay, s.timemap.steps);
        mf.stepTimemap(t, d, (j, tex, w, h) => {
          this.updateMap(j);
          mf.target(tex, w, h);
          this.drawTimemap(j, true, false);
        });
      },
    });
  }

  // The Mosh trail of frame index in mosh.tex.out: each frame, the P-frame of the video on the trail of
  // the frame before (the picture of the mosh), then the trail moves one frame on (slitscan.frag u_mode 2,
  // with Refresh) and the result comes back as the picture of the mosh.
  moshSlit(index) {
    const s = this.settings;
    const sl = s.slitscan;
    const mf = this.mosh;
    const refresh = (s.mosh && s.mosh.refresh) || 0;
    const b = (this.baseSettings || s).slitscan; // (the sound links move values each frame: not a new state)
    const key = JSON.stringify([b.x, b.y, b.angle, b.flip, b.width, b.rateType, b.rate, b.rateEnd, b.curve, b.maxAge, b.sampling, b.warp, refresh, this.n, this.w, this.h]);
    return mf.ensure(index, {
      key,
      need: 0,
      has: (f) => this.hasFrame(f),
      refresh: 0, // (in the step pass)
      draw: (t, tex, w, h) => {
        mf.target(tex, w, h);
        this.slit.render(t, 1);
      },
      step: (t) => {
        mf.stepAll(t);
        mf.upload();
        mf.target(mf.tex.trail, mf.w, mf.h);
        this.slit.render(t, 2, refresh);
        mf.packInto(mf.tex.trail, null);
      },
    });
  }

  // The uniforms of composite.glsl and age.glsl. maxAge: the age of "max age" (Mode 1: Max delay).
  compositeUniforms(p, s, maxAge) {
    const gl = this.gl;
    const C = s.composite, L = s.look;
    gl.uniform1i(p.u.u_comp, C.mode === 'blend' ? 1 : 0);
    gl.uniform1i(p.u.u_blendMode, BLEND_INDEX[C.blend] ?? 0);
    gl.uniform1i(p.u.u_linear, C.linear ? 1 : 0);
    gl.uniform1f(p.u.u_opacity, C.opacity);
    gl.uniform1i(p.u.u_decay, DECAY_INDEX[C.decay] ?? 0);
    gl.uniform1f(p.u.u_decayLen, C.decayLength > 0 ? C.decayLength : Math.max(1, maxAge));
    gl.uniform1f(p.u.u_maxAge, Math.max(1, maxAge));
    if (C.decay === 'curve') {
      const key = JSON.stringify(C.decayCurve);
      if (key !== this.decayKey) {
        this.decayKey = key;
        const pts = Array.isArray(C.decayCurve) ? C.decayCurve : CURVE_PRESETS[C.decayCurve] || CURVE_PRESETS.linear;
        gl.bindTexture(gl.TEXTURE_2D, this.decayTex);
        gl.texImage2D(gl.TEXTURE_2D, 0, gl.R8, 256, 1, 0, gl.RED, gl.UNSIGNED_BYTE, Uint8Array.from(curveTable(pts), (v) => Math.round(v * 255)));
        texParams(gl, gl.TEXTURE_2D, gl.NEAREST);
      }
    }
    gl.activeTexture(gl.TEXTURE6);
    gl.bindTexture(gl.TEXTURE_2D, this.decayTex);
    gl.uniform1i(p.u.u_decayCurve, 6);
    const tint = L.tintColors.slice(0, 4);
    gl.uniform1i(p.u.u_tintOn, L.tint && tint.length >= 2 ? 1 : 0);
    gl.uniform1i(p.u.u_tintN, Math.max(2, tint.length));
    const flat = this.tintFlat.fill(0);
    tint.forEach((h, i) => flat.set(hexRgb(h), i * 3));
    gl.uniform3fv(p.u['u_tint[0]'], flat);
    gl.uniform1f(p.u.u_tintAmount, L.tintAmount);
    gl.uniform1f(p.u.u_ageBright, L.ageBrightness);
  }

  // Tests (plan §13.2): composite n pixels. base, effect: RGBA bytes (effect alpha in .a).
  compositeTest(m) {
    const gl = this.gl;
    if (!this.comptest) this.comptest = program(gl, QUAD_VERT, `${HEAD}${COMPOSITE_GLSL}\n${COMPTEST_FRAG}`);
    const n = m.base.length / 4;
    const w = Math.min(n, 1024), h = Math.ceil(n / w);
    const tex = (data) => {
      const t = gl.createTexture();
      gl.bindTexture(gl.TEXTURE_2D, t);
      const full = new Uint8Array(w * h * 4);
      full.set(data);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, w, h, 0, gl.RGBA, gl.UNSIGNED_BYTE, full);
      texParams(gl, gl.TEXTURE_2D, gl.NEAREST);
      return t;
    };
    const tb = tex(m.base), ts = tex(m.effect);
    const out = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, out);
    gl.texStorage2D(gl.TEXTURE_2D, 1, gl.RGBA8, w, h);
    gl.bindFramebuffer(gl.FRAMEBUFFER, this.fb);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, out, 0);
    gl.viewport(0, 0, w, h);
    const p = this.comptest;
    gl.useProgram(p.prog);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, tb);
    gl.activeTexture(gl.TEXTURE1);
    gl.bindTexture(gl.TEXTURE_2D, ts);
    gl.uniform1i(p.u.u_b, 0);
    gl.uniform1i(p.u.u_s, 1);
    gl.uniform1i(p.u.u_blendMode, BLEND_INDEX[m.mode] ?? 0);
    gl.uniform1i(p.u.u_linear, m.linear ? 1 : 0);
    drawQuad(gl);
    const px = new Uint8Array(w * h * 4);
    gl.readPixels(0, 0, w, h, gl.RGBA, gl.UNSIGNED_BYTE, px);
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    for (const t of [tb, ts, out]) gl.deleteTexture(t);
    return { cmd: 'pixels', pixels: px.subarray(0, n * 4) };
  }

  read() {
    const gl = this.gl;
    this.render(this.last.index, this.last.delay);
    const pixels = new Uint8Array(this.w * this.h * 4);
    gl.readPixels(0, 0, this.w, this.h, gl.RGBA, gl.UNSIGNED_BYTE, pixels);
    return { cmd: 'pixels', width: this.w, height: this.h, pixels };
  }
}
