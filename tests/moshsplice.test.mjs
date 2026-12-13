// The macroblock splice of the moshed effects (src/mosh/splice.js), with the neomosh codec: a picture
// composed from the records of one P-frame is its decode, bit for bit; a picture composed from the
// blocks of several P-frames is the same as decoding each one and taking its blocks. The moshed Time
// Map with one delay everywhere is the delayed video (no mosh); with delay 0 it is the clean decode.

import { assert, hasFfmpeg, run } from './lib/util.mjs';
import { makeFixtures } from '../tools/make-fixtures.mjs';
import { FIX_DIR } from './fixtures.test.mjs';
import { Encoder } from '../src/mosh/codec/encoder.js';
import { Decoder } from '../src/mosh/codec/decoder.js';
import { parsePacket, compose } from '../src/mosh/splice.js';

const W = 320, H = 240;
const FS = W * H * 1.5;

function encodeFixture(name, settings = {}) {
  const f = makeFixtures(FIX_DIR, [name])[name];
  const raw = run('ffmpeg', ['-v', 'error', '-i', f, '-vf', `scale=${W}:${H}`, '-f', 'rawvideo', '-pix_fmt', 'yuv420p', '-']).stdout;
  const n = Math.min(60, raw.length / FS);
  const enc = new Encoder(W, H, { qp: 30, searchRange: 32, precision: 'quarter', skipBias: 50, heal: 'low', denoise: 'off', ...settings });
  const dec = new Decoder(W, H);
  const pkts = [], D = [];
  for (let i = 0; i < n; i++) {
    const o = i * FS;
    const p = enc.encode(raw.subarray(o, o + W * H), raw.subarray(o + W * H, o + W * H * 1.25), raw.subarray(o + W * H * 1.25, o + FS));
    pkts.push(p);
    dec.decodePacket(p, true);
    D.push({ Y: dec.Y.slice(), U: dec.U.slice(), V: dec.V.slice() });
  }
  return { pkts, D, n };
}

const same = (a, b) => a.Y.every((v, i) => v === b.Y[i]) && a.U.every((v, i) => v === b.U[i]) && a.V.every((v, i) => v === b.V[i]);
const copy = (p) => ({ Y: p.Y.slice(), U: p.U.slice(), V: p.V.slice() });

export const tests = [
  {
    name: 'mosh splice (Node, neomosh codec): one P-frame composed = its decode; blocks of several P-frames = each decode, block by block; one delay everywhere = the delayed video',
    timeout: 120000,
    fn() {
      if (!hasFfmpeg()) return console.log('      (skipped: no FFmpeg)');
      const { pkts, D, n } = encodeFixture('subject.mp4');
      const mbW = W / 16, mbH = H / 16;
      const recs = pkts.map((p) => (p.type === 'p' ? parsePacket(p, mbW, mbH) : null));
      const dec = new Decoder(W, H), ref = new Decoder(W, H);
      // 1. Each P-frame on its own reference: the clean decode.
      for (let s = 1; s < n; s++) assert(same(copy(compose(dec, D[s - 1], () => recs[s])), D[s]), `frame ${s}: compose = decode`);
      // 2. Blocks of different P-frames on a picture that is not their reference (the mosh): the
      // same as decoding each P-frame on that picture and taking its blocks.
      const R = D[10];
      const pick = (i) => 20 + ((i * 7) % 9); // P-frames 20..28
      const got = copy(compose(dec, R, (i) => recs[pick(i)]));
      const want = copy(R);
      for (let s = 20; s <= 28; s++) {
        ref.setRef(R.Y, R.U, R.V);
        ref.decodePacket(pkts[s]);
        for (let i = 0; i < mbW * mbH; i++) {
          if (pick(i) !== s) continue;
          const mx = i % mbW, my = (i / mbW) | 0;
          for (let y = 0; y < 16; y++) for (let x = 0; x < 16; x++) want.Y[(my * 16 + y) * W + mx * 16 + x] = ref.Y[(my * 16 + y) * W + mx * 16 + x];
          for (let y = 0; y < 8; y++) for (let x = 0; x < 8; x++) {
            const k = (my * 8 + y) * (W / 2) + mx * 8 + x;
            want.U[k] = ref.U[k];
            want.V[k] = ref.V[k];
          }
        }
      }
      assert(same(got, want), 'the splice = each decode, block by block');
      // 3. One delay (12) everywhere, from the picture of frame 0: the delayed video, exactly.
      let P = copy(D[0]);
      for (let t = 1; t < n; t++) {
        const s = t - 12;
        P = copy(compose(dec, P, () => (s >= 1 ? recs[s] : null)));
        if (s >= 1) assert(same(P, D[s]), `delay 12, frame ${t} = frame ${s}`);
      }
    },
  },
];
