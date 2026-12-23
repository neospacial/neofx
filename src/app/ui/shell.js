// The page around the preview (plan neofx-plan-ui-rework.md §4): the sheet of the ways in (the plus
// and OPEN), the mode carousel (the ‹ › arrows, the names, the dots; swipes on the preview and the
// title strip; Shift + scroll), the bubble at the top, and the shape of the preview.

export const SHELL_MODES = ['ascii', 'timemap', 'slitscan'];

const $ = (id) => document.getElementById(id);

// Phones and tablets (a touch screen as the main pointer): the Photos button.
export function isTouchDevice() {
  try {
    return window.matchMedia('(pointer: coarse)').matches || (navigator.maxTouchPoints > 1 && /Mac|iPad|iPhone|Android/i.test(navigator.userAgent));
  } catch {
    return false;
  }
}

// app: { mode() -> id, setMode(id), can(id) -> bool (the sources allow it), camera(), files(list) }
export function initShell(app) {
  // The sheet.
  const sheet = $('sheet');
  const close = () => {
    sheet.hidden = true;
  };
  const open = () => {
    $('optPhotos').hidden = !isTouchDevice();
    $('optCamera').hidden = !(navigator.mediaDevices && navigator.mediaDevices.getUserMedia);
    sheet.hidden = false;
    $('optFiles').focus();
  };
  $('addBtn').addEventListener('click', open);
  $('openBtn').addEventListener('click', open);
  $('optFiles').addEventListener('click', () => {
    close();
    $('fileInput').click();
  });
  $('optPhotos').addEventListener('click', () => {
    close();
    $('photoInput').click();
  });
  $('optCamera').addEventListener('click', () => {
    close();
    app.camera();
  });
  $('optCancel').addEventListener('click', close);
  sheet.addEventListener('click', (e) => e.target === sheet && close());
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && !sheet.hidden) {
      e.stopPropagation();
      close();
    }
  }, true);
  $('photoInput').addEventListener('change', (e) => app.files(e.target.files));

  // The carousel.
  const step = (d) => {
    const i = SHELL_MODES.indexOf(app.mode()) + d;
    if (i >= 0 && i < SHELL_MODES.length) app.setMode(SHELL_MODES[i]);
  };
  $('modePrev').addEventListener('click', () => step(-1));
  $('modeNext').addEventListener('click', () => step(1));
  for (const b of document.querySelectorAll('#modeTrack button')) b.addEventListener('click', () => app.setMode(b.dataset.mode));

  // Swipes: a quick horizontal drag on the preview or the title strip. Not from a handle, the split
  // line, a slider or a field (they keep their drags).
  const swipeOn = (el) => {
    let s = null;
    el.addEventListener('pointerdown', (e) => {
      s = null;
      if (e.pointerType === 'mouse' || !e.isPrimary) return;
      if (e.target.closest('.handles .hPoint, .handles .hRot, .handles .hArrowHit, #splitLine, input, select, textarea, .strip')) return;
      s = { x: e.clientX, y: e.clientY, t: performance.now(), id: e.pointerId };
    });
    el.addEventListener('pointermove', (e) => {
      if (s && e.pointerId !== s.id) s = null; // a second finger: a pinch
    });
    const end = (e) => {
      if (!s || e.pointerId !== s.id) return;
      const dx = e.clientX - s.x, dy = e.clientY - s.y, dt = performance.now() - s.t;
      s = null;
      if (Math.abs(dx) > 60 && Math.abs(dx) > 1.5 * Math.abs(dy) && dt < 900) step(dx < 0 ? 1 : -1);
    };
    el.addEventListener('pointerup', end);
    el.addEventListener('pointercancel', () => (s = null));
  };
  swipeOn($('preview'));
  swipeOn($('modeBar'));

  // Shift + scroll: one mode for each turn of the wheel (a pause between them).
  let wheelAt = 0;
  for (const el of [$('preview'), $('panel')]) {
    el.addEventListener('wheel', (e) => {
      if (!e.shiftKey || e.ctrlKey) return;
      e.preventDefault();
      const d = e.deltaY || e.deltaX;
      const now = performance.now();
      if (!d || now - wheelAt < 450) return;
      wheelAt = now;
      step(d > 0 ? 1 : -1);
    }, { passive: false });
  }

  // The landscape preview is the window less the transport row (as tall as it is now).
  new ResizeObserver(() => {
    const h = $('transport').getBoundingClientRect().height;
    if (h > 0) document.documentElement.style.setProperty('--tr-h', `${Math.ceil(h)}px`);
  }).observe($('transport'));

  let bubbleTimer = 0;
  return {
    step,
    openSheet: open,
    closeSheet: close,
    // The carousel shows the mode; the modes that cannot run (no video) are dim.
    update(mode) {
      const i = Math.max(0, SHELL_MODES.indexOf(mode));
      $('modeTrack').style.transform = `translateX(${-100 * i}%)`;
      for (const b of document.querySelectorAll('#modeTrack button')) {
        b.setAttribute('aria-selected', String(b.dataset.mode === mode));
        b.tabIndex = b.dataset.mode === mode ? 0 : -1;
      }
      for (const d of document.querySelectorAll('#modeDots i')) {
        d.classList.toggle('on', d.dataset.mode === mode);
        d.classList.toggle('off', !app.can(d.dataset.mode));
      }
      $('modePrev').disabled = i === 0;
      $('modeNext').disabled = i === SHELL_MODES.length - 1;
    },
    // A short message at the top (about 2 s).
    bubble(text, ms = 2200) {
      const b = $('bubble');
      b.textContent = text;
      b.hidden = false;
      clearTimeout(bubbleTimer);
      bubbleTimer = setTimeout(() => (b.hidden = true), ms);
    },
    // The shape of the source: the height of the preview on a portrait window follows it.
    setAspect(w, h) {
      if (w > 0 && h > 0) document.documentElement.style.setProperty('--ar', String(h / w));
    },
  };
}
