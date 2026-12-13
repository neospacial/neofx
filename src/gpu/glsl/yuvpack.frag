// A picture (RGBA; its row 0 at the bottom, as rendered) as the planes of the mosh codec: Y, U or V,
// BT.709 limited range (src/mosh/codec/color.js), 4 samples in each texel, row 0 = the top row, so that
// readPixels gives the plane bytes in order. U and V: the mean of 2 x 2 pixels (the linear filter at
// their shared corner).
precision highp float;
uniform highp sampler2D u_src;
uniform vec2 u_size; // the picture size (px)
uniform int u_plane; // 0 Y, 1 U, 2 V
out vec4 o;

float sampleAt(vec2 xy) { // xy: the centre in picture px, the first row at the top
  vec3 c = texture(u_src, vec2(xy.x / u_size.x, 1.0 - xy.y / u_size.y)).rgb * 255.0;
  if (u_plane == 0) return 16.0 + (47.0 * c.r + 157.0 * c.g + 16.0 * c.b) / 256.0;
  if (u_plane == 1) return 128.0 + (-26.0 * c.r - 87.0 * c.g + 113.0 * c.b) / 256.0;
  return 128.0 + (112.0 * c.r - 102.0 * c.g - 10.0 * c.b) / 256.0;
}

void main() {
  vec2 p = floor(gl_FragCoord.xy);
  vec4 r;
  for (int k = 0; k < 4; k++) {
    float x = p.x * 4.0 + float(k);
    // Y: the pixel centre; U, V: the corner of the 2 x 2 pixels of the chroma sample.
    vec2 xy = u_plane == 0 ? vec2(x + 0.5, p.y + 0.5) : vec2(2.0 * x + 1.0, 2.0 * p.y + 1.0);
    r[k] = clamp(floor(sampleAt(xy) + 0.5), 0.0, 255.0) / 255.0;
  }
  o = r;
}
