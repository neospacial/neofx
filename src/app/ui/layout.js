// Layout: the Split view divider (the page itself: ui/shell.js, plan neofx-plan-ui-rework.md §4).

function dragger(el, onMove, onEnd) {
  el.addEventListener('pointerdown', (e) => {
    e.preventDefault();
    el.setPointerCapture(e.pointerId);
    el.classList.add('drag');
    const move = (ev) => onMove(ev);
    const up = () => {
      el.classList.remove('drag');
      el.removeEventListener('pointermove', move);
      el.removeEventListener('pointerup', up);
      el.removeEventListener('pointercancel', up);
      if (onEnd) onEnd();
    };
    el.addEventListener('pointermove', move);
    el.addEventListener('pointerup', up);
    el.addEventListener('pointercancel', up);
  });
}

// app: { split(pos) }
export function initLayout(app) {
  const $ = (id) => document.getElementById(id);
  // The Split view divider: drag it over the picture.
  const line = $('splitLine');
  dragger(line, (e) => {
    const b = $('view').getBoundingClientRect();
    app.split(Math.min(1, Math.max(0, (e.clientX - b.left) / b.width)));
  }, () => app.split(null));
  return {
    // Put the divider at pos (0..1 of the picture), or hide it.
    placeSplit(pos) {
      line.hidden = pos === null;
      if (pos === null) return;
      const b = $('view').getBoundingClientRect(), a = $('preview').getBoundingClientRect();
      line.style.left = `${b.left - a.left + pos * b.width}px`;
      line.style.top = `${Math.max(0, b.top - a.top)}px`;
      line.style.height = `${Math.min(a.height, b.height)}px`;
      line.style.bottom = 'auto';
    },
  };
}
