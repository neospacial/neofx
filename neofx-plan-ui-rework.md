# neofx — ASCII mode and the drawer UI (plan, draft 1)

Status: **agreed** (draft 2, with the answers of the planning chat, §9). Building in the phases of §7.

## 1. Goal

1. Bring every feature of neoascii v1.2.3 into neofx as a third mode, **ASCII**, next to Time Map and
   Slit Scan.
2. Replace the neofx UI with neoascii's metal drawer UI, reworked: the preview on top at full width,
   one settings panel directly under it at the same width, modes side by side in a horizontal
   carousel.
3. Keep a video and a separate audio file loaded together.

## 2. What comes over from neoascii

All of it, as a mode:

| neoascii | In neofx |
|---|---|
| 14 styles (5 from video or stills, 4 of them also use sound; 9 from sound alone) | ASCII mode, chosen with a **Style** dropdown in three groups: *Video*, *Video + audio*, *Audio only* |
| 24-band audio analysis (log-spaced, each band levelled) | Runs once per audio source, at load |
| Grid: columns, cell shape, gap; the style's own World / Source sliders | GRID tab |
| Warp: symmetry, kaleidoscope + keep, bend, twist | GRID tab |
| Image stage: brightness, contrast, gamma, saturation, hue, invert, posterize | IMAGE tab (video only) |
| 8 effect modes (one Emoji effect: the device's emoji; the maker effects are gone), 43 character sets + your own, 7 emoji sets + your own, 5 fonts, weight, glyph size, scramble (ASCII and Emoji), dither (3), Sobel edges | GLYPH tab |
| Ink (5 modes, spread axes incl. depth), 32 palettes + your own, boost, shade by level, background, ghost | COLOUR tab |
| Glow, scanlines, colour split, grain, vignette, beat pulse | FX tab |
| 12 looks, Surprise me, Reset | PRESETS tab |
| WebGL2 cell painter + 2D fallback | Same code, its own canvas in the preview |
| MP4 (H.264 + AAC), WebM/VP9/Opus fallback; PNG for stills | One export for all modes (§6): MP4 with H.264 and AAC only, never WebM |
| Opening screen: character grid + glass orb behind the plus | Kept as the start screen |
| Determinism (frame = pure function of time), resolution-independent grid | Kept; tested the same way |

The code is ported as modules (`src/ascii/`: core, tables, grid, ink, atlas, glpaint, compose, path,
world, styles, styles2, asciify, combos, params) with the logic unchanged. What changes is the glue:

- **Video frames** come from neofx's decoder (frame-exact, WebCodecs) instead of a `<video>` element.
  Preview and export then sample the same frame for the same time.
- **Audio** is decoded once (audio file, or the video's own track) into neoascii's analysis table.
  Playback uses neofx's preview sound (already synced to the player clock, with the mute button).
- **The style LCD, the eye (hide) button and the plus-slide animation** are removed (§4).

## 3. Sources: video, audio, both

- **Open** accepts a video (MP4, MOV), an audio file (anything the browser decodes: WAV, MP3, M4A, AAC,
  OGG, Opus, FLAC, AIFF) or a still picture (ASCII only; Export becomes **Save picture**, a PNG). A
  still counts as the video source. WebM / MKV video, which neoascii opened through `<video>`, is not
  read: every mode decodes video through neofx's MP4 demuxer.
- One video and one audio file can be loaded at the same time. Opening a video replaces the video;
  opening an audio file replaces the audio. The other one stays.
- **Time Map and Slit Scan** need a video. With an audio file loaded too, the audio file replaces the
  video's own sound in the preview and the export: it starts at frame 0; if it is shorter, silence
  fills the rest; if it is longer, it is cut at the end of the video.
- **ASCII** runs on video, audio or both. Styles that need a source you don't have are disabled in the
  dropdown (greyed, with the reason). With both loaded, the audio-reactive styles use the audio file.
- **Audio only:** you can't leave ASCII. The arrows still show; trying to switch shows a bubble at the
  top for ~2 s: "Add a video to use Time Map and Slit Scan."
- A new file opens in ASCII mode the first time. Later files keep the current mode if it can run on
  the sources (as neoascii keeps the style).
- The Time Map / Slit Scan analysis (frames, mosh) still runs once per video, at load, even when you
  start in ASCII.
- A still alone plays for 10 s (30 fps) and saves as a PNG (Save picture); with an audio file it
  plays for the audio's length and exports as an MP4 too. An audio file alone: 30 fps for its length.
- Several files picked or dropped at once: the first video (or picture) and the first audio file.

## 4. Layout

### 4.1 Start screen
Exactly neoascii's opening: the character field, the orb, the plus. Nothing else visible, no scroll.

The plus opens a sheet with the ways in. Phones distinguish these, desktops mostly don't:

| Button | What it opens |
|---|---|
| **Files** | The file picker (video, audio or picture) |
| **Photos** (phones) | The photo library / camera roll |
| **Camera** | The built-in camera (§4.5), where the browser has one (`getUserMedia`) |
| Cancel | Closes the sheet |

On a desktop: Files and Camera (if a camera is there), plus drag and drop anywhere.

### 4.5 Built-in camera
A live camera view in the app (front / back switch on phones, sound on/off). Record and stop. The
recording is encoded by neofx itself (WebCodecs H.264 + AAC)
and written with neofx's MP4 muxer, so it opens like any MP4 on every browser (MediaRecorder writes
WebM on some). When it stops: **Save** (download the MP4 to the device) and **Use** (load it as the
video source); both can be done. No effects run live on the camera.

### 4.2 Main view
As soon as a file is chosen the app is in the main view (no animation). It stays there until a
reload, which goes back to the start screen (no restore prompt). The page is one sheet that scrolls:
only the start screen does not scroll.

- **Preview**: the full window width. In a landscape window it is the full window height less the
  transport row, so the first screen is the preview and the transport, and the settings are below:
  scroll down to them. In a portrait window its height follows the video's shape (up to 70% of the
  window). The picture is fitted inside (black bars where the shapes differ).
- **Transport row** right under the preview: play, loop, the timeline (thumbnails; the waveform for
  audio, under the thumbnails when both are loaded), the Result / Original / Split switch,
  mute, and the status readout (buffer, analysis %).

```
┌────────────────────────────────────────────┐
│                                            │
│        PREVIEW  (full window width)        │  ← swipe here to change mode
│                                            │
├────────────────────────────────────────────┤
│ ▶  ▁▂▅▇▅▃▂▁▂▃▅ timeline / waveform ▁▂▃ [I][O] │  ← transport row (§9 Q4)
├──┬──────────────────────────────────────┬──┤
│ ‹│  ASCII · TIME MAP · SLIT SCAN  (dots) │› │  ← mode carousel
│  ├──────────────────────────────────────┤  │
│  │ TAB · TAB · TAB · TAB · TAB · TAB     │  │  ← tabs: one row, small buttons
│  ├──────────────────────────────────────┤  │    (changed: they were at the bottom)
│  │  controls of the current tab          │  │
│  │                                      │  │
├──┴──────────────────────────────────────┴──┤
│        [ OPEN ]                [ EXPORT ]  │
└────────────────────────────────────────────┘
```

- The preview fills the window width; the settings panel sits right under it, the same width, in
  neoascii's metal.
- Tabs (changed): one row at the top of the panel, just under the mode switch, between its line and
  the first section's; small buttons (34 px on touch screens), one row on every window. The Presets
  tab shows only the presets of the mode in use, as cards with thumbnails (ASCII's looks too, drawn by
  the engine on the frame shown); Randomize all and Reset to defaults sit above its heading; the Mosh
  and FX presets have headings, the others none.
- Same layout on every device.

### 4.3 Modes carousel
- Three panels side by side, one per mode: ASCII, Time Map, Slit Scan. Only the current mode renders.
- Change mode by: swiping the preview or the panel's title strip (touch), Shift + scroll wheel, the
  `[` `]` keys, or the narrow ‹ › arrows on the panel's sides. ← → stay frame step (Shift: 10).
- Swipes don't start on a slider, a map handle or the split line (those keep their drags).

### 4.4 Tabs per mode (default)

| Mode | Tabs |
|---|---|
| ASCII | PRESETS · STYLE · GRID · IMAGE* · GLYPH · COLOUR · FX |
| Time Map | PRESETS · MAP · TIME · MOSH · MIX · LOOK |
| Slit Scan | PRESETS · LINE · TIME · SHAPE · MOSH · MIX |

\* IMAGE only with a video. STYLE = the style dropdown and that style's own sliders. Slit Scan MIX holds
the composite and the look. ASCII with video has 7 tabs: two rows of 4 on narrow windows (§9 Q6).

## 5. neofx controls that need a new home

| Control today | Proposed place |
|---|---|
| Play, first/last, frame step, loop | Transport row (play, loop); keys as now: ← → frame step, Home End, J K L, Space |
| Timeline (thumbnails, In/Out markers) | Transport row; the waveform for audio-only, thumbnails + waveform with both |
| Mute | Transport row |
| Undo / Redo | Bottom bar between OPEN and EXPORT (and Ctrl/Cmd+Z, Shift+Z) |
| View: Result / Original / Split | Transport row (not with audio only) |
| Preview resolution | The last tab of each mode (LOOK, MIX, FX) |
| Status line (buffer frames, analysis %) | A one-line readout in the transport row |
| Randomize | PRESETS tab of each mode (with Reset, as neoascii's Surprise me / Reset) |
| Preset files (save / load) | PRESETS tab |
| Map PNG import, curve editor | MAP tab |
| Performance test | PRESETS tab, at the bottom (or removed) |
| Keyboard | Unchanged; `[` `]` change mode |

## 6. Export

One **EXPORT** button for all modes, at the bottom of the panel, opening one export sheet (neofx's
dialog and neoascii's OUT tab combined, in the metal look): size, quality,
sound on/off, and a line saying exactly what file you will get. ASCII adds the frame rate (24 / 30 /
60) when there is no video (with a video: the video's frame times), and a still gives **Save
picture** (PNG).

- **Video:** H.264 with the browser's encoder (WebCodecs), as now. No WebM.
- **Sound:** the video's own track is copied as it is when it is AAC (no encoding, as now); an Opus
  track in an MP4 is decoded and encoded to AAC. A separate audio file
  that is AAC in MP4 / M4A is copied too. Any other audio (MP3, WAV, FLAC, OGG, …, and the ASCII
  audio-only case) is encoded to AAC. Never WebM, never Opus. A browser with no AAC encoder
  (WebCodecs `AudioEncoder`; Chrome on Linux has none) uses the app's own AAC encoder (§9.11). A replacement audio file shorter than the video just ends early (the
  rest is silent); a longer one is cut at the end of the video.
- The export plays on the preview as it renders (neoascii), with the progress bar as the stop button.
  *Not built in phase 3: the sheet shows the progress bar and Cancel, as before.*

## 7. Phases

1. **Port the ASCII engine** (no UI change yet): modules, analysis, painter; frames from the neofx
   decoder; ASCII as a third value of `settings.mode`; export path; port neoascii's tests
   (determinism, resolution invariance, every slider at both ends, shader uniforms).
2. **Sources**: video + audio together, replacement audio in Time Map / Slit Scan (preview + export).
3. **New UI**: start screen + import sheet, main view layout, drawer panel, bottom tabs, carousel,
   transport row, bubble, keyboard; Time Map / Slit Scan controls moved into tabs.
   *Built (phase 3):* the page markup and the metal CSS are new; the camera (`src/app/camera.js`), the
   sheet, the carousel and the bubble (`src/app/ui/shell.js`), neoascii's field (`src/app/ui/idle.js`),
   per-mode tabs at the bottom of the panel (`src/app/ui/inspector.js`). The first file of a page
   opens in ASCII. The preview zooms with Ctrl + wheel or a pinch (a plain wheel scrolls the page).
   The loading indicator covers the window while the start screen shows (the iOS picker wait).
   On phones, buttons are 44 px; the transport drops frame step (keys still do it).
4. **Cleanup**: remove the old top bar, inspector, view bar; README and plan; full suite + screenshots
   at phone, tablet, desktop.
   *After phase 4:* In / Out ranges were removed (loop and export cover the whole video).
   *Done (phase 4):* the old start screen module and unused styles removed (the top bar, side
   inspector and view strip went with phase 3); README rewritten for the three modes, the sources,
   the camera and the export sheet; on tablets (720–1023 px) the timeline takes its own row.

Each phase is committed and tested on its own.

## 8. Removed

- neoascii: the eye/hide button, the style LCD and its ‹ › arrows, the plus sliding to the side, the
  Esc hide shortcut.
- neofx: the top bar, the right-hand inspector and its section list, the separate preset gallery
  button, the view bar as a strip.

## 9. Decisions (planning chat)

1. Still pictures: kept (ASCII only, Save picture).
2. Camera: the built-in camera, recording to an MP4 that can be saved and used (§4.5).
3. No restore prompt; a reload goes back to the start screen.
4. Controls: as §5; the Result / Original / Split switch is in the transport row.
5. The page scrolls as one sheet (only the start screen does not); on a landscape window the preview
   fills the window and the settings are below.
6. Tabs: arranged as §4.4 (now one row at the top of the panel).
7. ← → stay frame step; modes change with `[` `]`, Shift + scroll, swipes and the side arrows.
8. Swipes: on the preview and the panel's title strip, not from a slider, handle or the split line.
9. Lengths in ASCII: the video's length when there is a video, else the audio's.
10. One export sheet. MP4 only, AAC only: never WebM, never Opus.
11. AAC encoding: the app's own AAC-LC encoder (`src/audio/aac.js`, AacCodec v1.0.0, a copy of the
    template in `tests/ref/aac-codec-v1.0.0.html`). The browser's AAC encoder when it has one and its
    delay can be measured, else the built-in one (in a Worker). Same MP4 either way.
