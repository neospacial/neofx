// Mode 2, Slit Scan, line source (plan §8.2, §8.3). For each pixel: s = distance from the line along
// the scan direction, y' = position along the line. s < 0: the original (not the effect side).
// Time Off: the line of frame t. Time On: age a = A(s) (inverse of the distance table S); a > Max age:
// the original; src = t − a < 0: black (Replace) or the original (Blend) (D8); else the history row
// of frame round(src) (Sharp) or a mix of 2 rows (Blend). u_view: 0 result, 1 original, 2 age (heat).
uniform vec2 u_res;
uniform int u_t;
uniform vec2 u_L, u_d, u_e;
uniform float u_c;
uniform float u_len;
uniform highp sampler2D u_hist;          // len x H (RGBA8)
uniform highp isampler2D u_rows;         // H x 1: the frame index of each row
uniform int u_H;
uniform highp sampler2D u_S;             // the distance table, 1024 wide
uniform int u_M;                         // Max age
uniform bool u_timeOn;
uniform bool u_sharp;
uniform int u_view;
uniform int u_comp;
// Edge source (plan §8.4): the trail texture in the rotated space; Time Off: the emitters of frame t.
uniform bool u_edge;
uniform highp sampler2D u_trail;
uniform highp sampler2D u_epos;
uniform highp sampler2D u_ecol;
uniform highp isampler2D u_eframes;
uniform int u_eH, u_eK;
uniform float u_eD;
uniform vec2 u_ed, u_ee;
// The trail shape (plan §8.6). u_warp: twist (radians at the distance of the frame diagonal), drift
// (px along the line for each px of distance), spread (the trail gets wider with the distance),
// 1 / diagonal. u_wave: amount (px), 2 pi / length, phase.
uniform ivec2 u_loop; // Loop pixels: (a, L), L = 0 off: a source frame before a is from the loop end
uniform vec4 u_warp;
uniform vec3 u_wave;
// The Mosh trail (src/gpu/moshfx.js). u_mode: 0 the slit scan; 1 raw (only the effect, for the mosh:
// the source on the video side, the trail without composite or look); 2 step (the trail of frame t from
// the moshed picture of t − 1 in u_moshTex: each trail pixel moves one frame of age along the trail; the
// new ages and the line are the plain trail; Refresh mixes in the plain trail); 3 the moshed trail
// (u_moshTex) shown with the composite and the look.
uniform int u_mode;
uniform highp sampler2D u_moshTex; // RGBA, the first row at the top
uniform float u_refresh;
uniform float u_wavePrev; // the wave phase of frame t − 1
in vec2 v_uv;
out vec4 o;

// Twist: the trail turns about the source point, more with the distance from it.
vec2 twist(vec2 q) {
  float th = -u_warp.x * length(q) * u_warp.w;
  float c = cos(th), s = sin(th);
  return vec2(c * q.x - s * q.y, s * q.x + c * q.y);
}

// The position along the line that a pixel at u, at the distance s, shows (drift, wave, spread).
float bend(float u, float s) {
  u -= u_warp.y * s + u_wave.x * sin(u_wave.y * s + u_wave.z);
  return u / max(1.0 + u_warp.z * s * u_warp.w, 0.05);
}

float S(int i) { return texelFetch(u_S, ivec2(i % 1024, i / 1024), 0).r; }

// S at a fractional age (linear between the entries of the table).
float Sat(float a) {
  int i = int(floor(a));
  return mix(S(i), S(min(i + 1, u_M)), a - float(i));
}

// The place (working px) of the trail pixel at line position X (after bend) and age a, one frame
// before: age a − 1, the wave of frame t − 1. The inverse of bend() and twist().
vec2 prevPos(float X, float a) {
  float s1 = Sat(max(a - 1.0, 0.0));
  float u1 = X * max(1.0 + u_warp.z * s1 * u_warp.w, 0.05) + u_warp.y * s1 + u_wave.x * sin(u_wave.y * s1 + u_wavePrev);
  vec2 q = s1 * u_d + u1 * u_e;
  float th = u_warp.x * length(q) * u_warp.w; // (the twist back)
  float c = cos(th), sn = sin(th);
  return u_L + vec2(c * q.x - sn * q.y, sn * q.x + c * q.y);
}

// A(s): the largest i with S(i) <= s, then linear to the next entry.
float ageOf(float s) {
  int lo = 0, hi = u_M;
  for (int k = 0; k < 14; k++) {
    if (lo >= hi) break;
    int m = (lo + hi + 1) / 2;
    if (S(m) <= s) lo = m; else hi = m - 1;
  }
  if (lo >= u_M) return float(u_M);
  return float(lo) + (s - S(lo)) / (S(lo + 1) - S(lo));
}

// Loop pixels: a frame before the loop start is the frame of the loop end (k + n L).
int wrapF(int k) {
  if (u_loop.y <= 0) return k;
  if (k >= u_loop.x + u_loop.y) return k - u_loop.y; // (Blend: the frame after the loop end is its start)
  if (k >= u_loop.x) return k;
  return u_loop.x + ((k - u_loop.x) % u_loop.y + u_loop.y) % u_loop.y;
}
float wrapSrc(float s) {
  if (u_loop.y <= 0 || s >= float(u_loop.x) - 1e-3) return s;
  float L = float(u_loop.y);
  return float(u_loop.x) + mod(s - float(u_loop.x), L);
}

// The history of frame k at column x (texture units); a = 0 when the row is not there.
vec4 row(int k, float x) {
  k = wrapF(k);
  if (k < 0) return vec4(0.0);
  int r = k % u_H;
  if (texelFetch(u_rows, ivec2(r, 0), 0).r != k) return vec4(0.0);
  return vec4(texture(u_hist, vec2(x, (float(r) + 0.5) / float(u_H))).rgb, 1.0);
}

vec3 heat(float u) { // dark blue -> red -> yellow
  return clamp(vec3(1.5 * u, 1.5 * u - 0.5, 0.6 - 1.2 * abs(u - 0.25) + max(0.0, 2.0 * u - 1.6)), 0.0, 1.0);
}

// The edge effect at pixel p (working px): rgb, a = 1 when there is a trail; age in .w of the out.
vec4 edgeEffect(vec2 p, out float age) {
  age = 0.0;
  vec2 q = twist(p - u_res * 0.5);
  float xp = dot(q, u_ed), yp = bend(dot(q, u_ee), xp);
  int r = int(floor(yp + 0.5 * u_eD));
  if (r < 0 || float(r) >= u_eD) return vec4(0.0);
  if (u_timeOn) {
    vec4 t = texelFetch(u_trail, ivec2(int(floor(xp + 0.5 * u_eD)), r), 0);
    if (t.a <= 0.0) return vec4(0.0);
    age = (t.a - 0.02) / 0.98 * float(u_M);
    return vec4(t.rgb, 1.0);
  }
  // Time Off: the colour of the nearest emitter of frame t before x' repeats to the next one.
  int slot = u_t % u_eH;
  if (texelFetch(u_eframes, ivec2(slot, 0), 0).r != u_t) return vec4(0.0);
  float best = -1e9;
  vec4 c = vec4(0.0);
  for (int k = 0; k < 4; k++) {
    if (k >= u_eK) break;
    float x = texelFetch(u_epos, ivec2(r, slot * u_eK + k), 0).r;
    if (x > -1e5 && x <= xp + 0.5 && x > best) {
      best = x;
      c = vec4(texelFetch(u_ecol, ivec2(r, slot * u_eK + k), 0).rgb, 1.0);
    }
  }
  return c;
}

void main() {
  vec2 uv = vec2(v_uv.x, 1.0 - v_uv.y);
  vec3 base = frameAt(u_t, uv).rgb;
  if (u_view == 1) { o = vec4(base, 1.0); return; }
  if (u_edge) {
    float age;
    vec4 e = edgeEffect(uv * u_res, age);
    if (u_view == 2) { o = vec4(e.a > 0.0 ? heat(age / float(max(u_M, 1))) : base * 0.3, 1.0); return; }
    // No trail: the original (an empty pixel is transparent, §10.1).
    vec3 col = e.a > 0.0 ? ageLook(e.rgb, age) : base;
    vec3 res = e.a > 0.0 ? (u_comp == 0 ? col : composite(base, col, u_opacity * decayAlpha(age))) : base;
    o = vec4(subjectOver(res, base, uv), 1.0);
    return;
  }
  bool plain = u_mode == 1 || u_mode == 2;
  vec2 p = twist(uv * u_res - u_L);
  float s = dot(p, u_d);
  float bx = bend(dot(p, u_e), max(s, 0.0));
  float x = (bx + u_c + 0.5) / u_len;
  if (s < -1e-3) { o = plain ? vec4(base, 1.0) : vec4(u_view == 2 ? base * 0.3 : subjectOver(base, base, uv), 1.0); return; }
  s = max(s, 0.0);
  float a = 0.0;
  vec4 c;
  if (!u_timeOn) {
    c = row(u_t, x);
  } else {
    if (s > S(u_M)) { o = plain ? vec4(base, 1.0) : vec4(u_view == 2 ? base * 0.3 : subjectOver(base, base, uv), 1.0); return; } // older than Max age
    a = ageOf(s);
    float src = wrapSrc(float(u_t) - a);
    if (u_view == 2 && !plain) { o = vec4(src < -1e-3 ? vec3(0.0) : heat(a / float(max(u_M, 1))), 1.0); return; }
    if (src < -1e-3) { o = plain ? vec4(0.0, 0.0, 0.0, 1.0) : vec4(subjectOver(u_comp == 0 ? vec3(0.0) : base, base, uv), 1.0); return; } // not online
    src = max(src, 0.0);
    if (u_sharp) c = row(int(floor(src + 0.5)), x);
    else {
      float k0 = floor(src), f = src - k0;
      c = row(int(k0), x);
      if (f > 0.0) c = mix(c, row(int(k0) + 1, x), f);
    }
  }
  if (u_view == 2 && !plain) { o = vec4(heat(0.0), 1.0); return; }
  if (c.a == 0.0) { o = plain ? vec4(0.0, 0.0, 0.0, 1.0) : vec4(subjectOver(u_comp == 0 ? vec3(0.0) : base, base, uv), 1.0); return; } // the row is not there yet
  if (u_mode == 2 && a >= 1.0) {
    vec3 m = texture(u_moshTex, prevPos(bx, a) / u_res).rgb;
    o = vec4(mix(m, c.rgb, u_refresh), 1.0);
    return;
  }
  if (plain) { o = vec4(c.rgb, 1.0); return; }
  vec3 col = ageLook(u_mode == 3 ? texture(u_moshTex, uv).rgb : c.rgb, a);
  o = vec4(subjectOver(u_comp == 0 ? col : composite(base, col, u_opacity * decayAlpha(a)), base, uv), 1.0);
}
