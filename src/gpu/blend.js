// Compositor constants (plan §10.2, §10.3). The order of BLEND_MODES is u_blendMode of composite.glsl.

export const BLEND_MODES = [
  ['normal', 'Normal'], ['add', 'Add'], ['screen', 'Screen'], ['lighten', 'Lighten'], ['colordodge', 'Color dodge'],
  ['overlay', 'Overlay'], ['softlight', 'Soft light'], ['hardlight', 'Hard light'], ['multiply', 'Multiply'],
  ['darken', 'Darken'], ['colorburn', 'Color burn'], ['subtract', 'Subtract'], ['difference', 'Difference'],
  ['exclusion', 'Exclusion'], ['divide', 'Divide'], ['hue', 'Hue'], ['saturation', 'Saturation'], ['color', 'Color'],
  ['luminosity', 'Luminosity'],
];
export const BLEND_INDEX = Object.fromEntries(BLEND_MODES.map(([id], i) => [id, i]));

export const DECAYS = [['full', 'Full'], ['linear', 'Linear'], ['exp', 'Exponential'], ['curve', 'Curve']];
export const DECAY_INDEX = Object.fromEntries(DECAYS.map(([id], i) => [id, i]));

// '#rrggbb' -> [r, g, b] (0..1).
export const hexRgb = (h) => [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16) / 255);

// RGB time split (plan neofx-plan-submodes.md §5.2): the uniforms of timemap.frag and slitscan.frag.
export function splitUniforms(gl, p, s) {
  const R = s.rgbSplit;
  const on = R && R.on;
  gl.uniform1i(p.u.u_split, on ? (R.mode === 'scale' ? 2 : 1) : 0);
  gl.uniform1f(p.u.u_splitAmt, on ? (R.mode === 'scale' ? R.scale : R.spread) : 0);
}
