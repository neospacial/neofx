// The start screen's field (plan neofx-plan-ui-rework.md §4.1): neoascii's Idle, copied as it is
// (tests/ref/neoascii-v1.2.3.html): random letters and digits on a 20 px grid, ten times a second,
// behind the orb of the plus (#addBtn). start() / stop() / resize() / visibility().

const Idle = (function () {
  var STEP = 20;                     /* grid spacing, CSS pixels */
  var TICK = 100;                    /* ms between updates */
  var FONT = 'ui-monospace, Menlo, Consolas, "Courier New", monospace';
  /* The 26 lowercase letters and the ten digits, 36 in all. There
     is no blank in the set, so no cell is ever a hole in the grid. */
  var GLYPHS = "abcdefghijklmnopqrstuvwxyz0123456789";
  var N = GLYPHS.length;
  var CELLS = [];                    /* each glyph with its two spaces */
  for (var g = 0; g < N; g++) CELLS.push(GLYPHS.charAt(g) + "  ");
  var PROBE = "000000000000000000000000000000000000000000000000000000000000";

  var el = null, txt = null;
  var orbBtn = null;                 /* the plus, which carries the orb */
  var adv = 0;                       /* advance of one glyph at 1px */
  var cols = 0, rows = 0;
  var on = false, still = false, timer = 0, freeTimer = 0;

  function reduced() {
    try {
      return !!(window.matchMedia &&
        window.matchMedia("(prefers-reduced-motion: reduce)").matches);
    } catch (e) { return false; }
  }

  /* The advance is read once, from a canvas that is never drawn on
     or shown and is let go straight after. */
  function advance() {
    if (adv) return adv;
    try {
      var c = document.createElement("canvas").getContext("2d");
      c.font = "100px " + FONT;
      adv = c.measureText("0").width / 100;
    } catch (e) { }
    if (!(adv > 0.3 && adv < 1)) adv = 0.6;
    return adv;
  }

  function measure() {
    var w = Math.max(1, window.innerWidth);
    var h = Math.max(1, window.innerHeight);
    var a = advance();
    var fs = STEP / (3 * a);
    el.style.fontSize = fs + "px";
    el.style.lineHeight = STEP + "px";
    /* THE PAGE ROUNDS THE ADVANCE, SO IT IS READ BACK, TWICE.
       Laid out as text, three glyphs came to 19.969 px, not 20, and
       over 72 columns the grid sat two pixels off centre. A run of
       glyphs is measured as the page really sets it, letter-spacing
       makes up most of the difference, and the pitch that results
       is measured again and used for the centring. The page keeps
       positions in 64ths of a pixel and a third of 20 is not one of
       them, so the pitch can never be exactly 20; centring on the
       pitch it really is puts the grid dead centre anyway. This is
       done on a start or a resize, never on a tick. */
    el.style.letterSpacing = "0px";
    var real = runWidth() || fs * a;            /* one glyph, no spacing */
    el.style.letterSpacing = (STEP / 3 - real) + "px";
    var pitch = 3 * (runWidth() || STEP / 3);   /* one cell, as laid out */
    cols = Math.max(1, Math.floor(w / pitch));
    rows = Math.max(1, Math.floor(h / STEP));
    /* The grid is centred on the window, so it sits evenly on every
       side whatever the window size. A glyph is drawn at
       the start of its box, before its spacing, and each line box
       is one step tall with its glyph centred in it. */
    var left = (w - (cols - 1) * pitch) / 2 - real / 2;
    var top = (h - (rows - 1) * STEP) / 2 - STEP / 2;
    el.style.padding = top + "px 0 0 " + left + "px";
  }

  /* the width of one character in the probe run, as laid out */
  function runWidth() {
    txt.data = PROBE;
    try {
      var rg = document.createRange();
      rg.selectNodeContents(txt);
      var rw = rg.getBoundingClientRect().width;
      return rw > 0 ? rw / PROBE.length : 0;
    } catch (e) { return 0; }
  }

  function draw() {
    var out = "";
    for (var r = 0; r < rows; r++) {
      for (var c = 0; c < cols; c++) out += CELLS[(Math.random() * N) | 0];
      out += "\n";
    }
    txt.data = out;
  }

  function tick() {
    timer = 0;
    if (!on || document.hidden) return;
    draw();
    timer = setTimeout(tick, TICK);
  }
  function run() {
    if (timer || still || !on || document.hidden) return;
    timer = setTimeout(tick, TICK);
  }
  function halt() {
    if (timer) { clearTimeout(timer); timer = 0; }
  }

  function orb() {
    if (!orbBtn) orbBtn = document.getElementById("addBtn");
    return orbBtn;
  }

  /* give everything back once the fade has finished */
  function release() {
    freeTimer = 0;
    if (on) return;
    /* display:none on the orb stops every one of its animations */
    if (orbBtn) orbBtn.classList.remove("orbOn", "orbOut");
    if (!el) return;
    txt.data = "";
    el.style.display = "none";
  }

  function start() {
    if (on) return;
    if (orb()) { orbBtn.classList.add("orbOn"); orbBtn.classList.remove("orbOut"); }
    if (!el) {
      el = document.getElementById("idle");
      if (!el) return;
      txt = document.createTextNode("");
      el.textContent = "";
      el.appendChild(txt);
    }
    on = true;
    still = reduced();
    if (freeTimer) { clearTimeout(freeTimer); freeTimer = 0; }
    el.style.display = "";
    el.classList.remove("off");
    measure();
    draw();
    run();
  }

  function stop() {
    if (!on) return;
    on = false;
    halt();
    if (orb()) orbBtn.classList.add("orbOut");
    if (el) el.classList.add("off");
    if (freeTimer) clearTimeout(freeTimer);
    freeTimer = setTimeout(release, 500);   /* the fade is 450 ms */
  }

  function resize() {
    if (!on) return;
    measure();
    draw();
  }

  function visibility() {
    if (!on) return;
    if (document.hidden) { halt(); return; }
    fresh();
    draw();
    run();
  }

  /* the orb from its first look again (its colour cycle and turn restart): after the page was
     hidden (a picker) or a picker closed */
  function fresh() {
    if (!on || !orb()) return;
    orbBtn.classList.remove("orbOn", "orbOut");
    void orbBtn.offsetWidth;
    orbBtn.classList.add("orbOn");
  }

  return {
    start: start, stop: stop, resize: resize, visibility: visibility, fresh: fresh,
    /* for the tests: is it drawing, what does it hold, where is the orb */
    state: function () {
      return {
        on: on, ticking: !!timer, still: still,
        chars: txt ? txt.data.length : 0,
        shown: !!el && el.style.display !== "none",
        orb: orbBtn ? (orbBtn.classList.contains("orbOut") ? "fading"
          : orbBtn.classList.contains("orbOn") ? "on" : "gone") : "none"
      };
    }
  };
})();

export { Idle };
