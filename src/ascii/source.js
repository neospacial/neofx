// The sources of ASCII mode: the whole sound of a track as one mono signal (for neoascii's 24-band
// analysis), and the small pictures of the video frames (Asciify samples at cell size).

import { readPackets } from '../io/mp4.js';

const audioConfig = (a) => ({ codec: a.codec, sampleRate: a.sampleRate, numberOfChannels: a.channels, ...(a.description ? { description: a.description } : {}) });

// The audio track of an MP4 (neofx demux: { samples [{ offset, size, us, duration }], timescale,
// codec, sampleRate, channels, description }) decoded to mono at its own sample rate (WebCodecs).
export async function decodeTrackMono(file, a, cancelled = () => false) {
  if (typeof AudioDecoder !== 'function') throw new Error('This browser cannot decode the sound.');
  const S = a.samples;
  const last = S[S.length - 1];
  const durUs = last.us + (last.duration * 1e6) / a.timescale;
  const rate = a.sampleRate;
  const mono = new Float32Array(Math.ceil((durUs / 1e6) * rate) + rate);
  let end = 0, failed = null;
  const dec = new AudioDecoder({
    output: (data) => {
      try {
        const n = data.numberOfFrames, ch = data.numberOfChannels;
        const at = Math.round((data.timestamp / 1e6) * rate);
        const buf = new Float32Array(n);
        for (let c = 0; c < ch; c++) {
          data.copyTo(buf, { planeIndex: c, format: 'f32-planar' });
          for (let i = 0; i < n; i++) {
            const k = at + i;
            if (k >= 0 && k < mono.length) mono[k] += buf[i] / ch;
          }
        }
        end = Math.max(end, at + n);
      } finally {
        data.close();
      }
    },
    error: (e) => (failed = e),
  });
  dec.configure(audioConfig(a));
  for (let i = 0; i < S.length && !failed;) {
    if (cancelled()) {
      dec.close();
      return null;
    }
    const list = S.slice(i, i + 400);
    const data = await readPackets(file, list);
    let o = 0;
    for (const s of list) {
      dec.decode(new EncodedAudioChunk({ type: 'key', timestamp: s.us, duration: Math.round((s.duration * 1e6) / a.timescale), data: data.subarray(o, o + s.size) }));
      o += s.size;
    }
    i += list.length;
    while (dec.decodeQueueSize > 64) await new Promise((r) => setTimeout(r, 4));
  }
  await dec.flush().catch((e) => (failed = failed || e));
  dec.close();
  if (failed) throw new Error('The sound did not decode.');
  return { mono: mono.subarray(0, Math.max(1, Math.min(mono.length, end))), sampleRate: rate };
}

// The same, with up to two channels kept: an AudioBuffer (the export encodes it to AAC).
export async function decodeTrackBuffer(file, a, cancelled = () => false) {
  if (typeof AudioDecoder !== 'function') throw new Error('This browser cannot decode the sound.');
  const S = a.samples;
  const last = S[S.length - 1];
  const durUs = last.us + (last.duration * 1e6) / a.timescale;
  const rate = a.sampleRate;
  const C = Math.min(2, a.channels || 2);
  const planes = Array.from({ length: C }, () => new Float32Array(Math.ceil((durUs / 1e6) * rate) + rate));
  const mono = planes[0];
  let end = 0, failed = null;
  const dec = new AudioDecoder({
    output: (data) => {
      try {
        const n = data.numberOfFrames, ch = data.numberOfChannels;
        const at = Math.round((data.timestamp / 1e6) * rate);
        const buf = new Float32Array(n);
        for (let c = 0; c < ch; c++) {
          data.copyTo(buf, { planeIndex: c, format: 'f32-planar' });
          const out = planes[Math.min(C - 1, c)], k0 = ch > C && c >= C ? 1 / (ch - C + 1) : 1;
          for (let i = 0; i < n; i++) {
            const k = at + i;
            if (k >= 0 && k < out.length) out[k] += buf[i] * k0;
          }
        }
        end = Math.max(end, at + n);
      } finally {
        data.close();
      }
    },
    error: (e) => (failed = e),
  });
  dec.configure(audioConfig(a));
  for (let i = 0; i < S.length && !failed;) {
    if (cancelled()) {
      dec.close();
      return null;
    }
    const list = S.slice(i, i + 400);
    const data = await readPackets(file, list);
    let o = 0;
    for (const s of list) {
      dec.decode(new EncodedAudioChunk({ type: 'key', timestamp: s.us, duration: Math.round((s.duration * 1e6) / a.timescale), data: data.subarray(o, o + s.size) }));
      o += s.size;
    }
    i += list.length;
    while (dec.decodeQueueSize > 64) await new Promise((r) => setTimeout(r, 4));
  }
  await dec.flush().catch((e) => (failed = failed || e));
  dec.close();
  if (failed) throw new Error('The sound did not decode.');
  const len = Math.max(1, Math.min(mono.length, end));
  const buffer = new AudioBuffer({ numberOfChannels: C, length: len, sampleRate: rate });
  planes.forEach((pl, c) => buffer.copyToChannel(pl.subarray(0, len), c));
  return buffer;
}

// The small pictures of the frames that the main thread saw (an LRU by frame index), for Asciify.
// Wide: the width of a picture (the grid is at most 360 columns; a little more is enough).
export class FrameSamples {
  constructor(max = 90, wide = 480) {
    this.max = max;
    this.wide = wide;
    this.map = new Map(); // index -> canvas
    this.free = [];
  }

  // A VideoFrame (or any drawable with displayWidth/width) for frame index. Synchronous: the frame
  // can go to the GPU worker right after.
  put(index, frame) {
    const fw = frame.displayWidth || frame.width, fh = frame.displayHeight || frame.height;
    if (!fw || !fh) return null;
    const w = Math.min(this.wide, fw), h = Math.max(1, Math.round((fh * w) / fw));
    let cv = this.map.get(index);
    if (cv) this.map.delete(index);
    else if (this.map.size >= this.max) {
      const [k, old] = this.map.entries().next().value;
      this.map.delete(k);
      cv = old;
    } else cv = this.free.pop() || document.createElement('canvas');
    if (cv.width !== w || cv.height !== h) {
      cv.width = w;
      cv.height = h;
    }
    cv.getContext('2d').drawImage(frame, 0, 0, w, h);
    this.map.set(index, cv);
    return cv;
  }

  get(index) {
    const cv = this.map.get(index);
    if (cv) {
      this.map.delete(index);
      this.map.set(index, cv);
    }
    return cv || null;
  }

  has(index) {
    return this.map.has(index);
  }

  clear() {
    for (const cv of this.map.values()) this.free.push(cv);
    this.map.clear();
  }
}
