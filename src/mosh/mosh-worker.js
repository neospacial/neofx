// The mosh analysis worker: the encoder of the moshed effects. The page gives it each frame of the
// video in order (from a decode worker); it scales the frame (turned as a player shows it) to the mosh
// size, encodes it with the neomosh H.264 encoder (an IDR frame, then P-frames: the motion vectors and
// the changes of each frame), and gives the packet back. The engine applies the P-frames to other
// pictures (src/mosh/splice.js): the datamosh.
//
// In:  { cmd: 'kernels', module }                       the compiled WebAssembly codec (or null)
//      { cmd: 'start', job, w, h, settings, rotation }   a new pass
//      { cmd: 'frame', job, index, frame }               the next frame (VideoFrame, closed here)
// Out: { cmd: 'packet', job, index, pkt, rec } after each frame (pkt: { type, qp, bits, bitLen, hdrBits };
//      rec: the P-frame parsed into block records (splice.js), or null: the engine needs no parse),
//      { cmd: 'error', job, message }

import { Encoder } from './codec/encoder.js';
import { setKernelsModule } from './codec/wasm.js';
import { turnedCrop } from '../io/demux.js';
import { parsePacket, recordBuffers } from './splice.js';

let enc = null, job = 0, w = 0, h = 0, rotation = 0, canvas = null, ctx = null;

self.onmessage = (e) => {
  const m = e.data;
  if (m.cmd === 'kernels') {
    setKernelsModule(m.module);
    return;
  }
  if (m.cmd === 'start') {
    ({ job, w, h, rotation } = m);
    rotation = rotation || 0;
    enc = new Encoder(w, h, m.settings);
    canvas = new OffscreenCanvas(w, h);
    ctx = canvas.getContext('2d', { willReadFrequently: true, alpha: false });
    return;
  }
  if (m.cmd === 'frame') {
    const f = m.frame;
    try {
      if (m.job !== job || !enc) return;
      const fw = f.displayWidth, fh = f.displayHeight;
      const turned = rotation % 180 !== 0;
      const t = turnedCrop(rotation, fw, fh, { sx: 0, sy: 0, sw: turned ? fh : fw, sh: turned ? fw : fh }, w, h);
      ctx.setTransform(...t.m);
      ctx.drawImage(f, t.sx, t.sy, t.sw, t.sh, 0, 0, t.dw, t.dh);
      ctx.setTransform(1, 0, 0, 1, 0, 0);
      const [Y, U, V] = enc.inputFromRgba(ctx.getImageData(0, 0, w, h).data);
      const p = enc.encode(Y, U, V);
      const pkt = { type: p.type, qp: p.qp, bits: p.bits, bitLen: p.bitLen, hdrBits: p.hdrBits };
      const rec = p.type === 'p' ? parsePacket(pkt, w >> 4, h >> 4) : null;
      self.postMessage({ cmd: 'packet', job, index: m.index, pkt, rec }, [pkt.bits.buffer, ...(rec ? recordBuffers(rec) : [])]);
    } catch (err) {
      self.postMessage({ cmd: 'error', job: m.job, message: String(err && err.message ? err.message : err) });
    } finally {
      f.close();
    }
  }
};
