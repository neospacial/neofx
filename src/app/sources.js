// The sources of the page (plan neofx-plan-ui-rework.md §3, §6): a video (MP4 / MOV), an audio file
// and a still picture. One video (or still) and one audio file can be loaded together; the audio
// file replaces the sound of the video in the preview and the export. The export's sound is always
// AAC in the MP4: AAC from an M4A is copied (whole frames), any other sound is encoded (AacCodec: the
// browser's AAC encoder, else the built-in one).

import { AacCodec } from '../audio/aac.js';

const VIDEO = /\.(mp4|mov|m4v)$/i;
const AUDIO = /\.(wav|wave|mp3|m4a|aac|ogg|oga|opus|flac|aif|aiff|caf|weba)$/i;
const IMAGE = /\.(png|jpe?g|gif|webp|avif|bmp)$/i;
const STILL_MAX = 1920; // the long side of a still (larger ones are scaled down)

// 'video' | 'audio' | 'image' | null (not a file the page opens).
export function kindOf(file) {
  const n = file.name || '', t = file.type || '';
  if (VIDEO.test(n) || (/^video\//.test(t) && !/webm|matroska/.test(t) && !/\.(webm|mkv)$/i.test(n))) return 'video';
  if (AUDIO.test(n) || /^audio\//.test(t)) return 'audio';
  if (IMAGE.test(n) || /^image\//.test(t)) return 'image';
  return null;
}

// An audio file: decoded (an AudioBuffer at the file's rate, or 48 kHz when the browser resamples it),
// and its AAC frames when it is AAC in an M4A / MP4 (then the export copies them).
// Returns { name, buffer, aac (AacCodec Encoded | null), duration (s) }.
export async function loadAudio(file) {
  const ab = await file.arrayBuffer();
  let aac = null;
  try {
    aac = AacCodec.readM4a(ab);
  } catch {
    aac = null;
  }
  let pcm;
  try {
    pcm = await AacCodec.decode(aac || ab);
  } catch {
    throw new Error(`This browser cannot decode ${file.name}.`);
  }
  if (!pcm || !pcm.planes.length || !pcm.planes[0].length) throw new Error(`${file.name} has no sound.`);
  // (AAC that the decoder gives at another rate, HE-AAC: not copied.)
  if (aac && pcm.sampleRate !== aac.sampleRate) aac = null;
  const buffer = AacCodec.toAudioBuffer(pcm);
  return { name: file.name, buffer, aac, duration: buffer.duration };
}

// A mono mix of an AudioBuffer (the ASCII analysis).
export function mixMono(buffer) {
  const n = buffer.length, C = buffer.numberOfChannels, mono = new Float32Array(n);
  for (let c = 0; c < C; c++) {
    const p = buffer.getChannelData(c);
    for (let i = 0; i < n; i++) mono[i] += p[i] / C;
  }
  return mono;
}

// A still picture: a canvas (long side at most STILL_MAX), with the orientation of the file.
export async function loadStill(file) {
  let bmp;
  try {
    bmp = await createImageBitmap(file, { imageOrientation: 'from-image' });
  } catch {
    throw new Error(`This browser cannot open ${file.name}.`);
  }
  const k = Math.min(1, STILL_MAX / Math.max(bmp.width, bmp.height));
  const cv = document.createElement('canvas');
  cv.width = Math.max(2, Math.round((bmp.width * k) / 2) * 2);
  cv.height = Math.max(2, Math.round((bmp.height * k) / 2) * 2);
  cv.getContext('2d').drawImage(bmp, 0, 0, cv.width, cv.height);
  bmp.close();
  return { name: file.name, canvas: cv, width: cv.width, height: cv.height };
}

// The esds box (ISO/IEC 14496-14) of an AAC track: ES, decoder config (MPEG-4 audio) and the
// AudioSpecificConfig.
export function esdsBox(asc, bitrate = 0) {
  const desc = (tag, body) => [tag, body.length, ...body]; // (lengths < 128 here)
  const u32 = (v) => [(v >>> 24) & 255, (v >>> 16) & 255, (v >>> 8) & 255, v & 255];
  const dsi = desc(5, [...asc]);
  const dcd = desc(4, [0x40, 0x15, 0, 0, 0, ...u32(bitrate), ...u32(bitrate), ...dsi]);
  const es = desc(3, [0, 0, 0, ...dcd, ...desc(6, [2])]);
  const body = [0, 0, 0, 0, ...es];
  const len = 8 + body.length;
  return new Uint8Array([...u32(len), 0x65, 0x73, 0x64, 0x73, ...body]);
}

// The muxer's audio track from AAC frames: from frame k0, the edit list starts `skip` samples in.
function track(e, frames, skip) {
  const size = frames.reduce((s, f) => s + f.length, 0), data = new Uint8Array(size);
  let o = 0;
  for (const f of frames) {
    data.set(f, o);
    o += f.length;
  }
  return {
    type: 'mp4a', channels: e.channelCount, sampleSize: 16, sampleRate: e.sampleRate, config: esdsBox(e.asc, e.bitrate || 0),
    timescale: e.sampleRate, mediaTime: skip, samples: frames.map((f) => ({ size: f.length, duration: 1024 })), dataParts: [data],
  };
}

// The sound of an export from an audio file: `dur` seconds from `start` (s, in the audio file).
// Past the end of the file: nothing (the rest of the video is silent). Returns the muxer's audio
// track, or null. opts: { encoder: 'auto' | 'native' | 'builtin', cancelled() }.
export async function exportAudio(src, start, dur, opts = {}) {
  const R = src.buffer.sampleRate;
  const s0 = Math.max(0, Math.round(start * R)), s1 = Math.min(src.buffer.length, Math.round((start + dur) * R));
  if (s1 <= s0) return null;
  if (src.aac) {
    // Copy whole frames: one frame more before the start (a frame needs the one before it to
    // decode), the edit list skips to the start. The end: the frame that holds the last sample.
    const e = src.aac, p = e.priming;
    const k0 = Math.max(0, Math.floor((p + s0) / 1024) - 1);
    const k1 = Math.min(e.frames.length, Math.ceil((p + s1) / 1024) + 1);
    const t = track(e, e.frames.slice(k0, k1), p + s0 - k0 * 1024);
    t.length = s1 - s0;
    return t;
  }
  const C = Math.min(2, src.buffer.numberOfChannels);
  let planes = [];
  for (let c = 0; c < C; c++) planes.push(src.buffer.getChannelData(c).subarray(s0, s1));
  let rate = R;
  if (R !== 44100 && R !== 48000) {
    const r = await AacCodec.resample({ sampleRate: R, planes }, 48000, C);
    planes = r.planes;
    rate = 48000;
  }
  const enc = await AacCodec.createEncoder({ sampleRate: rate, channels: C, encoder: opts.encoder || 'auto' });
  try {
    const n = planes[0].length;
    for (let i = 0; i < n; i += rate) {
      if (opts.cancelled && opts.cancelled()) throw new Error('Export cancelled');
      await enc.push(planes.map((p) => p.subarray(i, Math.min(n, i + rate))));
    }
    const e = await enc.finish();
    const t = track(e, e.frames, e.priming);
    t.length = e.length;
    t.encoder = e.encoder;
    return t;
  } catch (err) {
    enc.close();
    throw err;
  }
}
