// The player (plan §6.2, §12.8): one decode worker for the preview, one for the timeline thumbnails.
// Each decoded frame goes into the frame store of the GPU engine (also the warm-up frames and the
// frames that playback drops), so the store always holds the frames before the playhead. A seek
// decodes only the frames of max(0, t - depth) .. t that are not in the store.
// Time Map looks ahead (a pixel shows frame t + its delay): with ahead > 0 the store holds the frames
// t − back .. t + ahead (back = depth − ahead); frame t is drawn once frame t + ahead is there (the
// last frame at most; with Loop pixels the start of the loop follows as the next pass).

export function makeWorker(src) {
  const url = URL.createObjectURL(new Blob([src], { type: 'text/javascript' }));
  const wk = new Worker(url);
  URL.revokeObjectURL(url);
  return wk;
}

// opts: {
//   consume(index, frame, show) -> Promise: put the frame into the store (show: also render it).
//     It must send the frame on at once (the order of the calls is the store order).
//   render(index) -> Promise: render a frame that is in the store.
//   onState(player), onThumb(i, index, bitmap), onError(message), onProgress(fraction | null),
//   onPlay(us) (a playback from file time us starts: the sound decodes ahead),
//   onClock({ wall, us }) (the playback clock started: the sound starts), onStop() (it ended) }
export class Player {
  constructor(workerSrc, opts) {
    this.src = workerSrc;
    this.opts = opts;
    this.wk = null;
    this.thumbWk = null;
    this.info = null;
    this.job = 0;
    this.current = -1; // the frame index on the preview
    this.playing = false;
    this.loop = false;
    this.depth = 0; // frames that the effect needs in the store, before and after the playhead
    this.ahead = 0; // of those, the frames after the playhead (Time Map: Max delay)
    this.need = 0; // the frames before the playhead that the draw must keep (the Motion map)
    this.n = 0; // store layers
    this.have = new Int32Array(0); // the frame index in each store layer (mirror of the engine)
    this.busy = false; // a seek runs
    this.pendingSeek = null;
    this.queue = []; // playback: decoded frames, in display order
    this.raf = 0;
    this.clock = null; // { wall, us }
    this.stats = { shown: 0, dropped: 0, t0: 0, fps: 0, decodeJobs: 0 };
    this.log = []; // the presented frame indices of the last playback (for tests)
    // Perfect loop (Time Map): the store indices are virtual: real + pass × L (the loop [a, a + L − 1]),
    // so the history of the first frames of the loop is the end of the loop (the pass before).
    // Without it, the store index is the frame index.
    this.wrap = null; // null, or { a, L }
    this.pass = 0;
    this.vcur = -1; // the store index of the frame on the preview
    this.jobPass = () => this.pass; // real frame -> its pass, for the frames of the decode job
  }

  // Perfect loop on (the loop range) or off. The store is forgotten (the indices change meaning).
  setWrap(on) {
    const [a, b] = this.range();
    const w = on && this.info ? { a, L: b - a + 1 } : null;
    if (JSON.stringify(w) === JSON.stringify(this.wrap)) return false;
    this.pause();
    this.wrap = w;
    this.pass = w ? 1 : 0;
    this.have.fill(-1);
    this.vcur = -1;
    return true;
  }

  // The store index of real frame t in a pass.
  virt(t, pass = this.pass) {
    return this.wrap ? t + pass * this.wrap.L : t;
  }

  get frameCount() {
    return this.info ? this.info.times.length : 0;
  }

  // Open a file. Resolves with the info, or rejects with the message for the user.
  // src: another worker of the same messages (io/clock-worker.js: a source with no video frames).
  open(file, src = this.src) {
    this.close();
    this.openSrc = src;
    this.wk = makeWorker(src);
    return new Promise((resolve, reject) => {
      this.wk.onmessage = (e) => {
        const m = e.data;
        if (m.cmd === 'info') {
          this.info = m;
          this.wk.onmessage = (ev) => this.onMessage(ev.data);
          this.startThumbs(file);
          resolve(m);
        } else if (m.cmd === 'error') {
          this.close();
          reject(new Error(m.message));
        }
      };
      this.wk.onerror = (e) => {
        this.close();
        reject(new Error(e.message || 'Decode worker failed.'));
      };
      this.wk.postMessage({ cmd: 'open', file });
    });
  }

  close() {
    this.pause();
    for (const w of [this.wk, this.thumbWk]) if (w) w.terminate();
    this.wk = this.thumbWk = null;
    this.info = null;
    this.current = -1;
    this.vcur = -1;
    this.wrap = null;
    this.pass = 0;
    this.busy = false;
    this.pendingSeek = null;
  }

  // A new (empty) store of n layers: after the engine configure.
  setStore(n) {
    this.n = n;
    this.have = new Int32Array(n).fill(-1);
  }

  inStore(t) {
    return t >= 0 && this.n > 0 && this.have[t % this.n] === t;
  }

  startThumbs(file) {
    const wk = (this.thumbWk = makeWorker(this.openSrc || this.src));
    wk.onmessage = (e) => {
      const m = e.data;
      if (wk !== this.thumbWk) return m.bitmap && m.bitmap.close(); // an old file
      if (m.cmd === 'info') wk.postMessage({ cmd: 'thumbs', job: 1, count: 50, width: 160 });
      else if (m.cmd === 'thumb') {
        if (this.opts.onThumb) this.opts.onThumb(m.i, m.index, m.bitmap);
        else m.bitmap.close();
      } else if (m.cmd === 'done' || m.cmd === 'error') {
        wk.terminate();
        this.thumbWk = null;
      }
    };
    // The clean sync samples are known from the first worker: no second scan of the file.
    wk.postMessage({ cmd: 'open', file, keys: this.info.cleanKeys });
  }

  // The frames that play and loop: the whole video (there are no In / Out ranges).
  range() {
    return [0, Math.max(0, this.frameCount - 1)];
  }

  state() {
    if (this.opts.onState) this.opts.onState(this);
  }

  progress(f) {
    if (this.opts.onProgress) this.opts.onProgress(f);
  }

  // The frames (before and after the playhead) that the store can hold.
  get usableDepth() {
    return Math.max(0, Math.min(this.depth, this.n - 1, this.wrap ? this.wrap.L - 1 : Infinity));
  }

  // The look-ahead (frames after the playhead) and the history before it, within usableDepth.
  get aheadU() {
    return Math.max(0, Math.min(this.ahead, this.usableDepth - this.need));
  }

  get backU() {
    return this.usableDepth - this.aheadU;
  }

  // The last store index that the draw of store index v reads (the last frame at most; with Loop
  // pixels the store indices go on into the next pass).
  top(v) {
    return this.wrap ? v + this.aheadU : Math.min(v + this.aheadU, this.frameCount - 1);
  }

  // Real frame -> its pass for a job whose store indices start at 'from' (the window is shorter than
  // the loop: each frame once).
  passFrom(from) {
    const W = this.wrap, pass = this.pass;
    return W ? (r) => Math.ceil((from - r) / W.L) : () => pass;
  }

  // The first frame of from..t that is not in the store, or t + 1.
  firstMissing(from, t) {
    let m = from;
    while (m <= t && this.inStore(m)) m++;
    return m;
  }

  // Show frame t (frame-exact). Seeks that come while one runs are joined: only the last one runs.
  seek(t) {
    if (!this.info) return Promise.resolve();
    t = Math.max(0, Math.min(this.frameCount - 1, Math.round(t)));
    if (this.wrap) t = Math.max(this.wrap.a, Math.min(this.wrap.a + this.wrap.L - 1, t)); // the loop
    if (this.playing) this.pause();
    return new Promise((resolve) => {
      if (this.pendingSeek) this.pendingSeek.resolve();
      this.pendingSeek = { t, resolve };
      if (!this.busy) this.nextSeek();
    });
  }

  nextSeek() {
    const p = this.pendingSeek;
    if (!p) return;
    this.pendingSeek = null;
    this.busy = true;
    this.seekDone = p.resolve;
    this.target = p.t;
    const pass = this.pass;
    const v = this.virt(p.t);
    if (this.aheadU > 0) return this.seekAhead(p, v);
    let from = this.firstMissing(Math.max(0, v - this.usableDepth), v);
    // (ASCII mode: the picture of frame v is on the main thread, not only in the store; when it is
    // not there, the frame is decoded again.)
    if (from > v && this.opts.needsFrame && this.opts.needsFrame(v)) from = v;
    if (from > v) {
      // All in the store: no decode.
      const job = ++this.job;
      this.opts.render(v).then(() => {
        if (job !== this.job) return;
        this.current = p.t;
        this.vcur = v;
        this.finishSeek();
      }, (e) => this.seekFailed(job, e));
      return;
    }
    this.warm = { from, total: v - from + 1, done: 0 };
    this.stats.decodeJobs++;
    const W = this.wrap;
    if (W && from < this.virt(W.a)) {
      // The history starts in the pass before: the end of the loop, then its start up to t. All go
      // into the store first; then frame t is rendered (renderAfter).
      const realFrom = from - (pass - 1) * W.L;
      this.jobPass = (r) => (r > p.t ? pass - 1 : pass);
      this.renderAfter = { t: p.t, v };
      this.wk.postMessage({ cmd: 'seek', job: ++this.job, t: p.t, ranges: [[W.a, p.t], [realFrom, W.a + W.L - 1]], allWarm: true });
      return;
    }
    this.jobPass = () => pass;
    this.renderAfter = null;
    this.wk.postMessage({ cmd: 'seek', job: ++this.job, t: p.t, from: from - (W ? pass * W.L : 0) });
  }

  // A seek with the look-ahead: the frames v − back .. top(v) that are not in the store (with Loop
  // pixels some in the pass before or after), all as warm-up; then frame v is drawn.
  seekAhead(p, v) {
    const hi = this.top(v);
    const from = this.firstMissing(Math.max(0, v - this.backU), hi);
    if (from > hi) {
      const job = ++this.job;
      this.opts.render(v).then(() => {
        if (job !== this.job) return;
        this.current = p.t;
        this.vcur = v;
        this.finishSeek();
      }, (e) => this.seekFailed(job, e));
      return;
    }
    const W = this.wrap;
    const ranges = [];
    for (let V = from; V <= hi;) {
      const q = W ? Math.floor((V - W.a) / W.L) : 0;
      const end = W ? Math.min(hi, W.a + W.L - 1 + q * W.L) : hi;
      ranges.push([V - (W ? q * W.L : 0), end - (W ? q * W.L : 0)]);
      V = end + 1;
    }
    this.warm = { from, total: hi - from + 1, done: 0 };
    this.stats.decodeJobs++;
    this.jobPass = this.passFrom(from);
    this.renderAfter = { t: p.t, v };
    this.wk.postMessage({ cmd: 'seek', job: ++this.job, t: p.t, ranges, allWarm: true });
  }

  // The render of a seek failed (the GPU was reset): the seek ends, so the next one can run (a
  // seek that stays busy would block every later seek, also the one that restores the preview).
  seekFailed(job, e) {
    this.fail(e.message);
    if (job === this.job) this.finishSeek();
  }

  finishSeek() {
    this.busy = false;
    this.progress(null);
    if (this.seekDone) this.seekDone();
    this.seekDone = null;
    this.nextSeek();
    this.state();
  }

  step(n) {
    const base = this.pendingSeek ? this.pendingSeek.t : this.busy ? this.target : this.current;
    return this.seek(Math.max(0, base) + n);
  }

  toggle() {
    if (this.playing) this.pause();
    else this.play();
  }

  play() {
    if (!this.info || this.playing) return;
    const [a, b] = this.range();
    let from = this.current + 1;
    if (from > b || from < a) from = a;
    if (this.aheadU > 0) return this.playAhead(from, a, b);
    const W = this.wrap;
    const v = this.virt(from);
    // Perfect loop: a history in the pass before that is not in the store: a seek loads it first.
    if (W && !this.seekingForPlay && this.firstMissing(Math.max(0, v - this.usableDepth), v - 1) < this.virt(W.a)) {
      this.seekingForPlay = true;
      this.seek(from).then(() => {
        this.seekingForPlay = false;
        if (this.current === from) this.play();
      });
      return;
    }
    // The decode starts at the first frame of the history of 'from' that is not in the store.
    const start = this.firstMissing(Math.max(W ? this.virt(W.a) : 0, v - this.usableDepth), v) - (W ? this.pass * W.L : 0);
    const pass = this.pass;
    this.jobPass = () => pass;
    this.renderAfter = null;
    this.playing = true;
    this.aheadPlay = false;
    this.pendingSeek = null;
    this.busy = false;
    this.queue = [];
    this.clock = null;
    this.log = [];
    this.showFrom = from;
    this.decodeDone = false;
    this.stats = { ...this.stats, shown: 0, dropped: 0, t0: performance.now(), fps: 0 };
    this.playTo = b;
    this.stats.decodeJobs++;
    if (this.opts.onPlay) this.opts.onPlay(this.info.times[from]);
    this.wk.postMessage({ cmd: 'play', job: ++this.job, from: Math.min(start, from), to: b });
    this.raf = requestAnimationFrame((now) => this.tick(now));
    this.state();
  }

  // Playback with the look-ahead: the decode starts at the first frame of the window of 'from' that
  // is not in the store and goes on to the end (with Loop pixels: then the start of the loop again as
  // the next pass, as far as the last frame needs; each part with its pass, phase = pass − this pass).
  // The clock starts when the window of 'from' is there; the tick draws frame t when its time comes
  // and frame top(t) is there.
  playAhead(from, a, b) {
    const W = this.wrap;
    const v = this.virt(from);
    const pass = this.pass;
    const endV = W ? this.virt(W.a, pass + 1) + this.aheadU - 1 : b;
    let V = this.firstMissing(Math.max(0, v - this.backU), this.top(v));
    if (V > this.top(v)) V = this.top(v) + 1;
    const parts = [];
    while (V <= endV) {
      const q = W ? Math.floor((V - W.a) / W.L) : pass;
      const end = W ? Math.min(endV, W.a + W.L - 1 + q * W.L) : endV;
      parts.push([V - (W ? q * W.L : 0), end - (W ? q * W.L : 0), q - pass]);
      V = end + 1;
    }
    this.jobPass = (r, phase) => pass + (phase || 0);
    this.renderAfter = null;
    this.playing = true;
    this.aheadPlay = true;
    this.pendingSeek = null;
    this.busy = false;
    this.queue = [];
    this.clock = null;
    this.log = [];
    this.showFrom = from;
    this.lastOut = from - 1;
    this.renderPending = false;
    this.decodeDone = !parts.length;
    this.stats = { ...this.stats, shown: 0, dropped: 0, t0: performance.now(), fps: 0 };
    this.playTo = b;
    if (this.opts.onPlay) this.opts.onPlay(this.info.times[from]);
    ++this.job;
    if (parts.length) {
      this.stats.decodeJobs++;
      this.wk.postMessage({ cmd: 'play', job: this.job, parts });
    }
    this.raf = requestAnimationFrame((now) => this.tick(now));
    this.state();
  }

  pause() {
    if (!this.playing) return;
    this.playing = false;
    if (this.opts.onStop) this.opts.onStop();
    cancelAnimationFrame(this.raf);
    if (this.wk) this.wk.postMessage({ cmd: 'stop' });
    this.job++;
    // The decoded frames after the playhead do not go into the store: in a small ring they would
    // take the place of the history of the frame on the preview.
    for (const q of this.queue) this.drop(q.frame);
    this.queue = [];
    this.state();
  }

  // A frame of a job that was cancelled.
  drop(frame) {
    if (frame) frame.close();
    if (this.wk) this.wk.postMessage({ cmd: 'ack' });
  }

  // Into the store (and on the preview when show). The decode worker gets its ack after the upload.
  deliver(t, frame, show, phase = 0) {
    const index = this.virt(t, this.jobPass(t, phase));
    if (this.n) this.have[index % this.n] = index;
    if (show) {
      this.current = t;
      this.vcur = index;
    }
    const wk = this.wk;
    return this.opts.consume(index, frame, show).catch((e) => this.fail(e.message)).finally(() => {
      if (wk) wk.postMessage({ cmd: 'ack' });
    });
  }

  fail(message) {
    if (this.opts.onError) this.opts.onError(message);
  }

  onMessage(m) {
    if (m.cmd === 'frame') {
      if (m.job !== this.job) return this.drop(m.frame);
      if (this.playing) {
        if (!this.aheadPlay && m.index < this.showFrom) this.deliver(m.index, m.frame, false); // warm-up: no clock
        else this.queue.push({ index: m.index, frame: m.frame, phase: m.phase || 0 });
        return;
      }
      if (m.warm) {
        this.deliver(m.index, m.frame, false);
        this.warm.done++;
        if (this.warm.total > 1) this.progress(this.warm.done / this.warm.total);
        return;
      }
      this.deliver(m.index, m.frame, true);
      this.state();
    } else if (m.cmd === 'done') {
      if (m.job !== this.job) return;
      // Playback: the decoder gave all that it has. The tick ends the playback when the queue is
      // empty, also when the last frames did not come (a damaged end of the file).
      if (this.playing) return void (this.decodeDone = true);
      const ra = this.renderAfter;
      if (ra) {
        // A perfect-loop seek: all the frames are in the store; now frame t.
        this.renderAfter = null;
        const job = this.job;
        this.opts.render(ra.v).then(() => {
          if (job !== this.job) return;
          this.current = ra.t;
          this.vcur = ra.v;
          this.finishSeek();
        }, (e) => this.seekFailed(job, e));
        return;
      }
      this.finishSeek();
    } else if (m.cmd === 'error') {
      if (m.job !== undefined && m.job !== this.job) return;
      this.fail(m.message);
      if (this.playing) return this.pause();
      this.finishSeek();
    }
  }

  // Playback clock: the file time moves with the wall clock from the first shown frame. The newest
  // frame that is due is shown; older due frames go into the store without a render (dropped).
  // The frames before showFrom are the warm-up (history): into the store at once.
  tick(now) {
    if (!this.playing) return;
    if (this.aheadPlay) return this.tickAhead(now);
    const T = this.info.times;
    while (this.queue.length && this.queue[0].index < this.showFrom) {
      const q = this.queue.shift();
      this.deliver(q.index, q.frame, false);
    }
    if (this.queue.length) {
      const head = this.queue[0];
      if (!this.clock) {
        this.clock = { wall: now, us: T[head.index] };
        if (this.opts.onClock) this.opts.onClock(this.clock);
      }
      const fileUs = this.clock.us + (now - this.clock.wall) * 1000;
      let k = -1;
      for (let i = 0; i < this.queue.length && T[this.queue[i].index] <= fileUs + 4000; i++) k = i;
      if (k >= 0) {
        for (let i = 0; i < k; i++) {
          this.stats.dropped++;
          this.deliver(this.queue[i].index, this.queue[i].frame, false);
        }
        const q = this.queue[k];
        this.queue.splice(0, k + 1);
        this.deliver(q.index, q.frame, true);
        this.log.push(q.index);
        this.stats.shown++;
        const sec = (now - this.stats.t0) / 1000;
        if (sec > 0.5) this.stats.fps = this.stats.shown / sec;
        this.state();
      }
    }
    if ((this.current >= this.playTo || this.decodeDone) && !this.queue.length) {
      if (this.loop) {
        this.playing = false;
        if (this.opts.onStop) this.opts.onStop(); // the next pass starts its own sound
        this.current = -1;
        if (this.wrap) this.pass++; // the next pass: its history is the end of this one
        this.play();
        return;
      }
      this.pause();
      return;
    }
    this.raf = requestAnimationFrame((n) => this.tick(n));
  }

  // The tick of a playback with the look-ahead: the newest frame t that is due is drawn once the
  // store holds frame top(t) (the frames up to it go in first); a draw at a time (the frames between
  // are dropped). At the end of the decode, the last frames are drawn with what there is.
  tickAhead(now) {
    const T = this.info.times;
    const vq = (q) => this.virt(q.index, this.jobPass(q.index, q.phase));
    if (!this.clock) {
      // The window of the first frame into the store; the clock waits for it.
      const hi0 = this.top(this.virt(this.showFrom));
      while (this.queue.length && vq(this.queue[0]) <= hi0) {
        const q = this.queue.shift();
        this.deliver(q.index, q.frame, false, q.phase);
      }
      if (!this.inStore(hi0) && !(this.decodeDone && !this.queue.length)) {
        this.raf = requestAnimationFrame((n) => this.tick(n));
        return;
      }
      this.clock = { wall: now, us: T[this.showFrom] };
      if (this.opts.onClock) this.opts.onClock(this.clock);
    }
    const fileUs = this.clock.us + (now - this.clock.wall) * 1000;
    let s = this.lastOut;
    while (s + 1 <= this.playTo && T[s + 1] <= fileUs + 4000) s++;
    if (s > this.lastOut && !this.renderPending) {
      const v = this.virt(s), hi = this.top(v);
      while (this.queue.length && vq(this.queue[0]) <= hi) {
        const q = this.queue.shift();
        this.deliver(q.index, q.frame, false, q.phase);
      }
      if (this.inStore(hi) || (this.decodeDone && !this.queue.length)) {
        this.stats.dropped += s - this.lastOut - 1;
        this.lastOut = s;
        this.renderPending = true;
        const job = this.job;
        this.opts.render(v).then(() => {
          if (job !== this.job) return;
          this.current = s;
          this.vcur = v;
          this.log.push(s);
          this.stats.shown++;
          const sec = (now - this.stats.t0) / 1000;
          if (sec > 0.5) this.stats.fps = this.stats.shown / sec;
          this.state();
        }, (e) => this.fail(e.message)).finally(() => {
          if (job === this.job) this.renderPending = false;
        });
      }
    }
    // (the end: the last frame to play, or the last frame of the file when the decode gave no more)
    if (this.lastOut >= Math.min(this.playTo, T.length - 1) && !this.renderPending) {
      for (const q of this.queue) this.deliver(q.index, q.frame, false, q.phase); // (the next pass: its start)
      this.queue = [];
      if (this.loop) {
        this.playing = false;
        if (this.opts.onStop) this.opts.onStop();
        this.current = -1;
        if (this.wrap) this.pass++;
        this.play();
        return;
      }
      this.pause();
      return;
    }
    this.raf = requestAnimationFrame((n) => this.tick(n));
  }
}
