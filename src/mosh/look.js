// The mosh settings of Time Map and Slit Scan (the neomosh encoder look), and the size of the mosh
// picture. No browser APIs (Node tests use it).

export const MOSH_SIZES = [360, 480, 720, 1080];
// neomosh DEFAULT_SETTINGS, the mosh size (short side), and Refresh (a share of the plain effect that
// goes into the moshed picture each frame: 0 = a pure mosh that never recovers).
export const MOSH_LOOK = { qp: 30, searchRange: 32, precision: 'quarter', skipBias: 50, heal: 'low', denoise: 'low' };
export const MOSH_DEFAULTS = { size: 480, ...MOSH_LOOK, refresh: 0.03 };

// The picture size of the mosh: the shape of the video, `short` px on the short side (never above the
// video), each side a multiple of 16 (whole macroblocks: the codec needs no padding), at most 1920 px on
// the long side.
export function moshSize(w, h, short) {
  const s = Math.min(1, short / Math.min(w, h), 1920 / Math.max(w, h));
  const m16 = (v) => Math.max(32, Math.round((v * s) / 16) * 16);
  return { w: m16(w), h: m16(h) };
}

// The encoder settings of a mosh look.
export const lookOf = (m) => ({ qp: Math.round(m.qp), searchRange: Number(m.searchRange), precision: m.precision, skipBias: Math.round(m.skipBias), heal: m.heal, denoise: m.denoise });
