// The neoascii v1.2.3 engine (Core, the tables, Grid, Ink, Atlas, GLPaint, Compose, Path, World, the
// styles, Asciify, Combos, Shared), copied as it is from tests/ref/neoascii-v1.2.3.html (lines
// 905 – 5267). Change it there first; keep this file a copy (plan neofx-plan-ui-rework.md §2).
// The changes (neofx): the module exports at the end; canvases from newCanvas() (an OffscreenCanvas in
// a worker: the engine runs ASCII in the GPU worker); GLPaint.setOutput(fb): the framebuffer that the
// last pass draws to (null: the canvas), so the engine can draw ASCII into its own targets.
var newCanvas = function () { return typeof document !== "undefined" ? document.createElement("canvas") : new OffscreenCanvas(1, 1); };
/*<CORE>*/
var Core = (function () {

  /* ---------- deterministic hashing ----------
     Same inputs always give the same output. No stored geometry. */
  function h32(a, b, c) {
    var h = Math.imul(a | 0, 374761393) ^ Math.imul(b | 0, 668265263) ^ Math.imul(c | 0, 1103515245);
    h ^= h >>> 13;
    h = Math.imul(h, 1274126177);
    h ^= h >>> 16;
    h = Math.imul(h, 2654435761);
    return (h ^ (h >>> 15)) >>> 0;
  }
  /* 0..1 float */
  function rnd(a, b, c) { return h32(a, b, c) / 4294967296; }

  /* value noise in 2 dimensions */
  function smooth(t) { return t * t * (3 - 2 * t); }

  function vnoise(x, y, seed) {
    var xi = Math.floor(x), yi = Math.floor(y);
    var xf = x - xi, yf = y - yi;
    var u = smooth(xf), v = smooth(yf);
    var a = rnd(xi, yi, seed);
    var b = rnd(xi + 1, yi, seed);
    var c = rnd(xi, yi + 1, seed);
    var d = rnd(xi + 1, yi + 1, seed);
    return (a * (1 - u) + b * u) * (1 - v) + (c * (1 - u) + d * u) * v;
  }

  function fbm(x, y, seed, oct) {
    var s = 0, amp = 0.5, f = 1, norm = 0;
    for (var i = 0; i < oct; i++) {
      s += amp * vnoise(x * f, y * f, seed + i * 7919);
      norm += amp;
      amp *= 0.5; f *= 2.03;
    }
    return s / norm;
  }

  /* ---------- small helpers ---------- */
  function clamp(v, lo, hi) { return v < lo ? lo : (v > hi ? hi : v); }
  function lerp(a, b, t) { return a + (b - a) * t; }
  function smoothstep(e0, e1, x) {
    var t = clamp((x - e0) / (e1 - e0 || 1e-9), 0, 1);
    return t * t * (3 - 2 * t);
  }

  /* percentile of a Float32Array, from a subsample for speed */
  function percentile(arr, p, maxSamples) {
    var n = arr.length;
    if (n === 0) return 0;
    var stride = Math.max(1, Math.floor(n / (maxSamples || 8192)));
    var tmp = [];
    for (var i = 0; i < n; i += stride) tmp.push(arr[i]);
    tmp.sort(function (a, b) { return a - b; });
    var idx = clamp(Math.round((tmp.length - 1) * p), 0, tmp.length - 1);
    return tmp[idx];
  }

  /* circular moving average. Two passes give a soft, rounded result.
     The wrap keeps the loop point seamless. */
  function smoothArray(arr, radius, passes) {
    var n = arr.length;
    if (n < 3 || radius < 1) return arr;
    var src = arr, dst = new Float32Array(n), i, j, k;
    var w = radius * 2 + 1;
    for (var pass = 0; pass < (passes || 2); pass++) {
      var acc = 0;
      for (j = -radius; j <= radius; j++) { k = j % n; if (k < 0) k += n; acc += src[k]; }
      for (i = 0; i < n; i++) {
        dst[i] = acc / w;
        var outI = (i - radius) % n; if (outI < 0) outI += n;
        var inI = (i + radius + 1) % n;
        acc += src[inI] - src[outI];
      }
      var t = src; src = dst; dst = (t === arr) ? new Float32Array(n) : t;
    }
    if (src !== arr) arr.set(src);
    return arr;
  }

  /* ---------- radix 2 FFT, magnitudes only ---------- */
  function FFT(n) {
    this.n = n;
    this.levels = Math.round(Math.log(n) / Math.LN2);
    if (1 << this.levels !== n) throw new Error("FFT size must be a power of two");
    this.cos = new Float32Array(n / 2);
    this.sin = new Float32Array(n / 2);
    for (var i = 0; i < n / 2; i++) {
      this.cos[i] = Math.cos(2 * Math.PI * i / n);
      this.sin[i] = Math.sin(2 * Math.PI * i / n);
    }
    this.rev = new Uint32Array(n);
    for (var j = 0; j < n; j++) {
      var x = j, r = 0;
      for (var b = 0; b < this.levels; b++) { r = (r << 1) | (x & 1); x >>>= 1; }
      this.rev[j] = r;
    }
    this.re = new Float32Array(n);
    this.im = new Float32Array(n);
    this.win = new Float32Array(n);          /* Hann window */
    for (var w = 0; w < n; w++) this.win[w] = 0.5 - 0.5 * Math.cos(2 * Math.PI * w / (n - 1));
  }

  /* src: Float32Array, off: start index. Writes magnitudes into out (n/2). */
  FFT.prototype.mag = function (src, off, out) {
    var n = this.n, re = this.re, im = this.im, rev = this.rev, win = this.win;
    var i, k;
    for (i = 0; i < n; i++) {
      var s = (off + i < src.length) ? src[off + i] : 0;
      re[rev[i]] = s * win[i];
      im[i] = 0;
    }
    for (i = 0; i < n; i++) im[i] = 0;
    for (var size = 2; size <= n; size <<= 1) {
      var half = size >> 1, step = n / size;
      for (i = 0; i < n; i += size) {
        for (var j = i, t = 0; j < i + half; j++, t += step) {
          var l = j + half;
          var tre = re[l] * this.cos[t] + im[l] * this.sin[t];
          var tim = -re[l] * this.sin[t] + im[l] * this.cos[t];
          re[l] = re[j] - tre; im[l] = im[j] - tim;
          re[j] += tre; im[j] += tim;
        }
      }
    }
    var half2 = n >> 1;
    for (k = 0; k < half2; k++) out[k] = Math.sqrt(re[k] * re[k] + im[k] * im[k]);
    return out;
  };

  /* ---------- analyser ----------
     Builds the table that becomes the world.
     One row for each hop. About 86 rows for each second at 44100 Hz. */
  var FFT_SIZE = 1024, HOP = 512;

  /* TWENTY FOUR BANDS, NOT THREE.
     The analyser already runs a whole FFT for every row and then
     threw all but three sums of it away. Keeping a log spaced set
     costs one more pass over bins that are already in hand, and
     about 2.5 MB on a five minute track. Everything that wants a
     spectrum rather than a rumble reads these. */
  var NBANDS = 24;
  var BAND_LO = 30, BAND_HI = 12000;

  function Analyzer(mono, sampleRate) {
    this.mono = mono;
    this.sr = sampleRate;
    this.fft = new FFT(FFT_SIZE);
    this.spec = new Float32Array(FFT_SIZE / 2);
    this.prev = new Float32Array(FFT_SIZE / 2);
    this.rows = Math.max(1, Math.floor((mono.length - FFT_SIZE) / HOP) + 1);
    this.i = 0;
    this.level = new Float32Array(this.rows);
    this.bass = new Float32Array(this.rows);
    this.mid = new Float32Array(this.rows);
    this.high = new Float32Array(this.rows);
    this.flux = new Float32Array(this.rows);
    this.beat = new Float32Array(this.rows);
    var hz = sampleRate / FFT_SIZE;
    this.b0 = Math.max(1, Math.floor(20 / hz));
    this.b1 = Math.floor(200 / hz);
    this.m1 = Math.floor(2000 / hz);
    this.h1 = Math.min(FFT_SIZE / 2 - 1, Math.floor(9000 / hz));

    /* the edge bin of each band, spaced by ear and not by hertz */
    var top = FFT_SIZE / 2 - 1;
    this.edge = new Int32Array(NBANDS + 1);
    for (var e = 0; e <= NBANDS; e++) {
      var f = BAND_LO * Math.pow(BAND_HI / BAND_LO, e / NBANDS);
      this.edge[e] = Math.max(1, Math.min(top, Math.round(f / hz)));
    }
    for (e = 1; e <= NBANDS; e++) {
      if (this.edge[e] <= this.edge[e - 1]) this.edge[e] = this.edge[e - 1] + 1;
      if (this.edge[e] > top) this.edge[e] = top;
    }
    this.band = [];
    for (e = 0; e < NBANDS; e++) this.band.push(new Float32Array(this.rows));
  }

  /* processes up to count rows. Returns true when the work is complete. */
  Analyzer.prototype.step = function (count) {
    var end = Math.min(this.rows, this.i + count);
    var spec = this.spec, prev = this.prev, mono = this.mono;
    for (; this.i < end; this.i++) {
      var off = this.i * HOP;
      this.fft.mag(mono, off, spec);

      var sum = 0, bs = 0, md = 0, hi = 0, fx = 0, k;
      for (k = this.b0; k <= this.b1; k++) bs += spec[k];
      for (k = this.b1 + 1; k <= this.m1; k++) md += spec[k];
      for (k = this.m1 + 1; k <= this.h1; k++) hi += spec[k];
      for (k = 1; k < spec.length; k++) {
        sum += spec[k];
        var d = spec[k] - prev[k];
        if (d > 0) fx += d;
        prev[k] = spec[k];
      }
      this.bass[this.i] = bs / (this.b1 - this.b0 + 1);
      this.mid[this.i] = md / (this.m1 - this.b1 + 1);
      this.high[this.i] = hi / (this.h1 - this.m1 + 1);
      this.flux[this.i] = fx;

      for (k = 0; k < NBANDS; k++) {
        var lo = this.edge[k], hi3 = this.edge[k + 1], acc2 = 0;
        for (var q = lo; q < hi3; q++) acc2 += spec[q];
        this.band[k][this.i] = acc2 / Math.max(1, hi3 - lo);
      }

      /* time domain RMS of the same window */
      var acc = 0, n2 = Math.min(FFT_SIZE, mono.length - off);
      for (k = 0; k < n2; k++) { var s = mono[off + k]; acc += s * s; }
      this.level[this.i] = Math.sqrt(acc / Math.max(1, n2));
    }
    return this.i >= this.rows;
  };

  /* normalise, then find the beats */
  Analyzer.prototype.finish = function () {
    var f = ["level", "bass", "mid", "high", "flux"], i, j;
    for (i = 0; i < f.length; i++) {
      var a = this[f[i]];
      var p = percentile(a, 0.95);
      var scale = p > 1e-7 ? 1 / p : 0;
      for (j = 0; j < a.length; j++) a[j] = clamp(a[j] * scale, 0, 1.6);
    }
    /* Roll the terrain bands. Raw bins change every 12 ms, which builds
       a wall of needles instead of hills. */
    smoothArray(this.bass, Math.max(3, Math.round(0.200 * this.sr / HOP)), 2);
    smoothArray(this.mid, Math.max(2, Math.round(0.095 * this.sr / HOP)), 2);
    smoothArray(this.high, Math.max(1, Math.round(0.055 * this.sr / HOP)), 2);

    /* Each band is levelled against itself. A shared scale would
       leave the top octaves black, because there is far less energy
       up there in almost every piece of music. */
    var bw = Math.max(1, Math.round(0.070 * this.sr / HOP));
    for (i = 0; i < NBANDS; i++) {
      var ba = this.band[i];
      var bp = percentile(ba, 0.96);
      var bsc = bp > 1e-9 ? 1 / bp : 0;
      for (j = 0; j < ba.length; j++) ba[j] = clamp(ba[j] * bsc, 0, 1.4);
      smoothArray(ba, bw, 1);
    }
    var mx = 0;
    for (i = 0; i < this.rows; i++) { if (this.bass[i] > mx) mx = this.bass[i]; }
    if (mx > 1e-6) { var rs = 1 / mx; for (i = 0; i < this.rows; i++) this.bass[i] *= rs; }

    /* adaptive threshold peak picking on the flux */
    var rows = this.rows, flux = this.flux, beat = this.beat;
    var win = Math.max(4, Math.round(0.35 * this.sr / HOP));
    var minGap = Math.max(2, Math.round(0.11 * this.sr / HOP));
    var last = -1e9;
    for (i = 0; i < rows; i++) {
      var lo = Math.max(0, i - win), hi2 = Math.min(rows - 1, i + win), s = 0;
      for (j = lo; j <= hi2; j++) s += flux[j];
      var thr = (s / (hi2 - lo + 1)) * 1.4 + 0.04;
      var isPeak = flux[i] > thr &&
        flux[i] >= flux[Math.max(0, i - 1)] &&
        flux[i] >= flux[Math.min(rows - 1, i + 1)] &&
        (i - last) >= minGap;
      if (isPeak) { beat[i] = clamp(flux[i] / (thr + 1e-6) - 1, 0, 1); last = i; }
    }
    /* a decaying beat envelope, so objects can react smoothly */
    var env = new Float32Array(rows), e = 0;
    var decay = Math.pow(0.5, HOP / (0.16 * this.sr));
    for (i = 0; i < rows; i++) { e = Math.max(e * decay, beat[i]); env[i] = e; }
    this.beatEnv = env;
    return this.table();
  };

  Analyzer.prototype.table = function () {
    return {
      rows: this.rows,
      hop: HOP,
      sampleRate: this.sr,
      rowsPerSec: this.sr / HOP,
      duration: this.mono.length / this.sr,
      level: this.level, bass: this.bass, mid: this.mid,
      high: this.high, flux: this.flux,
      beat: this.beat, beatEnv: this.beatEnv,
      band: this.band, nBands: NBANDS,
      seed: 0
    };
  };

  /* the seed comes from the audio content only */
  function seedFromTable(t) {
    var h = 2166136261;
    var n = t.rows, stride = Math.max(1, Math.floor(n / 4096));
    for (var i = 0; i < n; i += stride) {
      h ^= Math.round(t.level[i] * 8191) + Math.round(t.bass[i] * 4093) * 3 + Math.round(t.high[i] * 2039) * 7;
      h = Math.imul(h, 16777619);
    }
    h ^= Math.round(t.duration * 1000);
    h = Math.imul(h, 16777619);
    return h >>> 0;
  }

  /* read a row with a wrap. The track loops, so the world loops. */
  function at(arr, row, rows) {
    var r = row % rows;
    if (r < 0) r += rows;
    return arr[r];
  }
  /* linear read between rows */
  function atf(arr, rowF, rows) {
    var i0 = Math.floor(rowF);
    var t = rowF - i0;
    return at(arr, i0, rows) * (1 - t) + at(arr, i0 + 1, rows) * t;
  }

  /* ---------- camera and projection ----------
     Forward projection. sx = ex * focal / ez + cx.  */
  function Camera() {
    this.x = 0; this.y = 2; this.z = 0;
    this.yaw = 0; this.pitch = 0; this.roll = 0;
    this.fov = 1.15;
    this.w = 1; this.h = 1; this.cx = 0.5; this.cy = 0.5; this.focal = 1;
    this._cy = 1; this._sy = 0; this._cp = 1; this._sp = 0; this._cr = 1; this._sr = 0;
  }
  /* The focal length comes from the SHORT side of the frame.
     Basing it on the height alone, as v1.8 did, left a phone held
     upright with a horizontal view of about 34 degrees: the
     landscape came out as a slit with black on both sides. Taking
     the short side keeps the wide screen behaviour exactly as it
     was and opens the view up on a tall screen instead. */
  Camera.prototype.setViewport = function (w, h) {
    this.w = w; this.h = h;
    this.cx = w * 0.5; this.cy = h * 0.5;
    this.focal = (Math.min(w, h) * 0.5) / Math.tan(this.fov * 0.5);
  };
  Camera.prototype.update = function () {
    this._cy = Math.cos(this.yaw); this._sy = Math.sin(this.yaw);
    this._cp = Math.cos(this.pitch); this._sp = Math.sin(this.pitch);
    this._cr = Math.cos(this.roll); this._sr = Math.sin(this.roll);
  };
  /* writes [sx, sy, depth] into out. Returns false when the point is behind. */
  Camera.prototype.project = function (x, y, z, out) {
    var dx = x - this.x, dy = y - this.y, dz = z - this.z;
    var ex = dx * this._cy - dz * this._sy;
    var ez = dx * this._sy + dz * this._cy;
    var ey = dy * this._cp - ez * this._sp;
    var ez2 = dy * this._sp + ez * this._cp;
    if (ez2 < 0.08) return false;
    var rx = ex * this._cr - ey * this._sr;
    var ry = ex * this._sr + ey * this._cr;
    var inv = this.focal / ez2;
    out[0] = this.cx + rx * inv;
    out[1] = this.cy - ry * inv;
    out[2] = ez2;
    out[3] = inv;
    return true;
  };

  /* ---------- the beat pulse ----------
     v1.8 smoothed the pulse across frames with a rate that used the
     time between frames. A preview that drops frames and an export
     that does not then gave different values, so the export did not
     agree with the preview.

     This version is a closed form: it runs the same one pole filter
     across a fixed number of ANALYSIS ROWS that end at the given
     time. The row step never changes, so the result depends on the
     time only. The window is long enough that its start adds less
     than 0.02 percent, which is below one step of a byte. */
  var PULSE_ATT = 0.10, PULSE_REL = 0.26, PULSE_WIN = 2.4;

  function pulseTarget(T, rowF) {
    return clamp(0.55 * atf(T.beatEnv, rowF, T.rows) +
      0.45 * atf(T.bass, rowF, T.rows), 0, 1);
  }

  function pulseAt(T, tSec) {
    var rps = T.rowsPerSec;
    var rowF = tSec * rps;
    var i1 = Math.floor(rowF), frac = rowF - i1;
    var back = Math.max(8, Math.round(rps * PULSE_WIN));
    var dt = 1 / rps;
    var kAtt = 1 - Math.exp(-dt / PULSE_ATT);
    var kRel = 1 - Math.exp(-dt / PULSE_REL);
    var e = 0, i, tgt;
    for (i = i1 - back; i <= i1; i++) {
      tgt = pulseTarget(T, i);
      e += (tgt - e) * (tgt > e ? kAtt : kRel);
    }
    if (frac > 1e-6) {                       /* the part step to now */
      tgt = pulseTarget(T, rowF);
      var kf = 1 - Math.exp(-(dt * frac) / (tgt > e ? PULSE_ATT : PULSE_REL));
      e += (tgt - e) * kf;
    }
    return clamp(e, 0, 1);
  }

  /* ---------- loop locked phase ----------
     A style that wants an angle of w radians for each second cannot
     use w * t: the track loops, so the angle would jump back at the
     seam. This rounds w to the nearest rate that makes a whole
     number of turns in one loop. The motion looks the same and the
     seam stays smooth. */
  function phaseOf(w, tSec, duration) {
    if (!(duration > 0.001)) return w * tSec;
    /* A rate too slow to finish half a turn in one loop rounds to
       none. Rounding it up instead would speed the motion up by
       more than the motion is worth. */
    var cyc = Math.round(w * duration / (Math.PI * 2));
    if (cyc === 0) return 0;
    return (Math.PI * 2) * cyc * (tSec / duration);
  }

  /* Only what something outside this module actually reaches. The
     rest stays private: an export nobody calls is a promise nobody
     asked for, and it has to be kept working all the same. */
  return {
    rnd: rnd, fbm: fbm,
    clamp: clamp, smoothstep: smoothstep, percentile: percentile,
    Analyzer: Analyzer, seedFromTable: seedFromTable,
    atf: atf, Camera: Camera, pulseAt: pulseAt, phaseOf: phaseOf,
    HOP: HOP, NBANDS: NBANDS
  };
})();
/*</CORE>*/
/*<TABLES>*/
/* ============================================================
   TABLES — the glyph sets, palettes, fonts and modes.
   ------------------------------------------------------------
   Taken from GLYPHMOSH v2.1.1 with no change, so a look you
   built there gives the same result here. Index 0 of each list
   is the plain ramp, which keeps the parent look of the three
   audio styles.
   ============================================================ */
const CHARSETS = {
  standard:{n:"Standard 10", s:" .:-=+*#%@"},
  detailed:{n:"Detailed 70", s:" .'`^\",:;Il!i><~+_-?][}{1)(|\\/tfjrxnuvczXYUJCLQ0OZmwqpdbkhao*#MW&8%B@$"},
  soft:{n:"Soft 16", s:" .,:ilwW8%@#$&M"},
  minimal:{n:"Minimal 5", s:" .*#@"},
  dots:{n:"Dot ramp", s:" \u00b7\u2236\u2022\u25cf\u2b24"},
  binary:{n:"Binary", s:" 01"},
  hex:{n:"Hex", s:" 0123456789ABCDEF"},
  katakana:{n:"Katakana rain", s:" \uff71\uff72\uff73\uff74\uff75\uff76\uff77\uff78\uff79\uff7a\uff7b\uff7c\uff7d\uff7e\uff7f\uff80\uff81\uff82\uff83\uff84\uff85\uff86\uff87\uff88\uff89\uff8a\uff8b\uff8c\uff8d\uff8e"},
  arrows:{n:"Arrows", s:" \u2190\u2191\u2192\u2193\u2196\u2197\u2198\u2199"},
  math:{n:"Math", s:" \u2219\u00f7\u00b1\u2213\u2260\u2261\u221e\u2211"},
  ascii94:{n:"Full ASCII", s:" !\"#$%&'()*+,-./0123456789:;<=>?@ABCDEFGHIJKLMNOPQRSTUVWXYZ[\\]^_`abcdefghijklmnopqrstuvwxyz{|}~"},
  slashes:{n:"Slashes", s:" .\\|/-+X#"},
  terminal:{n:"Terminal 14", s:" .'`^:;!*+xX#@"},
  eighths:{n:"Block eighths", s:" \u2581\u2582\u2583\u2584\u2585\u2586\u2587\u2588"},
  progress:{n:"Progress bars", s:" \u258f\u258e\u258d\u258c\u258b\u258a\u2589\u2588"},
  quads:{n:"Quadrant blocks", s:" \u2598\u259d\u2596\u2597\u259a\u259e\u2580\u2584\u258c\u2590\u259b\u259c\u2599\u259f\u2588"},
  box:{n:"Box drawing", s:" \u2500\u2502\u250c\u2510\u2514\u2518\u251c\u2524\u252c\u2534\u253c\u256c"},
  circles:{n:"Circles", s:" \u00b7\u2218\u25e6\u25cb\u25cd\u25c9\u25cf"},
  boxes:{n:"Squares", s:" \u25ab\u25aa\u25fd\u25fe\u25a1\u25a0"},
  triangles:{n:"Triangles", s:" \u25ba\u25c4\u25b2\u25bc\u25e4\u25e5\u25e3\u25e2"},
  diamonds:{n:"Diamonds", s:" \u00b7\u25cc\u25c7\u25c8\u25c6"},
  stars:{n:"Stars", s:" \u02d9\u00b7*\u2734\u2735\u2726\u2727\u2605"},
  hearts:{n:"Hearts", s:" \u00b7\u2661\u2665"},
  cards:{n:"Card suits", s:" \u2664\u2661\u2667\u2662\u2660\u2665\u2663\u2666"},
  chess:{n:"Chess", s:" \u2659\u2658\u2657\u2656\u2655\u2654"},
  music:{n:"Music", s:" \u266a\u266b\u266c\u266d\u266e\u266f"},
  weather:{n:"Weather", s:" \u02d9\u00b0\u25e6\u2601\u2602\u2603\u2600"},
  planets:{n:"Planets", s:" \u263f\u2640\u2641\u2642\u2643\u2644\u2609"},
  waves:{n:"Waves", s:" ~\u223f\u2248\u224b\u224b"},
  arrows2:{n:"Arrows (8 way)", s:" \u2190\u2191\u2192\u2193\u2196\u2197\u2198\u2199\u2194\u2195"},
  runes:{n:"Runes", s:" \u16a0\u16a2\u16a6\u16a8\u16b1\u16b2\u16b7\u16b9\u16bb\u16be\u16c1\u16c7\u16cb\u16cf\u16d2\u16d7\u16d8\u16dd\u16df"},
  greek:{n:"Greek", s:" \u03b9\u03bb\u03b3\u03c0\u03c4\u03c3\u03b4\u03b8\u03be\u03b6\u03c6\u03c8\u03a9"},
  cyrillic:{n:"Cyrillic", s:" \u0456\u0446\u0447\u0437\u0436\u0448\u0449\u0444\u044e\u044f"},
  hiragana:{n:"Hiragana", s:" \u306e\u3042\u3044\u3046\u3048\u304a\u304b\u304d\u304f\u3051\u3053\u3055\u3057\u3059\u305b\u305d"},
  hangul:{n:"Hangul parts", s:" \u3131\u3134\u3137\u3139\u3141\u3142\u3145\u3147\u3148\u314a\u314b\u314c\u314d\u314e"},
  roman:{n:"Roman numerals", s:" \u2160\u2161\u2162\u2163\u2164\u2165\u2166\u2167\u2168\u2169"},
  currency:{n:"Currency", s:" \u00a2\u20a1\u00a5\u20ac\u20a9$\u00a3\u20bf"},
  digits:{n:"Digits", s:" 0123456789"},
  lower:{n:"Lower case", s:" abcdefghijklmnopqrstuvwxyz"},
  upper:{n:"Upper case", s:" ABCDEFGHIJKLMNOPQRSTUVWXYZ"},
  punct:{n:"Punctuation", s:" .,;:!?\'\"()[]{}&%$#@"},
  glitch:{n:"Glitch mix", s:" \u2591\u2592\u2593#@$%&*\u2588"},
  custom:{n:"Custom set", s:" .:-=+*#%@"}
};
const EDGE_CHARS = ["-","\\","|","/"];

const PALETTES = {
  gameboy:{n:"Game Boy", c:["#0f380f","#306230","#8bac0f","#9bbc0f"]},
  gameboyp:{n:"Game Boy Pocket", c:["#181818","#4a5138","#7b8210","#c5d139"]},
  c64:{n:"Commodore 64", c:["#000000","#ffffff","#880000","#aaffee","#cc44cc","#00cc55","#0000aa","#eeee77","#dd8855","#664400","#ff7777","#333333","#777777","#aaff66","#0088ff","#bbbbbb"]},
  cga:{n:"CGA 4", c:["#000000","#55ffff","#ff55ff","#ffffff"]},
  ega:{n:"EGA 16", c:["#000000","#0000aa","#00aa00","#00aaaa","#aa0000","#aa00aa","#aa5500","#aaaaaa","#555555","#5555ff","#55ff55","#55ffff","#ff5555","#ff55ff","#ffff55","#ffffff"]},
  green:{n:"Green phosphor", c:["#001b06","#0d5f22","#2fbf4f","#a9ffbb"]},
  amber:{n:"Amber phosphor", c:["#180a00","#8a4200","#ff9b21","#ffdfae"]},
  ice:{n:"Ice CRT", c:["#00121c","#0b5470","#3fb6d8","#d5f6ff"]},
  sepia:{n:"Sepia", c:["#1a120b","#5a3f26","#a8804f","#e8d3ae"]},
  vapor:{n:"Vaporwave", c:["#150b2e","#4b2a80","#e0508f","#48e3d6","#f7f0a8"]},
  bw:{n:"Black & white", c:["#000000","#ffffff"]},
  teletext:{n:"Teletext 8", c:["#000000","#ff0000","#00ff00","#ffff00","#0000ff","#ff00ff","#00ffff","#ffffff"]},
  solar:{n:"Solarized", c:["#002b36","#073642","#586e75","#93a1a1","#eee8d5","#b58900","#cb4b16","#dc322f","#d33682","#268bd2","#2aa198","#859900"]},
  pico:{n:"Pico-8", c:["#000000","#1d2b53","#7e2553","#008751","#ab5236","#5f574f","#c2c3c7","#fff1e8","#ff004d","#ffa300","#ffec27","#00e436","#29adff","#83769c","#ff77a8","#ffccaa"]},
  nes:{n:"NES", c:["#000000","#fcfcfc","#f8f8f8","#bcbcbc","#7c7c7c","#a4e4fc","#3cbcfc","#0078f8","#0000fc","#b8b8f8","#6888fc","#d8b8f8","#f878f8","#f8b8f8","#f8a4c0","#f87858","#fca044","#f8b800","#b8f818","#58d854","#00b800","#00a844","#008888"]},
  zx:{n:"ZX Spectrum", c:["#000000","#0000d7","#d70000","#d700d7","#00d700","#00d7d7","#d7d700","#d7d7d7","#0000ff","#ff0000","#ff00ff","#00ff00","#00ffff","#ffff00","#ffffff"]},
  apple2:{n:"Apple II", c:["#000000","#6c2940","#403578","#d93cf0","#135740","#808080","#2697f0","#bfb3ff","#404b00","#f2560f","#bfbfbf","#ff96bf","#38cb00","#d0dd81","#89f8bf","#ffffff"]},
  win16:{n:"Windows 16", c:["#000000","#800000","#008000","#808000","#000080","#800080","#008080","#c0c0c0","#808080","#ff0000","#00ff00","#ffff00","#0000ff","#ff00ff","#00ffff","#ffffff"]},
  nord:{n:"Nord", c:["#2e3440","#3b4252","#434c5e","#4c566a","#d8dee9","#e5e9f0","#8fbcbb","#88c0d0","#81a1c1","#5e81ac","#bf616a","#d08770","#ebcb8b","#a3be8c","#b48ead"]},
  dracula:{n:"Dracula", c:["#282a36","#44475a","#f8f8f2","#6272a4","#8be9fd","#50fa7b","#ffb86c","#ff79c6","#bd93f9","#ff5555","#f1fa8c"]},
  frutiger:{n:"Frutiger Aero", c:["#02386e","#0a6ebd","#31b6e7","#7fd8f0","#bff1ff","#e8fdff","#5ac93a","#a6e83a","#dff9a9","#ffffff"]},
  xp:{n:"Windows XP", c:["#003399","#0055cc","#3a7ee8","#7fb2f0","#c8dcf8","#f2f7ff","#4a8f2a","#7ec850","#c9e79b","#ffffff"]},
  y2k:{n:"Y2K chrome", c:["#0b0f1a","#2a3550","#5b6f96","#9fb3d1","#cfe0f2","#ffffff","#b8a1ff","#ff9ad5","#8ef0ff"]},
  neon:{n:"Neon night", c:["#05010f","#1a0836","#40128b","#7b2cbf","#e0aaff","#00f5d4","#00bbf9","#f15bb5","#fee440"]},
  sunset:{n:"Sunset", c:["#1b1033","#5c2a5c","#a13d63","#e0555c","#f58255","#ffb951","#ffe3a3","#fff6e0"]},
  autumn:{n:"Autumn", c:["#1c1208","#4a2511","#8a4b1c","#c2712c","#d99a3f","#e8c46a","#f0e0b0"]},
  icecream:{n:"Ice cream", c:["#2b2136","#7a5a8a","#d68fb0","#f7b7c3","#ffd9c0","#fff4e6","#a8dadc","#457b9d"]},
  matrixp:{n:"Matrix", c:["#000000","#001b06","#00340f","#00611c","#00a52f","#22e34c","#8dffab","#e8ffe8"]},
  cyber:{n:"Cyberpunk", c:["#05060f","#0d1b3e","#2b0f54","#8f1d7e","#ff2a6d","#05d9e8","#01c5c4","#d1f7ff","#f9f871"]},
  gray4:{n:"Grey 4", c:["#000000","#555555","#aaaaaa","#ffffff"]},
  gray8:{n:"Grey 8", c:["#000000","#242424","#484848","#6d6d6d","#919191","#b6b6b6","#dadada","#ffffff"]},
  custom:{n:"Custom \u2014 type below", c:["#000000","#ffffff"]}
};

const FONTS = {
  sysmono:{n:"System mono", f:'ui-monospace,SFMono-Regular,Menlo,Consolas,"DejaVu Sans Mono",monospace'},
  courier:{n:"Courier", f:'"Courier New",Courier,monospace'},
  console:{n:"Console", f:'"Lucida Console","DejaVu Sans Mono",monospace'},
  sans:{n:"Sans", f:'system-ui,"Helvetica Neue",Arial,sans-serif'},
  serif:{n:"Serif", f:'Georgia,"Times New Roman",serif'}
};

/* HALF BLOCKS is gone at v0.1. It needs two picture rows for each
   cell, which the three audio styles cannot give: they write one
   value for each cell. BRAILLE stays, as a ramp of dot counts. */
const MODES = {
  ascii:"ASCII", braille:"Braille dots", shade:"Shade blocks",
  halftone:"Halftone dots", squares:"Solid squares", edges:"Edge lines", pixel:"Pixelate",
  emojiDevice:"Emoji (device)"
};

/* THE EMOJI EFFECT USES THE DEVICE'S OWN EMOJI FONT.
   The fonts cannot go in the file: the page is offline and the emoji
   fonts are not free to copy. A device has one emoji font, so there is
   one emoji effect (the maker effects of earlier versions drew the
   device's emoji too; old settings with one of them get this one). */
const EMOJI_FALLBACK = '"Apple Color Emoji","Noto Color Emoji","Segoe UI Emoji","Twemoji Mozilla",sans-serif';
function isEmojiMode(m) { return typeof m === "string" && m.indexOf("emoji") === 0; }
/* Old maker effects (emojiApple, emojiGoogle, ...) -> the one emoji effect. */
function emojiModeOf(m) { return isEmojiMode(m) ? "emojiDevice" : m; }

/* Order does not matter: the atlas measures each emoji and sorts dark to light.
   Single code points only, so a plain split cannot cut an emoji in half. */
const EMOJI_SETS = {
  mixed:{n:"Mixed", s:"\u{1F311}\u{1F5A4}\u{1F47E}\u{1F346}\u{1F347}\u{1F52E}\u{1F30A}\u{1F438}\u{1F340}\u{1F525}\u{1F34A}\u{1F34B}\u{2B50}\u{1F31F}\u{1F4A0}\u{1F90D}\u{1F48E}\u{1F4AB}"},
  faces:{n:"Faces", s:"\u{1F608}\u{1F47F}\u{1F480}\u{1F921}\u{1F631}\u{1F62D}\u{1F914}\u{1F60E}\u{1F602}\u{1F60A}\u{1F607}\u{1F973}\u{1F92F}\u{1F47B}\u{1F63A}"},
  nature:{n:"Nature", s:"\u{1F311}\u{1F312}\u{1F313}\u{1F314}\u{1F315}\u{1F332}\u{1F335}\u{1F33F}\u{1F343}\u{1F33C}\u{1F33B}\u{1F338}\u{2601}\u{2744}\u{1F308}"},
  food:{n:"Food", s:"\u{1F36B}\u{1F347}\u{1F346}\u{1F951}\u{1F966}\u{1F355}\u{1F354}\u{1F369}\u{1F36A}\u{1F34A}\u{1F34B}\u{1F34C}\u{1F95A}\u{1F35A}\u{1F366}"},
  hearts:{n:"Hearts", s:"\u{1F5A4}\u{1F90E}\u{1F49C}\u{1F499}\u{1F49A}\u{2764}\u{1F9E1}\u{1F49B}\u{1F90D}\u{1F496}\u{1F497}\u{1F498}"},
  squares:{n:"Squares", s:"\u{2B1B}\u{1F7EB}\u{1F7EA}\u{1F7E6}\u{1F7E5}\u{1F7E9}\u{1F7E7}\u{1F7E8}\u{2B1C}"},
  space:{n:"Space", s:"\u{1F311}\u{1F30C}\u{1F30D}\u{1FA90}\u{1F6F8}\u{1F680}\u{1F4AB}\u{2B50}\u{1F31F}\u{2728}\u{1F31E}\u{2604}"},
  custom:{n:"Your own", s:""}
};

const BAYER8=[
 0,32, 8,40, 2,34,10,42, 48,16,56,24,50,18,58,26,
 12,44, 4,36,14,46, 6,38, 60,28,52,20,62,30,54,22,
 3,35,11,43, 1,33, 9,41, 51,19,59,27,49,17,57,25,
 15,47, 7,39,13,45, 5,37, 63,31,55,23,61,29,53,21].map(v=>(v+0.5)/64);

/* Ordered keys, so a dropdown and a stored value always agree.
   Do not re-order these: a saved look holds the key, not the index. */
const CHARSET_KEYS = Object.keys(CHARSETS);
const PALETTE_KEYS = Object.keys(PALETTES);
const FONT_KEYS = Object.keys(FONTS);
const MODE_KEYS = Object.keys(MODES);

/* The parent had 14 inks of its own. They stay, as a short list at
   the top of the ink colour field, so an old look still opens. */
const INKS = [
  ["WHITE", "#ebebeb"], ["GREEN", "#78ff96"], ["AMBER", "#ffbe50"],
  ["CYAN", "#82ebff"], ["MAGENTA", "#ff8ceb"], ["RED", "#ff5c52"],
  ["BLUE", "#6e98ff"], ["LIME", "#beff3c"], ["ORANGE", "#ff8e30"],
  ["VIOLET", "#b482ff"], ["TEAL", "#4edec8"], ["GOLD", "#ffd676"],
  ["ICE", "#c8e6ff"], ["ROSE", "#ffa2b6"]
];

const DITHERS = { none: "Off", bayer: "Ordered 8x8", floyd: "Floyd Steinberg", atkinson: "Atkinson" };
const SPREAD_AXES = { bright: "Brightness", vert: "Up and down", horiz: "Left to right", diag: "Diagonal", radial: "From the centre" };
const INK_MODES = { mono: "One ink", grad: "Two inks", spread: "Ink spread", palette: "Palette", source: "From the picture" };
const BG_MODES = { solid: "Flat", grad: "Gradient", none: "Clear" };
const SPLIT_MODES = { rb: "Red and blue", rgb: "Red green blue", cm: "Cyan and magenta", ink: "The two inks" };
const FITS = { cover: "Fill the frame", contain: "Fit inside" };
/*<GRID>*/
/* ============================================================
   GRID — the character grid that every style draws on.
   ------------------------------------------------------------
   The grid is measured in COLUMNS, never in pixels. Cell size
   follows from the render width, so a 1080p export lands on the
   same cells as the preview. This is the one change that makes
   the export agree with what you saw.

   The module touches no canvas and no DOM. That is on purpose:
   a frame of the grid can then be built in Node and compared
   with the same frame in the browser, which is the proof the
   whole export promise rests on.

   A style calls:
     Grid.begin(cols, aspect, W, H, camera, useDepth)
     Grid.splat(x, y, z, v)        for each point in the world
     ... or Grid.cell(cx, cy, v)   for a point already in cells
   App then hands the grid to Compose.
   ============================================================ */
var Grid = (function () {

  var g = {
    cols: 0, rows: 0, cw: 0, ch: 0, w: 0, h: 0,
    lum: null, depth: null, rgb: null, hasRGB: false
  };
  var out = [0, 0, 0, 0];
  var cam = null;
  var depthOn = false;
  /* the cell the last splat landed in, or -1. A style that carries
     colour writes the value first and the colour after, rather than
     working the cell out twice. */
  var hit = -1;

  /* Rows come from the frame shape and the cell shape. aspect is
     cell height divided by cell width. */
  function shapeOf(cols, aspect, W, H) {
    cols = Math.max(4, Math.round(cols));
    var cw = W / cols;
    var ch = cw * aspect;
    var rows = Math.max(2, Math.round(H / ch));
    return { cols: cols, rows: rows, cw: cw, ch: ch };
  }

  function begin(cols, aspect, W, H, camera, useDepth) {
    var s = shapeOf(cols, aspect, W, H);
    var n = s.cols * s.rows;
    if (g.lum === null || g.lum.length !== n) {
      g.lum = new Float32Array(n);
      g.depth = new Float32Array(n);
      g.rgb = new Uint8ClampedArray(n * 4);
    }
    g.cols = s.cols; g.rows = s.rows; g.cw = s.cw; g.ch = s.ch;
    g.w = W; g.h = H;
    g.lum.fill(0);
    g.depth.fill(1e30);
    g.hasRGB = false;
    depthOn = !!useDepth;
    cam = camera || null;
    return g;
  }

  /* a point already in screen pixels */
  function splatScreen(sx, sy, v) {
    var cx = (sx / g.cw) | 0, cy = (sy / g.ch) | 0;
    hit = -1;
    if (cx < 0 || cy < 0 || cx >= g.cols || cy >= g.rows) return;
    var i = cy * g.cols + cx;
    if (v > g.lum[i]) { g.lum[i] = v; hit = i; }
  }

  /* colour the cell the last write landed in */
  function tint(r, gg, b) {
    if (hit < 0) return;
    var o = hit * 4;
    g.rgb[o] = r; g.rgb[o + 1] = gg; g.rgb[o + 2] = b; g.rgb[o + 3] = 255;
    g.hasRGB = true;
  }

  /* A point in world space. Returns false only when the point is
     behind the camera, so a caller that walks upward can stop. */
  function splat(x, y, z, v) {
    hit = -1;
    if (!cam.project(x, y, z, out)) return false;
    var cx = (out[0] / g.cw) | 0, cy = (out[1] / g.ch) | 0;
    if (cx < 0 || cy < 0 || cx >= g.cols || cy >= g.rows) return true;
    var i = cy * g.cols + cx, d = out[2], had = g.depth[i];
    if (!depthOn) {
      /* depth is still kept, because the colour spread reads it,
         but the brighter value still wins */
      if (v > g.lum[i]) { g.lum[i] = v; g.depth[i] = d; hit = i; }
      return true;
    }
    if (d < had - 0.3) { g.depth[i] = d; g.lum[i] = v; hit = i; }  /* nearer wins */
    else if (d < had + 0.3 && v > g.lum[i]) { g.lum[i] = v; hit = i; }  /* one surface */
    return true;
  }

  /* ============================================================
     WARP — fold and bend the finished grid.
     ------------------------------------------------------------
     This runs after a style has filled the grid and before the
     levels are worked out, so it applies to EVERY style at once,
     the video ones included. It costs one pass over the cells,
     which is nothing next to filling them.

     Sampling is nearest neighbour on purpose. Softening a grid of
     characters only turns two crisp glyphs into one wrong one.
     ============================================================ */
  var wLum = null, wDep = null, wRgb = null;

  function warp(p) {
    var sym = p.sym, polar = p.polar, twist = p.twist;
    var kal = p.kal, keep = Math.round(p.kalKeep) | 0;
    var doSym = sym && sym !== "off";
    var doKal = kal && kal !== "off";
    var doPol = polar && polar !== "off";
    if (!doSym && !doKal && !doPol) return;
    var cols = g.cols, rows = g.rows, n = cols * rows;
    if (!wLum || wLum.length !== n) {
      wLum = new Float32Array(n);
      wDep = new Float32Array(n);
      wRgb = new Uint8ClampedArray(n * 4);
    }
    var TAU = Math.PI * 2;
    for (var y = 0, i = 0; y < rows; y++) {
      for (var x = 0; x < cols; x++, i++) {
        var u = (x + 0.5) / cols, v = (y + 0.5) / rows;

        if (polar && polar !== "off") {
          /* The cell grid is not square, so the radius is measured
             in the shape the frame is really in. A circle worked
             out in cells comes back as an ellipse on screen. */
          var dx = (u - 0.5) * 2;
          var dy = (v - 0.5) * 2;
          var r = Math.sqrt(dx * dx + dy * dy) * 0.7071;
          var a = Math.atan2(dy, dx) / TAU + 0.5;
          if (twist) a += twist * r;
          u = a - Math.floor(a);
          if (polar === "tunnel") {
            var d = 0.22 / (r < 0.02 ? 0.02 : r);
            v = d - Math.floor(d);
          } else {
            v = r > 1 ? 1 : r;                  /* dome */
          }
        }

        /* SYMMETRY folds AND stretches: the half it keeps is opened
           out to the full width, so the whole picture is still in
           there, just doubled. */
        if (doSym) {
          u = (u < 0.5 ? u : 1 - u) * 2;
          if (sym === "quad") v = (v < 0.5 ? v : 1 - v) * 2;
        }

        /* KALEIDOSCOPE folds WITHOUT stretching: the half or quarter
           it keeps stays where it is at its own size, and is copied
           into the rest. The other half of the picture is thrown
           away, which is what a real kaleidoscope does and why it
           looks different from the fold above. KEEP says which part
           survives. */
        if (doKal) {
          if (kal === "quad") {
            u = ((keep === 1 || keep === 3) === (u > 0.5)) ? u : 1 - u;
            v = ((keep === 2 || keep === 3) === (v > 0.5)) ? v : 1 - v;
          } else if (keep === 2 || keep === 3) {
            v = ((keep === 3) === (v > 0.5)) ? v : 1 - v;   /* top or bottom */
          } else {
            u = ((keep === 1) === (u > 0.5)) ? u : 1 - u;   /* left or right */
          }
        }

        var sx = Math.floor(u * cols), sy = Math.floor(v * rows);
        if (sx < 0) sx = 0; else if (sx >= cols) sx = cols - 1;
        if (sy < 0) sy = 0; else if (sy >= rows) sy = rows - 1;
        var j = sy * cols + sx;
        wLum[i] = g.lum[j];
        wDep[i] = g.depth[j];
        if (g.hasRGB) {
          wRgb[i * 4] = g.rgb[j * 4];
          wRgb[i * 4 + 1] = g.rgb[j * 4 + 1];
          wRgb[i * 4 + 2] = g.rgb[j * 4 + 2];
          wRgb[i * 4 + 3] = g.rgb[j * 4 + 3];
        }
      }
    }
    g.lum.set(wLum);
    g.depth.set(wDep);
    if (g.hasRGB) g.rgb.set(wRgb);
  }

  return {
    begin: begin, splat: splat, cell: splatScreen, tint: tint, warp: warp,
    shapeOf: shapeOf,
    get: function () { return g; }
  };
})();
/*<INK>*/
/* ============================================================
   INK — one colour for each cell of the grid.
   ------------------------------------------------------------
   Every style shares this stage. It takes the grid and gives
   back a small RGBA map, one pixel for each cell. Compose then
   pours that map through the glyph mask.

   Working at cell size and not at pixel size is what keeps the
   cost flat: a 110 by 60 grid is 6600 pixels, whatever the
   render width is.

   Modes:
     mono      one ink
     grad      two inks along an axis
     spread    the ink hue opens out around the wheel
     palette   a palette. With a picture it snaps to the nearest
               entry. Without one it ramps by brightness, so the
               three audio styles can use all 32 palettes.
     source    the colours of the picture. ASCIIFY only.

   BEAT lifts the whole map with the low end of the track.
   ============================================================ */
var Ink = (function () {
  var C = Core;

  /* ---------- colour conversion ---------- */
  function hexRGB(h) {
    return [parseInt(h.slice(1, 3), 16), parseInt(h.slice(3, 5), 16), parseInt(h.slice(5, 7), 16)];
  }
  function rgb2hsl(r, g, b) {
    r /= 255; g /= 255; b /= 255;
    var mx = Math.max(r, g, b), mn = Math.min(r, g, b), l = (mx + mn) / 2;
    if (mx === mn) return [0, 0, l];
    var d = mx - mn, sat = l > 0.5 ? d / (2 - mx - mn) : d / (mx + mn), h;
    if (mx === r) h = ((g - b) / d + (g < b ? 6 : 0)) / 6;
    else if (mx === g) h = ((b - r) / d + 2) / 6;
    else h = ((r - g) / d + 4) / 6;
    return [h, sat, l];
  }
  function h2c(p, q, t) {
    if (t < 0) t += 1; if (t > 1) t -= 1;
    if (t < 1 / 6) return p + (q - p) * 6 * t;
    if (t < 1 / 2) return q;
    if (t < 2 / 3) return p + (q - p) * (2 / 3 - t) * 6;
    return p;
  }
  function hsl2rgb(h, sat, l) {
    h = ((h % 1) + 1) % 1;
    sat = C.clamp(sat, 0, 1); l = C.clamp(l, 0, 1);
    if (sat === 0) { var v = l * 255; return [v, v, v]; }
    var q = l < 0.5 ? l * (1 + sat) : l + sat - l * sat, p = 2 * l - q;
    return [h2c(p, q, h + 1 / 3) * 255, h2c(p, q, h) * 255, h2c(p, q, h - 1 / 3) * 255];
  }

  /* ---------- palettes ---------- */
  var palCache = {}, palKey = "";
  function parseList(text) {
    var list = (String(text).match(/#[0-9a-f]{6}/gi) || ["#000000", "#ffffff"]);
    var a = new Int16Array(list.length * 3);
    for (var i = 0; i < list.length; i++) {
      var c = hexRGB(list[i]);
      a[i * 3] = c[0]; a[i * 3 + 1] = c[1]; a[i * 3 + 2] = c[2];
    }
    return a;
  }
  /* The ramp is the same palette put in order of brightness. A
     palette read in its stored order gives a ramp that jumps about,
     which reads as noise instead of shading. */
  function rampOf(flat) {
    var n = flat.length / 3, idx = [], i;
    for (i = 0; i < n; i++) idx.push(i);
    idx.sort(function (a, b) {
      var la = 0.2126 * flat[a * 3] + 0.7152 * flat[a * 3 + 1] + 0.0722 * flat[a * 3 + 2];
      var lb = 0.2126 * flat[b * 3] + 0.7152 * flat[b * 3 + 1] + 0.0722 * flat[b * 3 + 2];
      return la - lb;
    });
    var o = new Int16Array(n * 3);
    for (i = 0; i < n; i++) {
      o[i * 3] = flat[idx[i] * 3];
      o[i * 3 + 1] = flat[idx[i] * 3 + 1];
      o[i * 3 + 2] = flat[idx[i] * 3 + 2];
    }
    return o;
  }
  function getPal(name, customText) {
    var key = name === "custom" ? "custom|" + customText : name;
    if (palKey !== key) {
      var flat = name === "custom" ? parseList(customText)
        : parseList((PALETTES[name] || PALETTES.gameboy).c.join(" "));
      palCache = { flat: flat, ramp: rampOf(flat), n: flat.length / 3 };
      palKey = key;
    }
    return palCache;
  }

  /* ---------- the hue spread ----------
     Carried over from the parent. The ink hue opens out around the
     wheel. A grey ink has no hue to open, so it gains one as the
     spread widens. */
  var SPN = 65;
  var spreadLUT = null, spreadKey = "";
  function buildSpread(fg, amount) {
    var key = fg + "|" + amount.toFixed(3);
    if (key === spreadKey && spreadLUT) return spreadLUT;
    spreadKey = key;
    var c = hexRGB(fg), hsl = rgb2hsl(c[0], c[1], c[2]);
    var sTop = Math.max(hsl[1], amount * 0.75);
    var a = new Uint8ClampedArray(SPN * 3);
    for (var i = 0; i < SPN; i++) {
      var u = i / (SPN - 1) - 0.5, f = Math.abs(u) * 2;
      var o = hsl2rgb(hsl[0] + u * amount, hsl[1] + (sTop - hsl[1]) * f, hsl[2]);
      a[i * 3] = o[0]; a[i * 3 + 1] = o[1]; a[i * 3 + 2] = o[2];
    }
    spreadLUT = a;
    return a;
  }

  /* ---------- the map ----------
     lev[i] is the tile of cell i, 0 for an empty one. shade[i] is
     how bright that cell is, 0 to 1. The two are not the same: a
     braille cell holds a bit mask and an edge cell holds a
     direction, and neither is a brightness. depth[i] is how far
     the cell is, for the styles that have a camera. */
  var map = null, mapN = 0;

  function build(gr, lev, shade, p, pulse) {
    var cols = gr.cols, rows = gr.rows, n = cols * rows;
    if (!map || mapN !== n) { map = new Uint8ClampedArray(n * 4); mapN = n; }
    var mode = p.inkMode;
    var tone = p.tone, boost = p.inkBoost;
    var lum = gr.lum, dep = gr.depth, srgb = gr.rgb, hasRGB = gr.hasRGB;

    /* the beat lifts the whole picture */
    var pl = 1 + (p.beat || 0) * (pulse || 0);
    if (pl > 2.1) pl = 2.1;

    var fg = hexRGB(p.fg), fg2 = hexRGB(p.fg2);
    var sp = null, pal = null, ramp = null, np = 0;
    if (mode === "spread") sp = buildSpread(p.fg, Math.max(0.01, p.spread));
    if (mode === "palette") {
      var pk = getPal(p.palette, p.palCustom);
      pal = pk.flat; ramp = pk.ramp; np = pk.n;
    }

    /* the gradient axis, in cell space */
    var cx = (cols - 1) / 2, cy = (rows - 1) / 2;
    var rm = Math.hypot(cx, cy) || 1;
    var ang = (p.inkAngle || 0) * Math.PI / 180;
    var ax = Math.cos(ang), ay = Math.sin(ang);

    /* the far cell, so depth can be turned into 0 to 1 */
    var maxD = 1e-6;
    if (p.spreadAxis === "depth") {
      for (var q = 0; q < n; q++) { var dq = dep[q]; if (dq < 1e29 && dq > maxD) maxD = dq; }
    }
    var invD = 1 / maxD;

    for (var y = 0, i = 0; y < rows; y++) {
      for (var x = 0; x < cols; x++, i++) {
        var o = i * 4;
        if (lev[i] === 0) { map[o] = map[o + 1] = map[o + 2] = 0; map[o + 3] = 0; continue; }
        var t = C.clamp(shade[i], 0, 1);
        var r, g, b;

        if (mode === "source" && hasRGB) {
          r = srgb[o]; g = srgb[o + 1]; b = srgb[o + 2];
        } else if (mode === "palette") {
          if (hasRGB) {
            /* nearest entry, weighted the way the eye weights it */
            var sr = srgb[o], sg = srgb[o + 1], sb = srgb[o + 2];
            var best = 0, bd = 1e9;
            for (var k = 0; k < np; k++) {
              var dr = sr - pal[k * 3], dg = sg - pal[k * 3 + 1], db = sb - pal[k * 3 + 2];
              var dd = dr * dr * 0.3 + dg * dg * 0.59 + db * db * 0.11;
              if (dd < bd) { bd = dd; best = k; }
            }
            r = pal[best * 3]; g = pal[best * 3 + 1]; b = pal[best * 3 + 2];
          } else {
            /* no picture, so the level picks the entry */
            var pi = Math.min(np - 1, Math.round(t * (np - 1))) * 3;
            r = ramp[pi]; g = ramp[pi + 1]; b = ramp[pi + 2];
          }
        } else if (mode === "grad") {
          var u = 0.5 + ((x - cx) * ax + (y - cy) * ay) / (rm * 2);
          u = C.clamp(u, 0, 1);
          r = fg[0] + (fg2[0] - fg[0]) * u;
          g = fg[1] + (fg2[1] - fg[1]) * u;
          b = fg[2] + (fg2[2] - fg[2]) * u;
        } else if (mode === "spread") {
          var s;
          switch (p.spreadAxis) {
            case "vert": s = y / Math.max(1, rows - 1); break;
            case "horiz": s = x / Math.max(1, cols - 1); break;
            case "diag": s = (x / Math.max(1, cols - 1) + y / Math.max(1, rows - 1)) / 2; break;
            case "radial": s = Math.min(1, Math.hypot(x - cx, y - cy) / rm); break;
            case "depth": s = dep[i] < 1e29 ? C.clamp(dep[i] * invD, 0, 1) : 1; break;
            default: s = t;
          }
          var si = Math.round(s * (SPN - 1)) * 3;
          r = sp[si]; g = sp[si + 1]; b = sp[si + 2];
        } else {
          r = fg[0]; g = fg[1]; b = fg[2];
        }

        /* TONE lets the level shade the ink as well as pick the
           glyph. At 0 the ink is flat, which is the GLYPHMOSH look.
           At 0.55 it matches the parent visualiser. */
        var sh = (1 - tone * 0.55 * (1 - t)) * pl;
        if (boost !== 1) {
          var l = 0.2126 * r + 0.7152 * g + 0.0722 * b;
          r = l + (r - l) * boost; g = l + (g - l) * boost; b = l + (b - l) * boost;
        }
        map[o] = r * sh; map[o + 1] = g * sh; map[o + 2] = b * sh; map[o + 3] = 255;
      }
    }
    return map;
  }

  return {
    build: build, hexRGB: hexRGB, rgb2hsl: rgb2hsl, hsl2rgb: hsl2rgb,
    getPal: getPal, buildSpread: buildSpread, SPN: SPN
  };
})();
/*<ATLAS>*/
/* ============================================================
   ATLAS — every tile is drawn once, then blitted for each cell.
   ------------------------------------------------------------
   Carried over from GLYPHMOSH v2.1.1. The tile size changes with
   the render width, so the atlas is rebuilt when you export. The
   key holds every input, so it is built once and no more.
   ============================================================ */
var Atlas = (function () {
  var cv = null, cx = null;
  var key = "", tiles = 0, cols = 1, tw = 0, th = 0;

  function make() {
    if (cv) return;
    cv = newCanvas();
    cx = cv.getContext("2d");
  }

  /* ---------- the emoji ramp ----------
     Each emoji is drawn once on a small canvas and its light is
     measured (brightness times cover). The set is then sorted dark
     to light, so the ramp is right for whatever font the device
     has. Index 0 is a space, so the darkest cells stay empty. */
  var emoCv = null, emoCx = null, emoKey = "", emoRamp = null;
  function splitEmoji(str) {
    str = String(str || "").replace(/\s+/g, "");
    if (typeof Intl !== "undefined" && Intl.Segmenter) {
      var seg = new Intl.Segmenter(undefined, { granularity: "grapheme" });
      var out = [];
      for (var it = seg.segment(str)[Symbol.iterator](), r = it.next(); !r.done; r = it.next()) out.push(r.value.segment);
      return out;
    }
    return Array.from(str);
  }
  function emojiFont() {
    return EMOJI_FALLBACK;
  }
  function emojiRamp(p) {
    var set = p.emojiSet === "custom" ? p.emojiCustom : (EMOJI_SETS[p.emojiSet] || EMOJI_SETS.mixed).s;
    var key = p.mode + "|" + set;
    if (key === emoKey && emoRamp) return emoRamp;
    var list = splitEmoji(set);
    if (list.length < 1) list = splitEmoji(EMOJI_SETS.mixed.s);
    if (!emoCv) {
      emoCv = newCanvas();
      emoCv.width = emoCv.height = 40;
      emoCx = emoCv.getContext("2d", { willReadFrequently: true });
    }
    var font = emojiFont(p), scored = [];
    emoCx.font = "32px " + font;
    emoCx.textAlign = "center"; emoCx.textBaseline = "middle";
    for (var i = 0; i < list.length; i++) {
      emoCx.clearRect(0, 0, 40, 40);
      emoCx.fillStyle = "#fff";
      emoCx.fillText(list[i], 20, 21);
      var d = emoCx.getImageData(0, 0, 40, 40).data, sum = 0;
      for (var q = 0; q < d.length; q += 4) sum += (0.2126 * d[q] + 0.7152 * d[q + 1] + 0.0722 * d[q + 2]) * d[q + 3];
      scored.push({ e: list[i], v: sum, i: i });
    }
    scored.sort(function (a, b) { return (a.v - b.v) || (a.i - b.i); });
    emoRamp = [" "].concat(scored.map(function (x) { return x.e; }));
    emoKey = key;
    return emoRamp;
  }

  /* the ramp of characters for the current mode. For emoji it is an
     array, for the others a string; ramp[j] and .length work on both. */
  function rampChars(p) {
    if (isEmojiMode(p.mode)) return emojiRamp(p);
    if (p.mode === "shade") return " \u2591\u2592\u2593\u2588";
    if (p.mode === "edges") return " ";
    var s = (p.charset === "custom" ? p.custom : (CHARSETS[p.charset] || CHARSETS.standard).s);
    return s && s.length > 1 ? s : " .:-=+*#%@";
  }
  function isCharMode(p) {
    return p.mode === "ascii" || p.mode === "shade" ||
      p.mode === "braille" || p.mode === "edges";
  }
  /* how many levels the mode offers */
  function levelsOf(p) {
    if (p.mode === "braille") return 2;
    return Math.max(2, rampChars(p).length);
  }
  /* does the mode add the four edge tiles */
  function edgeExtra(p) {
    return (p.mode === "ascii" || p.mode === "shade" || p.mode === "edges") ? 4 : 0;
  }

  function build(p, cellW, cellH) {
    make();
    var emo = isEmojiMode(p.mode);
    var ramp = rampChars(p);
    var n = p.mode === "braille" ? 256 : (p.mode === "edges" ? 1 : Math.max(2, ramp.length));
    var extra = edgeExtra(p);
    var total = n + extra;
    var w = Math.max(2, Math.round(cellW)), h = Math.max(2, Math.round(cellH));
    var k = [p.mode, emo ? ramp.join("") : ramp, p.font, p.weight, p.glyphScale, p.gap, w, h, total].join("|");
    if (k === key) return { cv: cv, n: n, cols: cols, tw: tw, th: th, total: total, key: k, color: emo };
    key = k; tiles = n; tw = w; th = h;
    cols = Math.min(total, 32);
    var arows = Math.ceil(total / cols);
    cv.width = cols * w; cv.height = arows * h;
    cx.clearRect(0, 0, cv.width, cv.height);
    cx.fillStyle = "#fff"; cx.strokeStyle = "#fff";

    var inset = p.gap * 0.5;
    var iw = w - p.gap, ih = h - p.gap;
    var font = (FONTS[p.font] || FONTS.sysmono).f;

    /* Fit the glyph in the cell with a real measurement. A fixed
       ratio broke on fonts that are wider than they are tall. */
    cx.font = p.weight + " 100px " + font;
    var wr = Math.max(0.05, cx.measureText("\u2588M").width / 200);
    var fontPx = Math.min(h, w / wr) * p.glyphScale;
    cx.font = p.weight + " " + fontPx + "px " + font;
    cx.textAlign = "center"; cx.textBaseline = "middle";

    function put(i, fn) {
      var x = (i % cols) * w, y = Math.floor(i / cols) * h;
      cx.save(); cx.translate(x, y); fn(); cx.restore();
    }

    var i;
    if (emo) {
      /* in full colour; tile 0 stays empty */
      cx.font = Math.max(2, Math.min(w, h) * 0.92 * p.glyphScale) + "px " + emojiFont(p);
      for (i = 1; i < n; i++) {
        (function (j) { put(j, function () { cx.fillText(ramp[j], w / 2, h / 2 + h * 0.04); }); })(i);
      }
    } else if (p.mode === "braille") {
      for (i = 0; i < 256; i++) {
        (function (j) { put(j, function () { cx.fillText(String.fromCharCode(0x2800 + j), w / 2, h / 2); }); })(i);
      }
    } else if (p.mode === "ascii") {
      for (i = 0; i < n; i++) {
        (function (j) { put(j, function () { cx.fillText(ramp[j], w / 2, h / 2); }); })(i);
      }
    } else if (p.mode === "shade") {
      /* density blocks made by hand, so they stay crisp at any size */
      for (i = 0; i < n; i++) {
        (function (j) {
          put(j, function () {
            var d = j / (n - 1);
            if (d <= 0) return;
            if (d >= 1) { cx.fillRect(inset, inset, iw, ih); return; }
            var px = Math.max(1, Math.round(iw / 6)), py = Math.max(1, Math.round(ih / 8));
            for (var y = 0; y < ih; y += py) {
              for (var x = 0; x < iw; x += px) {
                var bx = Math.floor(x / px) & 7, by = Math.floor(y / py) & 7;
                if (BAYER8[by * 8 + bx] < d) cx.fillRect(inset + x, inset + y, px, py);
              }
            }
          });
        })(i);
      }
    } else if (p.mode === "halftone") {
      for (i = 0; i < n; i++) {
        (function (j) {
          put(j, function () {
            var d = j / (n - 1);
            if (d <= 0) return;
            var r = Math.sqrt(d) * Math.min(iw, ih) * 0.5 * 1.28;
            cx.beginPath();
            cx.arc(w / 2, h / 2, Math.min(r, Math.max(iw, ih) * 0.62), 0, 6.2832);
            cx.fill();
          });
        })(i);
      }
    } else if (p.mode === "squares") {
      for (i = 0; i < n; i++) {
        (function (j) {
          put(j, function () {
            var d = j / (n - 1);
            if (d <= 0) return;
            var bw = Math.sqrt(d) * iw, bh = Math.sqrt(d) * ih;
            cx.fillRect((w - bw) / 2, (h - bh) / 2, bw, bh);
          });
        })(i);
      }
    } else if (p.mode === "edges") {
      put(0, function () { });
    }
    if (extra) {
      for (var e = 0; e < 4; e++) {
        (function (j) {
          put(n + j, function () { cx.fillText(EDGE_CHARS[j], w / 2, h / 2); });
        })(e);
      }
    }
    return { cv: cv, n: n, cols: cols, tw: tw, th: th, total: total, key: k, color: emo };
  }

  return {
    build: build, rampChars: rampChars, isCharMode: isCharMode,
    levelsOf: levelsOf, edgeExtra: edgeExtra
  };
})();
/*<GL>*/
/* ============================================================
   GLPAINT — the grid becomes pixels on the graphics card.
   ------------------------------------------------------------
   The 2D painter drew one tile for each cell. At 110 columns
   that is 3630 calls into the canvas for every frame, and a
   measurement put them at 12.5 ms of the 12.9 ms a frame spent
   drawing. The pixels were never the cost: 3630 small draws
   took 11.9 ms while 363 draws covering the same area took
   1.3 ms. It was the crossing, about three microseconds each
   time, 32.7 million times in a five minute export.

   So this draws no cells at all. It sends two small pictures
   to the card — which tile each cell holds, and what colour it
   is — and one shader works out, for every pixel of the frame,
   which cell it falls in and what belongs there. One call.

   Nothing above this changes. Grid, levels and ink are the
   same pure maths as before, so the export still agrees with
   the preview, and the proof of that still holds.

   If a browser will not give a WebGL2 context, Compose falls
   back to the 2D painter and everything still works.
   ============================================================ */
var GLPaint = (function () {

  var VS =
    "#version 300 es\n" +
    "void main(){\n" +
    "  vec2 p = vec2(float((gl_VertexID << 1) & 2), float(gl_VertexID & 2));\n" +
    "  gl_Position = vec4(p * 2.0 - 1.0, 0.0, 1.0);\n" +
    "}\n";

  /* ---------- pass 1: the glyphs, with their ink ---------- */
  var FS_LAYER =
    "#version 300 es\n" +
    "precision highp float;\n" +
    "uniform vec2 uSize;\n" +
    "uniform vec2 uGrid;\n" +
    "uniform vec2 uAtlasGrid;\n" +
    "uniform vec2 uTile;\n" +
    "uniform sampler2D uAtlas;\n" +
    "uniform sampler2D uLev;\n" +
    "uniform sampler2D uInk;\n" +
    "uniform sampler2D uSrc;\n" +
    "uniform int uSolid;\n" +
    "uniform int uColorGlyph;\n" +
    "out vec4 oCol;\n" +
    "void main(){\n" +
    "  vec2 g = vec2(gl_FragCoord.x, uSize.y - gl_FragCoord.y) / uSize * uGrid;\n" +
    "  vec2 cell = floor(g);\n" +
    "  vec2 cuv = (cell + 0.5) / uGrid;\n" +
    /* PIXELATE has no glyphs. The cells are the picture. */
    "  if (uSolid == 1) { oCol = vec4(texture(uSrc, cuv).rgb, 1.0); return; }\n" +
    "  vec4 lv = texture(uLev, cuv);\n" +
    "  float tile = floor(lv.r * 255.0 + 0.5) + floor(lv.g * 255.0 + 0.5) * 256.0;\n" +
    "  if (tile < 0.5) { oCol = vec4(0.0); return; }\n" +
    "  float ax = mod(tile, uAtlasGrid.x);\n" +
    "  float ay = floor(tile / uAtlasGrid.x);\n" +
    /* Hold the sample half a texel inside the tile, or the filter
       would fetch the neighbouring glyph at the tile edge. */
    "  vec2 inset = 0.5 / uTile;\n" +
    "  vec2 uv = (vec2(ax, ay) + clamp(fract(g), inset, 1.0 - inset)) / uAtlasGrid;\n" +
    "  vec4 ag = texture(uAtlas, uv);\n" +
    "  float a = ag.a;\n" +
    "  vec4 ink = texture(uInk, cuv);\n" +
    /* EMOJI KEEP THEIR OWN COLOURS. The ink pours nothing in, but
       its alpha still applies, so tone and the rest still work. A
       colour atlas is uploaded premultiplied, so its rgb is already
       multiplied by its own alpha and the linear filter cannot pull
       dark fringes in from the empty texels round each emoji. */
    "  if (uColorGlyph == 1) { oCol = vec4(ag.rgb * ink.a, a * ink.a); return; }\n" +
    "  a *= ink.a;\n" +
    "  oCol = vec4(ink.rgb * a, a);\n" +   /* kept multiplied through by alpha */
    "}\n";

  /* ---------- halve a picture, for the glow ---------- */
  var FS_DOWN =
    "#version 300 es\n" +
    "precision highp float;\n" +
    "uniform sampler2D uTex;\n" +
    "uniform vec2 uSize;\n" +
    "uniform vec2 uStep;\n" +
    "out vec4 oCol;\n" +
    "void main(){\n" +
    "  vec2 uv = gl_FragCoord.xy / uSize;\n" +
    "  vec4 s = texture(uTex, uv + vec2(-0.5, -0.5) * uStep);\n" +
    "  s += texture(uTex, uv + vec2(0.5, -0.5) * uStep);\n" +
    "  s += texture(uTex, uv + vec2(-0.5, 0.5) * uStep);\n" +
    "  s += texture(uTex, uv + vec2(0.5, 0.5) * uStep);\n" +
    "  oCol = s * 0.25;\n" +
    "}\n";

  /* ---------- pass 2: background, layer, then the effects ---------- */
  var FS_MIX =
    "#version 300 es\n" +
    "precision highp float;\n" +
    "uniform vec2 uSize;\n" +
    "uniform vec2 uGrid;\n" +
    "uniform sampler2D uLayer;\n" +
    "uniform sampler2D uBlurA;\n" +
    "uniform sampler2D uBlurB;\n" +
    "uniform sampler2D uSrc;\n" +
    "uniform vec3 uBg;\n" +
    "uniform vec3 uBg2;\n" +
    "uniform int uBgMode;\n" +
    "uniform float uBgAngle;\n" +
    "uniform float uBgImage;\n" +
    "uniform float uGlow;\n" +
    "uniform float uScan;\n" +
    "uniform float uScanSize;\n" +
    "uniform float uGrain;\n" +
    "uniform float uVig;\n" +
    "uniform vec2 uSplit;\n" +
    "uniform int uSplitN;\n" +
    "uniform vec3 uSplitC[3];\n" +
    "out vec4 oCol;\n" +
    "float hash(vec2 p){\n" +
    "  vec3 q = fract(vec3(p.xyx) * 0.1031);\n" +
    "  q += dot(q, q.yzx + 33.33);\n" +
    "  return fract((q.x + q.y) * q.z);\n" +
    "}\n" +
    "float over(float b, float s){\n" +
    "  return b <= 0.5 ? 2.0 * b * s : 1.0 - 2.0 * (1.0 - b) * (1.0 - s);\n" +
    "}\n" +
    "void main(){\n" +
    "  vec2 uv = gl_FragCoord.xy / uSize;\n" +
    "  float yTop = uSize.y - gl_FragCoord.y;\n" +
    "  vec3 col = uBg;\n" +
    "  if (uBgMode == 1) {\n" +
    "    vec2 c = uSize * 0.5;\n" +
    "    vec2 d = vec2(cos(uBgAngle), -sin(uBgAngle));\n" +
    "    float r = length(uSize) * 0.5;\n" +
    "    float t = clamp((dot(gl_FragCoord.xy - c, d) + r) / (2.0 * r), 0.0, 1.0);\n" +
    "    col = mix(uBg, uBg2, t);\n" +
    "  } else if (uBgMode == 2) { col = vec3(0.0); }\n" +
    "  if (uBgImage > 0.0) {\n" +
    "    vec2 cuv = (floor(vec2(gl_FragCoord.x, yTop) / uSize * uGrid) + 0.5) / uGrid;\n" +
    "    col = mix(col, texture(uSrc, cuv).rgb, uBgImage);\n" +
    "  }\n" +
    "  vec4 L = texture(uLayer, uv);\n" +
    "  col = col * (1.0 - L.a) + L.rgb;\n" +
    "  for (int i = 0; i < 3; i++) {\n" +
    "    if (i >= uSplitN) break;\n" +
    "    float s = (i == 0) ? -1.0 : ((i == 1 && uSplitN == 3) ? 0.0 : 1.0);\n" +
    "    vec2 o = uSplit * s / uSize;\n" +
    "    col += uSplitC[i] * texture(uLayer, uv - vec2(o.x, -o.y)).a * 0.55;\n" +
    "  }\n" +
    "  if (uGlow > 0.0) {\n" +
    "    col += texture(uBlurA, uv).rgb * uGlow * 0.75;\n" +
    "    col += texture(uBlurB, uv).rgb * uGlow * 0.55;\n" +
    "  }\n" +
    "  if (uScan > 0.0) {\n" +
    "    if (mod(yTop, uScanSize * 2.0) < uScanSize) col *= (1.0 - uScan);\n" +
    "  }\n" +
    "  if (uGrain > 0.0) {\n" +
    "    float n = hash(mod(vec2(gl_FragCoord.x, yTop), 128.0));\n" +
    "    col = mix(col, vec3(over(col.r, n), over(col.g, n), over(col.b, n)), uGrain);\n" +
    "  }\n" +
    "  if (uVig > 0.0) {\n" +
    "    float d = length(gl_FragCoord.xy - uSize * 0.5);\n" +
    "    float r0 = min(uSize.x, uSize.y) * 0.25;\n" +
    "    float r1 = max(uSize.x, uSize.y) * 0.72;\n" +
    "    col *= 1.0 - uVig * clamp((d - r0) / max(1.0, r1 - r0), 0.0, 1.0);\n" +
    "  }\n" +
    "  oCol = vec4(col, 1.0);\n" +
    "}\n";

  function compile(gl, kind, src) {
    var sh = gl.createShader(kind);
    gl.shaderSource(sh, src);
    gl.compileShader(sh);
    if (!gl.getShaderParameter(sh, gl.COMPILE_STATUS)) {
      throw new Error(gl.getShaderInfoLog(sh) || "shader");
    }
    return sh;
  }
  function program(gl, fs) {
    var p = gl.createProgram();
    gl.attachShader(p, compile(gl, gl.VERTEX_SHADER, VS));
    gl.attachShader(p, compile(gl, gl.FRAGMENT_SHADER, fs));
    gl.linkProgram(p);
    if (!gl.getProgramParameter(p, gl.LINK_STATUS)) {
      throw new Error(gl.getProgramInfoLog(p) || "link");
    }
    var u = {}, n = gl.getProgramParameter(p, gl.ACTIVE_UNIFORMS);
    for (var i = 0; i < n; i++) {
      var nm = gl.getActiveUniform(p, i).name.replace("[0]", "");
      u[nm] = gl.getUniformLocation(p, nm);
    }
    return { p: p, u: u };
  }

  function Painter(cv) {
    var gl = null;
    try {
      gl = cv.getContext("webgl2", {
        alpha: false, antialias: false, depth: false, stencil: false,
        premultipliedAlpha: false, preserveDrawingBuffer: true,
        powerPreference: "high-performance"
      });
    } catch (e) { gl = null; }
    if (!gl) return null;

    var pLayer, pDown, pMix;
    try {
      pLayer = program(gl, FS_LAYER);
      pDown = program(gl, FS_DOWN);
      pMix = program(gl, FS_MIX);
    } catch (e) { return null; }

    var vao = gl.createVertexArray();
    var texAtlas = null, atlasKey = "";
    var texLev = gl.createTexture(), texInk = gl.createTexture(), texSrc = gl.createTexture();
    var fbo = gl.createFramebuffer();
    var layerTex = null, layerW = 0, layerH = 0;
    var blur = [];                 /* four halvings, keeping two of them */
    var levBytes = null, srcBlank = new Uint8Array(4);

    function mkTex(filter) {
      var t = gl.createTexture();
      gl.bindTexture(gl.TEXTURE_2D, t);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, filter);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, filter);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
      return t;
    }
    function setup(t, filter) {
      gl.bindTexture(gl.TEXTURE_2D, t);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, filter);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, filter);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    }
    setup(texLev, gl.NEAREST);
    setup(texInk, gl.NEAREST);
    setup(texSrc, gl.NEAREST);

    function sizeTargets(w, h) {
      if (layerTex && layerW === w && layerH === h) return;
      layerW = w; layerH = h;
      if (layerTex) gl.deleteTexture(layerTex);
      layerTex = mkTex(gl.LINEAR);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, w, h, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);
      for (var i = 0; i < blur.length; i++) gl.deleteTexture(blur[i].t);
      blur = [];
      var bw = w, bh = h;
      for (var k = 0; k < 4; k++) {
        bw = Math.max(2, bw >> 1); bh = Math.max(2, bh >> 1);
        var t = mkTex(gl.LINEAR);
        gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, bw, bh, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);
        blur.push({ t: t, w: bw, h: bh });
      }
    }

    function target(tex, w, h) {
      gl.bindFramebuffer(gl.FRAMEBUFFER, tex ? fbo : null);
      if (tex) {
        gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0,
          gl.TEXTURE_2D, tex, 0);
      }
      gl.viewport(0, 0, w, h);
    }
    function bind(unit, tex, loc) {
      gl.activeTexture(gl.TEXTURE0 + unit);
      gl.bindTexture(gl.TEXTURE_2D, tex);
      if (loc) gl.uniform1i(loc, unit);
    }
    function quad() { gl.drawArrays(gl.TRIANGLES, 0, 3); }

    function hex(h) {
      return [parseInt(h.slice(1, 3), 16) / 255,
        parseInt(h.slice(3, 5), 16) / 255,
        parseInt(h.slice(5, 7), 16) / 255];
    }

    var SPLITS = {
      rb: ["#ff2040", "#20a0ff"],
      rgb: ["#ff0000", "#00ff00", "#0000ff"],
      cm: ["#00ffe0", "#ff00c8"]
    };

    function draw(gr, lv, p, at, inkMap, w, h, scale) {
      if (cv.width !== w || cv.height !== h) { cv.width = w; cv.height = h; }
      sizeTargets(w, h);
      gl.bindVertexArray(vao);
      gl.disable(gl.BLEND);
      gl.disable(gl.DEPTH_TEST);
      gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
      gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
      gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false);

      var cols = gr.cols, rows = gr.rows, n = cols * rows;
      var solid = (p.mode === "pixel" && gr.hasRGB) ? 1 : 0;

      /* which tile each cell holds, as two bytes: a braille cell
         goes past 255, so one will not carry it */
      if (!levBytes || levBytes.length !== n * 4) levBytes = new Uint8Array(n * 4);
      var lev = lv.lev;
      for (var i = 0, o = 0; i < n; i++, o += 4) {
        var t = lev[i];
        levBytes[o] = t & 255; levBytes[o + 1] = (t >> 8) & 255;
        levBytes[o + 2] = 0; levBytes[o + 3] = 255;
      }
      gl.bindTexture(gl.TEXTURE_2D, texLev);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, cols, rows, 0, gl.RGBA, gl.UNSIGNED_BYTE, levBytes);
      gl.bindTexture(gl.TEXTURE_2D, texInk);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, cols, rows, 0, gl.RGBA, gl.UNSIGNED_BYTE,
        new Uint8Array(inkMap.buffer, inkMap.byteOffset, n * 4));
      gl.bindTexture(gl.TEXTURE_2D, texSrc);
      if (gr.hasRGB) {
        gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, cols, rows, 0, gl.RGBA, gl.UNSIGNED_BYTE,
          new Uint8Array(gr.rgb.buffer, gr.rgb.byteOffset, n * 4));
      } else {
        gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, 1, 1, 0, gl.RGBA, gl.UNSIGNED_BYTE, srcBlank);
      }

      /* the atlas only changes when the glyphs or the cell size do */
      if (at && at.key !== atlasKey) {
        atlasKey = at.key;
        if (!texAtlas) texAtlas = mkTex(gl.LINEAR);
        gl.bindTexture(gl.TEXTURE_2D, texAtlas);
        if (at.color) gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, true);
        gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, at.cv);
        if (at.color) gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false);
      }

      /* pass 1: the glyph layer */
      target(layerTex, w, h);
      gl.clearColor(0, 0, 0, 0);
      gl.clear(gl.COLOR_BUFFER_BIT);
      gl.useProgram(pLayer.p);
      gl.uniform2f(pLayer.u.uSize, w, h);
      gl.uniform2f(pLayer.u.uGrid, cols, rows);
      gl.uniform1i(pLayer.u.uSolid, solid);
      gl.uniform1i(pLayer.u.uColorGlyph, at && at.color ? 1 : 0);
      if (at) {
        gl.uniform2f(pLayer.u.uAtlasGrid, at.cols, Math.ceil(at.total / at.cols));
        gl.uniform2f(pLayer.u.uTile, at.tw, at.th);
      } else {
        gl.uniform2f(pLayer.u.uAtlasGrid, 1, 1);
        gl.uniform2f(pLayer.u.uTile, 1, 1);
      }
      bind(0, texAtlas || texSrc, pLayer.u.uAtlas);
      bind(1, texLev, pLayer.u.uLev);
      bind(2, texInk, pLayer.u.uInk);
      bind(3, texSrc, pLayer.u.uSrc);
      quad();

      /* the glow: halve it four times, keep the third and the fourth */
      if (p.glow > 0) {
        gl.useProgram(pDown.p);
        var srcT = layerTex, sw = w, sh = h;
        for (var k = 0; k < blur.length; k++) {
          target(blur[k].t, blur[k].w, blur[k].h);
          gl.uniform2f(pDown.u.uSize, blur[k].w, blur[k].h);
          gl.uniform2f(pDown.u.uStep, 1 / sw, 1 / sh);
          bind(0, srcT, pDown.u.uTex);
          quad();
          srcT = blur[k].t; sw = blur[k].w; sh = blur[k].h;
        }
      }

      /* pass 2: everything else, straight to the screen */
      gl.bindFramebuffer(gl.FRAMEBUFFER, outFb); /* (neofx: or the engine's target) */
      gl.viewport(0, 0, w, h);
      gl.useProgram(pMix.p);
      gl.uniform2f(pMix.u.uSize, w, h);
      gl.uniform2f(pMix.u.uGrid, cols, rows);
      var bg = hex(p.bgMode === "none" ? "#000000" : p.bg);
      var bg2 = hex(p.bg2);
      gl.uniform3f(pMix.u.uBg, bg[0], bg[1], bg[2]);
      gl.uniform3f(pMix.u.uBg2, bg2[0], bg2[1], bg2[2]);
      gl.uniform1i(pMix.u.uBgMode, p.bgMode === "grad" ? 1 : (p.bgMode === "none" ? 2 : 0));
      gl.uniform1f(pMix.u.uBgAngle, p.bgAngle * Math.PI / 180);
      gl.uniform1f(pMix.u.uBgImage, gr.hasRGB ? p.bgImage : 0);
      gl.uniform1f(pMix.u.uGlow, p.glow);
      gl.uniform1f(pMix.u.uScan, p.scan);
      gl.uniform1f(pMix.u.uScanSize, Math.max(1, p.scanSize * scale));
      gl.uniform1f(pMix.u.uGrain, p.grain);
      gl.uniform1f(pMix.u.uVig, p.vignette);

      var list = (p.splitMode === "ink") ? [p.fg, p.fg2] : (SPLITS[p.splitMode] || SPLITS.rb);
      var nSplit = p.splitAmt > 0 ? list.length : 0;
      gl.uniform1i(pMix.u.uSplitN, nSplit);
      if (nSplit) {
        var a = p.splitAngle * Math.PI / 180, off = p.splitAmt * scale;
        gl.uniform2f(pMix.u.uSplit, Math.cos(a) * off, Math.sin(a) * off);
        var flat = new Float32Array(9);
        for (var q = 0; q < list.length && q < 3; q++) {
          var c = hex(list[q]);
          flat[q * 3] = c[0]; flat[q * 3 + 1] = c[1]; flat[q * 3 + 2] = c[2];
        }
        gl.uniform3fv(pMix.u.uSplitC, flat);
      } else {
        gl.uniform2f(pMix.u.uSplit, 0, 0);
      }
      bind(0, layerTex, pMix.u.uLayer);
      bind(1, blur.length ? blur[2].t : layerTex, pMix.u.uBlurA);
      bind(2, blur.length ? blur[3].t : layerTex, pMix.u.uBlurB);
      bind(3, texSrc, pMix.u.uSrc);
      quad();
      gl.bindVertexArray(null);
    }

    function dispose() {
      try {
        var e = gl.getExtension("WEBGL_lose_context");
        if (e) e.loseContext();
      } catch (err) { }
    }

    return { draw: draw, dispose: dispose, gl: gl };
  }

  /* One painter for each canvas. A context is not cheap to make and
     a browser only allows a handful at once, so they are kept. */
  var made = [];
  var outFb = null; /* (neofx) */
  function setOutput(fb) { outFb = fb || null; }
  function forCanvas(cv) {
    for (var i = 0; i < made.length; i++) if (made[i].cv === cv) return made[i].p;
    var p = null;
    try { p = Painter(cv); } catch (e) { p = null; }
    made.push({ cv: cv, p: p });
    return p;
  }
  function drop(cv) {
    for (var i = 0; i < made.length; i++) {
      if (made[i].cv === cv) {
        if (made[i].p) made[i].p.dispose();
        made.splice(i, 1);
        return;
      }
    }
  }

  return { forCanvas: forCanvas, drop: drop, setOutput: setOutput };
})();
/*<COMPOSE>*/
/* ============================================================
   COMPOSE — the grid becomes a picture.
   ------------------------------------------------------------
   Two halves, kept apart on purpose.

   levels()  is pure maths on the cell grid. No canvas, no DOM,
             no clock. It is the half that decides WHAT you see,
             so it is the half the offline test checks. Give it
             the same grid and the same settings and it gives
             back the same bytes, every time, at any size.

   paint()   turns those levels into pixels: blit the tiles,
             pour the ink through them, lay them over the
             background, then the effects. It only decides how
             large the picture is, never what is in it.

   That split is the whole reason a 1080p export agrees with a
   preview that dropped half its frames.
   ============================================================ */
var Compose = (function () {
  var C = Core;

  /* ---------- scratch canvases, made when first needed ---------- */
  var mask = null, xc = null;       /* the glyph mask */
  var inkc = null, ic = null;       /* the cell ink map */
  var srcc = null, sc = null;       /* the source colours, for ASCIIFY */
  var spl = null, hc = null;        /* the colour split layer */
  var bl1 = null, b1 = null, bl2 = null, b2 = null;   /* the glow */
  var noiseTile = null, scanPat = null, scanKey = "";
  var inkImg = null;
  var edgeX = null, edgeY = null;

  function mk() { return newCanvas(); }
  function need() {
    if (mask) return;
    mask = mk(); xc = mask.getContext("2d");
    inkc = mk(); ic = inkc.getContext("2d");
    srcc = mk(); sc = srcc.getContext("2d");
    spl = mk(); hc = spl.getContext("2d");
    bl1 = mk(); b1 = bl1.getContext("2d");
    bl2 = mk(); b2 = bl2.getContext("2d");
  }

  /* ---------- pure: quantise with an optional dither ---------- */
  function quantize(v, w, h, nLev, kind, amt, out) {
    var last = nLev - 1, T = w * h, i, x, y;
    if (kind === "none" || !kind) {
      for (i = 0; i < T; i++) out[i] = C.clamp(Math.round(v[i] * last), 0, last);
      return out;
    }
    if (kind === "bayer") {
      for (y = 0, i = 0; y < h; y++) {
        for (x = 0; x < w; x++, i++) {
          var t = (BAYER8[(y & 7) * 8 + (x & 7)] - 0.5) * amt;
          out[i] = C.clamp(Math.round(v[i] * last + t), 0, last);
        }
      }
      return out;
    }
    var e = new Float32Array(T);
    for (i = 0; i < T; i++) e[i] = v[i];
    var atk = kind === "atkinson";
    for (y = 0, i = 0; y < h; y++) {
      for (x = 0; x < w; x++, i++) {
        var old = e[i];
        var q = C.clamp(Math.round(old * last), 0, last);
        out[i] = q;
        var err = (old - q / last) * amt;
        if (atk) {
          var d8 = err / 8;
          if (x + 1 < w) e[i + 1] += d8;
          if (x + 2 < w) e[i + 2] += d8;
          if (y + 1 < h) {
            if (x > 0) e[i + w - 1] += d8;
            e[i + w] += d8;
            if (x + 1 < w) e[i + w + 1] += d8;
          }
          if (y + 2 < h) e[i + 2 * w] += d8;
        } else {
          if (x + 1 < w) e[i + 1] += err * 0.4375;
          if (y + 1 < h) {
            if (x > 0) e[i + w - 1] += err * 0.1875;
            e[i + w] += err * 0.3125;
            if (x + 1 < w) e[i + w + 1] += err * 0.0625;
          }
        }
      }
    }
    return out;
  }

  /* ---------- pure: edge direction, 0 flat, 1 to 4 the four slopes ---------- */
  function sobel(v, w, h, mag, dir) {
    for (var y = 0; y < h; y++) {
      for (var x = 0; x < w; x++) {
        var i = y * w + x;
        if (x === 0 || y === 0 || x === w - 1 || y === h - 1) { mag[i] = 0; dir[i] = 0; continue; }
        var a = v[i - w - 1], b = v[i - w], c = v[i - w + 1];
        var d = v[i - 1], f = v[i + 1];
        var g = v[i + w - 1], hh = v[i + w], k = v[i + w + 1];
        var gx = (c + 2 * f + k) - (a + 2 * d + g);
        var gy = (g + 2 * hh + k) - (a + 2 * b + c);
        mag[i] = Math.sqrt(gx * gx + gy * gy) / 5.657;
        var ang = Math.atan2(gy, gx) + Math.PI / 2;    /* the edge runs across the slope */
        ang = ((ang % Math.PI) + Math.PI) % Math.PI;
        dir[i] = Math.round(ang / Math.PI * 4) & 3;    /* 0:- 1:\ 2:| 3:/ */
      }
    }
  }

  /* ---------- pure: the grid becomes levels ----------
     gamma > 1 lifts the dark end. tSec drives the scramble, so a
     dropped frame in the preview and a full frame in the export
     land on the same pattern. */
  var levBuf = null, magBuf = null, dirBuf = null, tmpBuf = null, shadeBuf = null;
  function levels(gr, p, tSec, seed, gamma) {
    p = effective(p, gr);
    var cols = gr.cols, rows = gr.rows, n = cols * rows, i;
    if (!levBuf || levBuf.length !== n) {
      levBuf = new Int32Array(n);
      magBuf = new Float32Array(n);
      dirBuf = new Int32Array(n);
      tmpBuf = new Float32Array(n);
      shadeBuf = new Float32Array(n);
    }
    var nLev = Atlas.levelsOf(p);
    var last = nLev - 1;
    var g = gamma == null ? 1 : gamma;

    for (i = 0; i < n; i++) {
      var v = gr.lum[i];
      v = v < 0 ? 0 : (v > 1 ? 1 : v);
      tmpBuf[i] = g === 1 ? v : Math.pow(v, g);
    }

    if (p.mode === "braille") {
      /* two states for each dot, eight dots in one cell. The grid
         holds one value for each cell, so the cell is filled with
         a dot pattern taken from its own level. */
      var bits = tmpBuf;
      for (i = 0; i < n; i++) {
        var t = bits[i] + (p.thresh - 0.5) * -1;
        var d = C.clamp(t, 0, 1);
        var on = Math.round(d * 8);
        if (p.reverse) on = 8 - on;
        var m = 0;
        for (var q = 0; q < on; q++) m |= 1 << BRAILLE_ORDER[q];
        levBuf[i] = m;
        /* A braille cell holds a BIT MASK, not a level. Ink must not
           read it as one, or the colour would follow the dot pattern
           instead of the brightness. */
        shadeBuf[i] = on / 8;
      }
      return { lev: levBuf, nLev: 256, shade: shadeBuf };
    }

    if (p.mode === "edges") {
      sobel(tmpBuf, cols, rows, magBuf, dirBuf);
      for (i = 0; i < n; i++) {
        levBuf[i] = magBuf[i] > p.edgeThresh ? 1 + dirBuf[i] : 0;
        shadeBuf[i] = levBuf[i] ? 1 : 0;      /* a line is a line, not a tone */
      }
      return { lev: levBuf, nLev: 5, shade: shadeBuf };
    }

    quantize(tmpBuf, cols, rows, nLev, p.dither, p.ditherAmt, levBuf);
    if (p.reverse) for (i = 0; i < n; i++) levBuf[i] = last - levBuf[i];

    if (p.scramble > 0) {
      /* A scramble keyed to the wall clock would differ between the
         preview and the export. This is keyed to the time in the
         track, so both land on the same pattern. */
      var step = (Math.floor(tSec * Math.max(1, p.scrambleRate)) | 0);
      var gs = (seed ^ Math.imul(step, 2246822519)) >>> 0;
      for (var y = 0, j = 0; y < rows; y++) {
        for (var x = 0; x < cols; x++, j++) {
          if (levBuf[j] <= 0) continue;
          if (C.rnd(x, y, gs) < p.scramble) {
            levBuf[j] = 1 + Math.floor(C.rnd(x + 977, y + 401, gs) * last);
          }
        }
      }
    }

    for (i = 0; i < n; i++) shadeBuf[i] = levBuf[i] / last;

    if (p.edges && (p.mode === "ascii" || p.mode === "shade")) {
      sobel(tmpBuf, cols, rows, magBuf, dirBuf);
      for (i = 0; i < n; i++) {
        /* An edge tile sits past the end of the ramp. Its shade is
           kept from the cell under it, so the line takes the colour
           of the thing it outlines. */
        if (magBuf[i] > p.edgeThresh) levBuf[i] = nLev + dirBuf[i];
        else if (p.edgeOnly) { levBuf[i] = 0; shadeBuf[i] = 0; }
      }
    }
    return { lev: levBuf, nLev: nLev, shade: shadeBuf };
  }

  /* the eight braille dots, from the lightest pattern upward */
  var BRAILLE_ORDER = [0, 3, 1, 4, 2, 5, 6, 7];

  /* ---------- the background ---------- */
  function paintBG(tc, w, h, p) {
    if (p.bgMode === "none") { tc.clearRect(0, 0, w, h); return; }
    if (p.bgMode === "grad") {
      var a = p.bgAngle * Math.PI / 180;
      var r = Math.hypot(w, h) / 2, cx = w / 2, cy = h / 2;
      var gd = tc.createLinearGradient(cx - Math.cos(a) * r, cy - Math.sin(a) * r,
        cx + Math.cos(a) * r, cy + Math.sin(a) * r);
      gd.addColorStop(0, p.bg); gd.addColorStop(1, p.bg2);
      tc.fillStyle = gd; tc.fillRect(0, 0, w, h);
      return;
    }
    tc.fillStyle = p.bg; tc.fillRect(0, 0, w, h);
  }

  /* ---------- the effects ---------- */
  function makeNoise() {
    var c = mk(); c.width = c.height = 128;
    var g = c.getContext("2d"), d = g.createImageData(128, 128);
    /* The grain is one tile made once. A new tile for each frame
       would be a different picture at export time. */
    for (var i = 0, s = 0x9e3779b9 >>> 0; i < d.data.length; i += 4) {
      s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
      var v = s >>> 24;
      d.data[i] = d.data[i + 1] = d.data[i + 2] = v; d.data[i + 3] = 255;
    }
    g.putImageData(d, 0, 0);
    noiseTile = c;
  }
  function scanPattern(tc, size, amount) {
    var k = size + "|" + amount;
    if (!scanPat || k !== scanKey) {
      var c = mk(); c.width = 1; c.height = Math.max(2, size * 2);
      var g = c.getContext("2d");
      g.fillStyle = "rgba(0,0,0," + amount + ")";
      g.fillRect(0, 0, 1, size);
      scanPat = c; scanKey = k;
    }
    return tc.createPattern(scanPat, "repeat");
  }

  function postFX(tc, w, h, p, scale, layer) {
    if (p.splitAmt > 0 && layer) {
      var off = p.splitAmt * scale, a = p.splitAngle * Math.PI / 180;
      var dx = Math.cos(a) * off, dy = Math.sin(a) * off;
      var sets = {
        rb: [["#ff2040", -1], ["#20a0ff", 1]],
        rgb: [["#ff0000", -1], ["#00ff00", 0], ["#0000ff", 1]],
        cm: [["#00ffe0", -1], ["#ff00c8", 1]],
        ink: [[p.fg, -1], [p.fg2, 1]]
      };
      var list = sets[p.splitMode] || sets.rb;
      spl.width = w; spl.height = h;
      hc.setTransform(1, 0, 0, 1, 0, 0);
      for (var q = 0; q < list.length; q++) {
        hc.globalCompositeOperation = "source-over";
        hc.clearRect(0, 0, w, h);
        hc.drawImage(layer, 0, 0);
        hc.globalCompositeOperation = "source-in";
        hc.fillStyle = list[q][0];
        hc.fillRect(0, 0, w, h);
        tc.save();
        tc.globalCompositeOperation = "lighter";
        tc.globalAlpha = 0.55;
        tc.drawImage(spl, dx * list[q][1], dy * list[q][1]);
        tc.restore();
      }
    }
    if (p.glow > 0 && layer) {
      var w1 = Math.max(2, w >> 3), h1 = Math.max(2, h >> 3);
      bl1.width = w1; bl1.height = h1;
      b1.clearRect(0, 0, w1, h1);
      b1.imageSmoothingEnabled = true;
      b1.drawImage(layer, 0, 0, w1, h1);
      var w2 = Math.max(2, w1 >> 1), h2 = Math.max(2, h1 >> 1);
      bl2.width = w2; bl2.height = h2;
      b2.clearRect(0, 0, w2, h2);
      b2.imageSmoothingEnabled = true;
      b2.drawImage(bl1, 0, 0, w2, h2);
      tc.save();
      tc.globalCompositeOperation = "lighter";
      tc.imageSmoothingEnabled = true;
      tc.globalAlpha = p.glow * 0.75; tc.drawImage(bl1, 0, 0, w, h);
      tc.globalAlpha = p.glow * 0.55; tc.drawImage(bl2, 0, 0, w, h);
      tc.restore();
    }
    if (p.scan > 0) {
      tc.save();
      tc.fillStyle = scanPattern(tc, Math.max(1, Math.round(p.scanSize * scale)), p.scan);
      tc.fillRect(0, 0, w, h);
      tc.restore();
    }
    if (p.grain > 0) {
      if (!noiseTile) makeNoise();
      tc.save();
      tc.globalCompositeOperation = "overlay";
      tc.globalAlpha = p.grain;
      tc.fillStyle = tc.createPattern(noiseTile, "repeat");
      tc.fillRect(0, 0, w, h);
      tc.restore();
    }
    if (p.vignette > 0) {
      var vg = tc.createRadialGradient(w / 2, h / 2, Math.min(w, h) * 0.25,
        w / 2, h / 2, Math.max(w, h) * 0.72);
      vg.addColorStop(0, "rgba(0,0,0,0)");
      vg.addColorStop(1, "rgba(0,0,0," + p.vignette + ")");
      tc.save(); tc.fillStyle = vg; tc.fillRect(0, 0, w, h); tc.restore();
    }
  }

  /* ---------- the picture ----------
     target is the canvas to draw on. It is already the right size.
     scale is 1 for the preview and the export ratio for a render,
     so the effects keep the same weight at any size. */
  /* PIXELATE has no glyphs: the cells ARE the picture. Without a
     picture there is nothing to enlarge, so it becomes solid
     squares, which is the same idea drawn from the grid. */
  function effective(p, gr) {
    if (p.mode !== "pixel" || gr.hasRGB) return p;
    var q = {};
    for (var k in p) if (p.hasOwnProperty(k)) q[k] = p[k];
    q.mode = "squares";
    return q;
  }

  /* The card draws it if the browser will give a WebGL2 context.
     The 2D painter below stays as the fallback, and the two agree
     on WHAT is drawn because both are handed the same grid, the
     same levels and the same ink. */
  function paint(target, gr, lv, p, pulse, scale) {
    p = effective(p, gr);
    var gp = GLPaint.forCanvas(target);
    if (gp) {
      var cols = gr.cols, rows = gr.rows;
      var cwG = Math.max(2, Math.round(target.width / cols));
      var chG = Math.max(2, Math.round(target.height / rows));
      var atG = (p.mode === "pixel" && gr.hasRGB) ? null : Atlas.build(p, cwG, chG);
      var inkG = Ink.build(gr, lv.lev, lv.shade, p, pulse);
      gp.draw(gr, lv, p, atG, inkG, target.width, target.height, scale);
      return;
    }
    paint2d(target, gr, lv, p, pulse, scale);
  }

  function paint2d(target, gr, lv, p, pulse, scale) {
    need();
    var tc = target.getContext("2d");
    var cols = gr.cols, rows = gr.rows;
    var w = target.width, h = target.height;
    /* CELL EDGES ARE WHOLE PIXELS, AND THE LAST ONE IS THE FRAME EDGE.
       Rounding the cell size and then multiplying by the count left
       the grid 3% wider than the frame at 640 px and 3% narrower at
       1920, so an export carried black bars down the right and along
       the bottom that the preview did not have. Rounding each edge
       instead makes the cells tile the frame exactly at any size.
       A few cells end up a pixel wider than their neighbours, which
       is far less to look at than a bar of nothing. */
    if (!edgeX || edgeX.length !== cols + 1) edgeX = new Int32Array(cols + 1);
    if (!edgeY || edgeY.length !== rows + 1) edgeY = new Int32Array(rows + 1);
    var ii;
    for (ii = 0; ii <= cols; ii++) edgeX[ii] = Math.round(ii * w / cols);
    for (ii = 0; ii <= rows; ii++) edgeY[ii] = Math.round(ii * h / rows);
    var cw = Math.max(2, Math.round(w / cols));
    var ch = Math.max(2, Math.round(h / rows));

    tc.setTransform(1, 0, 0, 1, 0, 0);
    tc.clearRect(0, 0, w, h);
    paintBG(tc, w, h, p);

    /* PIXELATE and HALF BLOCK have no glyphs: the cells are the
       picture. They need the source colours, so they only run on
       ASCIIFY. Without a picture they fall back to solid squares. */
    var solid = (p.mode === "pixel" || p.mode === "halfblock");
    if (solid && gr.hasRGB) {
      inkc.width = cols; inkc.height = rows;
      if (!inkImg || inkImg.width !== cols || inkImg.height !== rows) {
        inkImg = ic.createImageData(cols, rows);
      }
      inkImg.data.set(gr.rgb.subarray(0, cols * rows * 4));
      ic.putImageData(inkImg, 0, 0);
      mask.width = w; mask.height = h;
      xc.setTransform(1, 0, 0, 1, 0, 0);
      xc.globalCompositeOperation = "source-over";
      xc.globalAlpha = 1;
      xc.clearRect(0, 0, w, h);
      xc.imageSmoothingEnabled = false;
      xc.drawImage(inkc, 0, 0, w, h);
      tc.drawImage(mask, 0, 0);
      postFX(tc, w, h, p, scale, mask);
      return;
    }

    var at = Atlas.build(p, cw, ch);
    var lev = lv.lev;

    mask.width = w; mask.height = h;
    xc.setTransform(1, 0, 0, 1, 0, 0);
    xc.globalCompositeOperation = "source-over";
    xc.globalAlpha = 1;
    xc.clearRect(0, 0, w, h);
    for (var y = 0, i = 0; y < rows; y++) {
      var dy = edgeY[y], dh = edgeY[y + 1] - dy;
      for (var x = 0; x < cols; x++, i++) {
        var t = lev[i];
        if (t === 0) continue;
        var dx = edgeX[x];
        xc.drawImage(at.cv, (t % at.cols) * cw, Math.floor(t / at.cols) * ch,
          cw, ch, dx, dy, edgeX[x + 1] - dx, dh);
      }
    }

    /* pour the ink through the mask */
    var mapData = Ink.build(gr, lev, lv.shade, p, pulse);
    inkc.width = cols; inkc.height = rows;
    if (!inkImg || inkImg.width !== cols || inkImg.height !== rows) {
      inkImg = ic.createImageData(cols, rows);
    }
    inkImg.data.set(mapData.subarray(0, cols * rows * 4));
    ic.putImageData(inkImg, 0, 0);

    /* Emoji keep their own colours, so nothing is poured into them.
       destination-in keeps those colours and takes only the ink's
       alpha, which is what the shader does, so tone still works. */
    xc.globalCompositeOperation = at.color ? "destination-in" : "source-in";
    xc.imageSmoothingEnabled = false;
    xc.drawImage(inkc, 0, 0, w, h);
    xc.globalCompositeOperation = "source-over";

    if (p.bgImage > 0 && gr.hasRGB) {
      tc.save();
      tc.globalAlpha = p.bgImage;
      tc.imageSmoothingEnabled = false;
      srcc.width = cols; srcc.height = rows;
      var si = sc.createImageData(cols, rows);
      si.data.set(gr.rgb.subarray(0, cols * rows * 4));
      sc.putImageData(si, 0, 0);
      tc.drawImage(srcc, 0, 0, w, h);
      tc.restore();
    }

    tc.drawImage(mask, 0, 0);
    postFX(tc, w, h, p, scale, mask);
  }

  return {
    levels: levels, paint: paint, paint2d: paint2d,
    quantize: quantize, sobel: sobel,
    effective: effective, BRAILLE_ORDER: BRAILLE_ORDER
  };
})();
/*<PATH>*/
/* ============================================================
   PATH — a route through the world, measured in arc length.
   ------------------------------------------------------------
   Styles that turn or bend cannot use a height field keyed to a
   fixed grid. They use this instead.

   Everything is built in CAMERA LOCAL space. The camera sits at
   the origin and looks down +z. Frame i of a ribbon holds the
   offset and heading of the route i steps ahead. Nothing is ever
   integrated from the start of the track, so the position cannot
   drift and the loop stays seamless: only the turn rate has to
   repeat, and it does.

     plan()  chooses where the turns are, from the audio
     rate()  the turn rate at one point on the route
     local() builds the ribbon in front of the camera
     offset() a point to the side of, and above, one frame
   ============================================================ */
var Path = (function () {
  var C = Core;

  /* ---------- where the turns go ----------
     energyFn(i) returns 0 to 1 for each whole arc unit of one loop.
     A turn needs a peak in that signal AND a clear gap since the
     last one. The gap is what stops a busy track from turning so
     often that the route reads as noise. */
  function plan(period, energyFn, opts) {
    opts = opts || {};
    var arcLen = opts.arcLen || 34;          /* length of the bend itself */
    var amount = opts.amount == null ? Math.PI / 2 : opts.amount;
    var sens = opts.sensitivity == null ? 0.5 : opts.sensitivity;
    var seed = opts.seed || 1;
    var minGap = opts.minGap || 78;
    if (minGap < arcLen * 1.6) minGap = arcLen * 1.6;

    var n = Math.max(16, Math.floor(period));
    if (minGap > n / 3) minGap = n / 3;      /* always room for a few */

    var e = new Float32Array(n), i;
    for (i = 0; i < n; i++) e[i] = energyFn(i);

    var at = [], dir = [];

    function pick(thr) {
      at.length = 0; dir.length = 0;
      var last = -1e9;
      for (var j = 0; j < n; j++) {
        var pv = e[(j - 1 + n) % n], nx = e[(j + 1) % n];
        if (e[j] >= thr && e[j] >= pv && e[j] >= nx && (j - last) >= minGap) {
          at.push(j);
          dir.push(C.rnd(j, 7919, seed) < 0.5 ? -1 : 1);
          last = j;
        }
      }
      /* the seam: the first turn must also clear the last one */
      while (at.length > 1 &&
        (at[0] + n - at[at.length - 1]) < minGap) { at.shift(); dir.shift(); }
    }

    pick(C.percentile(e, 1 - 0.45 * (0.2 + sens)));
    if (at.length < 2) pick(0);                       /* any peak will do */
    if (at.length < 2) {                              /* silence: space them evenly */
      at.length = 0; dir.length = 0;
      var step = Math.max(minGap, Math.floor(n / 4));
      for (i = 0; i + step <= n - minGap * 0.5; i += step) {
        at.push(i);
        dir.push(C.rnd(i, 104729, seed) < 0.5 ? -1 : 1);
      }
    }

    return {
      period: n,
      at: Float32Array.from(at),
      dir: Int8Array.from(dir),
      arcLen: arcLen,
      amount: amount,
      count: at.length
    };
  }

  /* ---------- turn rate, in radians for each unit of travel ----------
     The bend uses a raised cosine. It starts and ends at zero rate,
     so the heading eases in and out instead of snapping. The area
     under it is exactly the turn amount. */
  function rate(pl, s) {
    var per = pl.period, half = per * 0.5;
    var u = s % per;
    if (u < 0) u += per;
    var r = 0;
    for (var i = 0; i < pl.at.length; i++) {
      var d = u - pl.at[i];
      if (d < -half) d += per;
      else if (d > half) d -= per;
      if (d >= 0 && d <= pl.arcLen) {
        r += pl.dir[i] * (pl.amount / pl.arcLen) *
          (1 - Math.cos(2 * Math.PI * (d / pl.arcLen)));
      }
    }
    return r;
  }

  /* the sharpest the route ever turns */
  function peakRate(pl) { return 2 * Math.abs(pl.amount) / pl.arcLen; }

  /* ---------- the ribbon in front of the camera ---------- */
  function Ribbon(cap) {
    this.cap = 0; this.n = 0;
    this.ensure(cap || 256);
  }
  Ribbon.prototype.ensure = function (cap) {
    if (cap <= this.cap) return;
    this.cap = cap;
    this.s = new Float32Array(cap);
    this.x = new Float32Array(cap);
    this.z = new Float32Array(cap);
    this.yaw = new Float32Array(cap);
    this.cos = new Float32Array(cap);
    this.sin = new Float32Array(cap);
  };

  /* Frame 0 is the camera: origin, heading zero. Each later frame is
     one step further along the route. turnFn(s) gives the turn rate. */
  function local(rib, s0, count, step, turnFn) {
    rib.ensure(count);
    rib.n = count;
    var x = 0, z = 0, yaw = 0;
    for (var i = 0; i < count; i++) {
      var s = s0 + i * step;
      rib.s[i] = s;
      rib.x[i] = x; rib.z[i] = z; rib.yaw[i] = yaw;
      rib.cos[i] = Math.cos(yaw); rib.sin[i] = Math.sin(yaw);
      yaw += turnFn(s) * step;
      x += Math.sin(yaw) * step;
      z += Math.cos(yaw) * step;
    }
    return rib;
  }

  /* A point beside frame i. side is positive to the right, up is
     vertical. Forward is (sin yaw, cos yaw), so right is
     (cos yaw, -sin yaw). */
  function offset(rib, i, side, up, out) {
    out[0] = rib.x[i] + rib.cos[i] * side;
    out[1] = up;
    out[2] = rib.z[i] - rib.sin[i] * side;
    return out;
  }

  /* lean into the bend */
  function bank(turnRate, speed, k, max) {
    var r = turnRate * speed * (k == null ? 0.09 : k);
    var m = max == null ? 0.18 : max;
    return r > m ? m : (r < -m ? -m : r);
  }

  return {
    plan: plan, rate: rate, peakRate: peakRate,
    Ribbon: Ribbon, local: local, offset: offset, bank: bank
  };
})();
/*<WORLD>*/
/* ============================================================
   WORLD — the landscape is a function, not an array.
   tile(column, row) = f(analysis, seed, parameters, time)
   ============================================================ */
var World = (function () {
  var atf = Core.atf, rnd = Core.rnd, fbm = Core.fbm, clamp = Core.clamp;

  var TILE_ROWS = 3;          /* analysis rows for each world tile */

  function rowsOf(T) { return Math.max(8, Math.floor(T.rows / TILE_ROWS)); }

  /* the analysis row that belongs to a world row, with a wrap */
  function rowF(T, wz) {
    return wrap(wz, rowsOf(T)) * TILE_ROWS;
  }

  function wrap(wz, n) {
    var r = wz % n;
    return r < 0 ? r + n : r;
  }

  /* Noise that repeats exactly over the length of the track.
     Without this the landscape shows a seam at the loop point.
     The second sample is taken only near the seam, to keep the cost low. */
  function pnoise(x, wz, n, seed, sx, sz, oct) {
    var w = wrap(wz, n);
    var a = fbm(x * sx, w * sz, seed, oct);
    var start = n * 0.85;
    if (w > start) {
      var t = (w - start) / (n - start);
      var b = fbm(x * sx, (w - n) * sz, seed, oct);
      a = a * (1 - t) + b * t;
    }
    return a;
  }

  /* mean of the first tiles of the track. The end of the landscape
     fades into this, so the loop point shows no cliff. */
  function headOf(T) {
    if (T._head) return T._head;
    /* the exact first row. The blend must land on the value that world
       row 0 uses, or the seam still steps. */
    T._head = { bass: T.bass[0], mid: T.mid[0], high: T.high[0] };
    return T._head;
  }

  /* ---------- ground height ----------
     Left to right maps to the spectrum. The centre is the bass.
     The edges are the treble. Front to back is time. */
  function ground(x, wz, T, seed, hScale, detail) {
    var n = rowsOf(T);
    var rf = wrap(wz, n) * TILE_ROWS;
    var b = atf(T.bass, rf, T.rows);
    var m = atf(T.mid, rf, T.rows);
    var h = atf(T.high, rf, T.rows);
    var seam = Math.min(30, n * 0.08), w = rf / TILE_ROWS;
    if (w > n - seam) {
      var ft = Core.smoothstep(n - seam, n, w), hd = headOf(T);
      b = b * (1 - ft) + hd.bass * ft;
      m = m * (1 - ft) + hd.mid * ft;
      h = h * (1 - ft) + hd.high * ft;
    }
    /* Left to right maps to the spectrum, but the strong bands sit away
       from the centre. That builds walls to the sides and leaves a calm
       lane to fly down, instead of a ridge under the camera. */
    /* The lane wanders, and the two walls differ. Measuring from the
       centre alone gave a world mirrored down the middle. */
    var lane = (pnoise(0.5, wz, n, seed ^ 0x99a1, 1, 0.008, 1) - 0.5) * 46;
    var ax = Math.abs(x - lane) * 0.021;
    var dL = ax - 0.55, dM = ax - 1.05;
    var wL = Math.exp(-dL * dL * 9);
    var wM = Math.exp(-dM * dM * 6);
    var wH = 1 - Math.exp(-ax * ax * 1.1);
    var asym = 0.5 + pnoise(x, wz, n, seed ^ 0x5b73, 0.035, 0.02, 1);
    var g = (b * (0.30 + wL * 1.15 * asym) + m * wM * 0.85 * asym + h * wH * 0.55) * hScale;
    g += (pnoise(x, wz, n, seed, 0.055, 0.05, 3) - 0.5) * 2.4 * detail;
    return g;
  }

  /* smoothed camera altitude. A raw read of the ground makes the camera jitter. */
  function laneAt(wz, T, seed) {
    return (pnoise(0.5, wz, rowsOf(T), seed ^ 0x99a1, 1, 0.008, 1) - 0.5) * 46;
  }

  function altitude(camZ, T, seed, hScale, detail) {
    /* A wide average taken ahead of the camera. Sampling at whole rows
       makes the height change in steps, which reads as an earthquake,
       so every sample uses the true fractional position. The window is
       about one and a half seconds long, so a hill lifts the camera
       slowly as it comes near. */
    var s = 0, w = 0, k, wt;
    for (var d = -10; d <= 34; d += 2) {
      k = (d - 10) / 16;
      wt = Math.exp(-k * k);
      s += ground(laneAt(camZ + d, T, seed), camZ + d, T, seed, hScale, detail) * wt;
      w += wt;
    }
    return s / w;
  }

  /* never let the smoothed path sink into the ground */
  function clearance(camZ, T, seed, hScale, detail, y, minGap) {
    var g = ground(laneAt(camZ, T, seed), camZ, T, seed, hScale, detail) + minGap;
    return y < g ? g : y;
  }

  /* read one analysis band at an arc position, with the same crossfade
     into the head of the track that ground() uses at the loop point */
  function bandAt(arr, wz, T, headVal) {
    var n = rowsOf(T), w = wrap(wz, n);
    var v = atf(arr, w * TILE_ROWS, T.rows);
    var seam = Math.min(30, n * 0.08);
    if (w > n - seam) {
      var t = Core.smoothstep(n - seam, n, w);
      v = v * (1 - t) + headVal * t;
    }
    return v;
  }

  /* is there a standing object on this tile, and how tall is it */
  function offLane(x, wz, T, seed) {
    return Math.abs(x - (pnoise(0.5, wz, rowsOf(T), seed ^ 0x99a1, 1, 0.008, 1) - 0.5) * 46);
  }

  function objectAt(x, wz, T, seed, density, tallness) {
    var w = wrap(Math.round(wz), rowsOf(T));
    var r = rnd(x | 0, w, seed ^ 0x51ed);
    if (r > density) return 0;
    var rf = w * TILE_ROWS;
    var e = atf(T.beatEnv, rf, T.rows) * 0.7 + atf(T.high, rf, T.rows) * 0.5;
    var v = rnd(x | 0, w, seed ^ 0x2b17);
    return (0.5 + v * 1.6) * e * tallness;
  }

  /* a meandering water line. Returns 1 inside the channel. */
  function riverX(wz, n, seed) {
    return (pnoise(0.5, wz, n, seed ^ 0x777, 1, 0.012, 3) - 0.5) * 90;
  }

  /* walk the visible tiles from far to near.
     The lateral range comes from the field of view, so the world is
     never too narrow. Distant rows use fewer columns. */
  function walk(cam, dist, density, aspect, cb, rowCb, minCol, minRow) {
    /* the true half angle across the frame, taken from the camera
       and not from the vertical field of view times the aspect:
       the two only agree while the focal length follows the height */
    var tanH = (cam.w * 0.5) / cam.focal;
    var z0 = Math.floor(cam.z), step = 1;
    for (var d = dist; d >= 0; d -= step) {
      step = 1;
      var wz = z0 + d;
      var dz = wz - cam.z;
      if (dz < 0.6) continue;
      var halfW = dz * tanH + 2.5;
      if (halfW > 900) halfW = 900;
      /* Screen spacing stays even when the step follows the distance.
         Close rows need a step under one tile, or the ground beneath
         the camera is empty. Steps stay powers of two, so points do
         not flicker when the step changes. */
      var lod = 1, want = dz / density;
      while (lod * 2 <= want) lod *= 2;
      var fCol = minCol || 1, fRow = minRow || 1;
      while (lod > fCol && lod > want) lod *= 0.5;
      var c0 = Math.ceil((cam.x - halfW) / lod) * lod;
      var c1 = cam.x + halfW;
      step = lod < fRow ? fRow : lod;   /* rows may be coarser than columns */
      var fade = 1 - (d / dist) * (d / dist);
      if (rowCb) rowCb(wz, dz);
      for (var x = c0; x <= c1; x += lod) cb(x, wz, dz, lod, fade);
    }
  }

  return {
    TILE_ROWS: TILE_ROWS, rowsOf: rowsOf, rowF: rowF, wrap: wrap, pnoise: pnoise,
    ground: ground, altitude: altitude, objectAt: objectAt, bandAt: bandAt,
    riverX: riverX, headOf: headOf, walk: walk, clearance: clearance, offLane: offLane,
    laneX: function (wz, n, seed) { return (pnoise(0.5, wz, n, seed ^ 0x99a1, 1, 0.008, 1) - 0.5) * 46; }
  };
})();
/*<STYLES>*/
/* ============================================================
   STYLES
   ------------------------------------------------------------
   The contract changed at v0.1. A style no longer owns a flat
   list of sliders that repeats the glyph and colour controls of
   every other style. It owns only what belongs to it, and reads
   the shared set for everything after the grid.

     id       short name, also the key of the stored values
     name     the text on the display. A to Z, 0 to 9, space,
              dash, dot, slash and colon only
     media    "audio" or "video". A video file offers all four,
              an audio file offers the three audio styles
     depth    true to keep the nearest surface in each cell
     params   the style's own controls, shown on the WORLD tab
              for an audio style and on SOURCE for ASCIIFY
     camera   (s, p) sets s.cam for this frame. Audio only
     grid     (s, p) fills the cell grid. App has already called
              Grid.begin, and calls Compose after

   The state object s holds:
     s.T        the analysis table
     s.seed     the seed taken from the audio
     s.cam      the camera
     s.wrow     the world row at the playhead. Use it for cam.z
     s.wrows    world rows in one loop of the track
     s.t        the playhead, in seconds. THE ONLY CLOCK.
     s.ph(w)    an angle of about w radians for each second,
                rounded so it makes a whole number of turns in
                one loop. Use it for every free motion
     s.beatEnv  the beat envelope now, 0 to 1
     s.aspect   frame width divided by frame height
     s.cols     the width of the grid, in cells

   There is no wall clock and no frame counter. That is what
   lets a preview that drops frames and a full export agree.
   ============================================================ */
var Styles = (function () {
  var C = Core, W3 = World, G = Grid;

  /* VARIATION changes the seed only. The audio still decides the
     structure; the seed decides the decoration. */
  function vseed(s, p) {
    var v = Math.round(p.vary || 0);
    return v ? ((s.seed ^ Math.imul(v, 1640531527)) >>> 0) : s.seed;
  }

  /* NOISE. A repeatable grain from a hash, stepped in time so it
     moves. The step comes from the playhead, never from a frame
     count. Zero leaves the style exactly as it was. */
  function grainSeed(s, p) {
    return (vseed(s, p) ^ Math.imul(Math.floor(s.t * 20) | 0, 2246822519)) >>> 0;
  }
  function jit(a, b, gs, amt) {
    return (C.rnd(a | 0, b | 0, gs) - 0.5) * 2 * amt;
  }

  function P(key, label, min, max, step, def, fmt) {
    return { key: key, label: label, min: min, max: max, step: step, def: def, fmt: fmt };
  }
  function pct(v) { return Math.round(v * 100) + "%"; }
  function num(v) { return String(Math.round(v)); }

  /* ---------------- 1. AUDIO LAND ----------------
     Was ASCII WORLD in the parent. The camera flies down a lane
     through a landscape whose height is the spectrum of the
     track: bass in the middle, treble at the edges, time front
     to back. */
  var landscape = {
    id: "ascii",
    name: "AUDIO LAND",
    media: "audio",
    depth: false,
    params: [
      P("dist", "DISTANCE", 50, 240, 5, 140, num),
      P("height", "HEIGHT", 0, 16, 0.5, 7.5, num),
      P("detail", "TERRAIN", 0, 2, 0.05, 0.65, pct),
      P("contrast", "CONTRAST", 0.4, 2.5, 0.05, 0.95, pct),
      P("trees", "TREES", 0, 1, 0.02, 0.30, pct),
      P("noise", "NOISE", 0, 1, 0.02, 0, pct),
      P("vary", "VARIATION", 0, 24, 1, 0, num)
    ],
    camera: function (s, p) {
      var cam = s.cam, seed = vseed(s, p);
      cam.z = s.wrow;
      cam.x = W3.laneX(s.wrow, s.wrows, seed) + Math.sin(s.wrow * 0.017) * 4;
      cam.y = W3.clearance(cam.z, s.T, seed, p.height, p.detail,
        W3.altitude(cam.z, s.T, seed, p.height, p.detail) + 3.3, 1.4);
      cam.yaw = Math.sin(s.wrow * 0.017 + 1.57) * 0.07;
      /* Look further down as the frame gets taller. A phone held
         upright showed a thin band of terrain with a whole screen
         of empty sky above it, because the horizon always sat in
         the middle. A wide frame is not changed at all. */
      cam.pitch = -0.08 - 0.25 * C.clamp(1.35 - s.aspect, 0, 1);
      cam.roll = 0;
    },
    grid: function (s, p) {
      var cam = s.cam, T = s.T, seed = vseed(s, p);
      var dist = Math.round(p.dist);
      var treeProb = p.trees * 0.26;
      var nA = p.noise, gs = nA > 0 ? grainSeed(s, p) : 0;
      var splat = G.splat;

      /* Tile spacing follows the column count, so the world fills
         the grid whether you ask for 60 columns or 300. The parent
         used a fixed 26, which is what 110 columns gives here. */
      var density = Math.max(8, s.cols * 0.236);
      var wave = s.ph(3), swayT = s.ph(1.3);

      var riv = 0;
      W3.walk(cam, dist, density, s.aspect, function (x, wz, dz, lod, fade) {
        var g = W3.ground(x, wz, T, seed, p.height, p.detail);
        var wet = Math.abs(x - riv) < 5 ? 1 : 0;
        if (wet) g = -0.35 + Math.sin(wz * 0.5 + wave) * 0.16;
        /* Height decides the tone. Distance alone drove every cell
           to the darkest glyph, which filled the screen with one
           solid block. */
        var lit = C.clamp(0.26 + (g + 3.5) / (8 + p.height * 1.15), 0, 1);
        var v = lit * (0.46 + 0.54 * C.clamp(1.35 - dz * 0.009, 0, 1)) * fade * (wet ? 0.6 : 1);
        if (nA > 0) v = C.clamp(v + jit(x * 7, wz * 11, gs, nA * 0.55), 0, 1);
        splat(x, g, wz, v);
        if (treeProb > 0 && lod <= 2 && x === Math.floor(x) && wz === Math.floor(wz)) {
          var ob = W3.objectAt(x, wz, T, seed, treeProb, 2.6 + p.height * 0.22);
          if (ob > 0.3) {
            var steps = Math.min(11, Math.ceil(ob * 2.8));
            for (var i = 1; i <= steps; i++) {
              var sway = Math.sin(swayT + wz * 0.2) * 0.25 * (i / steps);
              if (!splat(x + sway, g + (ob * i) / steps, wz, v * (1 - i / (steps + 3)))) break;
            }
          }
        }
        /* Rows step half a tile near the camera, not a whole one.
           A cell is nearly twice as tall as it is wide, so whole
           rows left the ground under the camera almost empty. It
           shows most on a tall frame. */
      }, function (wz) { riv = W3.riverX(wz, s.wrows, seed); }, 0.25, 0.5);
    }
  };

  /* ---------------- 2. AUDIO TUBE ----------------
     A wormhole. The camera stays at the origin and the tube is
     built around it in local space, so nothing drifts and the
     loop is clean. Angle around the tube maps to frequency, so
     the wall is a spectrogram rolled into a cylinder. */
  var TAU = Math.PI * 2;
  var tubeRib = new Path.Ribbon(400);
  var tubeY = new Float32Array(400);
  var RIB_STEP = 0.25;

  function tubeTurn(sv, n, seed, bend) {
    return (W3.pnoise(0.5, sv, n, seed ^ 0x2c91, 1, 0.021, 1) - 0.5) * 2 * 0.012 * bend;
  }
  function tubeClimb(sv, n, seed, bend) {
    return (W3.pnoise(0.5, sv, n, seed ^ 0x71a3, 1, 0.017, 1) - 0.5) * 2 * 0.055 * bend;
  }

  var tube = {
    id: "tube",
    name: "AUDIO TUBE",
    media: "audio",
    depth: false,
    params: [
      P("dist", "DISTANCE", 40, 170, 5, 105, num),
      P("radius", "RADIUS", 3, 13, 0.5, 6.5, num),
      P("pulse", "PULSE", 0, 1, 0.02, 0.55, pct),
      P("twist", "TWIST", 0, 1, 0.02, 0.4, pct),
      P("arms", "ARMS", 0, 10, 1, 2, num),
      P("ribs", "RIBS", 0, 1, 0.02, 0.6, pct),
      P("bend", "BEND", 0, 1, 0.02, 0.55, pct),
      P("spectrum", "SPECTRUM", 0, 1.4, 0.02, 0.9, pct),
      P("contrast", "CONTRAST", 0.4, 2.5, 0.05, 1, pct),
      P("noise", "NOISE", 0, 1, 0.02, 0, pct),
      P("vary", "VARIATION", 0, 24, 1, 0, num)
    ],

    camera: function (s, p) {
      var cam = s.cam, seed = vseed(s, p);
      cam.x = 0; cam.y = 0; cam.z = 0;
      cam.yaw = 0; cam.pitch = 0;
      var speed = s.T.rowsPerSec / W3.TILE_ROWS;
      cam.roll = Path.bank(tubeTurn(s.wrow, s.wrows, seed, p.bend), speed, 0.55, 0.22);
    },

    grid: function (s, p) {
      var cam = s.cam, T = s.T, seed = vseed(s, p);
      var n = s.wrows, s0 = s.wrow;
      var maxD = p.dist;
      var head = W3.headOf(T);
      var beat0 = T.beatEnv[0];
      var nA = p.noise, gs = nA > 0 ? grainSeed(s, p) : 0;

      var frames = Math.ceil(maxD / RIB_STEP) + 2;
      if (tubeY.length < frames) tubeY = new Float32Array(frames);
      Path.local(tubeRib, s0, frames, RIB_STEP, function (sv) {
        return tubeTurn(sv, n, seed, p.bend);
      });
      var y = 0;
      for (var f = 0; f < frames; f++) {
        tubeY[f] = y;
        y += tubeClimb(s0 + f * RIB_STEP, n, seed, p.bend) * RIB_STEP;
      }

      /* the radius breathes with the bass, but never closes on the camera */
      var baseR = p.radius, floorR = baseR * 0.42;
      function radiusAt(sv) {
        var b = W3.bandAt(T.bass, sv, T, head.bass);
        var r = baseR * (1 - p.pulse * 0.55 * b);
        return r < floorR ? floorR : r;
      }

      var gr = G.get();
      var diagLim = Math.sqrt(gr.w * gr.w + gr.h * gr.h) * 0.58;
      /* Point spacing is measured in cells, not in pixels. A cell is
         the same share of the frame at any render size, so the ring
         gets the same number of points in a preview and an export. */
      var targetPx = gr.cw * 0.72;
      var focal = cam.focal;
      var arms = Math.round(p.arms);
      var rot = s.ph(0.16 + 0.5 * p.twist);
      var twistK = p.twist * 0.28;
      var flow = s.ph(1.1 * p.twist);

      for (var dd = maxD; dd > 2;) {
        var sv = s0 + dd;
        var Rr = radiusAt(sv);
        var i = Math.round(dd / RIB_STEP);
        if (i >= frames) i = frames - 1;

        var cxp = tubeRib.x[i], czp = tubeRib.z[i], cyp = tubeY[i];
        var rc = tubeRib.cos[i], rs = tubeRib.sin[i];

        /* MEASURED ON THE TUBE AT REST, NOT AS IT BREATHES.
           Using the pulsed radius made two things move with the
           bass: how many points a ring carries, and how near the
           loop stops. On a heavy beat the stop moved out past the
           near rings and the whole middle of the screen went black
           for a frame. Only the DRAWN radius pulses now. */
        var restR = baseR + 0;
        var screenR = restR * focal / (dd < 1 ? 1 : dd);
        if (screenR > diagLim) break;
        var want = TAU * screenR / targetPx;
        var count = 8;
        while (count < want && count < 256) count <<= 1;

        var bB = W3.bandAt(T.bass, sv, T, head.bass);
        var bM = W3.bandAt(T.mid, sv, T, head.mid);
        var bH = W3.bandAt(T.high, sv, T, head.high);
        var beatHere = W3.bandAt(T.beatEnv, sv, T, beat0);
        var fade = C.clamp(1.22 - (dd / maxD) * 1.22, 0, 1);
        fade = 0.12 + 0.88 * fade * fade * Math.sqrt(fade);
        var ribLift = p.ribs * 0.8 * Math.pow(beatHere, 1.4);

        if (fade > 0.004) {
          for (var j = 0; j < count; j++) {
            var th = (j / count) * TAU;
            var thr = th + rot;
            var ca = Math.cos(thr), sa = Math.sin(thr);

            /* angle to frequency: the top is the bass, the sides the treble */
            var u = (1 - sa) * 0.5;
            var du = u - 0.5;
            var wB = Math.exp(-u * u * 6);
            var wM = Math.exp(-du * du * 9);
            var wH = 1 - Math.exp(-u * u * 1.6);
            var spec = (bB * wB * 1.05 + bM * wM * 0.85 + bH * wH * 0.7) * p.spectrum;

            var helix = 0.5 + 0.5 * Math.sin(th * arms + sv * twistK + flow);
            var tone = 0.24 + spec * 0.46 + helix * 0.26 + ribLift;
            /* The grain is keyed to the ANGLE and the ARC POSITION,
               never to j and the frame index. The point count changes
               as a ring comes near, so a pattern keyed to j would
               crawl across the wall and read as a strobe. */
            if (nA > 0) tone += jit(Math.round(th * 40), Math.round(sv * 8), gs, nA * 0.6);
            if (tone > 1) tone = 1;

            var v = tone * fade;
            if (v <= 0.01) continue;

            G.splat(cxp + rc * Rr * ca, cyp + Rr * sa, czp - rs * Rr * ca, v);
          }
        }

        /* rings sit closer together far away, so they stay even on
           screen. Measured at rest, like the rest of the geometry. */
        var sp = (dd * dd * targetPx) / (restR * focal);
        var q = 0.25;
        while (q * 2 <= sp && q < 8) q *= 2;
        dd -= q;
      }
    }
  };

  /* ---------------- 3. AUDIO TUNNEL ----------------
     An endless corridor. The camera stays at the origin and the
     hallway is built around it, so the route can turn without the
     camera ever moving in world space. Turns come from peaks in
     the bass, and a minimum gap keeps them from arriving too
     often to read.
     The grid runs with its depth test on, or the hallway beyond a
     corner would show straight through the wall. */
  var brRib = new Path.Ribbon(600);
  var BR_STEP = 0.25;
  var brCache = { key: "", plan: null };

  function brPlan(T, seed, n, p) {
    var arcLen = 60 - p.bend * 34;              /* higher CORNER, tighter corner */
    var key = seed + "|" + n + "|" + arcLen.toFixed(1) + "|" + p.turns.toFixed(2);
    if (brCache.key === key) return brCache.plan;
    brCache.plan = Path.plan(n, function (i) {
      return C.atf(T.bass, i * W3.TILE_ROWS, T.rows);
    }, {
      seed: seed, arcLen: arcLen, sensitivity: p.turns,
      minGap: Math.max(80, arcLen * 1.9)
    });
    brCache.key = key;
    return brCache.plan;
  }

  function fmod(a, b) { var r = a % b; return r < 0 ? r + b : r; }

  var tunnel = {
    id: "tunnel",
    name: "AUDIO TUNNEL",
    media: "audio",
    depth: true,
    params: [
      P("dist", "DISTANCE", 30, 130, 5, 70, num),
      P("width", "WIDTH", 3, 10, 0.5, 5.2, num),
      P("height", "CEILING", 2.4, 5, 0.1, 3.1, num),
      P("turns", "TURNS", 0, 1, 0.02, 0.5, pct),
      P("bend", "CORNER", 0, 1, 0.02, 0.45, pct),
      P("lights", "LIGHTS", 0, 1, 0.02, 0.8, pct),
      P("flicker", "FLICKER", 0, 1, 0.02, 0.35, pct),
      P("doors", "DOORS", 0, 1, 0.02, 0.45, pct),
      P("grime", "GRIME", 0, 1, 0.02, 0.5, pct),
      P("contrast", "CONTRAST", 0.4, 2.5, 0.05, 1, pct),
      P("noise", "NOISE", 0, 1, 0.02, 0, pct),
      P("vary", "VARIATION", 0, 24, 1, 0, num)
    ],

    camera: function (s, p) {
      var cam = s.cam, seed = vseed(s, p);
      cam.x = 0; cam.y = 0; cam.z = 0;
      cam.yaw = 0; cam.pitch = 0;
      var plan = brPlan(s.T, seed, s.wrows, p);
      var speed = s.T.rowsPerSec / W3.TILE_ROWS;
      /* Lean into the corner. The factor is small enough that the
         limit never bites, so the lean follows the same eased curve
         as the turn instead of snapping to a stop. */
      cam.roll = Path.bank(Path.rate(plan, s.wrow), speed, 0.055, 0.16);
    },

    grid: function (s, p) {
      var cam = s.cam, T = s.T, seed = vseed(s, p);
      var n = s.wrows, s0 = s.wrow;
      var maxD = p.dist;
      var head = W3.headOf(T), beat0 = T.beatEnv[0];
      var plan = brPlan(T, seed, n, p);
      var nA = p.noise, gs = nA > 0 ? grainSeed(s, p) : 0;

      var frames = Math.ceil(maxD / BR_STEP) + 3;
      Path.local(brRib, s0, frames, BR_STEP, function (sv) {
        return Path.rate(plan, sv);
      });

      var gr = G.get(), focal = cam.focal;
      var targetPx = gr.cw * 0.8;
      var EYE = 1.62;
      var PANEL_GAP = 7.5, PANEL_LEN = 2.4, DOOR_GAP = 11;
      var splat = G.splat;
      var q3 = [0, 0, 0];
      var dip = Math.floor(s.tw * 1.2);

      /* A surface right beside the camera falls outside the frame.
         Work out where the walls and floor first appear and start
         there, instead of sampling sections nobody can see. */
      var nearW = (p.width * 0.5) * focal / (gr.w * 0.5);
      var nearF = EYE * focal / (gr.h * 0.5);
      var nearLim = Math.max(0.5, 0.92 * Math.min(nearW, nearF));

      for (var dd = maxD; dd > nearLim;) {
        var sv = s0 + dd;
        var i = Math.round(dd / BR_STEP);
        if (i >= frames) i = frames - 1;

        var bB = W3.bandAt(T.bass, sv, T, head.bass);
        var bM = W3.bandAt(T.mid, sv, T, head.mid);
        var beatHere = W3.bandAt(T.beatEnv, sv, T, beat0);

        var halfW = p.width * 0.5 * (1 + 0.05 * bB);
        var ceilY = p.height - EYE, floorY = -EYE;
        var fade = C.clamp(1 - dd / maxD, 0, 1);
        fade = 0.14 + 0.86 * Math.pow(fade, 0.5);

        var visH = (gr.w * 0.5 + targetPx) * dd / focal;
        var visV = (gr.h * 0.5 + targetPx) * dd / focal;
        var sh = halfW < visH ? halfW : visH;
        var nH = Math.round(2 * sh * focal / dd / targetPx);
        if (nH < 2) nH = 2; else if (nH > 130) nH = 130;

        /* the ceiling panel, and its slow flicker */
        var panelZ = fmod(sv, PANEL_GAP) < PANEL_LEN;
        var lit = 0;
        if (panelZ && p.lights > 0.02) {
          var pi = Math.floor(sv / PANEL_GAP);
          var ph = C.rnd(pi, 3, seed);
          var wob = 0.5 + 0.5 * Math.sin(s.ph(2.5 + ph * 4.2) + ph * 6.283);
          var dp = C.rnd(pi, dip, seed ^ 0x4d2) < 0.07 ? 0.62 : 1;
          var fl = (1 - p.flicker * 0.35 * (1 - wob)) * (1 - p.flicker * 0.38 * (1 - dp));
          lit = p.lights * (0.78 + 0.30 * beatHere) * fl;
        }

        /* a doorway on one side, opening into nothing */
        var db = Math.floor(sv / DOOR_GAP);
        var doorHere = fmod(sv, DOOR_GAP);
        var doorSide = C.rnd(db, 11, seed) < 0.5 ? -1 : 1;
        var doorOn = p.doors > 0.02 &&
          C.rnd(db, 5, seed) < p.doors * 0.62 &&
          doorHere > 3 && doorHere < 5.6;
        var doorEdge = doorOn && (doorHere < 3.25 || doorHere > 5.35);

        var j, k, t;

        /* floor and ceiling */
        for (j = 0; j <= nH; j++) {
          var side = -sh + (2 * sh * j) / nH;

          t = 0.52 + 0.12 * C.rnd(Math.round(side * 2.5), Math.round(sv * 2.5), seed);
          if (lit > 0) t += lit * 0.10;                       /* sheen under a panel */
          /* keyed to the position on the floor, never to j: nH grows
             as a section comes near, so j moves under the pattern */
          if (nA > 0) t += jit(Math.round(side * 6), Math.round(sv * 6), gs, nA * 0.5);
          Path.offset(brRib, i, side, floorY, q3);
          splat(q3[0], q3[1], q3[2], t * fade);

          t = 0.64;
          if (lit > 0 && Math.abs(side) < halfW * 0.42) t = 0.48 + lit * 0.8;
          else if (panelZ) t = 0.48;                          /* the panel housing */
          if (nA > 0) t += jit(Math.round(side * 6) + 311, Math.round(sv * 6), gs, nA * 0.5);
          Path.offset(brRib, i, side, ceilY, q3);
          splat(q3[0], q3[1], q3[2], t * fade);
        }

        /* the two walls */
        var y0 = floorY > -visV ? floorY : -visV;
        var y1 = ceilY < visV ? ceilY : visV;
        if (y1 > y0 && halfW <= visH + 0.5) {
          var nV = Math.round((y1 - y0) * focal / dd / targetPx);
          if (nV < 2) nV = 2; else if (nV > 110) nV = 110;
          for (k = 0; k <= nV; k++) {
            var y = y0 + ((y1 - y0) * k) / nV;
            var dado = y < floorY + 0.95;
            var trim = Math.abs(y - (floorY + 0.95)) < 0.07;

            for (var sgn = -1; sgn <= 1; sgn += 2) {
              t = dado ? 0.58 : 0.78;
              if (trim) t = 0.95;
              /* stains gather along the skirting and under the panels */
              if (p.grime > 0) {
                var g = C.rnd(Math.round(sv * 1.6), Math.round(y * 3) + (sgn > 0 ? 91 : 0), seed);
                t -= p.grime * 0.30 * g * (0.4 + 0.6 * bM) * (y < floorY + 1.7 ? 1 : 0.45);
              }
              if (doorOn && sgn === doorSide && y < floorY + 2.15) {
                t = doorEdge ? 0.80 : 0.045;                  /* frame, then the dark */
              }
              if (lit > 0) t += lit * 0.13 * (1 - Math.abs(y - ceilY) * 0.5);
              if (nA > 0) t += jit(Math.round(y * 6), Math.round(sv * 6) + sgn * 97, gs, nA * 0.5);
              if (t < 0.02) t = 0.02;
              Path.offset(brRib, i, sgn * halfW, y, q3);
              splat(q3[0], q3[1], q3[2], t * fade);
            }
          }
        }

        /* sections sit closer together far away, so they stay even */
        var sp = (dd * dd * targetPx) / (halfW * focal);
        var step = 0.03125;
        while (step * 2 <= sp && step < 8) step *= 2;
        dd -= step;
      }
    }
  };

  return { audio: [landscape, tube, tunnel], P: P, pct: pct, num: num };
})();
/*<STYLES2>*/
/* ============================================================
   STYLES 2 — the ones the band table made possible.
   ------------------------------------------------------------
   The first three styles had three numbers to work with: a
   rumble, a middle and a hiss. These have twenty four, which is
   the difference between knowing a track is loud and knowing
   what it is playing.

   Four of the six have no camera at all. They write straight
   into cells, which makes them the cheapest styles in the app
   and the ones that hold up best on a phone.

   Every one of them is a pure function of the time stamp. Where
   something has to fall, decay or trail, it is worked out by
   looking BACK along the table from the present moment, never
   by carrying a value forward from the frame before.
   ============================================================ */
var Styles2 = (function () {
  var C = Core, W3 = World, G = Grid;
  var P = Styles.P, pct = Styles.pct, num = Styles.num;
  var TAU = Math.PI * 2;

  function nb(T) { return T.nBands || 24; }
  /* One scratch row of band levels, shared. Three styles were each
     making a new one for every frame; over a five minute export
     that is twenty seven thousand small arrays for the collector
     to sweep up, for no reason at all. */
  var LEV = new Float32Array(64), PEAK = new Float32Array(64);
  function bandAt(T, k, rowF) {
    if (!T.band || !T.band[k]) return 0;
    return C.atf(T.band[k], rowF, T.rows);
  }
  /* the level, the beat and a band, all at a moment in the past */
  function lookBack(T, tSec, back) {
    var t = tSec - back;
    return t * T.rowsPerSec;
  }

  /* ---------------- 1. RINGS ----------------
     Seen from above, with the sound travelling outward. The
     brightness of a ring at radius r is simply what the track was
     doing r seconds ago, so a beat leaves a bright circle that
     grows and fades as it goes. There is nothing to simulate and
     nothing to remember: the history IS the picture. */
  var rings = {
    id: "rings",
    name: "RINGS",
    media: "audio",
    depth: false,
    params: [
      P("speed", "SPREAD", 0.5, 12, 0.1, 3.2, function (v) { return v.toFixed(1); }),
      P("beat", "BEAT", 0, 1.5, 0.02, 1.15, pct),
      P("body", "BODY", 0, 1.5, 0.02, 0.3, pct),
      P("bands", "COLOUR BY BAND", 0, 1, 0.02, 0.6, pct),
      P("fall", "FADE OUT", 0, 1.5, 0.02, 0.78, pct),
      P("squash", "SHAPE", 0.4, 2.2, 0.05, 1, function (v) { return v.toFixed(2); }),
      P("contrast", "CONTRAST", 0.4, 2.5, 0.05, 1, pct),
      P("noise", "NOISE", 0, 1, 0.02, 0, pct),
      P("vary", "VARIATION", 0, 24, 1, 0, num)
    ],
    camera: function () { },
    grid: function (s, p) {
      var gr = G.get(), T = s.T;
      var cols = gr.cols, rows = gr.rows;
      var rps = T.rowsPerSec, NB = nb(T);
      var cx = (cols - 1) / 2, cy = (rows - 1) / 2;
      var rmax = Math.hypot(cx, cy / p.squash) || 1;
      var gs = p.noise > 0
        ? ((s.seed ^ Math.imul(Math.floor(s.t * 20) | 0, 2246822519)) >>> 0) : 0;

      for (var y = 0; y < rows; y++) {
        var dy = (y - cy) / p.squash;
        for (var x = 0; x < cols; x++) {
          var dx = x - cx;
          var r = Math.hypot(dx, dy) / rmax;
          var back = r * p.speed;
          var rowF = (s.tw - back) * rps;
          var v = p.beat * C.atf(T.beatEnv, rowF, T.rows) +
            p.body * C.atf(T.level, rowF, T.rows);
          if (p.bands > 0) {
            /* the angle picks the band, so a chord opens the ring
               into petals instead of a plain circle */
            var a = (Math.atan2(dy, dx) / TAU + 0.5);
            var k = Math.min(NB - 1, Math.floor(a * NB));
            v += p.bands * bandAt(T, k, rowF) * (0.35 + 0.65 * (1 - r));
          }
          v *= 1 - p.fall * r;
          if (gs) v += (C.rnd(x, y, gs) - 0.5) * p.noise * 0.4;
          gr.lum[y * cols + x] = v < 0 ? 0 : (v > 1 ? 1 : v);
          gr.depth[y * cols + x] = r;
        }
      }
    }
  };

  /* ---------------- 2. RAIN ----------------
     Columns of characters falling. There is a MATRIX RAIN look
     already, but that is scramble painted over a landscape. This
     is the real thing: each column has its own band, its own
     speed and its own head, and the head position is worked out
     from the clock rather than stepped along. */
  var rain = {
    id: "rain",
    name: "RAIN",
    media: "audio",
    depth: false,
    params: [
      /* half the old default of 1.5, which fell too fast */
      P("speed", "FALL SPEED", 0.1, 6, 0.05, 0.75, function (v) { return v.toFixed(2); }),
      P("spread", "SPEED SPREAD", 0, 1, 0.02, 0.55, pct),
      P("tail", "TAIL", 0.02, 1, 0.01, 0.28, pct),
      P("density", "COLUMNS IN USE", 0.1, 1, 0.02, 0.8, pct),
      P("react", "REACT TO THE BAND", 0, 1.5, 0.02, 0.9, pct),
      P("head", "HEAD", 0, 1, 0.02, 0.7, pct),
      P("contrast", "CONTRAST", 0.4, 2.5, 0.05, 1, pct),
      P("noise", "NOISE", 0, 1, 0.02, 0, pct),
      P("vary", "VARIATION", 0, 24, 1, 0, num)
    ],
    camera: function () { },
    grid: function (s, p) {
      var gr = G.get(), T = s.T;
      var cols = gr.cols, rows = gr.rows;
      var rps = T.rowsPerSec, NB = nb(T);
      var seed = Math.round(p.vary) ?
        ((s.seed ^ Math.imul(Math.round(p.vary), 1640531527)) >>> 0) : s.seed;
      var rowF = s.tw * rps;
      var tail = Math.max(1, p.tail * rows);
      var gs = p.noise > 0
        ? ((seed ^ Math.imul(Math.floor(s.t * 20) | 0, 2246822519)) >>> 0) : 0;

      for (var x = 0; x < cols; x++) {
        if (C.rnd(x, 3, seed) > p.density) continue;
        var k = Math.min(NB - 1, Math.floor(x / cols * NB));
        var e = bandAt(T, k, rowF);
        var sp = p.speed * (1 + p.spread * (C.rnd(x, 11, seed) - 0.5) * 2) *
          (1 + p.react * e);
        if (sp < 0.02) sp = 0.02;
        var phase = C.rnd(x, 29, seed);
        /* the head runs down the column and round again */
        var hy = ((s.tw * sp + phase) % 1) * (rows + tail) - tail * 0.5;
        for (var y = 0; y < rows; y++) {
          var dist = hy - y;
          if (dist < -0.5) continue;                 /* nothing below the head */
          var v = Math.exp(-dist / tail);
          if (dist < 1) v = 1;                       /* the bright head itself */
          else v *= 1 - p.head * 0.35;
          v *= 0.25 + 0.75 * (0.4 + 0.6 * e);
          if (gs) v += (C.rnd(x, y, gs) - 0.5) * p.noise * 0.35;
          var i = y * cols + x;
          if (v > gr.lum[i]) { gr.lum[i] = v > 1 ? 1 : v; gr.depth[i] = 1 - v; }
        }
      }
    }
  };

  /* ---------------- 3. SPECTROGRAM ----------------
     Time across, pitch up, loudness as the glyph. The plainest
     reading of a piece of music there is, and the one that shows
     you most about what is actually in it. The present is at the
     right hand edge and the past scrolls away to the left. */
  var spectro = {
    id: "spectro",
    name: "SPECTROGRAM",
    media: "audio",
    depth: false,
    params: [
      P("span", "SECONDS ACROSS", 1, 30, 0.5, 8, function (v) { return v.toFixed(1) + " S"; }),
      P("tilt", "PITCH RANGE", 0.3, 1, 0.02, 1, pct),
      P("gain", "GAIN", 0.3, 3, 0.05, 1.15, function (v) { return v.toFixed(2); }),
      P("floorL", "FLOOR", 0, 0.5, 0.01, 0.02, pct),
      P("mirror", "MIRROR", 0, 1, 1, 0, function (v) { return Math.round(v) ? "ON" : "OFF"; }),
      P("contrast", "CONTRAST", 0.4, 2.5, 0.05, 1, pct),
      P("noise", "NOISE", 0, 1, 0.02, 0, pct),
      P("vary", "VARIATION", 0, 24, 1, 0, num)
    ],
    camera: function () { },
    grid: function (s, p) {
      var gr = G.get(), T = s.T;
      var cols = gr.cols, rows = gr.rows;
      var rps = T.rowsPerSec, NB = nb(T);
      var mir = Math.round(p.mirror) === 1;
      var gs = p.noise > 0
        ? ((s.seed ^ Math.imul(Math.floor(s.t * 20) | 0, 2246822519)) >>> 0) : 0;

      /* one column of the frame is one moment, so the columns are
         worked out once and read down */
      for (var x = 0; x < cols; x++) {
        var back = (1 - x / Math.max(1, cols - 1)) * p.span;
        var rowF = (s.tw - back) * rps;
        for (var y = 0; y < rows; y++) {
          var up = 1 - y / Math.max(1, rows - 1);
          if (mir) up = 1 - Math.abs(up * 2 - 1);
          var fk = up * p.tilt * (NB - 1);
          var k0 = Math.floor(fk), k1 = Math.min(NB - 1, k0 + 1);
          var fr = fk - k0;
          var v = (bandAt(T, k0, rowF) * (1 - fr) + bandAt(T, k1, rowF) * fr) * p.gain;
          v = p.floorL + (1 - p.floorL) * v;
          if (gs) v += (C.rnd(x, y, gs) - 0.5) * p.noise * 0.3;
          var i = y * cols + x;
          gr.lum[i] = v < 0 ? 0 : (v > 1 ? 1 : v);
          gr.depth[i] = back / Math.max(0.01, p.span);
        }
      }
    }
  };

  /* ---------------- 4. BARS ----------------
     The oldest visualiser there is, and still the most readable.
     The cap over each bar is not carried forward from the last
     frame: it is the loudest that band has been over the last
     half second, read straight out of the table, which is what
     lets an export of it match the preview exactly. */
  var bars = {
    id: "bars",
    name: "BARS",
    media: "audio",
    depth: false,
    params: [
      P("gain", "GAIN", 0.3, 3, 0.05, 1.1, function (v) { return v.toFixed(2); }),
      P("gap", "GAP", 0, 0.6, 0.02, 0.15, pct),
      P("cap", "PEAK CAP", 0, 1, 0.02, 0.8, pct),
      P("hold", "CAP HOLD", 0.1, 3, 0.05, 0.7, function (v) { return v.toFixed(2) + " S"; }),
      P("floorL", "BASE GLOW", 0, 0.5, 0.02, 0.1, pct),
      P("mirror", "FROM THE MIDDLE", 0, 1, 1, 0, function (v) { return Math.round(v) ? "ON" : "OFF"; }),
      P("contrast", "CONTRAST", 0.4, 2.5, 0.05, 1, pct),
      P("noise", "NOISE", 0, 1, 0.02, 0, pct),
      P("vary", "VARIATION", 0, 24, 1, 0, num)
    ],
    camera: function () { },
    grid: function (s, p) {
      var gr = G.get(), T = s.T;
      var cols = gr.cols, rows = gr.rows;
      var rps = T.rowsPerSec, NB = nb(T);
      var rowF = s.tw * rps;
      var mid = Math.round(p.mirror) === 1;
      var back = Math.max(2, Math.round(p.hold * rps));
      var gs = p.noise > 0
        ? ((s.seed ^ Math.imul(Math.floor(s.t * 20) | 0, 2246822519)) >>> 0) : 0;

      var lev = LEV, pk = PEAK;
      for (var k = 0; k < NB; k++) {
        lev[k] = C.clamp(bandAt(T, k, rowF) * p.gain, 0, 1);
        var m = 0;
        for (var q = 0; q <= back; q += 2) {
          var vq = bandAt(T, k, rowF - q);
          if (vq > m) m = vq;
        }
        pk[k] = C.clamp(m * p.gain, 0, 1);
      }

      var half = p.gap * 0.5;
      for (var x = 0; x < cols; x++) {
        var fk = x / Math.max(1, cols) * NB;
        var kk = Math.min(NB - 1, Math.floor(fk));
        var within = fk - kk;
        if (within < half || within > 1 - half) continue;   /* the gap between */
        var h = lev[kk], c = pk[kk];
        for (var y = 0; y < rows; y++) {
          var up = 1 - (y + 0.5) / rows;
          var reach = mid ? Math.abs(up * 2 - 1) : up;
          var v = 0;
          if (reach <= h) v = p.floorL + (1 - p.floorL) * (1 - reach / Math.max(0.02, h)) * 0.55 + 0.45;
          if (p.cap > 0 && Math.abs(reach - c) < 0.9 / rows) v = Math.max(v, p.cap);
          if (v <= 0) continue;
          if (gs) v += (C.rnd(x, y, gs) - 0.5) * p.noise * 0.3;
          var i = y * cols + x;
          gr.lum[i] = v < 0 ? 0 : (v > 1 ? 1 : v);
          gr.depth[i] = reach;
        }
      }
    }
  };

  /* ---------------- 5. ORBIT ----------------
     A wireframe ball of characters, turning, with the spectrum
     pushed out through its surface. The band a point reads comes
     from how far up the ball it sits, so the bass swells the
     poles and the treble ruffles the middle, or the other way
     round if you turn it over. */
  var orbit = {
    id: "orbit",
    name: "ORBIT",
    media: "audio",
    depth: true,
    params: [
      P("radius", "SIZE", 2, 22, 0.5, 8, num),
      P("dist", "DISTANCE", 8, 90, 1, 24, num),
      P("rings", "RINGS", 6, 60, 1, 18, num),
      P("push", "SPECTRUM", 0, 2, 0.02, 0.8, pct),
      P("spin", "SPIN", -2, 2, 0.05, 0.5, function (v) { return v.toFixed(2); }),
      P("tumble", "TUMBLE", 0, 1, 0.02, 0.25, pct),
      P("torus", "HOLE", 0, 1, 0.02, 0, pct),
      P("beat", "BEAT", 0, 1, 0.02, 0.45, pct),
      P("contrast", "CONTRAST", 0.4, 2.5, 0.05, 1, pct),
      P("noise", "NOISE", 0, 1, 0.02, 0, pct),
      P("vary", "VARIATION", 0, 24, 1, 0, num)
    ],
    camera: function (s, p) {
      var cam = s.cam;
      cam.x = 0; cam.y = 0; cam.z = 0;
      cam.yaw = 0; cam.pitch = 0;
      cam.roll = Math.sin(s.ph(0.21)) * 0.12 * p.tumble;
    },
    grid: function (s, p) {
      var T = s.T, NB = nb(T);
      var rowF = s.tw * T.rowsPerSec;
      var head = W3.headOf(T);
      var beat = T.silent ? 0 : C.atf(T.beatEnv, rowF, T.rows);
      var R = p.radius * (1 + p.beat * 0.35 * beat);
      var Z = p.dist;
      var nR = Math.round(p.rings);
      var spin = s.ph(p.spin * 1.0);
      var tilt = Math.sin(s.ph(0.17)) * 0.6 * p.tumble;
      var gr = G.get();
      var splat = G.splat;
      var gs = p.noise > 0
        ? ((s.seed ^ Math.imul(Math.floor(s.t * 20) | 0, 2246822519)) >>> 0) : 0;

      /* the level of each band, once for the frame */
      var lev = LEV;
      for (var k = 0; k < NB; k++) lev[k] = bandAt(T, k, rowF);

      var ct = Math.cos(tilt), st = Math.sin(tilt);
      var targetPx = gr.cw * 0.8;
      var focal = s.cam.focal;

      for (var i = 0; i <= nR; i++) {
        var phi = (i / nR) * Math.PI;                 /* pole to pole */
        var sinPhi = Math.sin(phi), cosPhi = Math.cos(phi);
        /* how far up the ball decides which band this ring reads */
        var kk = Math.min(NB - 1, Math.floor((i / nR) * (NB - 1) + 0.5));
        var e = lev[kk];
        var rr = R * (1 + p.push * 0.5 * (e - 0.35));
        var ringR = rr * sinPhi + p.torus * R * 0.75;
        var yy = rr * cosPhi * (1 - p.torus * 0.55);

        /* How many points a ring needs is worked out from the size
           the ball would be with no music in it. Using the pushed
           out size instead made the count double on a loud beat,
           and twice the points on the same ring is twice the ink:
           the whole picture flashed. */
        var baseR = R * sinPhi + p.torus * R * 0.75;
        var screenR = Math.abs(baseR) * focal / Math.max(1, Z);
        var want = TAU * screenR / Math.max(1, targetPx);
        var count = 6;
        while (count < want && count < 200) count <<= 1;

        var v0 = 0.24 + 0.76 * C.clamp(e * 1.2, 0, 1);
        for (var j = 0; j < count; j++) {
          /* th0 is the place on the BALL, th is where that place has
             turned to. The grain is keyed to th0 so it rides the
             surface; keyed to th it would have sat still on the
             screen while the ball spun under it, which reads as a
             sheet of static rather than as texture. */
          var th0 = (j / count) * TAU;
          var th = th0 + spin;
          var px = Math.cos(th) * ringR;
          var pz = Math.sin(th) * ringR;
          /* tilt about the x axis, then push it out in front */
          var y2 = yy * ct - pz * st;
          var z2 = yy * st + pz * ct + Z;
          var v = v0 * (0.45 + 0.55 * C.clamp(1.6 - z2 / Math.max(1, Z), 0, 1));
          if (gs) v += (C.rnd(Math.round(th0 * 30), i, gs) - 0.5) * p.noise * 0.5;
          if (v > 0.02) splat(px, y2, z2, v);
        }
      }
    }
  };

  /* ---------------- 6. SKYLINE ----------------
     A street between two rows of towers. Each tower is a band,
     and its height is what that band was doing at the moment the
     camera reaches it, so the city ahead of you is the music that
     has not played yet. Blocks, not terrain: flat roofs, hard
     corners and lit windows. */
  var skyline = {
    id: "skyline",
    name: "SKYLINE",
    media: "audio",
    depth: true,
    params: [
      P("dist", "DISTANCE", 30, 160, 5, 90, num),
      P("street", "STREET WIDTH", 3, 24, 0.5, 9, num),
      P("height", "HEIGHT", 2, 40, 0.5, 16, num),
      P("plot", "PLOT SIZE", 1, 12, 0.5, 4, num),
      P("windows", "WINDOWS", 0, 1, 0.02, 0.55, pct),
      P("lift", "EYE HEIGHT", 0.5, 18, 0.5, 2.2, num),
      P("beat", "BEAT", 0, 1, 0.02, 0.3, pct),
      P("contrast", "CONTRAST", 0.4, 2.5, 0.05, 1, pct),
      P("noise", "NOISE", 0, 1, 0.02, 0, pct),
      P("vary", "VARIATION", 0, 24, 1, 0, num)
    ],
    camera: function (s, p) {
      var cam = s.cam;
      cam.x = Math.sin(s.wrow * 0.011) * p.street * 0.15;
      cam.y = p.lift;
      cam.z = s.wrow;
      cam.yaw = Math.sin(s.wrow * 0.011 + 1.57) * 0.05;
      cam.pitch = 0.06 - 0.30 * C.clamp(1.35 - s.aspect, 0, 1);
      cam.roll = 0;
    },
    grid: function (s, p) {
      var cam = s.cam, T = s.T, NB = nb(T);
      var seed = Math.round(p.vary) ?
        ((s.seed ^ Math.imul(Math.round(p.vary), 1640531527)) >>> 0) : s.seed;
      var rps = T.rowsPerSec;
      var half = p.street * 0.5;
      var plot = p.plot;
      var maxD = Math.round(p.dist);
      var gr = G.get(), splat = G.splat;
      var focal = cam.focal;
      var targetPx = gr.cw * 0.85;
      var head = W3.headOf(T);
      var gs = p.noise > 0
        ? ((seed ^ Math.imul(Math.floor(s.t * 20) | 0, 2246822519)) >>> 0) : 0;

      var z0 = Math.floor(cam.z / plot) * plot;
      for (var d = maxD; d > plot * 0.5; d -= plot) {
        var bz = z0 + d;
        var bi = Math.round(bz / plot);
        for (var side = -1; side <= 1; side += 2) {
          /* which band this block stands for, and how deep it is set
             back from the kerb */
          var k = Math.abs(bi * 7 + (side > 0 ? 3 : 0)) % NB;
          var rowF = bz * W3.TILE_ROWS;
          var e = bandAt(T, k, rowF);
          var beat = T.silent ? 0 : C.atf(T.beatEnv, rowF, T.rows);
          var h = (0.15 + 0.85 * e) * p.height * (1 + p.beat * 0.4 * beat);
          if (h < 0.4) continue;
          var w = plot * (0.5 + 0.4 * C.rnd(bi, side > 0 ? 5 : 9, seed));
          var xIn = side * (half + C.rnd(bi, side > 0 ? 13 : 21, seed) * plot * 0.6);
          var xOut = xIn + side * w;

          var dz = bz - cam.z;
          if (dz < 0.5) continue;
          var fade = C.clamp(1 - dz / maxD, 0, 1);
          fade = 0.14 + 0.86 * Math.pow(fade, 0.55);

          /* how many points a face needs to look solid from here */
          var nV = Math.round(h * focal / dz / targetPx);
          if (nV < 2) nV = 2; else if (nV > 90) nV = 90;
          var nH = Math.round(Math.abs(w) * focal / dz / targetPx);
          if (nH < 2) nH = 2; else if (nH > 40) nH = 40;

          var yy, xx, v, jj, kk2;
          /* the face toward the street */
          for (jj = 0; jj <= nV; jj++) {
            yy = (h * jj) / nV;
            for (kk2 = 0; kk2 <= nH; kk2++) {
              xx = xIn + (xOut - xIn) * (kk2 / nH);
              v = 0.34 + 0.20 * C.rnd(bi, Math.round(yy * 2), seed);
              if (p.windows > 0) {
                var lit = C.rnd(Math.round(xx * 3), Math.round(yy * 2) + bi, seed);
                if (lit < p.windows * 0.34) v = 0.95;
              }
              if (gs) v += (C.rnd(Math.round(xx * 4), Math.round(yy * 4), gs) - 0.5) * p.noise * 0.5;
              splat(xx, yy, bz, v * fade);
            }
          }
          /* the roof line, which is what makes it read as a block */
          for (kk2 = 0; kk2 <= nH; kk2++) {
            xx = xIn + (xOut - xIn) * (kk2 / nH);
            splat(xx, h, bz, 0.98 * fade);
          }
          /* the near corner, so the depth reads */
          var nD = Math.max(2, Math.round(plot * focal / dz / targetPx));
          for (jj = 0; jj <= nD; jj++) {
            splat(xIn, h, bz - plot * (jj / nD) * 0.55, 0.82 * fade);
          }
        }
      }
    }
  };

  return { list: [rings, rain, spectro, bars, orbit, skyline] };
})();
/*<ASCIIFY>*/
/* ============================================================
   ASCIIFY — the fourth style. The picture is the video.
   ------------------------------------------------------------
   The other three styles build a world and project it into the
   grid. This one samples the video straight into the same grid,
   one pixel for each cell, so everything after the grid — the
   glyphs, the ink, the effects, the export — is shared with
   them and needs no special case.

   The image stage is GLYPHMOSH's, unchanged in its maths: one
   lookup table for brightness, contrast, gamma, invert and
   posterize, then a 3 by 3 matrix for hue and saturation.

   Sampling at cell size and not at full size is what makes this
   cheap on a phone. A 110 by 60 grid is 6600 pixels, whatever
   the video is.
   ============================================================ */
var Asciify = (function () {
  var C = Core, G = Grid;
  var P = Styles.P, pct = Styles.pct, num = Styles.num;

  var samp = null, sc = null;
  var LUT = new Uint8ClampedArray(256);
  var el = null;                      /* the video or image element */
  /* THE LAST FRAME THAT ACTUALLY HAD SOMETHING IN IT.
     A video element has no current frame for a moment at its loop
     point, and for a moment after a seek. Drawing it then puts
     nothing on the canvas, and a style that is nothing but the
     video went black for that frame. Holding the last good sample
     costs one buffer and turns a flash into a repeated frame,
     which nobody can see. */
  var lastData = null, lastW = 0, lastH = 0;

  /* SOFTEN WHERE THE CANVAS CANNOT BLUR.
     SOFTEN is a canvas filter, and Safari ships the canvas filter
     turned off, on the Mac and on every iPhone and iPad. There the
     slider did nothing at all. Where the canvas has no filter, the
     sampled picture is blurred here instead: three box blurs, which
     is the usual stand-in for a Gaussian of the same spread. The
     picture is one pixel to a cell, so this is a few thousand
     pixels, not a frame. */
  var CAN_FILTER = typeof CanvasRenderingContext2D !== "undefined" &&
    "filter" in CanvasRenderingContext2D.prototype;
  var blurTmp = null;
  function boxSizes(sigma, n) {
    var wIdeal = Math.sqrt(12 * sigma * sigma / n + 1);
    var wl = Math.floor(wIdeal); if (wl % 2 === 0) wl--;
    var wu = wl + 2;
    var m = Math.round((12 * sigma * sigma - n * wl * wl - 4 * n * wl - 3 * n) / (-4 * wl - 4));
    var out = [];
    for (var i = 0; i < n; i++) out.push(i < m ? wl : wu);
    return out;
  }
  /* One running-sum box pass along rows or columns, edges held.
     Red, green and blue go through together and alpha is left as
     it is: the sampler only reads colour, so blurring alpha was a
     quarter of the work for nothing. */
  function boxPass(src, dst, w, h, r, horiz) {
    var len = horiz ? w : h, lines = horiz ? h : w;
    var step = horiz ? 4 : w * 4;
    var inv = 1 / (2 * r + 1), last = len - 1;
    for (var L = 0; L < lines; L++) {
      var o = horiz ? L * w * 4 : L * 4;
      var sr = 0, sg = 0, sb = 0, k, q;
      for (k = -r; k <= r; k++) {
        q = o + (k < 0 ? 0 : (k > last ? last : k)) * step;
        sr += src[q]; sg += src[q + 1]; sb += src[q + 2];
      }
      for (var i = 0; i < len; i++) {
        q = o + i * step;
        dst[q] = sr * inv; dst[q + 1] = sg * inv; dst[q + 2] = sb * inv; dst[q + 3] = src[q + 3];
        var a = o + (i + r + 1 > last ? last : i + r + 1) * step;
        var z = o + (i - r < 0 ? 0 : i - r) * step;
        sr += src[a] - src[z]; sg += src[a + 1] - src[z + 1]; sb += src[a + 2] - src[z + 2];
      }
    }
  }
  function softBlur(d, w, h, sigma) {
    if (!blurTmp || blurTmp.length !== d.length) blurTmp = new Uint8ClampedArray(d.length);
    var sizes = boxSizes(sigma, 3);
    for (var i = 0; i < 3; i++) {
      var r = (sizes[i] - 1) >> 1;
      if (r < 1) continue;
      boxPass(d, blurTmp, w, h, r, true);
      boxPass(blurTmp, d, w, h, r, false);
    }
  }

  function need() {
    if (samp) return;
    samp = newCanvas();
    sc = samp.getContext("2d", { willReadFrequently: true });
  }
  function setSource(node) {
    el = node;
    lastData = null; lastW = 0; lastH = 0;   /* a new source, a new frame */
  }

  /* ---------- the lookup table ---------- */
  function buildLUT(p) {
    var b = p.brightness * 2.55;
    var c = p.imgContrast;
    var f = (259 * (c + 255)) / (255 * (259 - c));
    var ig = 1 / Math.max(0.05, p.gamma);
    var L = Math.max(0, p.levels | 0);
    for (var i = 0; i < 256; i++) {
      var v = i + b;
      v = f * (v - 128) + 128;
      v = 255 * Math.pow(Math.min(1, Math.max(0, v / 255)), ig);
      if (p.invert) v = 255 - v;
      if (L > 1) v = Math.round(v / 255 * (L - 1)) / (L - 1) * 255;
      LUT[i] = v;
    }
  }

  /* ---------- brightness, colour and hue ----------
     Pure: give it the same bytes and the same settings and it
     gives back the same bytes. The offline test uses it. */
  function adjust(d, p) {
    buildLUT(p);
    var sat = p.saturation, h = p.hue * Math.PI / 180;
    var doHue = Math.abs(p.hue) > 0.5, doSat = Math.abs(sat - 1) > 0.001;
    var m0 = 1, m1 = 0, m2 = 0, m3 = 0, m4 = 1, m5 = 0, m6 = 0, m7 = 0, m8 = 1;
    if (doHue) {
      var cs = Math.cos(h), sn = Math.sin(h);
      m0 = 0.213 + cs * 0.787 - sn * 0.213; m1 = 0.715 - cs * 0.715 - sn * 0.715; m2 = 0.072 - cs * 0.072 + sn * 0.928;
      m3 = 0.213 - cs * 0.213 + sn * 0.143; m4 = 0.715 + cs * 0.285 + sn * 0.140; m5 = 0.072 - cs * 0.072 - sn * 0.283;
      m6 = 0.213 - cs * 0.213 - sn * 0.787; m7 = 0.715 - cs * 0.715 + sn * 0.715; m8 = 0.072 + cs * 0.928 + sn * 0.072;
    }
    for (var i = 0; i < d.length; i += 4) {
      var r = LUT[d[i]], g = LUT[d[i + 1]], b = LUT[d[i + 2]];
      if (doHue) {
        var R = r * m0 + g * m1 + b * m2;
        var G2 = r * m3 + g * m4 + b * m5;
        var B = r * m6 + g * m7 + b * m8;
        r = R; g = G2; b = B;
      }
      if (doSat) {
        var l = 0.2126 * r + 0.7152 * g + 0.0722 * b;
        r = l + (r - l) * sat; g = l + (g - l) * sat; b = l + (b - l) * sat;
      }
      d[i] = r; d[i + 1] = g; d[i + 2] = b;
    }
    return d;
  }

  /* ---------- where the picture sits in the frame ---------- */
  function fitBox(sw, sh, dw, dh, mode) {
    var k = (mode === "contain")
      ? Math.min(dw / sw, dh / sh)
      : Math.max(dw / sw, dh / sh);
    var w = sw * k, h = sh * k;
    return { x: (dw - w) / 2, y: (dh - h) / 2, w: w, h: h };
  }

  var style = {
    id: "asciify",
    name: "ASCIIFY",
    media: "video",
    depth: false,
    params: [
      P("fit", "FRAME", 0, 1, 1, 0, function (v) { return Math.round(v) ? "FIT IN" : "FILL"; }),
      P("rotate", "ROTATE", 0, 3, 1, 0, function (v) { return (Math.round(v) * 90) + " DEG"; }),
      P("flipH", "MIRROR", 0, 1, 1, 0, function (v) { return Math.round(v) ? "ON" : "OFF"; }),
      P("flipV", "FLIP", 0, 1, 1, 0, function (v) { return Math.round(v) ? "ON" : "OFF"; }),
      P("blur", "SOFTEN", 0, 4, 0.1, 0, function (v) { return v.toFixed(1) + " PX"; }),
      P("contrast", "CONTRAST", 0.4, 2.5, 0.05, 1, pct)
    ],

    camera: function () { },        /* there is no camera. The video is the world. */

    grid: function (s, p) {
      var gr = G.get();
      var cols = gr.cols, rows = gr.rows, n = cols * rows;
      var d = sampleTo(cols, rows, p, p.aspect);
      if (!d) return;
      gr.rgb.set(d.subarray(0, n * 4));
      gr.hasRGB = true;
      for (var i = 0, q = 0; i < n; i++, q += 4) {
        gr.lum[i] = (0.2126 * d[q] + 0.7152 * d[q + 1] + 0.0722 * d[q + 2]) / 255;
        gr.depth[i] = 1;
      }
    }
  };

  /* ---------- the sampler, shared with the combined styles ----------
     Draws the source into a W by H buffer with the frame settings
     applied, runs the picture stage over it, and hands back the
     bytes. Every style that mixes the video with the sound reads
     its picture through here, so there is one pipeline and not
     five. vAspect is the shape of a cell: pass 1 for a square map.
     Returns null when there is no frame to be had yet. */
  function sampleTo(W, H, p, vAspect) {
    need();
    if (!el || W < 1 || H < 1) return null;
    var sw = el.videoWidth || el.naturalWidth || el.width || 0;
    var sh = el.videoHeight || el.naturalHeight || el.height || 0;
    if (!sw || !sh) return null;
    var rot = Math.round(p.rotate) & 3;
    if (rot & 1) { var sx = sw; sw = sh; sh = sx; }

    var held = (lastData && lastW === W && lastH === H) ? lastData : null;
    /* 2 is HAVE_CURRENT_DATA: below that there is no frame to take */
    if (el.readyState !== undefined && el.readyState < 2) return held;

    if (samp.width !== W || samp.height !== H) { samp.width = W; samp.height = H; }
    sc.setTransform(1, 0, 0, 1, 0, 0);
    sc.clearRect(0, 0, W, H);
    sc.imageSmoothingEnabled = true;
    sc.imageSmoothingQuality = "high";
    /* The browser box filters the downscale for us. Sampling one
       pixel for each cell by hand looked sharp but crawled,
       because a moving edge jumped from cell to cell. */
    try { sc.filter = p.blur > 0 ? "blur(" + p.blur + "px)" : "none"; } catch (e) { }

    var aspect = vAspect || 1;
    var vh = H * aspect;
    var box = fitBox(sw, sh, W, vh, Math.round(p.fit) ? "contain" : "cover");
    sc.save();
    sc.setTransform(1, 0, 0, 1 / aspect, 0, 0);
    sc.translate(W / 2, vh / 2);
    if (rot) sc.rotate(rot * Math.PI / 2);
    sc.scale(Math.round(p.flipH) ? -1 : 1, Math.round(p.flipV) ? -1 : 1);
    var dw = (rot & 1) ? box.h : box.w, dh = (rot & 1) ? box.w : box.h;
    try { sc.drawImage(el, -dw / 2, -dh / 2, dw, dh); }
    catch (e) { sc.restore(); return held; }
    sc.restore();
    try { sc.filter = "none"; } catch (e) { }

    var raw = sc.getImageData(0, 0, W, H).data;
    /* A draw that put nothing down leaves every pixel clear. Sixty
       four spread samples settle that without walking the frame. */
    if (held) {
      var blank = true, n = W * H, stepN = Math.max(1, (n / 64) | 0);
      for (var q = 0; q < n; q += stepN) {
        if (raw[q * 4 + 3] !== 0) { blank = false; break; }
      }
      if (blank) return held;
    }
    if (!CAN_FILTER && p.blur > 0) softBlur(raw, W, H, p.blur);
    lastData = adjust(raw, p);
    lastW = W; lastH = H;
    return lastData;
  }

  return {
    style: style, setSource: setSource, adjust: adjust,
    fitBox: fitBox, sampleTo: sampleTo
  };
})();
/*<COMBOS>*/
/* ============================================================
   COMBOS — the styles that use the video AND the sound.
   ------------------------------------------------------------
   Everything before this either built a world out of a track and
   ignored the picture, or drew the picture and ignored the
   track. These four use both at once.

   They all read their picture through Asciify.sampleTo, so the
   frame settings, the picture stage and the fit are the same
   ones the SOURCE and IMAGE tabs already control. There is one
   sampling pipeline in the app, not five.

   They carry colour as well as brightness: Grid.tint paints the
   cell the last write landed in, so INK can be set to FROM THE
   PICTURE and the world comes out in the colours of the video.
   ============================================================ */
var Combos = (function () {
  var C = Core, W3 = World, G = Grid;
  var P = Styles.P, pct = Styles.pct, num = Styles.num;
  var TAU = Math.PI * 2;

  /* the source controls every one of these needs */
  function frameParams() {
    return [
      P("fit", "FRAME", 0, 1, 1, 0, function (v) { return Math.round(v) ? "FIT IN" : "FILL"; }),
      P("rotate", "ROTATE", 0, 3, 1, 0, function (v) { return (Math.round(v) * 90) + " DEG"; }),
      P("flipH", "MIRROR", 0, 1, 1, 0, function (v) { return Math.round(v) ? "ON" : "OFF"; }),
      P("flipV", "FLIP", 0, 1, 1, 0, function (v) { return Math.round(v) ? "ON" : "OFF"; }),
      P("blur", "SOFTEN", 0, 4, 0.1, 0, function (v) { return v.toFixed(1) + " PX"; })
    ];
  }

  /* a band of the spectrum at a point in the track */
  function bandAt(T, k, rowF) {
    if (!T.band || !T.band[k]) return 0;
    return C.atf(T.band[k], rowF, T.rows);
  }
  function nb(T) { return T.nBands || 24; }
  var LEV = new Float32Array(64);      /* shared scratch, see Styles2 */

  /* ---------------- 1. RELIEF ----------------
     The video becomes the ground. Its brightness is the height,
     and the camera flies over it, so a bright face turns into a
     ridge you fly across. The picture wraps in both directions,
     which is what lets the camera keep going forever over a
     source that is only one frame wide.

     The map is sampled square, not in cell shape: it is a piece
     of ground seen from above, and the shape of a character has
     nothing to do with it. */
  var MAP = 128;
  var relief = {
    id: "relief",
    name: "RELIEF",
    media: "video",
    depth: false,
    params: [
      P("dist", "DISTANCE", 40, 200, 5, 120, num),
      P("height", "HEIGHT", 0, 30, 0.5, 11, num),
      P("scale", "SPREAD", 10, 120, 1, 46, num),
      P("speed", "SPEED", 0, 3, 0.05, 1, pct),
      P("pulse", "PULSE", 0, 1, 0.02, 0.4, pct),
      P("lift", "EYE HEIGHT", 1, 20, 0.5, 6, num),
      P("contrast", "CONTRAST", 0.4, 2.5, 0.05, 1, pct)
    ].concat(frameParams()),

    camera: function (s, p) {
      var cam = s.cam;
      cam.z = s.wrow * p.speed;
      cam.x = Math.sin(s.wrow * 0.013) * p.scale * 0.18;
      cam.y = p.height * 0.55 + p.lift;
      cam.yaw = Math.sin(s.wrow * 0.013 + 1.57) * 0.06;
      cam.pitch = -0.20 - 0.30 * C.clamp(1.35 - s.aspect, 0, 1);
      cam.roll = 0;
    },

    grid: function (s, p) {
      var cam = s.cam, T = s.T;
      var d = Asciify.sampleTo(MAP, MAP, p, 1);
      if (!d) return;
      var head = W3.headOf(T);
      var bass = W3.bandAt(T.bass, s.wrow, T, head.bass);
      var hh = p.height * (1 + p.pulse * 1.1 * bass);
      var inv = 1 / Math.max(4, p.scale);
      var density = Math.max(8, s.cols * 0.236);
      var splat = G.splat, tint = G.tint;

      function at(x, z) {
        var u = x * inv, v = z * inv;
        var ix = ((u - Math.floor(u)) * MAP) | 0;
        var iz = ((v - Math.floor(v)) * MAP) | 0;
        return (iz * MAP + ix) * 4;
      }

      W3.walk(cam, Math.round(p.dist), density, s.aspect, function (x, wz, dz, lod, fade) {
        var o = at(x, wz);
        var r = d[o], g = d[o + 1], b = d[o + 2];
        var lum = (0.2126 * r + 0.7152 * g + 0.0722 * b) / 255;
        var y = lum * hh;
        var v = (0.30 + 0.70 * lum) * (0.46 + 0.54 * C.clamp(1.35 - dz * 0.009, 0, 1)) * fade;
        if (splat(x, y, wz, v)) tint(r, g, b);
      }, null, 0.25, 0.5);
    }
  };

  /* ---------------- 2. TUBE SKIN ----------------
     The video is painted onto the inside of the wormhole. The
     tube already knows the angle and the arc position of every
     point it draws, and those two numbers are exactly a pair of
     picture coordinates, so the geometry needs no change at all.
     The sound keeps the radius pulse, the bend and the twist. */
  var SKIN = 192;
  var skinRib = new Path.Ribbon(400);
  var skinY = new Float32Array(400);
  var RIB_STEP = 0.25;

  function skinTurn(sv, n, seed, bend) {
    return (W3.pnoise(0.5, sv, n, seed ^ 0x2c91, 1, 0.021, 1) - 0.5) * 2 * 0.012 * bend;
  }
  function skinClimb(sv, n, seed, bend) {
    return (W3.pnoise(0.5, sv, n, seed ^ 0x71a3, 1, 0.017, 1) - 0.5) * 2 * 0.055 * bend;
  }

  var tubeSkin = {
    id: "tubeskin",
    name: "TUBE SKIN",
    media: "video",
    depth: false,
    params: [
      P("dist", "DISTANCE", 40, 170, 5, 105, num),
      P("radius", "RADIUS", 3, 13, 0.5, 6.5, num),
      P("pulse", "PULSE", 0, 1, 0.02, 0.55, pct),
      P("twist", "TWIST", 0, 1, 0.02, 0.3, pct),
      P("bend", "BEND", 0, 1, 0.02, 0.55, pct),
      P("repeat", "REPEATS", 0.02, 0.5, 0.01, 0.09, function (v) { return v.toFixed(2); }),
      P("contrast", "CONTRAST", 0.4, 2.5, 0.05, 1, pct)
    ].concat(frameParams()),

    camera: function (s, p) {
      var cam = s.cam, seed = s.seed;
      cam.x = 0; cam.y = 0; cam.z = 0;
      cam.yaw = 0; cam.pitch = 0;
      var speed = s.T.rowsPerSec / W3.TILE_ROWS;
      cam.roll = Path.bank(skinTurn(s.wrow, s.wrows, seed, p.bend), speed, 0.55, 0.22);
    },

    grid: function (s, p) {
      var cam = s.cam, T = s.T, seed = s.seed;
      var d = Asciify.sampleTo(SKIN, SKIN, p, 1);
      if (!d) return;
      var n = s.wrows, s0 = s.wrow;
      var maxD = p.dist;
      var head = W3.headOf(T);

      var frames = Math.ceil(maxD / RIB_STEP) + 2;
      if (skinY.length < frames) skinY = new Float32Array(frames);
      Path.local(skinRib, s0, frames, RIB_STEP, function (sv) {
        return skinTurn(sv, n, seed, p.bend);
      });
      var y = 0;
      for (var f = 0; f < frames; f++) {
        skinY[f] = y;
        y += skinClimb(s0 + f * RIB_STEP, n, seed, p.bend) * RIB_STEP;
      }

      var baseR = p.radius, floorR = baseR * 0.42;
      function radiusAt(sv) {
        var b = W3.bandAt(T.bass, sv, T, head.bass);
        var r = baseR * (1 - p.pulse * 0.55 * b);
        return r < floorR ? floorR : r;
      }

      var gr = G.get();
      var diagLim = Math.sqrt(gr.w * gr.w + gr.h * gr.h) * 0.58;
      var targetPx = gr.cw * 0.72;
      var focal = cam.focal;
      var rot = s.ph(0.16 + 0.5 * p.twist);
      var splat = G.splat, tint = G.tint;

      for (var dd = maxD; dd > 2;) {
        var sv = s0 + dd;
        var Rr = radiusAt(sv);
        var i = Math.round(dd / RIB_STEP);
        if (i >= frames) i = frames - 1;
        var cxp = skinRib.x[i], czp = skinRib.z[i], cyp = skinY[i];
        var rc = skinRib.cos[i], rs = skinRib.sin[i];

        /* measured on the tube at rest, not as it breathes: see
           the same note in AUDIO TUBE. A pulsing radius moved both
           the point count and where the loop stopped, and the
           second of those blacked the screen out on a beat. */
        var screenR = baseR * focal / (dd < 1 ? 1 : dd);
        if (screenR > diagLim) break;
        var want = TAU * screenR / targetPx;
        var count = 8;
        while (count < want && count < 256) count <<= 1;

        var fade = C.clamp(1.22 - (dd / maxD) * 1.22, 0, 1);
        fade = 0.12 + 0.88 * fade * fade * Math.sqrt(fade);
        /* the picture runs along the tube, one copy for each
           REPEATS of arc, and around it once for each turn */
        var vv = sv * p.repeat;
        var iy = (((vv - Math.floor(vv)) * SKIN) | 0) * SKIN;

        if (fade > 0.004) {
          for (var j = 0; j < count; j++) {
            var th = (j / count) * TAU;
            var thr = th + rot;
            var uu = th / TAU;
            var o = (iy + (((uu - Math.floor(uu)) * SKIN) | 0)) * 4;
            var r8 = d[o], g8 = d[o + 1], b8 = d[o + 2];
            var lum = (0.2126 * r8 + 0.7152 * g8 + 0.0722 * b8) / 255;
            var v2 = (0.12 + 0.88 * lum) * fade;
            if (v2 <= 0.01) continue;
            var ca = Math.cos(thr), sa = Math.sin(thr);
            if (splat(cxp + rc * Rr * ca, cyp + Rr * sa, czp - rs * Rr * ca, v2)) {
              tint(r8, g8, b8);
            }
          }
        }

        var sp = (dd * dd * targetPx) / (baseR * focal);
        var q = 0.25;
        while (q * 2 <= sp && q < 8) q *= 2;
        dd -= q;
      }
    }
  };

  /* ---------------- 3. BAND CURTAIN ----------------
     The picture only shows where the spectrum is loud. A column
     of the frame stands for a band, low on the left and high on
     the right, so the video appears in vertical shafts that open
     and close with the music. */
  var curtain = {
    id: "curtain",
    name: "BAND CURTAIN",
    media: "video",
    depth: false,
    params: [
      P("gate", "GATE", 0, 1, 0.02, 0.55, pct),
      P("floorL", "FLOOR", 0, 0.6, 0.02, 0.06, pct),
      P("softness", "SOFTNESS", 0, 1, 0.02, 0.35, pct),
      P("drop", "FALL OFF", 0, 1, 0.02, 0.3, pct),
      P("contrast", "CONTRAST", 0.4, 2.5, 0.05, 1, pct)
    ].concat(frameParams()),

    camera: function () { },

    grid: function (s, p) {
      var gr = G.get(), T = s.T;
      var cols = gr.cols, rows = gr.rows;
      var d = Asciify.sampleTo(cols, rows, p, p.aspect);
      if (!d) return;
      var NB = nb(T);
      var rowF = s.tw * T.rowsPerSec;

      /* one level for each band, worked out once for the frame */
      var lev = LEV;
      for (var k = 0; k < NB; k++) lev[k] = bandAt(T, k, rowF);

      var soft = p.softness;
      for (var x = 0; x < cols; x++) {
        var fk = x / Math.max(1, cols - 1) * (NB - 1);
        var k0 = Math.floor(fk), k1 = Math.min(NB - 1, k0 + 1);
        var fr = fk - k0;
        var e = lev[k0] * (1 - fr) + lev[k1] * fr;
        /* SOFTNESS blends the shaft in with the ones beside it,
           so a curtain of stripes becomes a curtain of folds */
        if (soft > 0) {
          var a = lev[Math.max(0, k0 - 1)], b = lev[Math.min(NB - 1, k1 + 1)];
          e = e * (1 - soft) + ((a + b) * 0.5) * soft;
        }
        var open = C.clamp((e - p.gate * 0.55) / Math.max(0.05, 1 - p.gate * 0.55), 0, 1);
        var col = p.floorL + (1 - p.floorL) * open;
        for (var y = 0; y < rows; y++) {
          var i = y * cols + x, o = i * 4;
          var lum = (0.2126 * d[o] + 0.7152 * d[o + 1] + 0.0722 * d[o + 2]) / 255;
          /* the shaft dims toward the foot of the frame */
          var g2 = col * (1 - p.drop * (y / Math.max(1, rows - 1)));
          gr.lum[i] = lum * g2;
          gr.depth[i] = 1;
          gr.rgb[o] = d[o]; gr.rgb[o + 1] = d[o + 1];
          gr.rgb[o + 2] = d[o + 2]; gr.rgb[o + 3] = 255;
        }
      }
      gr.hasRGB = true;
    }
  };

  /* ---------------- 4. TEAR ----------------
     Every row of the picture is dragged sideways, by an amount
     that comes from the low end and from the flux, so a beat
     rips the frame apart and it knits itself back together.

     The offset is a function of the row and of the time stamp,
     and of nothing else. It is not carried from the frame before,
     which is the only reason an export of this can agree with the
     preview at all. */
  var tear = {
    id: "tear",
    name: "TEAR",
    media: "video",
    depth: false,
    params: [
      P("amount", "TEAR", 0, 1, 0.02, 0.5, pct),
      P("bands", "SLICES", 2, 60, 1, 14, num),
      P("beatK", "ON THE BEAT", 0, 1, 0.02, 0.7, pct),
      P("drift", "DRIFT", 0, 1, 0.02, 0.25, pct),
      P("rate", "CHANGES EACH SECOND", 0.5, 24, 0.5, 6, function (v) { return v.toFixed(1); }),
      P("smear", "SMEAR", 0, 1, 0.02, 0.3, pct),
      P("contrast", "CONTRAST", 0.4, 2.5, 0.05, 1, pct)
    ].concat(frameParams()),

    camera: function () { },

    grid: function (s, p) {
      var gr = G.get(), T = s.T;
      var cols = gr.cols, rows = gr.rows;
      var d = Asciify.sampleTo(cols, rows, p, p.aspect);
      if (!d) return;
      var head = W3.headOf(T);
      var rowF = s.tw * T.rowsPerSec;
      var bass = W3.bandAt(T.bass, s.wrow, T, head.bass);
      var beat = T.silent ? 0 : C.atf(T.beatEnv, rowF, T.rows);

      var kick = (0.35 + 0.65 * bass) * (1 - p.beatK) + beat * p.beatK * 1.4;
      var amp = p.amount * kick * cols * 0.45;
      var slices = Math.max(2, Math.round(p.bands));
      var step = Math.floor(s.tw * Math.max(0.5, p.rate));
      var seed = (s.seed ^ Math.imul(step, 2246822519)) >>> 0;
      var drift = s.ph(0.9) * p.drift;

      for (var y = 0; y < rows; y++) {
        var sl = Math.floor(y / rows * slices);
        /* a whole slice moves together, so the frame breaks into
           bands rather than into a fringe of loose rows */
        var r1 = C.rnd(sl, 17, seed) - 0.5;
        var wob = Math.sin(drift + sl * 1.7) * 0.35;
        var off = Math.round((r1 * 2 + wob) * amp);
        /* SMEAR drags the row it landed on across the gap */
        var pull = p.smear > 0 ? Math.round(off * p.smear * 0.25) : 0;
        for (var x = 0; x < cols; x++) {
          var sx = x + off;
          sx -= Math.floor(sx / cols) * cols;
          var sy = y + pull;
          if (sy < 0) sy = 0; else if (sy >= rows) sy = rows - 1;
          var so = (sy * cols + sx) * 4;
          var i = y * cols + x, o = i * 4;
          gr.lum[i] = (0.2126 * d[so] + 0.7152 * d[so + 1] + 0.0722 * d[so + 2]) / 255;
          gr.depth[i] = 1;
          gr.rgb[o] = d[so]; gr.rgb[o + 1] = d[so + 1];
          gr.rgb[o + 2] = d[so + 2]; gr.rgb[o + 3] = 255;
        }
      }
      gr.hasRGB = true;
    }
  };

  return { list: [relief, tubeSkin, curtain, tear] };
})();
/*<PARAMS>*/
/* ============================================================
   SHARED — the controls that every style reads.
   ------------------------------------------------------------
   In the parent each style owned a flat list of 10 to 18
   sliders, and the three ASCII styles all declared the same
   glyph and colour controls. That is why a look could not
   follow you from one style to the next.

   Now a style owns only its own controls. Everything after the
   grid — the glyphs, the ink, the effects, the export — comes
   from this one set, and the drawer shows it as tabs in the
   order the pipeline runs.

     WORLD    the style's own controls. Audio styles
     SOURCE   the style's own controls. ASCIIFY
     GRID     columns, cell shape, gap
     IMAGE    the picture stage. ASCIIFY
     GLYPH    the characters
     COLOUR   the ink and the background
     FX       glow, scan lines, split, grain, vignette, beat
     OUT      the export, and the looks

   show() hides a control that cannot do anything yet, so the
   panel never offers a dead slider.
   ============================================================ */
var Shared = (function () {

  /* ---------- the values ----------
     One set for the whole session, shared by every style. */
  var V = {
    /* grid */
    cols: 110, aspect: 1.85, gap: 0,
    /* image, ASCIIFY only */
    brightness: 0, imgContrast: 0, gamma: 1, saturation: 1, hue: 0,
    invert: false, levels: 0, dither: "none", ditherAmt: 1,
    /* the warp, which folds and bends the finished grid */
    sym: "off", kal: "off", kalKeep: 0, polar: "off", twist: 0,
    /* glyph */
    mode: "ascii", charset: "standard", custom: " .:-=+*#%@", reverse: false,
    font: "sysmono", weight: 700, glyphScale: 1,
    emojiSet: "mixed", emojiCustom: "\u{1F30A}\u{1F525}\u{1F331}\u{2B50}\u{1F48E}",
    scramble: 0, scrambleRate: 8,
    edges: false, edgeThresh: 0.22, edgeOnly: false, thresh: 0.5,
    /* colour */
    inkMode: "spread", fg: "#C7C7C7", fg2: "#4EDEC8", inkAngle: 90,
    spread: 0.00, spreadAxis: "bright",
    palette: "gameboy", palCustom: "#0f380f, #306230, #8bac0f, #9bbc0f",
    tone: 0.60, inkBoost: 1, bgImage: 0,
    bgMode: "solid", bg: "#000000", bg2: "#04120A", bgAngle: 90,
    /* fx */
    glow: 0, scan: 0, scanSize: 3,
    splitAmt: 0, splitAngle: 0, splitMode: "rb",
    grain: 0, vignette: 0, beat: 0,
    /* out */
    fps: 30, outW: 1920, quality: "high", withSound: true
  };

  function f2(v) { return v.toFixed(2); }
  function f1(v) { return v.toFixed(1); }
  function deg(v) { return Math.round(v) + "\u00b0"; }
  function pcti(v) { return Math.round(v) + "%"; }
  function opts(obj) {
    return Object.keys(obj).map(function (k) {
      return [k, typeof obj[k] === "string" ? obj[k] : obj[k].n];
    });
  }

  var charMode = function () { return Atlas.isCharMode(V); };
  var glyphMode = function () { return V.mode === "ascii" || V.mode === "braille" || V.mode === "edges"; };
  var emojiMode = function () { return isEmojiMode(V.mode); };
  var hasPic = function () { return false; };          /* App replaces this */

  /* An option list may be a function. PIXELATE and FROM THE PICTURE
     both read the colours of a source, so they are not offered at
     all while an audio style is running. Offering a control that
     cannot do anything is worse than not offering it. */
  function modeOpts() {
    return Object.keys(MODES)
      .filter(function (k) { return k !== "pixel" || hasPic(); })
      .map(function (k) { return [k, MODES[k]]; });
  }
  function inkModeOpts() {
    return Object.keys(INK_MODES)
      .filter(function (k) { return k !== "source" || hasPic(); })
      .map(function (k) { return [k, INK_MODES[k]]; });
  }
  var spreadAxisOpts = Object.keys(SPREAD_AXES).map(function (k) { return [k, SPREAD_AXES[k]]; })
    .concat([["depth", "Distance"]]);

  /* The grid used to be a tab of its own. It held three sliders,
     which was not enough to earn one, and those three shape the
     world more than they shape anything downstream. They now sit
     at the foot of the WORLD tab, or SOURCE for ASCIIFY, and App
     adds them there. */
  var GRID_ITEMS = [
    { t: "sub", l: "GRID" },
    { t: "range", k: "cols", l: "COLUMNS", min: 12, max: 360, step: 1 },
    { t: "range", k: "aspect", l: "CELL SHAPE", min: 0.6, max: 3.2, step: 0.05, f: f2 },
    /* (the gap is drawn by the block, dot and square effects; characters and emoji fill their cell) */
    { t: "range", k: "gap", l: "CELL GAP", min: 0, max: 6, step: 1, show: function () { return V.mode === "shade" || V.mode === "halftone" || V.mode === "squares"; } }
  ];

  /* Which quarter or half the kaleidoscope keeps. The four choices
     mean different things in the two modes, so only the wording
     changes and the value stays put when you switch between them. */
  function keepOpts() {
    return V.kal === "quad"
      ? [[0, "Top left"], [1, "Top right"], [2, "Bottom left"], [3, "Bottom right"]]
      : [[0, "Left"], [1, "Right"], [2, "Top"], [3, "Bottom"]];
  }

  var WARP_ITEMS = [
    { t: "sub", l: "WARP" },
    {
      t: "select", k: "sym", l: "SYMMETRY", o: [["off", "Off"], ["mirror", "Mirror"],
        ["quad", "Four ways"]]
    },
    {
      t: "select", k: "kal", l: "KALEIDOSCOPE", o: [["off", "Off"], ["mirror", "Mirror"],
        ["quad", "Four ways"]]
    },
    {
      t: "select", k: "kalKeep", l: "KEEP", o: keepOpts, num: 1,
      show: function () { return V.kal !== "off"; }
    },
    {
      t: "select", k: "polar", l: "BEND", o: [["off", "Off"], ["tunnel", "Into a tunnel"],
        ["dome", "Into a dome"]]
    },
    {
      t: "range", k: "twist", l: "TWIST", min: -2, max: 2, step: 0.05, f: f2,
      show: function () { return V.polar !== "off"; }
    }
  ];

  /* ---------- the tabs ---------- */
  var TABS = [
    {
      id: "img", name: "IMAGE", need: "pic", items: [
        { t: "range", k: "brightness", l: "BRIGHTNESS", min: -100, max: 100, step: 1 },
        { t: "range", k: "imgContrast", l: "CONTRAST", min: -100, max: 100, step: 1 },
        { t: "range", k: "gamma", l: "GAMMA", min: 0.2, max: 3, step: 0.05, f: f2 },
        { t: "range", k: "saturation", l: "SATURATION", min: 0, max: 3, step: 0.05, f: f2 },
        { t: "range", k: "hue", l: "HUE SHIFT", min: -180, max: 180, step: 1, f: deg },
        { t: "toggle", k: "invert", l: "INVERT TONES" },
        { t: "range", k: "levels", l: "POSTERIZE", min: 0, max: 16, step: 1, f: function (v) { return v < 2 ? "OFF" : String(Math.round(v)); } }
      ]
    },
    {
      id: "glyph", name: "GLYPH", items: [
        { t: "select", k: "mode", l: "EFFECT", o: modeOpts },
        { t: "select", k: "charset", l: "CHARACTER SET", o: opts(CHARSETS), show: charMode },
        {
          t: "text", k: "custom", l: "YOUR OWN CHARACTERS", show: charMode,
          after: function () { V.charset = "custom"; }
        },
        {
          t: "note", show: charMode,
          l: "Write the characters from dark to light. A space at the start keeps the darkest cells empty. Typing here selects your own set."
        },
        { t: "select", k: "emojiSet", l: "EMOJI SET", o: opts(EMOJI_SETS), show: emojiMode },
        { t: "text", k: "emojiCustom", l: "YOUR OWN EMOJI", show: emojiMode, after: function () { V.emojiSet = "custom"; } },
        { t: "note", show: emojiMode, l: "Emoji keep their own colours. The app measures each emoji and puts the set in order from dark to light. They are the emoji of this device, so the same set can look different on another device. Typing here selects your own set." },
        { t: "toggle", k: "reverse", l: "INVERT THE RAMP", show: function () { return V.mode !== "pixel" && V.mode !== "edges"; } },
        { t: "range", k: "thresh", l: "DOT THRESHOLD", min: 0.05, max: 0.95, step: 0.01, f: f2, show: function () { return V.mode === "braille"; } },
        { t: "select", k: "font", l: "FONT", o: opts(FONTS), show: glyphMode },
        { t: "seg", k: "weight", l: "WEIGHT", o: [[400, "LIGHT"], [700, "BOLD"], [900, "HEAVY"]], show: glyphMode },
        { t: "range", k: "glyphScale", l: "GLYPH SIZE", min: 0.4, max: 1.4, step: 0.02, f: f2, show: function () { return V.mode !== "pixel"; } },
        { t: "sub", l: "SCRAMBLE", show: function () { return V.mode === "ascii" || emojiMode(); } },
        { t: "range", k: "scramble", l: "SCRAMBLED CELLS", min: 0, max: 1, step: 0.02, f: pcti100, show: function () { return V.mode === "ascii" || emojiMode(); } },
        { t: "range", k: "scrambleRate", l: "CHANGES EACH SECOND", min: 1, max: 30, step: 1, show: function () { return (V.mode === "ascii" || emojiMode()) && V.scramble > 0; } },
        { t: "sub", l: "DITHER", show: function () { return V.mode !== "edges" && V.mode !== "pixel"; } },
        { t: "select", k: "dither", l: "PATTERN", o: opts(DITHERS), show: function () { return V.mode !== "edges" && V.mode !== "pixel"; } },
        { t: "range", k: "ditherAmt", l: "STRENGTH", min: 0, max: 2, step: 0.05, f: f2, show: function () { return V.dither !== "none" && V.mode !== "edges" && V.mode !== "pixel"; } },
        { t: "sub", l: "EDGES", show: function () { return V.mode === "ascii" || V.mode === "shade" || V.mode === "edges"; } },
        { t: "toggle", k: "edges", l: "DRAW EDGE LINES", show: function () { return V.mode === "ascii" || V.mode === "shade"; } },
        { t: "range", k: "edgeThresh", l: "EDGE THRESHOLD", min: 0.02, max: 1, step: 0.01, f: f2, show: function () { return V.edges || V.mode === "edges"; } },
        { t: "toggle", k: "edgeOnly", l: "EDGES ONLY", show: function () { return V.edges && V.mode !== "edges"; } }
      ]
    },
    {
      id: "col", name: "COLOUR", items: [
        { t: "note", show: emojiMode, l: "The effect is emoji, which keep their own colours, so the ink settings are hidden. The background and the FX tab still work." },
        { t: "select", k: "inkMode", l: "INK", o: inkModeOpts },
        { t: "color", k: "fg", l: "INK COLOUR", show: function () { return V.inkMode === "mono" || V.inkMode === "grad" || V.inkMode === "spread"; } },
        { t: "color", k: "fg2", l: "SECOND INK", show: function () { return V.inkMode === "grad"; } },
        { t: "range", k: "inkAngle", l: "INK ANGLE", min: 0, max: 360, step: 5, f: deg, show: function () { return V.inkMode === "grad"; } },
        { t: "range", k: "spread", l: "SPREAD", min: 0, max: 1, step: 0.01, f: f2, show: function () { return V.inkMode === "spread"; } },
        { t: "select", k: "spreadAxis", l: "SPREAD ACROSS", o: spreadAxisOpts, show: function () { return V.inkMode === "spread"; } },
        { t: "select", k: "palette", l: "PALETTE", o: opts(PALETTES), show: function () { return V.inkMode === "palette"; } },
        { t: "text", k: "palCustom", l: "YOUR OWN PALETTE, IN HEX", show: function () { return V.inkMode === "palette" && V.palette === "custom"; } },
        { t: "range", k: "inkBoost", l: "COLOUR BOOST", min: 0, max: 3, step: 0.05, f: f2, show: function () { return V.inkMode === "palette" || V.inkMode === "source"; } },
        { t: "range", k: "tone", l: "SHADE BY LEVEL", min: 0, max: 1, step: 0.02, f: pcti100 },
        { t: "sub", l: "BACKGROUND" },
        { t: "select", k: "bgMode", l: "TYPE", o: opts(BG_MODES) },
        { t: "color", k: "bg", l: "BACKGROUND", show: function () { return V.bgMode !== "none"; } },
        { t: "color", k: "bg2", l: "SECOND COLOUR", show: function () { return V.bgMode === "grad"; } },
        { t: "range", k: "bgAngle", l: "ANGLE", min: 0, max: 360, step: 5, f: deg, show: function () { return V.bgMode === "grad"; } },
        { t: "range", k: "bgImage", l: "GHOST OF THE PICTURE", min: 0, max: 1, step: 0.02, f: f2, show: hasPicRef }
      ]
    },
    {
      id: "fx", name: "FX", items: [
        { t: "range", k: "glow", l: "GLOW", min: 0, max: 1.2, step: 0.02, f: f2 },
        { t: "range", k: "scan", l: "SCAN LINES", min: 0, max: 0.9, step: 0.02, f: f2 },
        { t: "range", k: "scanSize", l: "SCAN PITCH", min: 1, max: 12, step: 1, show: function () { return V.scan > 0; } },
        { t: "sub", l: "COLOUR SPLIT" },
        { t: "range", k: "splitAmt", l: "SPLIT DISTANCE", min: 0, max: 16, step: 1 },
        { t: "range", k: "splitAngle", l: "SPLIT ANGLE", min: 0, max: 360, step: 5, f: deg, show: function () { return V.splitAmt > 0; } },
        { t: "select", k: "splitMode", l: "SPLIT COLOURS", o: opts(SPLIT_MODES), show: function () { return V.splitAmt > 0; } },
        { t: "sub", l: "FILM" },
        { t: "range", k: "grain", l: "GRAIN", min: 0, max: 0.6, step: 0.02, f: f2 },
        { t: "range", k: "vignette", l: "VIGNETTE", min: 0, max: 1, step: 0.02, f: f2 },
        { t: "sub", l: "BEAT" },
        { t: "range", k: "beat", l: "BEAT PULSE", min: 0, max: 1, step: 0.02, f: pcti100 }
      ]
    },
    {
      id: "out", name: "OUT", items: [
        { t: "seg", k: "fps", l: "FRAMES EACH SECOND", o: [[24, "24"], [30, "30"], [60, "60"]] },
        { t: "select", k: "outW", l: "SIZE (LONG SIDE)", o: [[960, "960 PX"], [1280, "1280 PX"], [1920, "1920 PX"], [2560, "2560 PX"]], num: 1 },
        { t: "select", k: "quality", l: "QUALITY", o: [["low", "Low"], ["med", "Medium"], ["high", "High"], ["max", "Maximum"]] },
        { t: "toggle", k: "withSound", l: "INCLUDE THE SOUND" },
        { t: "info", id: "outInfo" },
        { t: "note", l: "EXPORT renders every frame of the whole track at full quality." },
        { t: "sub", l: "LOOKS" },
        { t: "presets" },
        { t: "btns", b: [["SURPRISE ME", "random"], ["RESET", "reset"]] },
        { t: "stamp" }
      ]
    }
  ];

  /* Emoji keep their own colours: the ink controls (and SHADE BY LEVEL, which is the ink's alpha)
     do nothing with them, so they are not offered. */
  TABS.forEach(function (tab) {
    if (tab.id !== "col") return;
    tab.items.forEach(function (it) {
      if (["inkMode", "fg", "fg2", "inkAngle", "spread", "spreadAxis", "palette", "palCustom", "inkBoost", "tone"].indexOf(it.k) < 0) return;
      var show = it.show;
      it.show = function () { return !isEmojiMode(V.mode) && (!show || show()); };
    });
  });

  function pcti100(v) { return Math.round(v * 100) + "%"; }
  function hasPicRef() { return hasPic(); }

  /* ---------- the looks ----------
     Every look starts from the same base, so a look always gives
     the same result whatever was set before it. */
  var LOOKBASE = {
    mode: "ascii", charset: "standard", reverse: false, scramble: 0, scrambleRate: 8,
    font: "sysmono", weight: 700, glyphScale: 1, gap: 0, aspect: 1.85,
    edges: false, edgeOnly: false, edgeThresh: 0.22, thresh: 0.5,
    brightness: 0, imgContrast: 0, gamma: 1, saturation: 1, hue: 0, invert: false, levels: 0,
    dither: "none", ditherAmt: 1,
    inkMode: "mono", spread: 0.00, spreadAxis: "bright", inkBoost: 1, inkAngle: 90,
    tone: 0.55, bgMode: "solid", bgAngle: 90, bgImage: 0,
    glow: 0, scan: 0, scanSize: 3, grain: 0, vignette: 0,
    splitAmt: 0, splitAngle: 0, splitMode: "rb", beat: 0
  };

  var LOOKS = [
    ["TERMINAL", { fg: "#7BE39B", bg: "#050A06", cols: 120, glow: 0.32, scan: 0.14, grain: 0.04, vignette: 0.2 }],
    ["MATRIX RAIN", { charset: "katakana", fg: "#35FF6B", bg: "#000600", cols: 150, aspect: 1.6, scramble: 0.08, scrambleRate: 5, glow: 0.55, scan: 0.1, grain: 0.05, vignette: 0.3 }],
    ["NEWSPRINT", { mode: "halftone", fg: "#12100E", bg: "#EFE7D6", cols: 140, aspect: 1, grain: 0.1, imgContrast: 12, tone: 0 }],
    ["GAME BOY", { mode: "shade", inkMode: "palette", palette: "gameboy", cols: 96, aspect: 1, bg: "#0f380f", glow: 0.12, vignette: 0.18, dither: "bayer", ditherAmt: 0.9, tone: 0 }],
    ["BRAILLE FINE", { mode: "braille", fg: "#EAF2F8", bg: "#05070A", cols: 150, dither: "floyd", glow: 0.15, vignette: 0.25 }],
    ["AMBER CRT", { charset: "detailed", fg: "#FF9B21", bg: "#150800", cols: 130, glow: 0.5, scan: 0.24, grain: 0.07, vignette: 0.42, splitAmt: 2 }],
    ["EDGE SKETCH", { mode: "edges", fg: "#14120F", bg: "#F7F3EA", cols: 160, aspect: 1.4, edgeThresh: 0.22, grain: 0.05 }],
    ["FRUTIGER GLASS", { charset: "circles", inkMode: "grad", fg: "#BFF1FF", fg2: "#A6E83A", inkAngle: 120, cols: 120, aspect: 1.2, bgMode: "grad", bg: "#02386E", bg2: "#31B6E7", bgAngle: 110, glow: 0.45, vignette: 0.25 }],
    ["SUNSET SPREAD", { charset: "eighths", inkMode: "spread", fg: "#FF8A3D", spread: 0.62, spreadAxis: "vert", cols: 120, aspect: 1.1, bgMode: "grad", bg: "#1B1033", bg2: "#5C2A5C", bgAngle: 90, glow: 0.3, grain: 0.05, vignette: 0.3 }],
    ["NEON SPLIT", { charset: "soft", fg: "#8EF0FF", bg: "#05010F", cols: 100, aspect: 1.8, glow: 0.4, scan: 0.08, splitAmt: 9, splitAngle: 0, splitMode: "rb", vignette: 0.35 }],
    ["DEEP SPREAD", { mode: "braille", inkMode: "spread", fg: "#D5F6FF", spread: 0.5, spreadAxis: "depth", cols: 130, bg: "#050B1E", glow: 0.4, grain: 0.04, vignette: 0.3, beat: 0.35 }],
    ["PARENT LOOK", { fg: "#EBEBEB", bg: "#000000", cols: 110, aspect: 1.85, tone: 0.55 }]
  ];

  /* Where RESET goes back to. It is not the last look in the list:
     PARENT LOOK is the white ink the visualiser started life with,
     and that is worth keeping as a look, not as the default. */
  var DEFAULTS = {
    fg: "#C7C7C7", bg: "#000000", cols: 110, aspect: 1.85,
    inkMode: "spread", spread: 0.00, spreadAxis: "bright", tone: 0.60
  };

  /* THE GRID IS SIZED FROM THE WINDOW, ONCE, AT START.
     It opens at one column for every ten pixels of width, so a
     phone gets chunky glyphs and a wide screen gets fine ones, and
     RESET returns to the same figure rather than to a number
     chosen for some other screen.

     The ceiling moves with the window in three steps. Three
     hundred columns on a phone is a grid of cells barely a pixel
     across, which is not a picture of anything.

     TWO CEILINGS, ONE FOR THE DEFAULT AND ONE FOR THE SLIDER.
     The slider reaches 20% further than it used to on every size
     of screen. The default is still held under the old ceiling, so
     a window that opened on 300 columns opens on 300 still; only
     windows wider than 2000 px ever met that ceiling.

                       default under   slider up to
       up to 480 px        100             120
       481 to 960 px       150             180
       961 px and up       300             360  */
  var CAPS = [[480, 100], [960, 150], [Infinity, 300]];
  var REACH = 1.2;                   /* the slider goes 20% past CAPS */

  function capFor(px) {
    for (var i = 0; i < CAPS.length; i++) if (px <= CAPS[i][0]) return CAPS[i][1];
    return CAPS[CAPS.length - 1][1];
  }

  function setStartWidth(px) {
    px = Math.max(120, px || 1024);
    var cap = Math.round(capFor(px) * REACH);
    var n = Math.max(12, Math.min(capFor(px), Math.floor(px * 0.15)));
    V.cols = n;
    DEFAULTS.cols = n;
    GRID_ITEMS.forEach(function (d) { if (d.k === "cols") d.max = cap; });
    return { cols: n, cap: cap };
  }

  function applyLook(vals) {
    var k;
    for (k in LOOKBASE) if (LOOKBASE.hasOwnProperty(k)) V[k] = LOOKBASE[k];
    for (k in vals) if (vals.hasOwnProperty(k)) V[k] = vals[k];
  }
  function reset() { applyLook(DEFAULTS); }

  /* a repeatable shuffle, so SURPRISE ME never gives a dead frame */
  function randomise() {
    function pick(a) { return a[Math.floor(Math.random() * a.length)]; }
    applyLook({});
    V.charset = pick(CHARSET_KEYS.filter(function (k) { return k !== "custom"; }));
    V.mode = pick(["ascii", "ascii", "ascii", "shade", "halftone", "squares", "braille"]);
    V.cols = 80 + Math.floor(Math.random() * 160);
    V.aspect = 0.9 + Math.random() * 1.4;
    V.inkMode = pick(["mono", "spread", "spread", "grad", "palette"]);
    V.fg = pick(INKS)[1];
    V.fg2 = pick(INKS)[1];
    V.palette = pick(PALETTE_KEYS.filter(function (k) { return k !== "custom"; }));
    V.spread = 0.2 + Math.random() * 0.7;
    V.spreadAxis = pick(["bright", "vert", "radial", "depth"]);
    V.glow = Math.random() * 0.6;
    V.scan = Math.random() < 0.4 ? Math.random() * 0.3 : 0;
    V.grain = Math.random() < 0.5 ? Math.random() * 0.2 : 0;
    V.vignette = Math.random() * 0.45;
    V.splitAmt = Math.random() < 0.3 ? Math.floor(Math.random() * 8) : 0;
    V.beat = Math.random() < 0.5 ? Math.random() * 0.6 : 0;
  }

  return {
    V: V, TABS: TABS, GRID_ITEMS: GRID_ITEMS, WARP_ITEMS: WARP_ITEMS,
    setStartWidth: setStartWidth,
    LOOKS: LOOKS, applyLook: applyLook, reset: reset,
    randomise: randomise,
    setPicTest: function (fn) { hasPic = fn; }
  };
})();

export { emojiModeOf, Core, Grid, Ink, Atlas, GLPaint, Compose, Path, World, Styles, Styles2, Asciify, Combos, Shared, CHARSETS, PALETTES, FONTS, MODES, EMOJI_SETS, INKS, DITHERS, SPREAD_AXES, INK_MODES, BG_MODES, SPLIT_MODES, FITS };
