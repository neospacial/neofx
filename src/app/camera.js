// The built-in camera (plan neofx-plan-ui-rework.md §4.5): a live view (front / back, sound on or
// off), Record and Stop. The recording is encoded by the app (WebCodecs H.264; the sound as AAC,
// io/../sources.js exportAudio) and written with neofx's MP4 muxer, so it opens like any MP4 on
// every browser (MediaRecorder writes WebM on some). Then Save (download the MP4) and Use (open it as
// the video); both can be done. No effects run on the live camera.

import { muxMp4 } from '../io/mp4.js';
import { exportAudio } from './sources.js';

const $ = (id) => document.getElementById(id);
const FPS = 30;
const KEY_US = 2e6; // a key frame every 2 s
const TS = 90000; // the timescale of the MP4

const even = (v) => Math.max(2, Math.floor(v / 2) * 2);

// The first H.264 configuration the browser can encode at this size, or null.
async function videoConfig(w, h) {
  if (typeof VideoEncoder !== 'function') return null;
  const px = w * h;
  const level = px <= 414720 ? '1E' : px <= 921600 ? '1F' : px <= 2228224 ? '28' : '33';
  for (const codec of [`avc1.4D40${level}`, `avc1.42E0${level}`, `avc1.6400${level}`]) {
    for (const hardwareAcceleration of ['prefer-hardware', 'no-preference']) {
      const c = { codec, width: w, height: h, bitrate: Math.round(px * FPS * 0.2), framerate: FPS, hardwareAcceleration, avc: { format: 'avc' } };
      try {
        if ((await VideoEncoder.isConfigSupported(c)).supported) return c;
      } catch { /* the next one */ }
    }
  }
  return null;
}

export class Camera {
  // app: { use(file) (open the recording as the video), message(text) }
  constructor(app) {
    this.app = app;
    this.facing = 'user';
    this.sound = true;
    this.stream = null;
    this.rec = null;
    this.file = null;
    $('camClose').addEventListener('click', () => this.close());
    $('camFlip').addEventListener('click', () => {
      this.facing = this.facing === 'user' ? 'environment' : 'user';
      this.start();
    });
    $('camSound').addEventListener('click', () => {
      this.sound = !this.sound;
      this.start();
    });
    $('camRec').addEventListener('click', () => (this.rec ? this.stop() : this.record()));
    $('camSave').addEventListener('click', () => this.save());
    $('camUse').addEventListener('click', () => {
      const f = this.file;
      this.close();
      if (f) this.app.use(f);
    });
    $('camAgain').addEventListener('click', () => {
      this.file = null;
      $('camDone').hidden = true;
      this.start();
    });
  }

  get isOpen() {
    return !$('camera').hidden;
  }

  async open() {
    $('camera').hidden = false;
    $('camDone').hidden = true;
    this.file = null;
    await this.start();
  }

  // The live view, with the current camera and sound setting.
  async start() {
    if (this.rec) return;
    this.release();
    $('camSound').setAttribute('aria-pressed', String(this.sound));
    $('camSound').title = this.sound ? 'Sound on' : 'Sound off';
    try {
      this.stream = await navigator.mediaDevices.getUserMedia({
        video: { facingMode: this.facing, width: { ideal: 1280 }, height: { ideal: 720 }, frameRate: { ideal: FPS } },
        audio: this.sound ? { echoCancellation: false, noiseSuppression: false, autoGainControl: false } : false,
      });
    } catch (e) {
      this.app.message(`The camera could not start (${e && e.name ? e.name : 'no access'}).`);
      this.close();
      return;
    }
    const v = $('camVideo');
    v.srcObject = this.stream;
    await v.play().catch(() => {});
    $('camRec').disabled = false;
  }

  release() {
    if (this.stream) for (const t of this.stream.getTracks()) t.stop();
    this.stream = null;
    $('camVideo').srcObject = null;
  }

  close() {
    if (this.rec) this.abort();
    this.release();
    $('camera').hidden = true;
    $('camDone').hidden = true;
    $('camTime').hidden = true;
  }

  // Record: each frame of the live view to the encoder (timestamps from the start), the sound to
  // memory (planes of the AudioContext).
  async record() {
    const v = $('camVideo');
    const w = even(v.videoWidth), h = even(v.videoHeight);
    const cfg = w && h ? await videoConfig(w, h) : null;
    if (!cfg) {
      this.app.message('This browser cannot record video here (no H.264 encoder).');
      return;
    }
    const rec = { w, h, chunks: [], desc: null, error: null, t0: performance.now(), lastKey: -Infinity, frames: 0, planes: null, rate: 0, timer: 0 };
    rec.enc = new VideoEncoder({
      output: (chunk, meta) => {
        if (meta && meta.decoderConfig && meta.decoderConfig.description && !rec.desc) rec.desc = new Uint8Array(meta.decoderConfig.description);
        const data = new Uint8Array(chunk.byteLength);
        chunk.copyTo(data);
        rec.chunks.push({ data, us: chunk.timestamp, key: chunk.type === 'key' });
      },
      error: (e) => (rec.error = e),
    });
    rec.enc.configure(cfg);
    // The sound.
    const at = this.stream.getAudioTracks()[0];
    if (at) {
      try {
        const ctx = new AudioContext();
        const src = ctx.createMediaStreamSource(this.stream);
        const ch = Math.min(2, at.getSettings().channelCount || 1);
        const node = ctx.createScriptProcessor(4096, ch, ch);
        rec.rate = ctx.sampleRate;
        rec.planes = Array.from({ length: ch }, () => []);
        node.onaudioprocess = (e) => {
          if (!this.rec) return;
          for (let c = 0; c < ch; c++) rec.planes[c].push(new Float32Array(e.inputBuffer.getChannelData(c)));
        };
        src.connect(node);
        node.connect(ctx.destination); // (the node runs only when it is connected; it outputs silence)
        rec.ctx = ctx;
        await ctx.resume();
      } catch {
        rec.planes = null;
      }
    }
    this.rec = rec;
    rec.t0 = performance.now();
    $('camRec').classList.add('on');
    $('camRec').setAttribute('aria-label', 'Stop');
    $('camFlip').disabled = $('camSound').disabled = $('camClose').disabled = true;
    $('camTime').hidden = false;
    const grab = () => {
      if (this.rec !== rec) return;
      const us = Math.round((performance.now() - rec.t0) * 1000);
      const sec = Math.floor(us / 1e6);
      $('camTime').textContent = `${String(Math.floor(sec / 60)).padStart(2, '0')}:${String(sec % 60).padStart(2, '0')}`;
      if (rec.enc.encodeQueueSize < 6 && v.readyState >= 2) {
        let f = null;
        try {
          f = new VideoFrame(v, { timestamp: us });
          const key = us - rec.lastKey >= KEY_US;
          if (key) rec.lastKey = us;
          if (f.displayWidth === w && f.displayHeight === h) rec.enc.encode(f, { keyFrame: key });
          else {
            // (The camera turned: the picture is scaled into the size of the recording.)
            const cv = rec.cv || (rec.cv = new OffscreenCanvas(w, h));
            cv.getContext('2d').drawImage(f, 0, 0, w, h);
            const g = new VideoFrame(cv, { timestamp: us });
            rec.enc.encode(g, { keyFrame: key });
            g.close();
          }
          rec.frames++;
        } catch { /* a frame that is not ready */ }
        if (f) f.close();
      }
      if (v.requestVideoFrameCallback) v.requestVideoFrameCallback(grab);
      else rec.timer = setTimeout(grab, 1000 / FPS);
    };
    grab();
  }

  abort() {
    const rec = this.rec;
    this.rec = null;
    if (!rec) return;
    clearTimeout(rec.timer);
    try {
      rec.enc.close();
    } catch { /* closed */ }
    if (rec.ctx) rec.ctx.close();
    $('camRec').classList.remove('on');
    $('camFlip').disabled = $('camSound').disabled = $('camClose').disabled = false;
  }

  // Stop: the frames and the sound to an MP4.
  async stop() {
    const rec = this.rec;
    if (!rec) return;
    this.rec = null;
    clearTimeout(rec.timer);
    $('camRec').classList.remove('on');
    $('camRec').setAttribute('aria-label', 'Record');
    $('camRec').disabled = true;
    $('camTime').hidden = true;
    const endUs = Math.round((performance.now() - rec.t0) * 1000);
    try {
      await rec.enc.flush();
      rec.enc.close();
      if (rec.ctx) await rec.ctx.close();
      if (rec.error) throw rec.error;
      if (!rec.chunks.length || !rec.desc) throw new Error('No frames were recorded.');
      this.file = await this.mux(rec, endUs);
      this.release();
      const s = (endUs / 1e6).toFixed(1);
      $('camInfo').textContent = `${s} S · ${rec.w} × ${rec.h} · ${(this.file.size / 1048576).toFixed(1)} MB`;
      $('camDone').hidden = false;
    } catch (e) {
      this.app.message(`The recording failed: ${e && e.message ? e.message : e}`);
      $('camRec').disabled = false;
    } finally {
      $('camFlip').disabled = $('camSound').disabled = $('camClose').disabled = false;
    }
  }

  async mux(rec, endUs) {
    const ch = rec.chunks.sort((a, b) => a.us - b.us);
    const ts = (us) => Math.round((us * TS) / 1e6);
    const samples = ch.map((c, i) => {
      const next = i + 1 < ch.length ? ts(ch[i + 1].us) : Math.max(ts(c.us) + 1, ts(endUs));
      return { data: c.data, size: c.data.length, duration: Math.max(1, next - ts(c.us)), key: c.key, cto: 0 };
    });
    // The first frame is a key frame (the encoder starts with one); the times start at 0.
    const video = { width: rec.w, height: rec.h, timescale: TS, avcc: rec.desc, samples };
    let audio = null;
    if (rec.planes && rec.planes[0].length) {
      const C = rec.planes.length, n = rec.planes[0].reduce((s, p) => s + p.length, 0);
      const buffer = new AudioBuffer({ numberOfChannels: C, length: n, sampleRate: rec.rate });
      for (let c = 0; c < C; c++) {
        const all = new Float32Array(n);
        let o = 0;
        for (const p of rec.planes[c]) {
          all.set(p, o);
          o += p.length;
        }
        buffer.copyToChannel(all, c);
      }
      audio = await exportAudio({ buffer, aac: null }, 0, endUs / 1e6);
    }
    const r = muxMp4(video, { audio });
    const d = new Date();
    const name = `camera-${d.getFullYear()}${String(d.getMonth() + 1).padStart(2, '0')}${String(d.getDate()).padStart(2, '0')}-${String(d.getHours()).padStart(2, '0')}${String(d.getMinutes()).padStart(2, '0')}${String(d.getSeconds()).padStart(2, '0')}.mp4`;
    return new File(r.parts, name, { type: 'video/mp4' });
  }

  save() {
    if (!this.file) return;
    const a = document.createElement('a');
    a.href = URL.createObjectURL(this.file);
    a.download = this.file.name;
    document.body.append(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(a.href), 60000);
  }
}
