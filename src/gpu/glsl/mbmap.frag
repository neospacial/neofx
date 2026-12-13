// The map at the macroblock centres of the mosh picture (one texel for each macroblock; row 0 = the top
// row of macroblocks): the value v in two bytes (r = floor(v × 255) / 255, g = the rest × 255).
precision highp float;
uniform highp sampler2D u_map;
uniform vec2 u_mb; // macroblocks across, down
out vec4 o;

void main() {
  float v = clamp(texture(u_map, gl_FragCoord.xy / u_mb).r, 0.0, 1.0) * 255.0;
  float hi = floor(v);
  o = vec4(hi / 255.0, v - hi, 0.0, 1.0);
}
