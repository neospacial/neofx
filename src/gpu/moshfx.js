// The moshed effects in the engine (Time Map with Mosh on; the Slit Scan Mosh trail). The P-frames of
// the video (the mosh analysis pass: the neomosh encoder at the mosh size) are applied to the picture
// of the frame before, block by block (src/mosh/splice.js), with no I-frame:
//   Time Map: each 16 x 16 block takes the P-frame of its own delayed time t − d (the map at the block
//   centre). Where the delays of the blocks differ, the motion drags the picture of one time into the
//   blocks of another: the mosh. One delay everywhere gives the plain (delayed) video.
//   Refresh r: the picture moves a share r toward the plain effect each frame (else the errors stay).
// The picture depends on all the frames before it: the frames are made in order. A step back, a
// seek, or a change of the settings starts again PREROLL frames before (from the plain effect).
//
// The state is a decoder picture (the mosh size, BT.709 limited YUV 4:2:0) on the CPU; the result goes
// to a texture for the shaders (RGBA). The plain effect comes back from the GPU as YUV (yuvpack.frag).

import { program, texParams, drawQuad } from './gl.js';
import { Decoder } from '../mosh/codec/decoder.js';
import { parsePacket, compose } from '../mosh/splice.js';

const QUAD_VERT = "@GLSL:gpu/glsl/quad.vert";
const MBMAP_FRAG = "@GLSL:gpu/glsl/mbmap.frag";
const YUVPACK_FRAG = "@GLSL:gpu/glsl/yuvpack.frag";
export const PREROLL = 30; // frames made before a frame that comes out of order
const CATCHUP = 12; // frames after the last one that are made in order (playback that dropped some)
const PARSED_BYTES = 128 * 1048576; // the parsed P-frames that are kept (about 37 KB each at 480p: a
// window of a few thousand frames; the analysis pass parses them, so the preview does not)

export class MoshFx {
  constructor(engine) {
    this.e = engine;
    const gl = (this.gl = engine.gl);
    this.mbmap = program(gl, QUAD_VERT, `#version 300 es\n${MBMAP_FRAG}`);
    this.pack = program(gl, QUAD_VERT, `#version 300 es\n${YUVPACK_FRAG}`);
    this.key = ''; // the packets: the key of the analysis
    this.pkts = [];
    this.parsed = new Map(); // frame -> records (the newest last)
    this.parsedBytes = 0;
    this.w = this.h = 0;
    this.dec = null;
    this.tex = null; // { out (RGBA, the result), raw (RGBA, the plain effect), packY, packU, packV, mb }
    this.fb = gl.createFramebuffer();
    this.lastT = null;
    this.stateKey = '';
    this.mbKey = '';
    this.stats = { steps: 0, resets: 0, ms: 0, parses: 0 };
    this.win = [0, 0]; // the frames the picture of now needs (they stay in the parsed cache first)
    this.kept = new Map(); // key -> { parsed, bytes }: the parsed P-frames of other looks (a return to one)
  }

  // Packets of an analysis pass: frames from .. from + pkts.length − 1. A new key (or size) starts again.
  setPackets(m) {
    if (m.key !== this.key || m.w !== this.w || m.h !== this.h) {
      this.park();
      this.key = m.key;
      this.pkts = [];
      const back = this.kept.get(m.key);
      this.kept.delete(m.key);
      this.parsed = back && m.w === this.w && m.h === this.h ? back.parsed : new Map();
      this.parsedBytes = back && this.parsed === back.parsed ? back.bytes : 0;
      this.lastT = null;
      if (m.w !== this.w || m.h !== this.h || !this.dec) this.alloc(m.w, m.h);
    }
    for (let i = 0; i < m.pkts.length; i++) this.pkts[m.from + i] = m.pkts[i];
    // The P-frames parsed by the analysis pass: into the cache (no parse in the preview).
    if (m.recs) for (let i = 0; i < m.recs.length; i++) if (m.recs[i] && !this.parsed.has(m.from + i)) this.keep(m.from + i, m.recs[i]);
    // The picture was made without these P-frames (the pass was not there yet): it is made again.
    if (this.lastT !== null && m.from <= this.lastT) this.lastT = null;
    this.complete = !!m.complete;
    return { cmd: 'mosh', key: this.key, count: this.pkts.length };
  }

  clear() {
    this.park();
    this.key = '';
    this.pkts = [];
    this.parsed = new Map();
    this.parsedBytes = 0;
    this.lastT = null;
  }

  // Keep the parsed P-frames of this key for a return to it (all the kept ones: half the budget).
  park() {
    if (!this.key || !this.parsed.size) return;
    this.kept.delete(this.key);
    this.kept.set(this.key, { parsed: this.parsed, bytes: this.parsedBytes });
    let total = 0;
    for (const v of this.kept.values()) total += v.bytes;
    for (const [k, v] of this.kept) {
      if (total <= PARSED_BYTES / 2) break;
      this.kept.delete(k);
      total -= v.bytes;
    }
  }

  // A new file: nothing is kept.
  forget() {
    this.kept.clear();
    this.clear();
    this.kept.clear();
  }

  alloc(w, h) {
    const gl = this.gl;
    this.w = w;
    this.h = h;
    this.mbW = w >> 4;
    this.mbH = h >> 4;
    this.dec = new Decoder(w, h);
    if (this.tex) for (const t of Object.values(this.tex)) gl.deleteTexture(t);
    const mk = (tw, th, filter) => {
      const t = gl.createTexture();
      gl.bindTexture(gl.TEXTURE_2D, t);
      gl.texStorage2D(gl.TEXTURE_2D, 1, gl.RGBA8, tw, th);
      texParams(gl, gl.TEXTURE_2D, filter);
      return t;
    };
    this.tex = {
      out: mk(w, h, gl.LINEAR), raw: mk(w, h, gl.LINEAR), trail: mk(w, h, gl.LINEAR),
      packY: mk(w / 4, h, gl.NEAREST), packU: mk(w / 8, h / 2, gl.NEAREST), packV: mk(w / 8, h / 2, gl.NEAREST),
      mb: mk(this.mbW, this.mbH, gl.NEAREST),
    };
    this.planes = { Y: new Uint8Array(w * h), U: new Uint8Array((w * h) / 4), V: new Uint8Array((w * h) / 4) };
    this.mbBytes = new Uint8Array(this.mbW * this.mbH * 4);
    this.delays = new Int32Array(this.mbW * this.mbH);
  }

  ready() {
    return !!(this.dec && this.pkts.length > 1);
  }

  // The records of the P-frame of frame s, or null (no packet yet, or not a P-frame).
  recs(s) {
    let r = this.parsed.get(s);
    if (r) {
      this.parsed.delete(s); // (the newest last)
      this.parsed.set(s, r);
      return r;
    }
    const p = this.pkts[s];
    if (!p || p.type !== 'p') return null;
    r = parsePacket(p, this.mbW, this.mbH);
    this.stats.parses++;
    this.keep(s, r);
    return r;
  }

  // A parsed P-frame into the cache. Over the budget, the frames out of the window of now go first
  // (the least recently used of them), then the least recently used.
  keep(s, r) {
    r.bytes = r.bytes || r.data.byteLength + r.kind.length * 10;
    this.parsed.set(s, r);
    this.parsedBytes += r.bytes;
    if (this.parsedBytes <= PARSED_BYTES) return;
    const [lo, hi] = this.win;
    for (const [k, v] of this.parsed) {
      if (this.parsedBytes <= PARSED_BYTES) return;
      if (k >= lo && k <= hi) continue;
      this.parsed.delete(k);
      this.parsedBytes -= v.bytes;
    }
    for (const [k, v] of this.parsed) {
      if (this.parsedBytes <= PARSED_BYTES || this.parsed.size <= 1) return;
      if (k === s) continue;
      this.parsed.delete(k);
      this.parsedBytes -= v.bytes;
    }
  }

  target(tex, w, h) {
    const gl = this.gl;
    gl.bindFramebuffer(gl.FRAMEBUFFER, this.fb);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, tex, 0);
    gl.viewport(0, 0, w, h);
  }

  // The plain effect of frame t (draw(t, tex, w, h) draws it into tex at the mosh size) into the
  // decoder picture (into = null), or into the planes (for Refresh).
  readEffect(draw, t, into) {
    const gl = this.gl;
    const w = this.w, h = this.h;
    draw(t, this.tex.raw, w, h);
    this.packInto(this.tex.raw, into);
  }

  // A picture in src (RGBA at the mosh size, its row 0 at the bottom) into the decoder picture
  // (into = null) or into the planes: YUV as the codec has it.
  packInto(src, into) {
    const gl = this.gl;
    const w = this.w, h = this.h;
    const p = this.pack;
    gl.useProgram(p.prog);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, src);
    gl.uniform1i(p.u.u_src, 0);
    gl.uniform2f(p.u.u_size, w, h);
    const D = into || this.dec;
    for (const [plane, tex, tw, th, arr] of [[0, this.tex.packY, w / 4, h, D.Y], [1, this.tex.packU, w / 8, h / 2, D.U], [2, this.tex.packV, w / 8, h / 2, D.V]]) {
      this.target(tex, tw, th);
      gl.uniform1i(p.u.u_plane, plane);
      drawQuad(gl);
      gl.readPixels(0, 0, tw, th, gl.RGBA, gl.UNSIGNED_BYTE, arr);
    }
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
  }

  // The delay of each macroblock for frame t: the map (the engine makes it for t) at the block centres.
  blockDelays(t, maxDelay, steps) {
    const e = this.e, gl = this.gl;
    e.updateMap(t);
    const key = `${e.mapKey}|${maxDelay}|${steps}`;
    if (key === this.mbKey) return this.delays;
    this.mbKey = key;
    this.target(this.tex.mb, this.mbW, this.mbH);
    const p = this.mbmap;
    gl.useProgram(p.prog);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, e.mapTex);
    gl.uniform1i(p.u.u_map, 0);
    gl.uniform2f(p.u.u_mb, this.mbW, this.mbH);
    drawQuad(gl);
    gl.readPixels(0, 0, this.mbW, this.mbH, gl.RGBA, gl.UNSIGNED_BYTE, this.mbBytes);
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    const B = this.mbBytes;
    for (let i = 0; i < this.delays.length; i++) {
      let v = (B[i * 4] + B[i * 4 + 1] / 255) / 255;
      if (steps > 1) v = Math.min(Math.floor(v * steps), steps - 1) / (steps - 1);
      this.delays[i] = Math.round(v * maxDelay);
    }
    return this.delays;
  }

  // Refresh: the picture moves a share r toward the plain effect of frame t.
  refresh(draw, t, r) {
    if (!(r > 0)) return;
    const P = this.planes, D = this.dec;
    this.readEffect(draw, t, P);
    const k = Math.round(Math.min(1, r) * 256);
    for (const c of ['Y', 'U', 'V']) {
      const a = D[c], b = P[c];
      for (let i = 0; i < a.length; i++) a[i] += ((b[i] - a[i]) * k + 128) >> 8;
    }
  }

  // The moshed picture of frame t in tex.out. o: { key (the settings that change the picture),
  // refresh, draw(t, tex, w, h) (draws the plain effect of frame t into tex, at the mosh size),
  // step(t) (one frame: the decoder picture of t − 1 -> t), span (the largest delay: the P-frames
  // t − span .. t are used) }. Returns true when it is there.
  ensure(t, o) {
    if (!this.ready()) return false;
    this.win = [t - (o.span || 0) - PREROLL - CATCHUP, t];
    const t0 = performance.now();
    const key = `${this.key}|${o.key}`;
    if (key !== this.stateKey) {
      this.stateKey = key;
      this.lastT = null;
    }
    if (this.lastT !== t) {
      let from;
      if (this.lastT !== null && t > this.lastT && t - this.lastT <= CATCHUP) from = this.lastT + 1;
      else {
        // From the plain effect, PREROLL frames before.
        const j0 = Math.max(0, t - PREROLL);
        this.readEffect(o.draw, j0, null);
        this.stats.resets++;
        from = j0 + 1;
      }
      for (let j = from; j <= t; j++) {
        o.step(j);
        this.refresh(o.draw, j, o.refresh);
        this.stats.steps++;
      }
      this.lastT = t;
      this.upload();
    }
    this.stats.ms = performance.now() - t0;
    return true;
  }

  // One frame of the Time Map: each block takes the P-frame of t − its delay. A block whose time is
  // before frame 1 (not online yet, or frame 0: the only I-frame) is the plain effect (draw).
  stepTimemap(t, delays, draw) {
    const D = this.dec;
    let early = false;
    for (let i = 0; i < delays.length && !early; i++) early = t - delays[i] < 1;
    if (early) {
      const P = this.planes;
      this.readEffect(draw, t, P);
      const W = this.w, cW = W >> 1;
      for (let i = 0; i < delays.length; i++) {
        if (t - delays[i] >= 1) continue;
        const mx = i % this.mbW, my = (i / this.mbW) | 0;
        for (let y = 0; y < 16; y++) {
          const o = (my * 16 + y) * W + mx * 16;
          D.Y.set(P.Y.subarray(o, o + 16), o);
        }
        for (let y = 0; y < 8; y++) {
          const o = (my * 8 + y) * cW + mx * 8;
          D.U.set(P.U.subarray(o, o + 8), o);
          D.V.set(P.V.subarray(o, o + 8), o);
        }
      }
    }
    compose(D, D, (i) => {
      const s = t - delays[i];
      return s >= 1 ? this.recs(s) : null;
    });
  }

  // One frame of the Mosh trail: the P-frame of t on the picture before (all the blocks).
  stepAll(t) {
    const D = this.dec;
    const r = t >= 1 ? this.recs(t) : null;
    if (r) compose(D, D, () => r);
  }

  // The decoder picture -> tex.out (RGBA, the first row at the top).
  upload() {
    const gl = this.gl;
    const rgba = this.dec.toRgba();
    gl.bindTexture(gl.TEXTURE_2D, this.tex.out);
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
    gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, this.w, this.h, gl.RGBA, gl.UNSIGNED_BYTE, rgba);
  }

  status() {
    return { key: this.key, count: this.pkts.length, w: this.w, h: this.h, lastT: this.lastT, parsed: this.parsed.size, delays: this.delays ? [...new Set(this.delays)].slice(0, 12) : [], ...this.stats };
  }
}
