# neoascii

**v1.2.3** · Turn a song, a video or a photo into moving text art,
then export it as an MP4 — all in one HTML file, entirely offline.

neoascii rebuilds pictures and music out of typed characters. Feed it a
song and it builds a 3D world from the sound and flies a camera through
it. Feed it a video and it redraws it in characters. Feed it a video
*with* sound and it can do both at once.

No build step, no dependencies, no server, no account. Download the
file, open it in a browser, and it works with the network switched off.

---

## Contents

- [Quick start](#quick-start)
- [Features](#features)
- [The styles](#the-styles)
- [Controls](#controls)
- [Exporting](#exporting)
- [How it works](#how-it-works)
- [Building from source](#building-from-source)
- [Tests](#tests)
- [Browser support](#browser-support)
- [Privacy](#privacy)
- [Changelog](#changelog)

---

## Quick start

1. Download `neoascii-v1.2.3.html`.
2. Open it in a browser — double-click it, or drag it onto a window.
3. Press the **+**, choose a file, and press the arrows to try styles.
4. Press the display in the middle to open the controls.

That is the entire install. The file is self-contained: one HTML
document with no external scripts, fonts, styles or images.

---

## Features

| | |
|---|---|
| **14 styles** | 9 built from audio, 5 from video or stills |
| **43 character sets** | plus anything you type yourself |
| **32 palettes** | Game Boy, C64, CGA, EGA, NES, Spectrum, Pico-8, Nord, Dracula, Matrix… plus your own |
| **13 effect modes** | ASCII, braille, shade blocks, halftone, squares, edge detection, pixelate, and emoji in six makers' styles |
| **24-band analysis** | log-spaced, each band levelled independently |
| **Grid warp** | symmetry, kaleidoscope, tunnel and dome bends — applies to every style |
| **Post effects** | glow, scanlines, chromatic split, grain, vignette, beat pulse |
| **12 presets** | plus a randomiser |
| **MP4 export** | H.264 + AAC, whole track, with a WebM/VP9/Opus fallback |
| **PNG export** | for stills |
| **Offline** | no network calls of any kind, enforced by CSP |

Input formats: `wav mp3 m4a aac ogg opus flac aiff` · `mp4 m4v mov
webm mkv` · `jpg png gif webp avif heic`

---

## The styles

The arrows step through the styles in this order: the picture, then the
picture moved by the sound, then the sound alone. Inside each group flat
comes before solid, and open ground before closed.

A video or a picture opens on **ASCIIFY**. A track with no picture opens
on **ORBIT**. A second file keeps the style you are on, if that style can
run on it.

### Built from video or stills

| Style | What it does |
|---|---|
| **ASCIIFY** | Your video or photo, redrawn in characters. |
| **BAND CURTAIN** | The picture shows only where the spectrum is loud. Column position maps to frequency. |
| **TEAR** | Slices dragged sideways by bass and spectral flux, then knitting back together. |
| **RELIEF** | The picture becomes a heightfield and the camera flies over it. Bass drives the vertical exaggeration. |
| **TUBE SKIN** | The video painted onto the inside of the wormhole. The tube's angle and arc position *are* the texture coordinates. |

The last four use audio **and** video together.

### Built from audio

| Style | What it does |
|---|---|
| **BARS** | 24 bands with peak caps. The caps are read back out of the table, not carried forward. |
| **SPECTROGRAM** | Time across, pitch up, loudness as the glyph. |
| **RINGS** | Top-down, sound travelling outward. A ring at radius *r* is what the track was doing *r* seconds ago — the history *is* the picture. |
| **RAIN** | Falling columns, each assigned its own band, speed and head position. |
| **ORBIT** | A rotating wireframe sphere with the spectrum pushed through its surface. Opens into a torus. |
| **AUDIO LAND** | Flies over terrain whose height is the spectrum. Bass in the centre, treble at the edges, time running to the horizon. |
| **SKYLINE** | A street between two rows of towers, one band per tower. |
| **AUDIO TUNNEL** | A corridor with lights, doorways and grime. Turns on heavy bass, with the camera banking into corners. |
| **AUDIO TUBE** | A wormhole whose wall is the spectrum wrapped into a cylinder. Breathes with the low end, bends as it travels. |

---

## Controls

The drawer opens by pressing the dot-matrix display. Tabs follow the
order of the render pipeline.

<details>
<summary><b>GRID</b> — grid shape, the style's own controls, then the warp</summary>

Ordered by the pipeline: the shape of the grid, then what fills it,
then what folds it.

**Grid**
- `COLUMNS` — grid width in cells. Defaults to `floor(0.15 × window
  width)`, capped at 100 / 150 / 300 for windows up to 480 / 960 / above.
  The slider goes 20% further: 120 / 180 / 360.
- `CELL SHAPE` — cell height ÷ width
- `CELL GAP` — spacing between cells

**World** (or **Source** with a picture) — the current style's own
parameters. Each style declares only its own.

**Warp**
- `SYMMETRY` — off, mirror, 4-fold. Folds *and rescales*: the half it
  keeps is opened out to the full width.
- `KALEIDOSCOPE` — off, mirror, 4-fold. Folds *without* rescaling: the
  half or quarter it keeps stays at its own size and is copied into the
  rest, discarding the other part.
- `KEEP` — which part the kaleidoscope keeps. Left/Right/Top/Bottom in
  mirror mode, one of four corners in 4-fold.
- `BEND` — off, tunnel, dome
- `TWIST` — swirl applied to the bend

The warp remaps the finished cell grid, so all of it applies to every
one of the 14 styles including the video ones. `SYMMETRY` and
`KALEIDOSCOPE` compose.
</details>

<details>
<summary><b>IMAGE</b> — the picture stage (video and stills only)</summary>

`BRIGHTNESS` · `CONTRAST` · `GAMMA` · `SATURATION` · `HUE SHIFT` ·
`INVERT TONES` · `POSTERIZE`

One lookup table for brightness, contrast, gamma, invert and posterize;
a 3×3 matrix for hue and saturation.
</details>

<details>
<summary><b>GLYPH</b> — what the cells are made of</summary>

`EFFECT` (ASCII · braille dots · shade blocks · halftone dots ·
solid squares · edge lines · pixelate · emoji: Apple, Android, Windows,
Samsung, Twitter, this device) · `CHARACTER SET` (43) ·
`YOUR OWN CHARACTERS` · `EMOJI SET` (7) · `YOUR OWN EMOJI` ·
`INVERT THE RAMP` · `FONT` (5) · `WEIGHT` ·
`GLYPH SIZE` · `SCRAMBLE` + rate · `DITHER` (ordered 8×8 ·
Floyd–Steinberg · Atkinson) + strength · `EDGES` (Sobel) + threshold +
edges-only
</details>

<details>
<summary><b>COLOUR</b> — ink and background</summary>

`INK` — one ink · two inks · **ink spread** (the default) · palette ·
from the picture

`SPREAD ACROSS` — brightness · vertical · horizontal · diagonal ·
radial · **distance** (audio styles, using the depth buffer)

Plus `PALETTE` (32, or your own hex list) · `COLOUR BOOST` ·
`SHADE BY LEVEL` · background flat/gradient/clear · `GHOST OF THE
PICTURE`

With a picture, palettes snap to the nearest entry. Without one, the
palette is used as a brightness ramp sorted by luminance — which is why
all 32 work on the audio styles.
</details>

<details>
<summary><b>FX</b> — post effects</summary>

`GLOW` · `SCAN LINES` + pitch · `COLOUR SPLIT` + angle + mode ·
`GRAIN` · `VIGNETTE` · `BEAT PULSE`

All run as shader passes on the GPU path.
</details>

<details>
<summary><b>OUT</b> — export settings and presets</summary>

`FRAMES EACH SECOND` (24/30/60) · `SIZE (LONG SIDE)` (960/1280/**1920**/2560,
1920 by default) ·
`QUALITY` · `INCLUDE THE SOUND`, a line stating exactly what file you
will get, 12 presets, `SURPRISE ME` and `RESET`.
</details>

<details>
<summary><b>Presets</b> — 12 ready-made looks</summary>

| Look | |
|---|---|
| `TERMINAL` | green on black, glowing |
| `MATRIX RAIN` | falling katakana |
| `NEWSPRINT` | black halftone dots on cream |
| `GAME BOY` | four shades of green, ordered dither |
| `BRAILLE FINE` | fine braille with Floyd–Steinberg |
| `AMBER CRT` | amber monitor, scanlines, split |
| `EDGE SKETCH` | Sobel outlines on paper |
| `FRUTIGER GLASS` | blue/green gradient, glassy circles |
| `SUNSET SPREAD` | warm hue spread on the vertical axis |
| `NEON SPLIT` | cyan with heavy chromatic split |
| `DEEP SPREAD` | hue by depth, pulsing with the beat |
| `PARENT LOOK` | plain white, as the app first shipped |

Every look starts from the same base, so one always gives the same
result regardless of what was set before it. `SURPRISE ME` shuffles,
`RESET` returns to the defaults for your screen.
</details>

### Keyboard

| Key | Action |
|---|---|
| `←` `→` | previous / next style |
| `Space` | play / pause |
| `Esc` | hide / show the interface (not on the opening screen) |

---

## Exporting

Press **EXPORT**. The interface hides itself and the render plays out on
the stage frame by frame — what you watch *is* what is being written.
The progress bar stays on screen and is itself the stop button.

- Always the **whole** track. There are no in and out points.
- **MP4** with H.264 video and AAC audio by default.
- Falls back to **WebM** with VP9 and Opus where H.264 is unavailable.
- Sound is worth more than a container: a browser with H.264 but no AAC
  drops to WebM rather than hand you a silent file.
- The OUT tab states which you will get **before** you press anything.
- With a still open the button becomes **SAVE PICTURE** and writes a PNG.

Both muxers are written from scratch in the file — an ISO BMFF writer
with 64-bit `co64`/`mdat` fallbacks past 4 GB, and an EBML writer with
cue points. Both write the file as the export runs: the encoded chunks
go into a `Blob` every few megabytes, which hands them to the browser's
own store for files and frees the copies in the page. The finished file
is a `Blob` made of those Blobs, which points at them and copies nothing,
so the end of an export adds only the index. Before 1.2.3 the whole film
was held twice at the last frame, which is where a phone ran out of
memory.

---

## How it works

### Every frame is a pure function of its timestamp

Nothing carries over from the previous frame. No accumulators, no
per-frame smoothing, no pattern keyed to a point index or a frame
counter. Where something has to decay or trail, it is found by looking
*back* along the analysis table from the present moment.

This is the whole reason an export matches the preview: your screen
drops frames when it is busy and the export never does, yet both land
on identical pixels. It is enforced by the test suite, which renders the
same timestamp after two different frame histories and compares the
grid byte for byte.

### The grid is measured in columns, never pixels

Cell size follows from the render width, so a 1920px export lands on the
same cells as a 640px preview. **Measured: 0 cells differ** between
640×360 and 1920×1080.

### Rendering

The cell grid goes to the GPU as two small textures — one for which tile
each cell holds, one for its colour — and a fragment shader works out,
for every output pixel, which cell it falls in and what belongs there.
One draw call.

The 2D path it replaced made one `drawImage` per cell: at 110 columns
that is 3630 calls per frame, measured at **12.5 ms of a 12.9 ms** frame.
It was never the pixels — 3630 small blits cost 11.9 ms while 363 blits
covering the same total area cost 1.3 ms. It was the crossing, ~3 µs
each, 32.7 million times in a five-minute export.

A 2D fallback remains for anything that will not give a WebGL2 context.

### Module order

Dependencies run strictly downward:

```
Core      hashing, noise, FFT, 24-band analysis, camera
Tables    character sets, palettes, fonts, modes
Grid      the cell grid, splatting, depth, warp
Ink       palettes, hue spread, per-cell colour map
Atlas     glyph atlas
GLPaint   the WebGL2 painter
Compose   levels, dither, Sobel, paint, post FX
Path      turn planning, ribbons
World     terrain, lanes, band sampling
Styles    the three original audio styles
Styles2   the six band-driven audio styles
Asciify   the video sampler and the plain video style
Combos    the four audio + video styles
Shared    the control set and tab layout
Exporter  MP4 and WebM writers, encoders, scheduling
Idle      the character grid and the orb on the opening screen
App       state machine, drawer, main loop
```

`Grid`, `Compose.levels` and `Ink` touch no canvas and no clock, which
is what lets the determinism suite run them in Node.

---

## Building from source

```sh
python3 build.py
```

Concatenates `parts/` in dependency order into
`neoascii-v1.2.3.html` and writes `README.txt` and `README.md` with the
version substituted in. No toolchain, no package manager, no minifier.

To change the version, edit `VER` at the top of `build.py`. The HTML
filename, the page title, the `version` meta tag, the version shown in
the drawer and both READMEs all follow from it.

---

## Tests

```sh
npm install @napi-rs/canvas jsdom
node t_frame.js     # determinism, flicker safety, resolution invariance
node t_render.js    # real frames, inspected rather than assumed
node t_app.js       # the page booted in jsdom, driven like a user
node t_gl.js        # shader uniforms and addressing
node t_readme.js    # the docs against the app
node t_speed.js     # per-stage profiling
```

Around 260 assertions. Notable ones:

- The same timestamp rendered after different frame histories, compared
  byte for byte.
- 640×360 against 1920×1080, same grid, 0 cells different.
- Every style held still with its audio reactions off, checking no
  pattern crawls with a point index.
- Every slider of every style driven to both ends, checking for
  non-finite output.
- Every MP4 box walked and its size verified — which is how a
  hand-written MP4 normally fails.
- Every shader uniform matched between the GLSL and the JavaScript, and
  the shader's pixel-to-cell addressing worked in JavaScript and
  compared against the 2D painter over 412,000 pixels.

`t_render.js` writes PNGs to `shots/` so frames can be looked at rather
than trusted.

---

## Browser support

| | Preview | Export | Sound in the export |
|---|---|---|---|
| Chrome / Edge 94+ (desktop) | ✅ | ✅ MP4, or WebM where there is no H.264 encoder | ✅ (WebM/Opus on Linux, which has no AAC encoder) |
| Chrome for Android, Samsung Internet 17+ | ✅ | ✅ | ✅ |
| Safari 26+ (Mac, iPhone, iPad) | ✅ | ✅ | ✅ |
| Safari 16.4 – 18 | ✅ | ✅ | ❌ silent: no sound encoder |
| Safari before 16.4 | ✅ | ❌ export is off | — |
| Firefox 130+ (desktop) | ✅ | ✅ format depends on the platform's encoders | ✅ |
| Firefox for Android | ✅ | ❌ export is off: no WebCodecs | — |
| No WebGL2 | ✅ slower 2D fallback | as the browser allows | as the browser allows |

Every browser on an iPhone or iPad uses Safari's engine, so the Safari
rows apply to all of them.

The app probes the browser at startup and tells you on the OUT tab what
you are going to get, or that export is off.

**Known differences**

- **HEIC pictures** open only in Safari. Other browsers say the picture
  would not open.
- **MKV** opens only where the browser can play it (Chrome, mostly).
- **Emoji** use the maker's font where the device has it and the device's
  own emoji font where it does not.
- **iPhone and iPad:** a file opened from the Files app may show as a
  preview that does not run the app. Opening it from a web address
  (any web host) runs it in Safari as usual.

---

## Privacy

There is no analytics, no telemetry and no network code of any kind.
The document sets:

```
Content-Security-Policy: default-src 'none'; connect-src 'none'; ...
```

so the browser refuses outbound connections regardless. No
`localStorage`, no cookies, no IndexedDB. Your files are decoded on your
device and never leave it. The test suite checks all of this on every
build.

---

## Changelog

| Version | Changes |
|---|---|
| **1.2.3** | Fixed a crash at the end of an export on phones: the muxers held the whole film until the last frame and then copied it into the file, so it was in memory twice (four times for WebM). They now write the file as they go, and the bytes are the same as before. The size setting is now the long side, so a phone held upright exports an upright film (about 890 by 1920) instead of 1920 by about 4200. The encoder queue is limited by memory, and the bar says FINISHING THE FILE after the last frame |
| **1.2.2** | The opening plus sits 45% of the way down in a portrait window and dead centre in a landscape one |
| **1.2.1** | The plus on the opening screen sits 40% of the way down the screen, not halfway, still centred across |
| **1.2** | COLUMNS reaches 20% further on every screen (120 / 180 / 360); the default is unchanged. A video or picture opens on ASCIIFY and a track on ORBIT. New style order: the picture, then picture and sound, then sound alone, flat before solid, open before closed. Safari fixes: the orb blob is drawn as plain SVG (Safari ignored the CSS mask and CSS blur it used), and SOFTEN works where the canvas has no filter (Safari, on all Apple devices) |
| **1.0.15** | The MATRIX RAIN look scrambles 8% of cells, not 35% |
| **1.0.14** | The hide button is not on the opening screen; it fades in when a file is chosen. Escape no longer hides the plus there, and coming back to the opening screen always shows the controls. RAIN falls at half its former speed by default (FALL SPEED 0.75), and the MATRIX RAIN look changes its characters 5 times a second, not 10 |
| **1.0.13** | Six emoji effects (Apple, Android, Windows, Samsung, Twitter, this device) with seven emoji sets and your own. Emoji keep their own colours and are measured and sorted dark to light, so the ramp is right for any font; a device without a maker's font draws its own. "Characters" is now "ASCII". "Block shades" and "Braille ramp" removed (the Shade blocks and Braille dots effects do the same); DEEP SPREAD now uses Braille dots. Default ink is `#C7C7C7` with spread 0. Fixed: an export ended with nothing saved on a machine without a hardware video encoder |
| **1.0.12** | The orb's blob turns at a quarter of its former speed (8 s a turn). In a landscape window the controls are 336 px wide, 60% of before: the drawer holds one control to a row, the tabs sit in two rows, and the display holds 14 character columns for bigger dots. Nothing in the drawer is cut short at that width. Portrait is unchanged. AUDIO LANDSCAPE is now AUDIO LAND |
| **1.0.11** | The orb's blob is soft all around; before, its top half was hard edged and only the bottom half was soft. The black disc behind the orb is gone, so the characters show through the glass and around the blob. The mask's contrast filter and its animation were removed, since nothing is left for them to sharpen |
| **1.0.10** | New orb colours: `#ccf000`, `#9eb8ff`, `#3c5dff`, `#6943bc`, `#ff00ff`, in the order of the source's five colour slots. The last three keep the source's opacity (50%, 50%, 25%) so the glass and the glow stay see-through |
| **1.0.9** | On the opening screen the plus sits on an animated glass orb in place of the white disc, with the same black plus. The orb's colour drift runs at half the speed of the source animation (a 12 s cycle); its other motion is unchanged. It fades with the character grid when a file is chosen and is then switched off completely, so none of its animations keep running. The character grid is now one text node instead of a canvas, which costs less and does not slow down beside the orb where a browser draws canvases in software |
| **1.0.8** | The grid on the opening screen now uses only the 26 lowercase letters and the digits 0 to 9, 36 characters in all |
| **1.0.7** | The opening screen shows a grid of grey characters from the standard set behind the plus. Each character changes at random ten times a second. The grid fades out when you choose a file and comes back only if the app returns to the opening screen. It draws one line of text per row, stops while the tab is hidden, releases its memory when it goes, and stays still for a user who asks for reduced motion |
| **1.0.6** | Three leaks found in a review and closed: the audio context left open by a file that would not decode (a video with no sound track does this every time, and a handful of them used to exhaust the browser's supply and stop the app reading anything); the encoded sound packets never handed back, around 100 MB on a five minute track; and the sound encoder left open if a run failed partway. The sound encoder now has the same queue brake the picture encoder has always had. In a landscape window the controls' resting place is now the edge itself rather than a figure worked out from the window width, which a scrollbar could make wrong |
| **1.0.5** | The wave and the button now take the width of the display at every size, so their edges line up with it in a portrait window as well as a landscape one. The two arrows stay outside |
| **1.0.4** | The plus now starts in the middle of the screen whichever way the window is turned, and slides out to the right with the rest of the opening. A portrait window keeps the centred column throughout; only a landscape one moves to the right edge |
| **1.0.3** | Export width now starts at 1920. On a landscape window the controls moved to the right edge, halfway down, with the display, the wave and the button sharing one right edge and the two arrows in the margin |
| **1.0.2** | A paused stage is now drawn only when something changes it, instead of being redrawn sixty times a second. The loop also stops while the tab is hidden. This removes a high-pitched whine some machines made on bright styles |
| **1.0.1** | Renamed to lowercase `neoascii`; browser tab shows the name alone, with no version number |
| **1.0** | Full code review. Fixed a window resize during a render resizing the canvas being encoded; both muxers now stream into the `Blob` instead of holding the whole film twice; removed unreachable code. `README.txt` dropped in favour of this file |
| **0.9.9** | Grid controls moved to the top of their tab; `KALEIDOSCOPE` added beside `SYMMETRY`; 6-fold symmetry removed |
| **0.9.8.5** | Ink spread as the default colour mode; tidied the opening sheet |
| **0.9.8** | Progress bar stays visible during export and doubles as the stop button; fixed video blanking at loop points; fixed the file picker being read as a pause; ~20% faster loading |
| **0.9.7** | Exports now play out full-screen as they render |
| **0.9.6** | Renamed to NEOASCII; a second file keeps your style and settings |
| **0.9.5** | 10 new styles including 4 audio+video combos; 24-band analysis; grid warp |
| **0.9.4** | The **+** skips the sheet once a file is open |
| **0.9.3** | Column count and cap scale with window width |
| **0.9.0** | Stills supported, with PNG export |
| **0.8.0** | Interface colours derive from your chosen ink and background |
| **0.7.0** | Drawer sized from available space; dot-matrix display fills its panel |
| **0.4.0** | WebGL2 painter, ~8× faster; MP4 + AAC became the default output |
| **0.1.0** | First build: 4 styles, tabbed controls, deterministic offline export |
