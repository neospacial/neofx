// Mode 1, Time Map (plan §7.1). For each pixel: d = map value × Max delay (frames, after the delay
// steps), src = t + d (changed: the delay looks ahead, so no frame before 0 is read; the player keeps
// frames t .. t + Max delay in the store). src after the last frame (u_end): black (past the end; with
// Loop pixels those frames are the start of the clip, in the store as the next pass, and u_end < 0).
// Frame blend: mix the two frames around src; else the frame t + round(d). Each frame comes from the
// store at the same pixel. A frame that is not in the store is black. u_view: 0 = result, 1 =
// original (frame t), 2 = the map.
uniform highp sampler2D u_map;
uniform int u_t;
uniform int u_end;      // the store index of the last frame (−1: none, Loop pixels)
uniform float u_max;
uniform int u_steps;
uniform bool u_blend;
uniform int u_view;
uniform int u_comp;     // effect composite: 0 replace, 1 blend
uniform vec2 u_shift;   // spatial offset at v = 1 (uv units)
// Mosh (src/gpu/moshfx.js). u_raw: only the delayed pixels (no view, composite, look: the plain effect
// that the mosh starts from and refreshes toward). u_mosh: the delayed pixels are the moshed picture.
uniform bool u_raw;
uniform bool u_mosh;
uniform highp sampler2D u_moshTex; // RGBA, the first row at the top
// RGB time split (plan neofx-plan-submodes.md §5.2): 0 off, 1 add (red d + amount, blue d − amount,
// frames), 2 scale (red d × (1 + amount), blue d × (1 − amount)). Each delay within 0 .. Max delay.
uniform int u_split;
uniform float u_splitAmt;
in vec2 v_uv;
out vec4 o;

// After the last frame (the epsilon: float error of v × Max).
bool pastEnd(float src) { return u_end >= 0 && src > float(u_end) + 1e-3; }

// The pixel at suv of the frame t + dd (black after the last frame).
vec3 delayed(float dd, vec2 suv) {
  float src = float(u_t) + dd;
  if (pastEnd(src)) return vec3(0.0);
  if (u_blend) {
    float k0 = floor(src);
    float f = src - k0;
    vec3 c = frameAt(int(k0), suv).rgb;
    int k1 = u_end >= 0 ? min(int(k0) + 1, u_end) : int(k0) + 1;
    return f > 0.0 ? mix(c, frameAt(k1, suv).rgb, f) : c;
  }
  return frameAt(u_t + int(floor(dd + 0.5)), suv).rgb;
}

void main() {
  vec2 uv = vec2(v_uv.x, 1.0 - v_uv.y); // the canvas has its first row at the bottom
  vec3 base = frameAt(u_t, uv).rgb;
  if (u_view == 1 && !u_raw) { o = vec4(base, 1.0); return; }
  float v = texture(u_map, uv).r;
  if (u_view == 2 && !u_raw) { o = vec4(v, v, v, 1.0); return; }
  if (u_steps > 1) v = min(floor(v * float(u_steps)), float(u_steps - 1)) / float(u_steps - 1);
  float d = v * u_max;
  // Past the end: black with Replace; transparent (the base shows) with Blend (§10.1).
  if (pastEnd(float(u_t) + d)) { o = u_raw ? vec4(0.0, 0.0, 0.0, 1.0) : vec4(u_comp == 0 ? vec3(0.0) : base, 1.0); return; }
  vec2 suv = uv + v * u_shift; // spatial offset: the delayed pixel also moves
  vec3 c = delayed(d, suv);
  if (u_split > 0 && !u_raw && !u_mosh) {
    float dr = u_split == 1 ? d + u_splitAmt : d * (1.0 + u_splitAmt);
    float db = u_split == 1 ? d - u_splitAmt : d * (1.0 - u_splitAmt);
    c.r = delayed(clamp(dr, 0.0, u_max), suv).r;
    c.b = delayed(clamp(db, 0.0, u_max), suv).b;
  }
  if (u_raw) { o = vec4(c, 1.0); return; }
  if (u_mosh) c = texture(u_moshTex, uv).rgb;
  c = ageLook(c, d);
  o = vec4(u_comp == 0 ? c : composite(base, c, u_opacity * decayAlpha(d)), 1.0);
}
