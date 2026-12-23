// Clock worker (plan neofx-plan-ui-rework.md §3): the timeline of a source with no video frames (an
// audio file alone, or a still picture), with the messages of the decode worker, so the player runs
// it as a video: seek, play (at the frame rate of the timeline), the loop, the sound clock. Its frames
// are empty (frame: null): ASCII mode draws them from the time alone (and the still).
//
// Messages in (as io/decode-worker.js):
//   { cmd: 'open', file: { name, durationUs, fps, width, height } } -> 'info'
//   { cmd: 'seek', job, t, from } -> 'frame' for each frame from .. t, then 'done'
//   { cmd: 'play', job, from, to } -> 'frame' for each frame from .. to, then 'done'
//   { cmd: 'thumbs', job }        -> 'done' (no pictures)
//   { cmd: 'stop' }, { cmd: 'ack' }

const MAX_IN_FLIGHT = 4;
const W = { n: 0, job: 0, inFlight: 0, wake: null };

const post = (m) => self.postMessage(m);
const poke = () => {
  const w = W.wake;
  W.wake = null;
  if (w) w();
};
const wait = () => new Promise((r) => (W.wake = r));

async function send(job, t, warm) {
  while (W.inFlight >= MAX_IN_FLIGHT && job === W.job) await wait();
  if (job !== W.job) return false;
  W.inFlight++;
  post({ cmd: 'frame', job, index: t, warm, frame: null });
  return true;
}

// warm(i): the frame is history before the one to show (a seek), not shown.
async function frames(job, from, to, warm) {
  for (let i = from; i <= to; i++) if (!(await send(job, i, warm(i)))) return;
  if (job === W.job) post({ cmd: 'done', job });
}

self.onmessage = (e) => {
  const m = e.data;
  if (m.cmd === 'ack') {
    W.inFlight = Math.max(0, W.inFlight - 1);
    poke();
  } else if (m.cmd === 'stop') {
    W.job = -1;
    poke();
  } else if (m.cmd === 'open') {
    const f = m.file || {};
    const fps = f.fps || 30;
    const n = Math.max(1, Math.round(((f.durationUs || 1e6) / 1e6) * fps));
    W.n = n;
    const times = Array.from({ length: n }, (x, i) => Math.round((i * 1e6) / fps));
    post({
      cmd: 'info', name: f.name || '', codec: 'none', rotation: 0, width: f.width || 1280, height: f.height || 720,
      codedWidth: f.width || 1280, codedHeight: f.height || 720, fps, durationUs: Math.round((n * 1e6) / fps),
      times, frameSamples: times.map((x, i) => i), keyFrames: [0], cleanKeys: [0], audio: null, clock: true,
    });
  } else if (m.cmd === 'seek') {
    W.job = m.job;
    poke();
    const t = Math.max(0, Math.min(W.n - 1, m.t));
    const from = m.ranges ? t : Math.max(0, Math.min(t, m.from ?? t));
    frames(m.job, from, t, (i) => !!m.allWarm || i !== t);
  } else if (m.cmd === 'play') {
    W.job = m.job;
    poke();
    const from = Math.max(0, Math.min(W.n - 1, m.from));
    frames(m.job, from, Math.max(from, Math.min(W.n - 1, m.to ?? W.n - 1)), () => false);
  } else if (m.cmd === 'thumbs') post({ cmd: 'done', job: m.job });
};
