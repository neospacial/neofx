// The first thing the page runs (the build puts it, and the start field, before the other modules,
// and runs the rest after the first frame is painted): the start screen moves at once while the app
// loads. A click on the plus before the app is ready is kept: the sheet opens when it is.

import { Idle } from './ui/idle.js';

export const early = { open: false };
if (document.body.dataset.state === 'start') Idle.start();
const plus = document.getElementById('addBtn');
const keep = () => {
  early.open = true;
};
if (plus) plus.addEventListener('click', keep);
early.stop = () => plus && plus.removeEventListener('click', keep);
