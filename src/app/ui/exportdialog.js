// The export dialog (plan §11.1, §11.2): settings, progress, cancel, then Download (or Share).

import { exportSizes, exportName, QUALITY } from '../../io/encoder-config.js';

const el = (tag, attrs = {}, text) => {
  const e = document.createElement(tag);
  Object.assign(e, attrs);
  if (text !== undefined) e.textContent = text;
  return e;
};

export class ExportDialog {
  // app: { info(), file(), range() -> [a, b] | null, hasAudio(), check(width, height) -> warning text or '',
  //        run(opts, onProgress) -> result, cancel() }
  constructor(dialog, app) {
    this.d = dialog;
    this.app = app;
    this.result = null;
    this.url = null;
    // The exported file stays in memory only while the dialog is open: then its URL is given back.
    this.running = false;
    dialog.addEventListener('close', () => {
      // Closed while the export runs (it must not go on behind the page): stop it.
      if (this.running) this.app.cancel();
      this.release();
    });
    // Esc while the export runs: Cancel (the dialog stays, with the result of the cancel).
    dialog.addEventListener('cancel', (e) => {
      if (!this.running) return;
      e.preventDefault();
      this.app.cancel();
    });
  }

  release() {
    if (this.url) URL.revokeObjectURL(this.url);
    // A large export was written to the browser storage (OPFS): remove that file too.
    if (this.result && this.result.release) this.result.release();
    this.url = null;
    this.result = null;
  }

  open() {
    const info = this.app.info();
    if (!info) return;
    const d = this.d;
    d.textContent = '';
    this.release();
    const form = el('form', { method: 'dialog', className: 'exportForm' });
    // A still alone (ASCII): Save picture, a PNG (plan neofx-plan-ui-rework.md §6).
    if (this.app.stillOnly && this.app.stillOnly()) return this.openPicture(form);
    form.append(el('h2', {}, 'Export'));
    const row = (label, input) => {
      const r = el('label', { className: 'exportRow' });
      r.append(el('span', {}, label), input);
      form.append(r);
      return input;
    };
    const sel = (name, options, value) => {
      const s = el('select', { name });
      for (const [v, t] of options) s.append(el('option', { value: v }, t));
      s.value = value;
      return s;
    };
    const sizes = exportSizes(info.width, info.height);
    const res = row('Resolution', sel('resolution', sizes.map((s) => [s.id, s.label]), 'source'));
    const quality = row('Quality', sel('quality', [...Object.keys(QUALITY).map((k) => [k, { low: 'Low', medium: 'Medium', high: 'High', veryhigh: 'Very high' }[k]]), ['custom', 'Bitrate (Mbit/s)']], 'high'));
    const mbps = row('Bitrate', el('input', { type: 'number', name: 'mbps', min: 0.5, max: 200, step: 0.5, value: 8 }));
    mbps.parentElement.hidden = true;
    quality.addEventListener('change', () => (mbps.parentElement.hidden = quality.value !== 'custom'));
    const keyint = row('Keyframe interval (s)', el('input', { type: 'number', name: 'keyint', min: 1, max: 10, step: 1, value: 2 }));
    const range = this.app.range();
    const rangeSel = row('Range', sel('range', [['full', 'Full'], ...(range ? [['inout', `In – Out (frames ${range[0]} – ${range[1]})`]] : [])], 'full'));
    // ASCII with no video: the frame rate of the clock (24 / 30 / 60).
    const clock = !!info.clock;
    const fpsSel = clock ? row('Frame rate', sel('fps', [['24', '24 fps'], ['30', '30 fps'], ['60', '60 fps']], String(Math.round(info.fps)))) : null;
    // The sound: AAC in the MP4 (copied when it is AAC, else encoded). Never another format.
    const snd = this.app.sound ? this.app.sound() : (this.app.hasAudio() ? { label: 'Copy original' } : null);
    const audio = row('Sound', sel('audio', snd ? [['copy', snd.label], ['none', 'None']] : [['none', 'None (no sound)']], snd ? 'copy' : 'none'));
    const hw = row('Encoder', sel('hardware', [['hardware', 'Prefer hardware'], ['software', 'Prefer software']], 'hardware'));
    const name = row('File name', el('input', { type: 'text', name: 'name', value: exportName(this.app.file().name) }));
    // What file you will get.
    const what = el('p', { className: 'exportWhat' });
    form.append(what);
    const warn = el('p', { className: 'exportWarn' });
    form.append(warn);
    const size = () => sizes.find((s) => s.id === res.value);
    const check = () => {
      const s = size();
      warn.textContent = this.app.check(s.width, s.height);
      go.disabled = !!warn.textContent;
      const fps = fpsSel ? Number(fpsSel.value) : info.fps;
      const [a, b] = rangeSel.value === 'inout' && range ? range : [0, info.times.length - 1];
      const n = fpsSel ? Math.round(((b - a + 1) / info.fps) * fps) : b - a + 1;
      what.textContent = `MP4 · H.264 ${s.width}×${s.height} · ${fps.toFixed(fps % 1 ? 2 : 0)} fps · ${n} frames · ${audio.value === 'copy' && snd ? `AAC sound (${snd.how || 'copied'})` : 'no sound'}`;
    };
    for (const x of [rangeSel, audio, fpsSel]) if (x) x.addEventListener('change', check);
    const prog = el('div', { className: 'exportProgress', hidden: true });
    const bar = el('div', { className: 'bar' });
    const text = el('p', { className: 'exportText' });
    prog.append(el('div', { className: 'track' }), text);
    prog.firstChild.append(bar);
    form.append(prog);
    const buttons = el('div', { className: 'exportButtons' });
    const go = el('button', { type: 'button', className: 'primary', id: 'exportGo' }, 'Export');
    const cancel = el('button', { type: 'button', id: 'exportCancel' }, 'Cancel');
    buttons.append(cancel, go);
    form.append(buttons);
    d.append(form);
    res.addEventListener('change', check);
    check();
    cancel.addEventListener('click', () => {
      if (this.running) this.app.cancel();
      else d.close();
    });
    go.addEventListener('click', async () => {
      if (this.running) return;
      this.running = true;
      go.disabled = true;
      for (const i of form.querySelectorAll('select, input')) i.disabled = true;
      prog.hidden = false;
      // Until the first frame: a moving bar (the encoder probe, the file index, the warm-up frames).
      prog.classList.add('busy');
      text.textContent = 'Preparing…';
      const s = size();
      let r0 = rangeSel.value === 'inout' && range ? range : [0, info.times.length - 1];
      // A new frame rate for the clock: the clock again at that rate (the range in seconds stays).
      if (fpsSel && Number(fpsSel.value) !== info.fps && this.app.setFps) {
        const k = Number(fpsSel.value) / info.fps;
        const n2 = await this.app.setFps(Number(fpsSel.value));
        r0 = [Math.round(r0[0] * k), Math.min(n2 - 1, Math.round((r0[1] + 1) * k) - 1)];
      }
      const opts = {
        width: s.width, height: s.height, quality: quality.value, mbps: Number(mbps.value), keyint: Number(keyint.value),
        range: r0,
        audio: audio.value === 'copy', hardware: hw.value, name: name.value || exportName(this.app.file().name),
      };
      try {
        const r = await this.app.run(opts, (p) => {
          prog.classList.toggle('busy', ['prepare', 'warmup', 'audio', 'mux'].includes(p.phase));
          if (p.phase === 'prepare') text.textContent = 'Preparing…';
          else if (p.phase === 'warmup') text.textContent = `Preparing the first frames… ${Math.round((p.warm || 0) * 100)} %`;
          else if (p.phase === 'analysis') {
            bar.style.width = `${Math.round((p.analysis || 0) * 100)}%`;
            text.textContent = `Analysis ${Math.round((p.analysis || 0) * 100)} %`;
          } else if (p.phase === 'audio') text.textContent = snd && snd.how === 'encoded' ? 'Encoding the sound (AAC)…' : 'Copying the sound…';
          else if (p.phase === 'mux') text.textContent = 'Writing the file…';
          else {
            bar.style.width = `${Math.round((100 * p.done) / p.total)}%`;
            text.textContent = `${p.done} / ${p.total} frames · ${p.fps.toFixed(1)} fps · ${Math.ceil(p.eta)} s left`;
          }
        });
        // (The dialog was closed or opened again while the export ended: the file is not needed.)
        if (!d.open || !form.isConnected) {
          if (r.release) r.release();
          return;
        }
        this.result = r;
        prog.classList.remove('busy');
        bar.style.width = '100%';
        text.textContent = `Done: ${r.width}×${r.height}, ${r.frames} frames, ${(r.size / 1048576).toFixed(1)} MB${r.audio ? ', with audio' : ''}.`;
        this.showResult(buttons, r);
      } catch (e) {
        prog.classList.remove('busy');
        text.textContent = e.message;
        cancel.textContent = 'Close';
      } finally {
        this.running = false;
      }
    });
    d.showModal();
  }

  // Save picture: the ASCII frame at the playhead, as a PNG at the picture's size.
  openPicture(form) {
    form.append(el('h2', {}, 'Save picture'));
    const info = this.app.info();
    form.append(el('p', { className: 'exportWhat' }, `PNG · ${info.width}×${info.height} · the frame at the playhead`));
    const text = el('p', { className: 'exportText' });
    form.append(text);
    const buttons = el('div', { className: 'exportButtons' });
    const cancel = el('button', { type: 'button', id: 'exportCancel' }, 'Cancel');
    const go = el('button', { type: 'button', className: 'primary', id: 'exportGo' }, 'Save picture');
    buttons.append(cancel, go);
    form.append(buttons);
    this.d.append(form);
    cancel.addEventListener('click', () => this.d.close());
    go.addEventListener('click', async () => {
      go.disabled = true;
      try {
        const blob = await this.app.savePicture();
        const name = `${this.app.file().name.replace(/\.[^.]+$/, '')}-ascii.png`;
        this.showResult(buttons, { blob, name });
        text.textContent = `Done: ${(blob.size / 1024).toFixed(0)} KB.`;
      } catch (e) {
        text.textContent = e.message;
        go.disabled = false;
      }
    });
    this.d.showModal();
  }

  showResult(buttons, r) {
    buttons.textContent = '';
    const url = (this.url = URL.createObjectURL(r.blob));
    const dl = el('a', { href: url, download: r.name, className: 'button primary', id: 'exportDownload' }, 'Download');
    buttons.append(dl);
    // Share (iOS-like environments, plan §11.2 step 7).
    if (navigator.canShare && navigator.canShare({ files: [r.blob] })) {
      const sh = el('button', { type: 'button', id: 'exportShare' }, 'Share');
      sh.addEventListener('click', () => navigator.share({ files: [r.blob], title: r.name }).catch(() => {}));
      buttons.prepend(sh);
    }
    const close = el('button', { type: 'button' }, 'Close');
    close.addEventListener('click', () => this.d.close());
    buttons.prepend(close);
  }
}
