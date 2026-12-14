// Macroblock splice for the moshed effects (Time Map and the Slit Scan Mosh trail). A P-frame of the
// neomosh encoder is parsed once into a record for each macroblock: its type, its motion vector (the
// final vector, so a skip block does not depend on its neighbours any more), its QP, and its residual
// levels. A picture is then made from the records of different P-frames, block by block, on any
// reference picture: compose(). This is what a decoder makes of a P-frame whose blocks come from
// different frames (all blocks as P_L0_16x16 with their own vector): no I-frame, so the motion and the
// changes of the past are applied to the picture of now. The parse uses the JavaScript functions of the
// codec; the reconstruction uses the same prediction and reconstruction as the decoder (the kernels).

import { BitReader } from './codec/bitio.js';
import { ZIGZAG4x4, CBP_INTER_FROM_CODE } from './codec/tables.js';
import { readResidualBlock } from './codec/cavlc.js';
import { makeMbInfo, mvPred16x16, mvSkip, lumaNC, chromaNC, MB_SKIP, MB_INTER, MB_PCM } from './codec/mvpred.js';
import { reconInterMB } from './codec/transform.js';

export const REC_SKIP = 1;
export const REC_INTER = 2;
export const REC_PCM = 3;
const RES_INTS = 417; // MbResidual layout (transform.js)

// Parse a P packet { type: 'p', qp, bits, bitLen, hdrBits } of a picture of mbW x mbH macroblocks.
// Returns { kind, mvx, mvy, qp, off, data, bytes }: off[i] is the start of the residual (or the PCM
// samples) of block i in data, or −1. A residual is sparse (most levels are 0): the count n of the
// values that are not 0, then n pairs (index in the MbResidual layout, value). PCM samples are 384
// values. bytes: the memory of the record.
export function parsePacket(pkt, mbW, mbH) {
  if (pkt.type !== 'p') throw new Error('parsePacket: a P packet is needed');
  const n = mbW * mbH;
  const kind = new Uint8Array(n), mvx = new Int16Array(n), mvy = new Int16Array(n), qps = new Uint8Array(n);
  const off = new Int32Array(n).fill(-1);
  const chunks = [];
  let used = 0;
  const info = makeMbInfo(n);
  const coef = new Int32Array(16);
  const mv = new Int32Array(2);
  const br = new BitReader(pkt.bits, pkt.bitLen, pkt.hdrBits);
  let qp = pkt.qp;
  let addr = 0;
  const skip = (a) => {
    const mbx = a % mbW, mby = (a / mbW) | 0;
    mvSkip(info, mbx, mby, mbW, mv);
    info.type[a] = MB_SKIP;
    info.mvx[a] = mv[0];
    info.mvy[a] = mv[1];
    info.nzLuma.fill(0, a * 16, a * 16 + 16);
    info.nzCb.fill(0, a * 4, a * 4 + 4);
    info.nzCr.fill(0, a * 4, a * 4 + 4);
    kind[a] = REC_SKIP;
    mvx[a] = mv[0];
    mvy[a] = mv[1];
    qps[a] = qp;
  };
  while (addr < n) {
    let run = br.ue();
    if (addr + run > n) throw new Error('mb_skip_run too large');
    while (run-- > 0) skip(addr++);
    if (addr >= n) break;
    const mbType = br.ue();
    const mbx = addr % mbW, mby = (addr / mbW) | 0;
    if (mbType === 30) {
      // I_PCM: the samples (Y 256, U 64, V 64).
      if (br.alignSkip() !== 0) throw new Error('pcm_alignment_zero_bit is not zero');
      const s = new Int16Array(384);
      for (let i = 0; i < 384; i++) s[i] = br.u(8);
      off[addr] = used;
      chunks.push(s);
      used += 384;
      info.type[addr] = MB_PCM;
      info.mvx[addr] = 0;
      info.mvy[addr] = 0;
      info.nzLuma.fill(16, addr * 16, addr * 16 + 16);
      info.nzCb.fill(16, addr * 4, addr * 4 + 4);
      info.nzCr.fill(16, addr * 4, addr * 4 + 4);
      kind[addr] = REC_PCM;
      qps[addr] = qp;
    } else if (mbType === 0) {
      mvPred16x16(info, mbx, mby, mbW, mv);
      const vx = mv[0] + br.se(), vy = mv[1] + br.se();
      const code = br.ue();
      if (code > 47) throw new Error('coded_block_pattern out of range');
      const cbp = CBP_INTER_FROM_CODE[code];
      if (cbp > 0) {
        const dq = br.se();
        qp = (qp + dq + 52) % 52;
      }
      info.type[addr] = MB_INTER;
      info.mvx[addr] = vx;
      info.mvy[addr] = vy;
      info.nzLuma.fill(0, addr * 16, addr * 16 + 16);
      info.nzCb.fill(0, addr * 4, addr * 4 + 4);
      info.nzCr.fill(0, addr * 4, addr * 4 + 4);
      kind[addr] = REC_INTER;
      mvx[addr] = vx;
      mvy[addr] = vy;
      qps[addr] = qp;
      if (cbp) {
        // The levels, in the MbResidual layout (luma, cb, cr, cbDC, crDC, nz..., cbp).
        const r = new Int16Array(RES_INTS); // (levels fit: the QP is 16 or more)
        for (let b8 = 0; b8 < 4; b8++) {
          if (!((cbp >> b8) & 1)) continue;
          for (let b4 = 0; b4 < 4; b4++) {
            const bx = (b8 & 1) * 2 + (b4 & 1), by = (b8 >> 1) * 2 + (b4 >> 1);
            const blk = by * 4 + bx;
            coef.fill(0);
            const nc = readResidualBlock(br, coef, 16, lumaNC(info, addr, mbx, mby, mbW, bx, by));
            info.nzLuma[addr * 16 + blk] = nc;
            r[392 + blk] = nc;
            for (let i = 0; i < 16; i++) r[blk * 16 + ZIGZAG4x4[i]] = coef[i];
          }
        }
        const cc = cbp >> 4;
        if (cc) {
          for (let comp = 0; comp < 2; comp++) {
            coef.fill(0);
            readResidualBlock(br, coef, 4, -1);
            for (let i = 0; i < 4; i++) r[(comp ? 388 : 384) + i] = coef[i];
          }
        }
        if (cc === 2) {
          for (let comp = 0; comp < 2; comp++) {
            const nz = comp ? info.nzCr : info.nzCb;
            const base = comp ? 320 : 256;
            for (let b = 0; b < 4; b++) {
              coef.fill(0);
              const nc = readResidualBlock(br, coef, 15, chromaNC(nz, addr, mbx, mby, mbW, b & 1, b >> 1));
              nz[addr * 4 + b] = nc;
              r[(comp ? 412 : 408) + b] = nc;
              for (let i = 0; i < 15; i++) r[base + b * 16 + ZIGZAG4x4[i + 1]] = coef[i];
            }
          }
        }
        r[416] = cbp;
        let nz = 0;
        for (let i = 0; i < RES_INTS; i++) if (r[i]) nz++;
        const sp = new Int16Array(1 + nz * 2);
        sp[0] = nz;
        for (let i = 0, j = 1; i < RES_INTS; i++) {
          if (!r[i]) continue;
          sp[j++] = i;
          sp[j++] = r[i];
        }
        off[addr] = used;
        chunks.push(sp);
        used += sp.length;
      }
    } else throw new Error(`Macroblock type ${mbType} is not supported`);
    addr++;
  }
  if (br.bitsLeft() !== 0) throw new Error(`${br.bitsLeft()} bits left after the last macroblock`);
  const data = new Int16Array(used);
  let o = 0;
  for (const c of chunks) {
    data.set(c, o);
    o += c.length;
  }
  return { kind, mvx, mvy, qp: qps, off, data, bytes: data.byteLength + n * 10 };
}

// The buffers of a record (the transfer list of a postMessage).
export const recordBuffers = (r) => [r.kind.buffer, r.mvx.buffer, r.mvy.buffer, r.qp.buffer, r.off.buffer, r.data.buffer];

// Make a picture in the decoder dec (its Y, U, V) from the reference picture (ref: { Y, U, V } of the
// coded size) and, for each macroblock i, the record pick(i) = the parsed packet, or null (the block
// stays as it is in the reference: no P-frame for it).
export function compose(dec, ref, pick) {
  dec.setRef(ref.Y, ref.U, ref.V); // (also the decoder picture: the blocks without a record stay)
  const mbW = dec.mbW, n = dec.numMbs;
  const W = dec.codedW, cW = W >> 1;
  const res = dec.res;
  for (let i = 0; i < n; i++) {
    const p = pick(i);
    if (!p) continue;
    const k = p.kind[i];
    const mbx = i % mbW, mby = (i / mbW) | 0;
    const yOff = mby * 16 * W + mbx * 16, cOff = mby * 8 * cW + mbx * 8;
    if (k === REC_PCM) {
      const s = p.data.subarray(p.off[i], p.off[i] + 384);
      for (let y = 0; y < 16; y++) for (let x = 0; x < 16; x++) dec.Y[yOff + y * W + x] = s[y * 16 + x];
      for (let y = 0; y < 8; y++) for (let x = 0; x < 8; x++) {
        dec.U[cOff + y * cW + x] = s[256 + y * 8 + x];
        dec.V[cOff + y * cW + x] = s[320 + y * 8 + x];
      }
      continue;
    }
    dec.predict(mbx, mby, p.mvx[i], p.mvy[i]);
    if (k === REC_INTER && p.off[i] >= 0) {
      const all = res.all, d = p.data, o = p.off[i];
      all.fill(0);
      for (let j = 0, m = d[o]; j < m; j++) all[d[o + 1 + 2 * j]] = d[o + 2 + 2 * j];
      reconInterMB(res, p.qp[i], dec.predY, dec.predU, dec.predV, dec.Y, yOff, W, dec.U, dec.V, cOff, cW);
    } else {
      // A skip block, or a P block without residual: the prediction.
      for (let y = 0; y < 16; y++) dec.Y.set(dec.predY.subarray(y * 16, y * 16 + 16), yOff + y * W);
      for (let y = 0; y < 8; y++) {
        dec.U.set(dec.predU.subarray(y * 8, y * 8 + 8), cOff + y * cW);
        dec.V.set(dec.predV.subarray(y * 8, y * 8 + 8), cOff + y * cW);
      }
    }
  }
  return { Y: dec.Y, U: dec.U, V: dec.V };
}
