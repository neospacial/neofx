// Platform checks at startup (plan §4): cheap feature tests only, no WebGL context on the page (a
// context is slow to make, and the start screen must move at once). The GPU engine reports what WebGL2
// gives (its caps); a worker that cannot draw falls back to the main thread (main.js).

export async function checkPlatform() {
  const out = { ok: true, fatal: null, notes: [], gl: null };
  if (typeof WebGL2RenderingContext === 'undefined') {
    out.ok = false;
    out.fatal = 'This browser has no WebGL2.';
    return out;
  }
  if (typeof VideoDecoder === 'undefined') {
    out.ok = false;
    out.fatal = 'This browser cannot decode video (no WebCodecs VideoDecoder).';
    return out;
  }
  out.encoder = typeof VideoEncoder !== 'undefined';
  if (!out.encoder) out.notes.push('No H.264 encoder: export is disabled.');
  // The GPU worker needs an OffscreenCanvas with WebGL2 (tried when it starts; else the main thread).
  out.offscreen = typeof OffscreenCanvas !== 'undefined' && typeof HTMLCanvasElement !== 'undefined' && 'transferControlToOffscreen' in HTMLCanvasElement.prototype;
  return out;
}

// The notes from the GPU engine's caps (after it started).
export function gpuNotes(caps) {
  return caps && !caps.floatTargets ? ['No float render targets: some modes lose precision.'] : [];
}
