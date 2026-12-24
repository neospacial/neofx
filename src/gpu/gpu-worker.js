// GPU worker (plan §5.1): the engine on the OffscreenCanvas of the preview.
// In: { id, msg } with msg.cmd 'init' (msg.canvas) or an engine message. Out: { id, reply } or { id, error }.

import { Engine } from './engine.js';
import { setKernelsModule } from '../mosh/codec/wasm.js';

let engine = null;

// The large parts of a reply are moved to the page, not copied.
function transfers(reply) {
  if (!reply) return [];
  if (reply.pixels) return [reply.pixels.buffer];
  if (reply.frame) return [reply.frame];
  if (reply.Y && reply.C) return [reply.Y.buffer, reply.C.buffer];
  if (reply.images) return reply.images.map((a) => a.buffer);
  return [];
}

// The messages run one after the other (a seek of the mosh can wait for a checkpoint to decompress).
let chain = Promise.resolve();

self.onmessage = (e) => {
  const { id, msg } = e.data;
  if (engine) engine.stamp(msg);
  chain = chain.then(() => runOne(id, msg));
};

async function runOne(id, msg) {
  try {
    let reply;
    if (msg.cmd === 'init') {
      setKernelsModule(msg.kernels || null);
      if (msg.failInit) throw new Error('This browser has no WebGL2.'); // (tests: a worker that cannot draw)
      engine = new Engine(msg.canvas);
      engine.onLost = () => self.postMessage({ event: 'lost' });
      reply = { cmd: 'caps', ...engine.caps };
    } else reply = await engine.run(msg);
    if (engine && engine.lost) self.postMessage({ id, error: 'The GPU context was lost.' });
    else self.postMessage({ id, reply }, transfers(reply));
  } catch (err) {
    if (msg.frame) try { msg.frame.close(); } catch { /* closed */ }
    self.postMessage({ id, error: String(err && err.message ? err.message : err) });
  }
}
