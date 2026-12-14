// The mosh analysis pass (Time Map and Slit Scan with Mosh on): each frame of the video, in order, from
// a decode worker to the mosh worker (the neomosh encoder at the mosh size, src/mosh/mosh-worker.js).
// The packets (the P-frames) stay here, by frame index, and go to the engine in batches, so the mosh
// works on the frames that are done while the pass runs. Once for each video, mosh size and look: a
// later pass with the same key is not needed, and the finished encodes stay in a cache (a return to a
// look takes its packets from there).

import { makeWorker } from './player.js';

const BATCH = 15;
const CACHE_BYTES = 96 * 1048576; // finished encodes kept for a return to a look (the packets are small)

const bytesOf = (d) => d.pkts.reduce((a, p) => a + (p && p.bits ? p.bits.byteLength : 0), 0);

export class MoshPass {
  // opts: { onProgress(fraction | null), onPackets(key, w, h, from, pkts, complete, recs), onDone(key), onError(message) }
  // recs: the parsed P-frames of the worker (for the engine only: not kept here; none on a resend).
  constructor(decodeSrc, moshSrc, kernels, opts) {
    this.decodeSrc = decodeSrc;
    this.moshSrc = moshSrc;
    this.kernels = kernels || null;
    this.opts = opts;
    this.dw = this.mw = null;
    this.key = ''; // the pass that runs
    this.doneKey = ''; // the last pass that ended
    this.data = null; // { key, w, h, pkts: [] }: the packets (for the engine again after a GPU restart)
    this.progress = 0;
    this.job = 0;
    this.cache = new Map(); // key -> data of a finished pass, the oldest first
  }

  // A finished encode of key from the cache: it is the data again (then resend it). Returns true then.
  restore(key) {
    const d = this.cache.get(key);
    if (!d) return false;
    this.stop();
    this.cache.delete(key);
    this.cache.set(key, d); // (the newest now)
    this.data = d;
    this.doneKey = key;
    return true;
  }

  keep(d) {
    d.bytes = d.bytes || bytesOf(d);
    this.cache.delete(d.key);
    this.cache.set(d.key, d);
    let total = 0;
    for (const x of this.cache.values()) total += x.bytes;
    for (const [k, x] of this.cache) {
      if (total <= CACHE_BYTES || this.cache.size <= 1) break;
      this.cache.delete(k);
      total -= x.bytes;
    }
  }

  get running() {
    return !!this.dw;
  }

  stop() {
    for (const w of [this.dw, this.mw]) if (w) w.terminate();
    this.dw = this.mw = null;
    this.key = '';
    this.opts.onProgress(null);
  }

  // The packets for a new engine (a GPU restart), when they are for key.
  resend(key) {
    const d = this.data;
    if (!d || d.key !== key || !d.pkts.length) return false;
    for (let i = 0; i < d.pkts.length; i += 200) this.opts.onPackets(d.key, d.w, d.h, i, d.pkts.slice(i, i + 200), this.doneKey === key && i + 200 >= d.pkts.length);
    return true;
  }

  // file, count (frames), key, keys (the clean sync samples of the file, or undefined),
  // o: { w, h, settings (the encoder look), rotation }.
  start(file, count, key, keys, o) {
    this.stop();
    this.key = key;
    this.doneKey = '';
    this.progress = 0;
    const job = ++this.job;
    this.data = { key, w: o.w, h: o.h, pkts: [] };
    const data = this.data;
    const dw = (this.dw = makeWorker(this.decodeSrc));
    const mw = (this.mw = makeWorker(this.moshSrc));
    mw.postMessage({ cmd: 'kernels', module: this.kernels });
    mw.postMessage({ cmd: 'start', job, w: o.w, h: o.h, settings: o.settings, rotation: o.rotation });
    let decoded = 0, encoded = 0, sent = 0, decodeDone = false;
    let recs = [];
    const live = () => this.job === job && this.dw === dw;
    const fail = (message) => {
      if (!live()) return;
      this.stop();
      if (this.opts.onError) this.opts.onError(message);
    };
    const flush = (end) => {
      if (encoded - sent >= BATCH || (end && encoded > sent)) {
        this.opts.onPackets(key, o.w, o.h, sent, data.pkts.slice(sent, encoded), end, recs.slice(sent, encoded));
        recs = [];
        sent = encoded;
      }
    };
    const finish = () => {
      if (!live() || !decodeDone || encoded < decoded) return;
      flush(true);
      dw.terminate();
      mw.terminate();
      this.dw = this.mw = null;
      this.key = '';
      this.doneKey = key;
      this.keep(data);
      this.opts.onProgress(null);
      this.opts.onDone(key);
    };
    dw.onerror = (e) => fail(e.message || 'Decode worker failed.');
    mw.onerror = (e) => fail(e.message || 'Mosh worker failed.');
    mw.onmessage = (e) => {
      const m = e.data;
      if (!live() || m.job !== job) return;
      if (m.cmd === 'error') return fail(m.message);
      if (m.cmd === 'packet') {
        data.pkts[m.index] = m.pkt;
        recs[m.index] = m.rec || null;
        encoded++;
        dw.postMessage({ cmd: 'ack' }); // (the decode worker sends the next frame)
        this.progress = encoded / count;
        this.opts.onProgress(this.progress);
        flush(false);
        finish();
      }
    };
    dw.onmessage = (e) => {
      const m = e.data;
      if (!live()) return m.frame && m.frame.close();
      if (m.cmd === 'info') dw.postMessage({ cmd: 'play', job: 1, from: 0, to: count - 1 });
      else if (m.cmd === 'frame') {
        decoded++;
        mw.postMessage({ cmd: 'frame', job, index: m.index, frame: m.frame }, [m.frame]);
      } else if (m.cmd === 'done') {
        decodeDone = true;
        finish();
      } else if (m.cmd === 'error') fail(m.message);
    };
    dw.postMessage({ cmd: 'open', file, keys });
  }
}
