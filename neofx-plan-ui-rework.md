# neofx — ASCII mode and the drawer UI (plan, draft 1)

Status: **draft, for review**. Nothing here is built yet. Open questions are in §9; the defaults
written in the plan are what gets built if a question is answered "default".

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
| 13 effect modes, 43 character sets + your own, 7 emoji sets + your own, 5 fonts, weight, glyph size, scramble, dither (3), Sobel edges | GLYPH tab |
| Ink (5 modes, spread axes incl. depth), 32 palettes + your own, boost, shade by level, background, ghost | COLOUR tab |
| Glow, scanlines, colour split, grain, vignette, beat pulse | FX tab |
| 12 looks, Surprise me, Reset | PRESETS tab |
| WebGL2 cell painter + 2D fallback | Same code, its own canvas in the preview |
| MP4 (H.264 + AAC), WebM/VP9/Opus fallback; PNG for stills | One export for all modes (§6) |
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

- **Open** accepts a video or an audio file (and a still picture, §9 Q1).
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

## 4. Layout

### 4.1 Start screen
Exactly neoascii's opening: the character field, the orb, the plus. Nothing else visible, no scroll.

The plus opens a sheet with the ways in. Phones distinguish these, desktops mostly don't:

| Button | What it opens |
|---|---|
| **Files** | The file picker (any video or audio file) |
| **Photos** (phones) | The photo library / camera roll (videos) |
| **Camera** (phones) | Records a video with the system camera app (`capture`) |
| Cancel | Closes the sheet |

On a desktop only **Files** shows (plus drag and drop anywhere). See §9 Q2 for whether "Camera" means
the system camera app or a live in-app camera.

### 4.2 Main view
As soon as a file is chosen the app is in the main view (no animation). It stays there until reload.

```
┌────────────────────────────────────────────┐
│                                            │
│        PREVIEW  (full window width)        │  ← swipe here to change mode
│                                            │
├────────────────────────────────────────────┤
│ ▶  ▁▂▅▇▅▃▂▁▂▃▅ timeline / waveform ▁▂▃ [I][O] │  ← transport row (§9 Q4)
├──┬──────────────────────────────────────┬──┤
│ ‹│  ASCII · TIME MAP · SLIT SCAN  (dots) │› │  ← mode carousel
│  │                                      │  │
│  │  controls of the current tab          │  │
│  │                                      │  │
│  ├──────┬──────┬──────┬──────┬──────┬───┤  │
│  │ TAB  │ TAB  │ TAB  │ TAB  │ TAB  │TAB│  │  ← tabs at the bottom, tongue
├──┴──────┴──────┴──────┴──────┴──────┴───┴──┤    pointing down (D rotated 180°)
│        [ OPEN ]                [ EXPORT ]  │
└────────────────────────────────────────────┘
```

- The preview fills the window width; the settings panel sits right under it, the same width, in
  neoascii's metal.
- Tabs along the bottom of the panel: one row when the window is wide enough, two rows on narrow /
  portrait windows.
- Same layout on every device.

### 4.3 Modes carousel
- Three panels side by side, one per mode: ASCII, Time Map, Slit Scan. Only the current mode renders.
- Change mode by: swiping the preview or the panel's title strip (touch), Shift + scroll wheel, the
  ← → keys, or the narrow ‹ › arrows on the panel's sides.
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
| Play, first/last, frame step, loop | Transport row above the panel (play + loop buttons); frame step and first/last on keys `,` `.` Home End |
| Timeline (thumbnails, In/Out markers) | Same row; shows the waveform for audio-only, thumbnails + waveform with both |
| Mute | Transport row, right end |
| Undo / Redo | Bottom bar between OPEN and EXPORT (and Ctrl/Cmd+Z, Shift+Z) |
| View: Result / Original / Split | A small segmented switch on the preview's corner (Time Map, Slit Scan, and ASCII with video) |
| Preview resolution | In each mode's LOOK/MIX tab? → §9 Q4 |
| Status line (buffer frames, analysis %) | A one-line readout in the transport row |
| Randomize | PRESETS tab of each mode (with Reset, as neoascii's Surprise me / Reset) |
| Preset files (save / load) | PRESETS tab |
| Map PNG import, curve editor | MAP tab |
| Performance test | PRESETS tab, at the bottom (or removed) |
| Keyboard: ← → step frames | ← → now change mode; frames step with `,` `.` |

## 6. Export

One **EXPORT** button for all modes, at the bottom of the panel, opening the export sheet (neofx's
dialog restyled): range (Full / In–Out), size, quality, sound on/off. ASCII adds frame rate
(24/30/60) when there is no video, and **Save picture** (PNG) for a still. neofx's muxer stays (MP4,
H.264 + AAC); neoascii's WebM/Opus fallback comes along for browsers without H.264 or AAC encoders.
The export renders on the preview as it goes (neoascii) with the progress bar as the stop button.

## 7. Phases

1. **Port the ASCII engine** (no UI change yet): modules, analysis, painter; frames from the neofx
   decoder; ASCII as a third value of `settings.mode`; export path; port neoascii's tests
   (determinism, resolution invariance, every slider at both ends, shader uniforms).
2. **Sources**: video + audio together, replacement audio in Time Map / Slit Scan (preview + export).
3. **New UI**: start screen + import sheet, main view layout, drawer panel, bottom tabs, carousel,
   transport row, bubble, keyboard; Time Map / Slit Scan controls moved into tabs.
4. **Cleanup**: remove the old top bar, inspector, view bar; README and plan; full suite + screenshots
   at phone, tablet, desktop.

Each phase is committed and tested on its own.

## 8. Removed

- neoascii: the eye/hide button, the style LCD and its ‹ › arrows, the plus sliding to the side, the
  Esc hide shortcut.
- neofx: the top bar, the right-hand inspector and its section list, the separate preset gallery
  button, the view bar as a strip.

## 9. Open questions

See the chat message that came with this draft; answers will be written back here.
