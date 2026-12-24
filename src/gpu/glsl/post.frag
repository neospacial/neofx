// The FX stage (plan neofx-plan-submodes.md §2): after the mode, before the canvas. u_res: the result
// of the mode (drawn like the canvas: first row at the bottom). Difference compares it with the current
// frame (§5.1); Echo mixes in the last output (u_prev), zoomed, turned and moved (§3).
uniform highp sampler2D u_res;
uniform highp sampler2D u_prev;
uniform int u_t;
uniform int u_diff;      // 0 off, 1 grey (signed), 2 glow (absolute)
uniform float u_gain;
uniform bool u_diffColor;
uniform int u_echo;      // 0 off (or no last output), 1 mix, 2 lighten, 3 darken
uniform float u_amount;
uniform mat2 u_echoM;    // the last output at a pixel p (px from the centre): u_echoM * p − u_echoOff
uniform vec2 u_echoOff;
uniform vec2 u_size;     // the working size (px)
// Motion smear (§4): the last output read back along the motion of the video (u_vec: px a frame, the
// first row at the top, one texel for each 16 x 16 block of the mosh analysis, smoothed).
uniform bool u_smear;
uniform highp sampler2D u_vec;
uniform float u_smearLen;
uniform float u_smearAmt;
in vec2 v_uv;
out vec4 o;

void main() {
  vec3 c = texture(u_res, v_uv).rgb;
  if (u_diff > 0) {
    vec3 now = frameAt(u_t, vec2(v_uv.x, 1.0 - v_uv.y)).rgb;
    vec3 d = now - c;
    if (!u_diffColor) d = vec3(dot(d, vec3(0.2126, 0.7152, 0.0722)));
    c = u_diff == 1 ? clamp(0.5 + 0.5 * u_gain * d, 0.0, 1.0) : clamp(abs(d) * u_gain, 0.0, 1.0);
  }
  if (u_smear) {
    vec2 m = texture(u_vec, vec2(v_uv.x, 1.0 - v_uv.y)).rg; // (y down)
    vec2 q = v_uv - u_smearLen * vec2(m.x, -m.y) / u_size;
    c = mix(c, texture(u_prev, clamp(q, vec2(0.0), vec2(1.0))).rgb, u_smearAmt);
  }
  if (u_echo > 0) {
    vec2 q = (u_echoM * ((v_uv - 0.5) * u_size) - u_echoOff) / u_size + 0.5;
    bool inside = all(greaterThanEqual(q, vec2(0.0))) && all(lessThanEqual(q, vec2(1.0)));
    // Outside the last output: no effect (black for Mix and Lighten, white for Darken).
    vec3 p = inside ? texture(u_prev, q).rgb : vec3(u_echo == 3 ? 1.0 : 0.0);
    if (u_echo == 1) c = mix(c, p, u_amount);
    else if (u_echo == 2) c = max(c, p * u_amount);
    else c = min(c, 1.0 - (1.0 - p) * u_amount);
  }
  o = vec4(c, 1.0);
}
