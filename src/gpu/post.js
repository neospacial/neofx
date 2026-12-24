// The FX stage of Time Map and Slit Scan (plan neofx-plan-submodes.md §2, §3, §5.1): the mode draws into
// a texture; one pass adds Difference and Echo and draws the canvas. Echo keeps the last output: two
// textures, each with the frame it holds. A frame after the one held is one step; any other frame (a
// seek, new settings) runs in from echoRunIn() frames before, so the picture is the one of playing in
// order (the older frames add less than 1/512: no 8-bit value changes).

import { program, texParams, drawQuad } from './gl.js';

const QUAD_VERT = "@GLSL:gpu/glsl/quad.vert";
const STORE_GLSL = "@GLSL:gpu/glsl/store.glsl";
const POST_FRAG = "@GLSL:gpu/glsl/post.frag";
const HEAD = '#version 300 es\nprecision highp float;\nprecision highp int;\n';
export const ECHO_BLENDS = [['mix', 'Mix'], ['lighten', 'Lighten'], ['darken', 'Darken']];
const ECHO_INDEX = { mix: 1, lighten: 2, darken: 3 };
// The preview runs in at most this many frames (playback and the export are exact).
export const RUN_IN_MAX = 60;

// The frames that a seek runs in for Echo: amount^k < 1/512.
export function echoRunIn(s, max = RUN_IN_MAX) {
  const e = s && s.echo;
  if (!e || !e.on) return 0;
  const a = Math.min(0.999, Math.max(0, e.amount));
  if (a <= 0) return 0;
  return Math.min(max, Math.ceil(Math.log(1 / 512) / Math.log(a)));
}

// The FX stage is on (the Result view).
export function postOn(s) {
  return !!s && s.mode !== 'ascii' && ((s.echo && s.echo.on) || (s.diff && s.diff.on));
}

export class Post {
  constructor(engine) {
    this.e = engine;
    const gl = (this.gl = engine.gl);
    this.prog = program(gl, QUAD_VERT, `${HEAD}${STORE_GLSL}\n${POST_FRAG}`);
    this.fb = gl.createFramebuffer();
    this.res = null; // the result of the mode
    this.out = [null, null]; // Echo: { tex, f (the frame held), key }
    this.size = '';
    this.stats = { steps: 0, runIns: 0, runInFrames: 0 };
  }

  free() {
    const gl = this.gl;
    for (const t of [this.res, ...this.out.map((o) => o && o.tex)]) if (t) gl.deleteTexture(t);
    this.res = null;
    this.out = [null, null];
    this.size = '';
  }

  // Forget the frames held (the store or the size changed).
  forget() {
    for (const o of this.out) if (o) o.f = -1;
  }

  alloc() {
    const e = this.e, gl = this.gl;
    const key = `${e.w}x${e.h}`;
    if (key === this.size) return;
    this.free();
    this.size = key;
    const make = () => {
      const t = gl.createTexture();
      gl.bindTexture(gl.TEXTURE_2D, t);
      gl.texStorage2D(gl.TEXTURE_2D, 1, e.caps.floatTargets ? gl.RGBA16F : gl.RGBA8, e.w, e.h);
      texParams(gl, gl.TEXTURE_2D);
      return t;
    };
    this.res = make();
    this.out = [{ tex: make(), f: -1, key: '' }, { tex: make(), f: -1, key: '' }];
  }

  // Draw into texture tex (null: the canvas).
  bind(tex) {
    const gl = this.gl, e = this.e;
    if (tex) {
      gl.bindFramebuffer(gl.FRAMEBUFFER, this.fb);
      gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, tex, 0);
    } else gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    gl.viewport(0, 0, e.w, e.h);
  }

  // The settings that change the picture (not the view): the frames held are of these.
  keyOf(s) {
    if (this.keyS !== s) {
      const { view, splitPos, ...rest } = s;
      this.keyS = s;
      this.keyV = JSON.stringify(rest);
    }
    const e = this.e;
    return `${this.keyV}|${e.n}|${e.w}x${e.h}|${e.depthCap}|${JSON.stringify(e.loop)}`;
  }

  // The first frame that the draw of frame t runs in from (t: one step, or no Echo).
  runInFrom(t) {
    const s = this.e.settings;
    if (!s || !s.echo || !s.echo.on) return t;
    const key = this.keyOf(s);
    if (this.out.some((o) => o && o.key === key && o.f === t - 1)) return t;
    let a = Math.max(0, t - echoRunIn(s));
    // The frames of the store that the mode reads (the history of each frame of the run-in).
    const need = this.e.historyNeed();
    while (a < t && !this.e.storedRange(a - need, t)) a++;
    return a;
  }

  // The frame t through the FX stage to the canvas. draw(f, bind): the mode's frame f (bind() first
  // binds its target).
  frame(t, draw) {
    this.alloc();
    const s = this.e.settings;
    const echo = !!(s.echo && s.echo.on);
    if (!echo) {
      draw(t, () => this.bind(this.res));
      this.pass(t, this.res, null, null);
      return;
    }
    const key = this.keyOf(s);
    const a = this.runInFrom(t);
    if (a < t) {
      this.stats.runIns++;
      this.stats.runInFrames += t - a;
    } else this.stats.steps++;
    let prev = a < t ? null : this.out.find((o) => o.key === key && o.f === t - 1) || null;
    for (let f = a; f <= t; f++) {
      const dst = this.out[0] === prev ? this.out[1] : this.out[0];
      draw(f, () => this.bind(this.res));
      this.pass(f, this.res, prev, dst.tex);
      dst.f = f;
      dst.key = key;
      prev = dst;
    }
    this.pass(t, prev.tex, null, null, true);
  }

  // One pass: src (the mode result) with Difference, Echo of prev (an out entry), into dst (null: canvas).
  // copy: draw src as it is.
  pass(t, src, prev, dst, copy = false) {
    const gl = this.gl, e = this.e, s = e.settings, p = this.prog;
    this.bind(dst);
    gl.useProgram(p.prog);
    e.bindStore(p);
    gl.activeTexture(gl.TEXTURE4);
    gl.bindTexture(gl.TEXTURE_2D, e.layersTex);
    gl.uniform1i(p.u.u_layers, 4);
    gl.uniform1i(p.u.u_n, e.n);
    gl.activeTexture(gl.TEXTURE11);
    gl.bindTexture(gl.TEXTURE_2D, src);
    gl.uniform1i(p.u.u_res, 11);
    gl.activeTexture(gl.TEXTURE12);
    gl.bindTexture(gl.TEXTURE_2D, prev ? prev.tex : src);
    gl.uniform1i(p.u.u_prev, 12);
    gl.uniform1i(p.u.u_t, t);
    gl.uniform2f(p.u.u_size, e.w, e.h);
    const D = s.diff || {};
    gl.uniform1i(p.u.u_diff, !copy && D.on ? (D.style === 'glow' ? 2 : 1) : 0);
    gl.uniform1f(p.u.u_gain, D.gain ?? 2);
    gl.uniform1i(p.u.u_diffColor, D.color === false ? 0 : 1);
    const E = s.echo || {};
    gl.uniform1i(p.u.u_echo, !copy && prev && E.on ? ECHO_INDEX[E.blend] || 1 : 0);
    gl.uniform1f(p.u.u_amount, E.amount ?? 0.6);
    // The last output, zoomed (> 1: larger), turned (degrees, anticlockwise) and moved (px, y down),
    // each frame: it is read at M (p − offset), M = R(−angle) / zoom (y up).
    const z = Math.max(0.05, E.zoom ?? 1), th = ((E.rotate || 0) * Math.PI) / 180;
    const c = Math.cos(th) / z, sn = Math.sin(th) / z;
    const ox = E.x || 0, oy = -(E.y || 0);
    gl.uniformMatrix2fv(p.u.u_echoM, false, [c, -sn, sn, c]); // (column-major: [[c, sn], [−sn, c]])
    gl.uniform2f(p.u.u_echoOff, c * ox + sn * oy, -sn * ox + c * oy);
    drawQuad(gl);
  }
}
