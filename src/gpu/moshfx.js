// The moshed effects in the engine (Time Map with Mosh on; the Slit Scan Mosh trail). The P-frames of
// the video (the mosh analysis pass: the neomosh encoder at the mosh size) are applied to the picture
// of the frame before, block by block (src/mosh/splice.js), with no I-frame:
//   Time Map: each 16 x 16 block takes the P-frame of its own time t + d (the delay looks ahead; the
//   map at the block centre). Where the delays of the blocks differ, the motion drags the picture of one time into the
//   blocks of another: the mosh. One delay everywhere gives the plain (delayed) video.
//   Refresh r: the picture moves a share r toward the plain effect each frame (else the errors stay).
// The picture depends on all the frames before it: the frames are made in order. While they are,
// the decoder picture is saved every CP_EVERY frames (checkpoints: frames 0, 30, 60, …, compressed
// without loss). A step back or a seek restores the nearest checkpoint at or before the frame and
// makes the frames from there with the same steps as the playback: the same bytes as playing from
// frame 0. With no usable checkpoint (none yet, or the frame store does not hold the frames the steps
// need), it starts from the plain effect PREROLL frames before (an approximation, counted in stats).
//
// The state is a decoder picture (the mosh size, BT.709 limited YUV 4:2:0) on the CPU; the result goes
// to a texture for the shaders (RGBA). The plain effect comes back from the GPU as YUV (yuvpack.frag).

import { program, texParams, drawQuad } from './gl.js';
import { Decoder } from '../mosh/codec/decoder.js';
import { parsePacket, compose } from '../mosh/splice.js';

const QUAD_VERT = "@GLSL:gpu/glsl/quad.vert";
const MBMAP_FRAG = "@GLSL:gpu/glsl/mbmap.frag";
const YUVPACK_FRAG = "@GLSL:gpu/glsl/yuvpack.frag";
export const PREROLL = 30; // the fallback start: frames made before a frame that comes out of order
const CATCHUP = 12; // frames after the last one that are made in order (playback that dropped some)
export const CP_EVERY = 30; // the first spacing of the checkpoints (it doubles when they pass the limit)
const CP_BYTES = 48 * 1048576; // the compressed checkpoints that are kept
const WALK_MAX = 120; // the most frames a seek makes from a checkpoint (or frame 0), at least the
// spacing of the checkpoints; more: the fallback
const PARSED_BYTES = 128 * 1048576; // the parsed P-frames that are kept (about 37 KB each at 480p: a
// window of a few thousand frames; the analysis pass parses them, so the preview does not)
const PARSED_HARD = 384 * 1048576; // the records the current step reads may go past PARSED_BYTES up to this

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
    this.inUse = null; // the frames whose records the current step reads (never dropped while it does)
    this.kept = new Map(); // key -> { parsed, bytes }: the parsed P-frames of other looks (a return to one)
    // Checkpoints of the state key: frame -> { raw ({ Y, U, V }) until it is compressed, packed, bytes }.
    this.cps = new Map();
    this.cpEvery = CP_EVERY;
    this.cpBytes = 0;
    this.cpLimit = CP_BYTES;
    this.cpGen = 0; // a new generation: the compressions that run are for checkpoints that are gone
    this.unpacked = null; // { gen, k, Y, U, V }: the checkpoint that the next seek restores (prepare())
    this.exact = false; // the decoder picture is the one of the playback from frame 0
    Object.assign(this.stats, { restores: 0, walks: 0, fallbacks: 0, seekMs: 0, unpackMs: 0, cpRaw: 0, cpPacked: 0, cpSaved: 0 });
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
      this.dropCps(-1);
      if (m.w !== this.w || m.h !== this.h || !this.dec) this.alloc(m.w, m.h);
    }
    for (let i = 0; i < m.pkts.length; i++) this.pkts[m.from + i] = m.pkts[i];
    // The P-frames parsed by the analysis pass: into the cache (no parse in the preview).
    if (m.recs) for (let i = 0; i < m.recs.length; i++) if (m.recs[i] && !this.parsed.has(m.from + i)) this.keep(m.from + i, m.recs[i]);
    // The picture was made without these P-frames (the pass was not there yet): it is made again,
    // and the checkpoints from there are not valid.
    if (this.lastT !== null && m.from <= this.lastT) this.lastT = null;
    this.dropCps(m.from - 1);
    this.complete = !!m.complete;
    return { cmd: 'mosh', key: this.key, count: this.pkts.length };
  }

  clear() {
    this.park();
    this.dropCps(-1);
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

  // A parsed P-frame into the cache. Over PARSED_BYTES: first the records out of the window of now go
  // (the oldest frame first), then the ones the current step does not read (the oldest frame first).
  // The records of the step stay, also past PARSED_BYTES (a Time Map step reads the record of every
  // delay: LRU would drop the one the next frame reads first, and parse each one again each frame),
  // up to PARSED_HARD; only past that, the least recently used go.
  keep(s, r) {
    r.bytes = r.bytes || r.data.byteLength + r.kind.length * 10;
    this.parsed.set(s, r);
    this.parsedBytes += r.bytes;
    if (this.parsedBytes <= PARSED_BYTES) return;
    const [lo, hi] = this.win;
    const use = this.inUse;
    const keys = [...this.parsed.keys()].sort((a, b) => a - b);
    const drop = (k) => {
      const v = this.parsed.get(k);
      if (!v) return;
      this.parsed.delete(k);
      this.parsedBytes -= v.bytes;
    };
    for (const k of keys) {
      if (this.parsedBytes <= PARSED_BYTES) return;
      if ((k < lo || k > hi) && k !== s && !(use && use.has(k))) drop(k);
    }
    for (const k of keys) {
      if (this.parsedBytes <= PARSED_BYTES) return;
      if (k !== s && !(use && use.has(k))) drop(k);
    }
    for (const [k] of this.parsed) {
      if (this.parsedBytes <= PARSED_HARD || this.parsed.size <= 1) return;
      if (k !== s) drop(k);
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

  // ---- Checkpoints ----

  // Drop the checkpoints after frame `after` (−1: all of them; then the spacing starts again).
  dropCps(after) {
    let dropped = false;
    for (const [k, e] of this.cps) {
      if (k <= after) continue;
      this.cps.delete(k);
      this.cpBytes -= e.bytes;
      dropped = true;
    }
    if (after < 0) {
      this.cpEvery = CP_EVERY;
      this.cpBytes = 0;
      this.cpGen++;
    }
    if (dropped && this.unpacked && this.unpacked.k > after) this.unpacked = null;
  }

  // Save the decoder picture as the checkpoint of frame k; it is compressed in the background.
  saveCp(k) {
    const s = this.dec.snapshot();
    const e = { raw: s, packed: null, bytes: s.Y.length + s.U.length + s.V.length, pending: typeof CompressionStream === 'function' };
    this.cps.set(k, e);
    this.cpBytes += e.bytes;
    this.stats.cpSaved++;
    this.stats.cpRaw += e.bytes;
    const gen = this.cpGen;
    packRef(s).then((Z) => {
      e.pending = false;
      if (!Z || gen !== this.cpGen || this.cps.get(k) !== e) return this.trimCps();
      this.cpBytes += Z.byteLength - e.bytes;
      e.packed = Z;
      e.raw = null;
      e.bytes = Z.byteLength;
      this.stats.cpPacked += Z.byteLength;
      this.trimCps();
    });
    this.trimCps();
  }

  // Over the limit: drop every other checkpoint (frame 0 stays) and double the spacing. (A checkpoint
  // that is being compressed counts when it is done: its raw size is not what it keeps.)
  trimCps() {
    const counted = () => {
      let n = 0;
      for (const e of this.cps.values()) if (!e.pending) n += e.bytes;
      return n;
    };
    while (this.cps.size > 1 && counted() > this.cpLimit) {
      this.cpEvery *= 2;
      for (const [k, e] of this.cps) {
        if (k % this.cpEvery === 0) continue;
        this.cps.delete(k);
        this.cpBytes -= e.bytes;
        if (this.unpacked && this.unpacked.k === k) this.unpacked = null;
      }
    }
  }

  walkMax() {
    return Math.max(WALK_MAX, this.cpEvery);
  }

  // The newest checkpoint at or before t, or −1.
  cpAtOrBefore(t) {
    let k = -1;
    for (const f of this.cps.keys()) if (f <= t && f > k) k = f;
    return k;
  }

  // Before a frame is made (the engine calls it before each message that can draw): the checkpoint
  // that a seek to t restores is decompressed (async). null when nothing is to do.
  prepare(t) {
    if (!this.ready() || t < 0 || t === this.lastT) return null;
    if (this.lastT !== null && t > this.lastT && t - this.lastT <= CATCHUP) return null;
    const k = this.cpAtOrBefore(t);
    if (k < 0 || t - k > this.walkMax()) return null;
    if (this.lastT !== null && this.exact && this.lastT < t && this.lastT > k) return null; // (on from there)
    const e = this.cps.get(k);
    if (!e.packed || (this.unpacked && this.unpacked.gen === this.cpGen && this.unpacked.k === k)) return null;
    const gen = this.cpGen, t0 = performance.now();
    return unpackRef(e.packed).then((all) => {
      if (gen !== this.cpGen || this.cps.get(k) !== e) return;
      const n = this.dec.Y.length, cn = this.dec.U.length;
      if (all.length !== n + 2 * cn) return;
      this.unpacked = { gen, k, Y: all.subarray(0, n), U: all.subarray(n, n + cn), V: all.subarray(n + cn) };
      this.stats.unpackMs = performance.now() - t0;
    });
  }

  // The decoder picture of checkpoint k (false when it is not there yet: not decompressed).
  restore(k) {
    const e = this.cps.get(k);
    if (!e) return false;
    const u = this.unpacked;
    const p = e.raw || (u && u.gen === this.cpGen && u.k === k ? u : null);
    if (!p) return false;
    this.dec.setRef(p.Y, p.U, p.V);
    return true;
  }

  // The moshed picture of frame t in tex.out. o: { key (the settings that change the picture),
  // refresh, draw(t, tex, w, h) (draws the plain effect of frame t into tex, at the mosh size),
  // step(t) (one frame: the decoder picture of t − 1 -> t), span (the largest delay: the P-frames
  // t .. t + span are used), need / ahead (the frames before / after t that the plain effect of a
  // frame reads), last (the last frame, −1: none), has(f) (the frame store holds frame f) }. Returns
  // true when it is there.
  ensure(t, o) {
    if (!this.ready()) return false;
    this.win = [t - this.walkMax() - CATCHUP, t + (o.span || 0)];
    this.last = o.last ?? -1;
    const t0 = performance.now();
    const key = `${this.key}|${o.key}`;
    if (key !== this.stateKey) {
      this.stateKey = key;
      this.lastT = null;
      this.exact = false;
      this.dropCps(-1);
    }
    if (this.lastT !== t) {
      // The steps a .. b read the plain effect of their frames: the store must hold its history.
      const need = o.need || 0, ahead = o.ahead || 0;
      const has = o.has || (() => true);
      const stored = (a, b) => {
        for (let f = Math.max(0, a - need); f <= b + ahead; f++) if (!has(f)) return false;
        return true;
      };
      let from;
      if (this.lastT !== null && t > this.lastT && t - this.lastT <= CATCHUP) {
        from = this.lastT + 1;
        if (this.exact && !stored(from, t)) this.exact = false;
      } else {
        const k = this.cpAtOrBefore(t);
        const on = this.lastT !== null && this.exact && this.lastT < t && this.lastT > k ? this.lastT : -1;
        if (on >= 0 && t - on <= this.walkMax() && stored(on + 1, t)) {
          from = on + 1; // (the picture of now is nearer than the checkpoint)
          this.stats.restores++;
        } else if (k >= 0 && t - k <= this.walkMax() && stored(k + 1, t) && this.restore(k)) {
          from = k + 1;
          this.exact = true;
          this.stats.restores++;
        } else if (k < 0 && t <= this.walkMax() && stored(0, t)) {
          // No checkpoint yet: from frame 0, as the playback.
          this.readEffect(o.draw, 0, null);
          from = 1;
          this.exact = true;
          this.stats.walks++;
        } else {
          // The fallback: from the plain effect, PREROLL frames before (not the playback picture).
          const j0 = Math.max(0, t - PREROLL);
          this.readEffect(o.draw, j0, null);
          from = j0 + 1;
          this.exact = j0 === 0 && stored(0, t);
          this.stats.resets++;
          if (j0 > 0) this.stats.fallbacks++;
        }
        if (from === 1 && this.exact && !this.cps.has(0)) this.saveCp(0);
      }
      for (let j = from; j <= t; j++) {
        o.step(j);
        this.refresh(o.draw, j, o.refresh);
        this.stats.steps++;
        // (a P-frame that the step reads is not there yet: up to j + span, the last frame at most)
        const far = this.last >= 0 ? Math.min(j + (o.span || 0), this.last) : j + (o.span || 0);
        if ((!this.pkts[j] && j > 0) || (far > j && !this.pkts[far])) this.exact = false;
        if (this.exact && j % this.cpEvery === 0 && !this.cps.has(j)) this.saveCp(j);
      }
      if (from !== this.lastT + 1 || this.lastT === null) this.stats.seekMs = performance.now() - t0;
      this.lastT = t;
      this.upload();
    }
    this.stats.ms = performance.now() - t0;
    return true;
  }

  // One frame of the Time Map: each block takes the P-frame of t + its delay. A block whose time is
  // frame 0 (the only I-frame) or after the last frame (black) is the plain effect (draw).
  stepTimemap(t, delays, draw) {
    const D = this.dec;
    const L = this.last;
    const src = (i) => t + delays[i];
    const plain = (s) => s < 1 || (L >= 0 && s > L);
    let early = false;
    for (let i = 0; i < delays.length && !early; i++) early = plain(src(i));
    if (early) {
      const P = this.planes;
      this.readEffect(draw, t, P);
      const W = this.w, cW = W >> 1;
      for (let i = 0; i < delays.length; i++) {
        if (!plain(src(i))) continue;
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
    // The records this step reads stay in the cache while it does.
    const use = new Set();
    for (let i = 0; i < delays.length; i++) if (!plain(src(i))) use.add(src(i));
    this.inUse = use;
    try {
      compose(D, D, (i) => {
        const s = src(i);
        return plain(s) ? null : this.recs(s);
      });
    } finally {
      this.inUse = null;
    }
  }

  // One frame of the Mosh trail: the P-frame of t on the picture before (all the blocks).
  stepAll(t) {
    const D = this.dec;
    this.inUse = new Set([t]);
    const r = t >= 1 ? this.recs(t) : null;
    this.inUse = null;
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
    return { key: this.key, count: this.pkts.length, complete: !!this.complete, w: this.w, h: this.h, lastT: this.lastT, parsed: this.parsed.size, parsedBytes: this.parsedBytes, delays: this.delays ? [...new Set(this.delays)].slice(0, 12) : [], ...this.stats,
      exact: this.exact, cps: [...this.cps.keys()].sort((a, b) => a - b), cpBytes: this.cpBytes, cpEvery: this.cpEvery, cpLimit: this.cpLimit };
  }

  // Tests: a hash of the decoder picture (FNV-1a over Y, U, V), with the frame and whether it is exact.
  hash() {
    let h = 0x811c9dc5;
    for (const p of [this.dec.Y, this.dec.U, this.dec.V]) for (let i = 0; i < p.length; i++) h = Math.imul(h ^ p[i], 16777619);
    return { t: this.lastT, exact: this.exact, hash: h >>> 0 };
  }
}

// A checkpoint picture compressed without loss (deflate-raw, as neomosh stores its pause points). Null
// without CompressionStream (then the planes are kept as they are).
async function packRef(s) {
  if (typeof CompressionStream !== 'function') return null;
  try {
    const out = new Blob([s.Y, s.U, s.V]).stream().pipeThrough(new CompressionStream('deflate-raw'));
    return new Uint8Array(await new Response(out).arrayBuffer());
  } catch {
    return null;
  }
}

async function unpackRef(Z) {
  const out = new Blob([Z]).stream().pipeThrough(new DecompressionStream('deflate-raw'));
  return new Uint8Array(await new Response(out).arrayBuffer());
}
