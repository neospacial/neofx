# neofx

neofx is a video effect app in one standalone HTML file. It has three modes:

- **ASCII** — the styles of [neoascii](https://github.com/neospacial/neoascii): the picture made of characters (Asciify, and four styles that bend it with the sound), and nine styles drawn from the sound alone. It works with a video, an audio file, a picture, or a picture with an audio file.
- **Time Map** — a greyscale map gives each pixel a delay in frames. Black = the current frame, white = the maximum delay.
- **Slit Scan** — a 1 px source line repeats in one direction. Pixels get older as their distance from the line increases.
- **Mosh** (in Time Map and Slit Scan) — the datamosh of [neomosh](https://github.com/neospacial/neomosh) (its H.264 encoder and decoder) combined with the effect: with no I-frames, the motion and the changes (the P-frames) of the video are applied to the picture of the frame before. **Moshed Time Map**: each 16 × 16 block takes the P-frame of its own delayed time. **Mosh trail** (Slit Scan): the P-frames of the video datamosh the trail.

The app uses only browser APIs (WebCodecs, WebGL2, Web Audio, Workers, WebAssembly). It has no libraries and makes no network requests, so it works offline and from GitHub Pages. The export is always an MP4: H.264 video and AAC sound (never WebM or Opus).

> Status: v0.1.0. The engine phases of `neofx-plan-v0.1.0.md` §14 are done; the ASCII mode, the sources (audio files, pictures, replacement audio), the built-in camera and the new layout follow `neofx-plan-ui-rework.md` (phases 1–4 done). The device rows of the performance table are filled in from the in-app test on each device.

## How to use

1. Open `dist/neofx-v0.1.0.min.html` (or `index.html` on GitHub Pages, the same file; `dist/neofx-v0.1.0.html` is the readable build of the same app) in desktop Chrome or Chrome on Android. The start screen is a moving field of characters with a **+** in the middle. It moves at once: the page runs the start field first and loads the rest of the app after the first frame (in steps, so the field does not stop); a click on the **+** while the app loads opens the sheet when it is ready.
2. Touch **+** (later: **OPEN**, at the bottom). A sheet offers **Files** (a video, an audio file or a picture; several at once), **Photos** (on a phone or tablet) and **Camera** (where the browser has one). You can also drop files anywhere on the page. A large file can take some seconds: the preview shows "Opening …" until it is ready.
3. The first file of a page opens in **ASCII**. Change the mode with the **‹ ›** arrows beside the mode name, a swipe on the mode selector, **[** and **]**, or Shift + the scroll wheel. Time Map and Slit Scan need a video (a short message says so).
4. The page is one sheet: the transport is on top, the preview below it is the full width of the window (its height follows the shape of the video), and the settings of the mode are below them (scroll down). The panel is as tall as its controls (it does not scroll by itself: the page does), and its tabs are one row at its top, just under the mode switch (smaller buttons, one row on a phone too): **ASCII**: Presets · Style · Grid · Image (with a video) · Glyph · FX (the colour controls are a section of Style); **Time Map**: Presets · Map · Time · Mix · FX; **Slit Scan**: Presets · Line · Time · Shape · Mix · FX. FX holds Mosh; Mix holds Composite and Look. The sections of a tab are in columns, centred. The **Preview** resolution (of the preview only, not the export) is at the bottom left, beside OPEN. Settings that do not apply are hidden. Double-click (double-tap) a label to reset a setting. On a touch screen, a long press on a slider and then a drag moves the value in fine steps (×0.1).
5. The transport, above the preview: play, step, the timeline (thumbnails; the waveform of the sound below them, or alone for an audio file), **Loop** (on / off), the views, the speaker button (mute; the choice stays in the browser) and the zoom, in one row on a wide window. Tablets put the timeline in its own row on top. Phones too, with mute, play, loop, the time and the zoom below it. Loop and the export always cover the whole video (there are no In / Out ranges). A thin bar at the top of the preview shows the analysis progress.
6. Touch **EXPORT** for the MP4 file (or, for a picture alone, a PNG).

**Sources**: a video (MP4, MOV), an audio file (anything the browser decodes: M4A, WAV, MP3, FLAC, OGG …) and a picture (PNG, JPEG …). Open a video and an audio file together (or the audio file later) and the audio file replaces the sound of the video in the preview and the export, from frame 0: a longer file is cut at the end of the video, a shorter one ends early. A new video replaces the video or picture; a new audio file replaces the audio file. Without a video only ASCII runs: an audio file runs for its length, a picture for 10 s (or for the length of an audio file opened with it).

**Camera**: a live view (front / back switch on a phone, sound on or off). Record and stop; then **Save** downloads the MP4 (H.264 and AAC, encoded and written by the app, so it opens everywhere) and **Use** opens it in the app. No effect runs on the live camera.

**Zoom** (the slider at the right end of the transport; the knob in the middle is 100 %, the width of the window): to the left down to 25 % (the preview is lower, black at the sides, so a tall video fits the window); to the right up to 800 %, with a see-through bubble over the preview: the frame, and a white window on the part in view. Drag the window in the bubble (or touch a place in it) to move the view, and the bar on top of the bubble to move the bubble. A double click or a double tap on the slider goes back to 100 %.

**Views** (transport; not on phones, which show the result): **Result**, **Original**, **Split** (drag the divider: the original on the left, the result on the right), **Map** (the Time Map in grey, or the age of Slit Scan as heat colours).

**Presets** (the Presets tab of each mode): **Randomize all** and **Reset to defaults** (above the Presets heading; Reset keeps the mode), then the presets of the mode in use as cards with thumbnails: 51 for Time Map (36, then Mosh 6 and FX 9 under their headings), 19 for Slit Scan (14, Mosh 2, FX 3), and neoascii's 12 looks for ASCII (the GPU worker draws each look on the frame shown); **Save preset** and **Load preset**. Save writes a `.neofx.json` file (with an image map in it); Load reads one. A video map is stored by its file name: the app asks you to open the file. The last settings also stay in the browser. The **Performance test** is at the bottom of the tab.

**Randomize all** sets safe random values in the sections of the mode; the lock of a section keeps it, the dice of a section changes only that section. Each look has a number (its seed). **Reset to defaults** sets every setting back to its default (the view and the loaded map files stay); it is one undo step. **Undo** / **Redo** (↶ ↷ at the bottom, Ctrl/Cmd+Z, Shift+Ctrl/Cmd+Z) go back and forward through the setting changes; a slider drag is one change.

**Loop pixels** (Time Map and Slit Scan, in the Time tab; it was called Perfect loop): a pixel that would be black at an end of the video shows a frame from the other end instead, so the result loops without a cut. Time Map: near the end, a pixel that needs a frame after the last one shows the frame from the start (frame t + d − length); the Max delay is at most the loop length − 1. Slit Scan: a pixel that needs a frame from before the start shows the frame from the end. Slit Scan: the old part of the trail of the first frames (Sharp and Blend sampling; the history of the analysis pass holds every frame, up to 4096). It works in the preview with **Loop** on and in the export. It is off while Mosh is on. Old saved settings and preset files with Perfect loop on get Loop pixels on.

**Curves** (Map adjust curve, Slit Scan rate curve, decay curve): drag a point; click on the line to add one; double-click (or long press) a point to remove it; or use a preset (Linear, Ease in, Ease out, S-curve, Step).

Keyboard (desktop): Space play/pause; ← / → one frame; Shift+← / → 10 frames; Home / End; J play backward, K stop, L play; **[** / **]** the mode before / after; hold \ to show the original; Ctrl/Cmd+Z undo, Shift+Ctrl/Cmd+Z redo; Ctrl/Cmd+E export.

While a slider moves, the preview shows the newest value: settings changes that come faster than the GPU renders are joined (the ones between are not rendered).

The frame store is a ring of past frames on the GPU (YUV 4:2:0, 1.5 bytes for each pixel). Its size is the smallest of: the GPU limit of texture layers, the memory budget divided by the size of one frame, and 1000 frames; the **Max delay** slider goes up to what the store of the device holds (with Mosh: any frame), and never past the length of the video. The budget starts at 1 GB on desktop and 384 MB on Android, and halves when the GPU cannot allocate it. **Preview** (the last tab) sets the working resolution of the preview (short side: 360, 540, 720, 1080, or Source). The preview drops frames when the device is too slow; the export never does. Each video is analysed once, when it opens.

## ASCII

The styles come unchanged from neoascii 1.2.3 (the engine is `src/ascii/neoascii.js`). **Asciify** needs a video (or a picture); Band curtain, Tear, Relief and Tube skin bend the picture with the sound; Bars, Spectrogram, Rings, Rain, Orbit, Audio land, Skyline, Audio tunnel and Audio tube are drawn from the sound alone. The style list shows only the styles the open sources allow. The tabs: Presets, Style (the style, its own settings and the colours), Grid, Image (with a picture), Glyph and FX. The sound is analysed once (bands and peaks), so every frame is the same at the same time, however it was reached (a seek, a step or playback), and the grid is the same at every preview size. ASCII is drawn in the GPU worker like the other modes (neoascii's WebGL painter, on the engine's context): the page stays free while it plays, and the **Preview** resolution sets its size. **Original** and **Split** show the source video or the still, as in the other modes (an audio file alone has no view switch; Map is Time Map's). The FX tab also has **Echo** and **Motion smear** (with a video), as in Time Map and Slit Scan. **Save picture** (the export sheet, with a picture alone) saves the frame at the playhead as a PNG at the picture's size.

## Mode 1 — Time Map

A greyscale map gives each pixel a delay d. Black = the current frame. White = the Max delay. The delay looks ahead: each pixel shows the frame t + d of the source at the same position, so frame 0 already uses frames 0 to Max delay and no pixel is ever before the start. Near the end, a pixel whose frame t + d is after the last frame is black (with **Loop pixels**: the frame from the start of the video). The player keeps frames t to t + Max delay in the frame store, so it decodes ahead of the playhead. With the Motion map, the store also keeps the frames before t that the map reads, so at the store limit the largest delay is a few frames less.

| Setting | Values | Default |
|---|---|---|
| Max delay (white) | 0 … N − 1 frames (N: the buffer of the status bar) | 30 |
| Delay steps | 1 … 64 (1 = smooth: no steps; older settings with 0 open as 1) | 1 |
| Frame blend | On / Off. On: a delay between two frames mixes them (no steps on smooth gradients) | On |
| Map source | Built-in / Image / Video | Built-in: Linear |

**Built-in maps** (each with its own parameters; the grid in the inspector shows a thumbnail of each one): Linear, Mirrored, Radial, Angular, Spiral, Diamond / Box, Four corners, Stripes, Sine waves, Rings, Checkerboard, Value noise (fBm), Ridged noise, Cellular (Worley), Voronoi cells, Random blocks, Random rows / columns, Bayer dither, Hexagons (random, or by the distance from each centre), Triangles, Bricks (the mortar is 0), Zigzag / chevron, Star / flower, Polar grid (rings × spokes), Plasma, Warped noise (flowing marble), Truchet (random quarter circles), Video luminance (the luma of the current frame: bright = old), Motion (the change between frames: moving areas = old), and Video edges (the edges of the current frame: edges = old). 30 in all.

**Image map** (PNG, JPEG, WebP) and **video map** (MP4, MOV): converted to luma (BT.709). Fit: **Fill** (cover and crop), **Fit** (contain; the empty area has the Outside value), **Stretch**. Transform: position, scale, rotation, flip. A video map is frame-locked: map frame = source frame × Speed + Offset, with **Loop**, **Hold last**, or **Ping-pong** at the end. It is decoded once when you open it (at most 540 px on the short side, 256 MB).

**Map adjust** (all sources, in this order): offset and tile (repeat or mirror) → blur → levels (black and white point) → gamma and contrast → curve (Linear, Ease in, Ease out, S, Step) → posterize → invert.

**Map animation** (built-in maps): Phase speed (the map moves in its direction; ramps repeat), Rotation speed (°/frame), Pulse (scale: amount and period), New seed every k frames.

## Mode 2 — Slit Scan

A 1 px source line repeats in one direction, perpendicular to the line. With **Time On**, each pixel gets older as its distance from the line increases: the trail shows the past of the line. With **Time Off**, the current line repeats (a static smear). Pixels on the other side of the line show the original video.

Drag the line on the preview: the centre point moves it, the round handle turns it (Shift, or the **Snap 15°** button on touch screens: steps of 15°), the arrow flips the scan direction.

| Setting | Values | Default |
|---|---|---|
| Line x, y | 0–1 (a point on the line) | 0.5, 0.5 |
| Line angle | 0–360° (90° = vertical) | 90° (the scan goes to the right) |
| Flip direction | On / Off | Off |
| Slit width | 1–16 px (the average across the line) | 1 |
| Time | On / Off | On |
| Rate type | Constant, Accelerate, Decelerate, Exponential, Curve | Constant |
| Rate | 0.05–32 px/frame | 1 |
| Rate at Max age | for the types that are not Constant | 4 |
| Max age | 1 … the history length (frames) | 600 |
| Sampling | Sharp (nearest frame) / Blend (mix 2 frames) | Sharp |

**Trail shape** (its own section; the trail is drawn in another shape, the analysis does not run again):

| Setting | Values | Default |
|---|---|---|
| Twist | −720 … 720° at the distance of the frame diagonal: the trail turns about the source point, more with the distance | 0 |
| Drift | −2 … 2 px along the line for each px of distance: the trail moves to the side | 0 |
| Spread | −0.9 … 4: the trail gets wider (or narrower) with the distance | 0 |
| Wave | 0 … 300 px, with a Wave length (px) and a Wave speed (px/frame: the wave moves away from the line) | 0 |

The presets **Twisted scan** and **Wavy ribbon** use them.

The age at a distance s is A(s), the inverse of S(a) = ∫ rate. The trail needs the line of every frame of the video. The **analysis pass** decodes the full video in the background for that, once for each video. When the frame store can hold every frame of the video (the status bar shows its size), the pass runs as soon as the file opens, in either mode, and keeps the frames there, and each later line, preset or mode change makes its history from the frames on the GPU at once, with no new pass. A video longer than the store needs a pass for each new line; a return to a line that had one (a preset you used before) takes its history from a cache of the last lines (up to a quarter of the store budget, 96 MB at most). The history is one row for each frame, up to 4096 frames; the status bar shows "Analysis N %". Until the pass ends, the trail uses the rows that are there (the frames in the frame store at once); the other rows are black. An export keeps the history of the line (it is put back after the export, with no new pass). A new Preview resolution needs a new pass at that size. The **Map** view shows the age as heat colours.

## Mosh (Time Map and Slit Scan)

The datamosh of [neomosh](https://github.com/neospacial/neomosh) as a part of the two modes (the Mosh section; on a phone, the Time tab). A video is coded as I-frames (whole pictures) and P-frames (the changes from the frame before: a motion vector for each 16 × 16 block, and the corrections). A datamosh leaves out the I-frames, so the P-frames of one picture are applied to another: the motion drags the old picture along.

The first time Mosh is on, a **mosh analysis** pass encodes the video once with the neomosh H.264 encoder at the **Mosh size** (the status bar shows "Mosh analysis N %"; the mosh works on the frames that are done while it runs). A new Mosh size or encoder look (QP, search range, motion, skip bias, heal, denoise) encodes it again; the other settings do not.

**Moshed Time Map** (Mosh in the Time Map): each 16 × 16 block of the picture takes the P-frame of its own time t + d (the map at the block centre; a block past the last frame is black) and applies it to the picture of the frame before, with no I-frame. With one delay everywhere this is the plain Time Map (the delayed video). Where the delay changes across the picture, the motion drags the picture of one time into the blocks of another: the mosh. So the effect depends on the map and on the motion of the video: a radial map on a panning shot moshes much more than stripes along the direction of the pan. A block whose time is before the second frame of the video shows the plain Time Map (black, then the first frame). Loop pixels is off while Mosh is on.

**Max delay with Mosh** goes up to the length of the video (in the preview and in the export), past the frame buffer: the moshed blocks take the P-frames of the mosh analysis, which has every frame. The buffer is only for the plain Time Map: Refresh, the first frames after a seek, and the blocks whose time is before the start of the video use it with the largest delay it holds. When Mosh goes off, the Max delay goes back to the buffer limit.

**Mosh trail** (Mosh in the Slit Scan, with Time On): each frame, the P-frame of the video is applied to the slit scan of the frame before (the whole picture is the reference), then the trail moves on by one frame (with the rate and the trail shape) and the new line goes in. The trail is datamoshed by the motion of the video; on a still video it is the plain trail. A strong twist turns parts of the trail from outside the picture into it: the moshed picture has no pixels there (the edge repeats).

| Setting | Values | Default |
|---|---|---|
| Mosh | On / Off (Time Map: Mosh; Slit Scan: Mosh trail) | Off |
| Mosh size | 360, 480, 720, 1080 (the short side of the mosh picture; never above the video; blocks of 16 px at this size) | 480 |
| Refresh | 0 – 0.5: the share of the plain effect that comes back each frame (0: the mosh never clears) | 0.03 |
| Quality (QP) | 16 – 44. High = coarse blocks | 30 |
| Search range | ±8, ±16, ±32, ±64. Larger = longer smears with fast motion | ±32 |
| Motion | Full, Half, Quarter. Full = blocky steps; Quarter = a smooth smear | Quarter |
| Skip bias | 0 – 100. High = more old pixels stay | 50 |
| Heal | Off, Low, High (some blocks are new pictures: a partial mosh) | Low |
| Denoise | Off, Low, High | Low |

The composite and the look (tint, brightness) apply on top. **Default look** sets the encoder look back. The 8 presets of the **Mosh** group set the map, the delay, the Refresh and the look, but not the encoder look or the Mosh size: a preset never encodes the video again. Each finished encode is kept (up to 96 MB of packets), so a return to an encoder look you used before needs no new pass either.

The moshed picture depends on all the frames before it, so the frames are made in order: in playback and in the export one after the other (the export starts at the first frame of its range); while they are made, the picture is saved every 30 frames (checkpoints, compressed without loss, up to 48 MB; over that, every other one goes and the spacing doubles, frame 0 stays). A seek or a step back restores the nearest checkpoint before the frame and makes the frames from there: exactly the picture of the playback from frame 0 (the same bytes). Before the first checkpoints (a new setting that changes the picture drops them), or when the frame store does not hold the history of those frames, a seek starts from the plain effect 30 frames before instead (very near, not the same). The mosh is made on the CPU (the WebAssembly codec in the GPU worker), about 4 ms for each frame at 480p for the blocks. The mosh analysis also parses each P-frame into block records once (stored sparse, about 37 KB a frame at 480p; up to 128 MB are kept; when that is full, the records the current frame reads stay, up to 384 MB, and the oldest records outside the delay window go first), so a large Max delay does not slow the preview down; with Refresh, or for the Mosh trail, the GPU picture is read back each frame.

Old saved settings and preset files of the removed Datamosh mode open as the Time Map with Mosh on and their look.

The subject cutout (and with it the Subject edge source, the Subject mask and Subject distance maps, and the Mask view) was removed. Old settings and preset files load without it: a subject map becomes Radial, the Mask view the Result, the edge source the line.

## FX: Echo, Motion smear, Difference, RGB time split (Time Map and Slit Scan)

The **FX** tab holds Mosh and these sub-modes. They work together, in this order: the mode (with RGB split), then Difference, then Motion smear, then Echo.

- **Echo**: each frame mixes in the last output, zoomed, turned and moved (Zoom, Rotate, Move x / y, each frame). **Mix** gives tunnels and video feedback; **Lighten** with zoom 1 gives light trails (bright moving things leave streaks; still areas stay sharp); **Darken** gives dark trails. **Amount**: how much of the last output stays (up to 0.97). Echo depends on the frames before: a seek (or a new setting) runs in from the frames before, as many as make the older frames add less than 1/512 (Amount 0.6: 13 frames; 0.8: 28), so the picture is the one of playing in order. The preview runs in at most 60 frames (Amount over 0.9 is close, not exact, after a seek); playback and the export are exact.
- **Motion smear**: the picture is dragged along the motion of the video: moving things stretch and streak. **Length**: how far (× the motion of one frame); **Amount**: how long the smear stays; **Smoothing**: the motion is measured in 16 × 16 blocks (the motion vectors of the mosh analysis), averaged over this many blocks so the smear is soft. The first use on a video starts the mosh analysis (also with Mosh off; the bar on the preview); the smear starts when it is done. A seek runs in like Echo.
- **Difference**: the result against the frame of now. **Grey**: still areas are flat grey, changes lighter or darker; **Glow**: still areas black, changes bright. In Time Map this is motion extraction, with the delays of the map; in Slit Scan only the parts the scan changed show. **Gain**, **Colour** (off: luma only).
- **RGB time split**: red, green and blue from different times. **Add**: red delay + Frames, blue delay − Frames; **Scale**: red delay × (1 + Amount), blue × (1 − Amount) (each within 0 – Max delay; in Slit Scan on the age of the trail). Off while Mosh is on.

Randomize switches these on only now and then.

**Sound** (the last section of FX): up to 4 links. Each moves a slider with the sound of the source (the video's own track or an audio file; the same analysis as ASCII): **Sound** (Level, Bass, Mid, High, Beat) → **Moves** (a slider of the mode: Max delay, Delay steps, the map's own sliders and adjustments, Spatial offset; in Slit Scan the warp, Max age and Age brightness; the Echo, Smear, Difference and RGB split sliders; Opacity) × **Amount** (−1 to 1 of the slider's range), **Smoothing**. The value of a frame depends on its time only, so playback, seeks and the export agree. Not the Slit Scan line or the mosh look (they need a new analysis). With no sound the links do nothing. The presets of the **FX** group use the sub-modes (Light trails, Feedback tunnel, Motion extraction, Chroma time, Motion streaks, Beat tunnel …).

## Composite and Look

**Effect composite**: **Replace** (default) shows the effect as it is; pixels with no frame (Time Map: past the end; Slit Scan: before the start) are black. **Blend** puts the effect on the original video with a blend mode and an alpha; those pixels are transparent (the original shows).

| Setting | Values | Default |
|---|---|---|
| Blend mode | Normal, Add, Screen, Lighten, Color dodge, Overlay, Soft light, Hard light, Multiply, Darken, Color burn, Subtract, Difference, Exclusion, Divide, Hue, Saturation, Color, Luminosity (W3C formulas) | Normal |
| Opacity | 0–100 % | 100 % |
| Age decay | Full, Linear, Exponential (half-life), Curve | Full |
| Decay length / Half-life | frames (0 = the Max age) | 0 |
| Linear blend | On / Off (blend in linear light) | Off |
| Age tint | Off / a ramp of 2–4 colours from new to old, with an amount | Off |
| Age brightness | the brightness multiplier at the Max age, 0–2 | 1 |
| Spatial offset (Mode 1 only) | 0–64 px and an angle: each delayed pixel also moves by map value × offset | 0 |

The age of a pixel is its delay in frames (Mode 1) or A(s) (Mode 2). Blend mode, opacity, and decay apply with Blend; tint and brightness apply in both.

The view switch above the preview shows **Result**, **Original** (the source frame), or **Map** (the map in grey). Double-click a setting label to reset it.

## Export

Touch **EXPORT** (or Ctrl/Cmd+E). One sheet for every mode; a line at the bottom names the file you will get (for example "MP4 · H.264 1280×720 · 30 fps · 90 frames · AAC sound (copied)"). The export renders each frame at full quality (not the preview resolution) and encodes it with the H.264 encoder of the browser (WebCodecs). The frame times are the times of the source, so a variable frame rate and the sound sync stay.

| Setting | Values | Default |
|---|---|---|
| Resolution | Source, 2160, 1440, 1080, 720, 540 (short side; never above the source) | Source |
| Quality | Low, Medium, High (≈ 0.12 bit for each pixel for each frame), Very high, or a bitrate (Mbit/s) | High |
| Keyframe interval | 1 … 10 s | 2 s |
| Frame rate | 24, 30, 60 fps (ASCII without a video only; with a video: the frame times of the video) | 30 |
| Sound | the sound in use / None | the sound in use |
| Encoder | Prefer hardware / Prefer software | Prefer hardware |
| File name | text | `<source name>-neofx.mp4` |

**Sound**: always AAC. AAC is copied without a new encode: the video's own AAC track, or an AAC audio file (M4A / MP4, whole packets, with an edit list for the exact start). Any other sound is encoded to AAC: an audio file in another format, and a video whose own track is Opus. The encoder is the browser's (WebCodecs `AudioEncoder`) where it has one, else the app's own AAC encoder (`src/audio/aac.js`; Chrome on Linux has no AAC encoder).

The app probes the video encoder (H.264 High, then Main, then Baseline, at the level for the size and frame rate). When the size is not supported, it uses a lower one. Time Map: the frame store is made again at the export resolution; when the Max delay does not fit in it, the sheet tells you to choose a lower resolution. Slit Scan: the analysis pass runs again at the export resolution (the trail of the preview is kept and put back after). ASCII needs no frame store. The progress shows frames, fps, and the time left; **Cancel** stops the export and frees the memory. A file larger than 1 GB (or 256 MB on a device with little memory) is written to the browser storage (Origin Private File System) before the download. Where the browser can share files (for example on a phone), a **Share** button shows next to **Download**. The sound is read into memory during the export, so the finished file is all in memory: **Download** and **Share** do not read the source file again (on Android a picked file is read through a slow content provider). Until the first frame is encoded, the progress shows a moving bar (Preparing). **Esc** while the export runs is the same as **Cancel**. The file in the browser storage is removed when the sheet closes; a file that stayed there (the page was closed first) is removed at the next start of the app. While an export runs or a dialog is open, the keyboard shortcuts of the player are off.

**Sound of the preview**: the sound of the video is decoded with the WebCodecs `AudioDecoder` while the video plays (about 1.5 s ahead, read from the file in parts: a large file is not loaded) and played with Web Audio on the clock of the video, with the output latency of the device taken into account. At the start of a playback, the first part of the sound as long as that latency (some 10 ms) is cut, because the first picture shows at once. A separate audio file is decoded once when it opens and played the same way. There is sound only in normal playback (not in a seek, a step, or the reverse play, J). When the device is too slow and the preview drops frames, the sound keeps its speed: the pictures skip, the sound does not.

## Browser support

Main targets: desktop Chrome and Chrome on Android. Other browsers with WebCodecs and WebGL2 must also work. Safari on iPad / iPhone (and Opera or Chrome on iOS, which use the same engine): the app and the export work. The frame store budget there is 256 MB (iPadOS gives a Mac user agent: a Mac with touch points counts as an iPad), because the GPU memory counts in the memory limit of the tab. The pickers allow several files, so the iOS photo picker shows an **Add** button (the first video or picture and the first audio file are used); on a touch device a loading wheel shows under the plus from the moment the picker opens, because iOS copies (and can convert) a video from Photos before the page gets it; a touch anywhere cancels the wait. Back on the start screen the orb starts again from its first look. On iOS the GPU work runs on the main thread (not in a worker with OffscreenCanvas: the page flashed there), and playback pauses while the tab is in the background. Also on iOS: the export matches each encoded frame to its source frame by the nearest time (Safari gives the encoded frames slightly different times), and it stops with a message, not a broken file, if a frame time is not known. At start, the app checks WebGL2, `VideoDecoder`, `VideoEncoder` and `OffscreenCanvas` without making a WebGL context on the page (a context is slow to make); the GPU engine reports the WebGL2 details (float render targets, limits). When the GPU worker cannot draw (an `OffscreenCanvas` without WebGL2), the GPU work runs on the main thread (open the page with `?gpu=main` to test this).

Input: video in MP4 and MOV only (not fragmented; WebM is not opened); audio files the browser decodes; pictures. Output: MP4, H.264 (WebCodecs `VideoEncoder`; without it, the preview works and Export is off) with AAC sound.

## GPU resets

A browser can take the GPU context back (most often when the device is short of memory, or for a tab that was in the background on iOS). The app then makes a new GPU context by itself and puts back the edit: the frame store (with half of the memory budget, so a reset for memory is less likely again), the settings, the image or video map, the mosh analysis, and the frame on the preview. A message says so. An export that the reset stops ends with a clear error (start it again, at a lower resolution). After three resets in two minutes, the message advises a lower Preview resolution or a shorter Max delay. When the tab comes back from the background, the app checks the GPU and draws the frame again.

## Performance (device tests, plan §13.4)

**Performance test…** (the bottom of the Presets tab, with a video open) plays the video for a few seconds in each mode at 540p, exports up to 150 frames at 1080p (the file is not kept), reads the frame buffer limit, and gives the result as text (with **Copy**). Use a 1080p (or larger) video, so that 540p and 1080p are real sizes.

| Device | Browser | Preview 540p, Time Map | Preview 540p, Slit Scan | Export 1080p | Buffer 540p / 1080p |
|---|---|---|---|---|---|
| Test container (4 CPU threads, no GPU: SwiftShader software rendering, software H.264) | Headless Chrome 153 | 9.2 fps | 4.8 fps | 1.8 fps | 1000 / 345 frames |
| Desktop (Windows or macOS) | Chrome | (run the test) | | | |
| Android phone (mid-range) | Chrome | (run the test) | | | |
| iPad | Safari | (run the test) | | | |

The container row is a floor, not a target: it has no GPU, so every shader and the H.264 encoder run on the CPU. The source was a 1920×1080, 30 fps, 10 s test pattern (H.264 High). Real devices with a GPU and a hardware encoder are many times faster; their rows come from the in-app test.

## Known limits

- Fragmented MP4 files are not supported.
- Mosh: the blocks are 16 × 16 px of the Mosh size (the delay of a block is the map at its centre). The moshed picture is made in order from frame to frame: a seek is exact from a checkpoint (every 30 frames, saved while the frames are made in order); with no checkpoint before the frame yet, or no store history for it, it starts 30 frames before (nearly, not exactly, the picture of the playback). Loop pixels is off while Mosh is on. The Mosh trail needs Time On.
- HDR input (for example HLG from a phone) is shown and exported as SDR with the colour conversion of the browser.
- The sound of the preview plays AAC (`mp4a`) and Opus tracks; the export copies AAC and encodes Opus to AAC.
- The export does not play on the preview while it renders (planned in `neofx-plan-ui-rework.md` §6).
- Open-GOP files (keyframes that are not IDR) seek more slowly: Chrome's decoder must start at an IDR frame.
- The slit history holds at most 4096 frames (and the GPU texture size limit). In a longer video, a seek far back shows black trails until the frames play again.
- Undo covers the settings, not the custom map files.
- A GPU reset during an export stops the export (the preview is restored; start the export again).
- A video map keeps at most 256 MB of frames; a longer map video holds its last frame that fits.
- Without float render targets, the map has 8-bit precision: with a long Max delay, the delays have steps of Max delay / 255 frames.
- The frame store keeps 8-bit YUV 4:2:0 (BT.709, full range): a small colour change is possible on fine colour edges.
- The edit list start is used; an edit list with more than one segment is read as one segment.

## Development

Requires Node.js 20 or later. The build minifies with terser (a development dependency: run `npm install` once). The tests also use FFmpeg/ffprobe (with libx264) and Playwright with Chromium; the tests that need them are skipped when they are not installed.

```bash
npm install
```

```bash
node tools/build.mjs
```

```bash
node tests/run.mjs
```

```bash
node tests/run.mjs playback
```

```bash
NEOFX_PAGE=full node tests/run.mjs
```

```bash
node tools/make-fixtures.mjs
```

The browser tests open the minified page; with `NEOFX_PAGE=full` they open the readable one. `node tools/make-fixtures.mjs` writes the test videos (plan §13.1) to `samples/`. The tests make their own copy in `tests/out/fixtures/`. The frame-number video shows its frame number + 1 as a 16-bit block code (0 = black); `readCode` in `tools/make-fixtures.mjs` reads it back.

`tools/build.mjs` inlines all sources into two files: `dist/neofx-v<version>.html` (readable, with the comments) and `dist/neofx-v<version>.min.html` (minified with terser; the CSS, HTML and shaders without comments), and copies the minified one to `index.html`. Each module is in the page once: a table of functions, which the page calls for its own modules, and from whose source text each worker is made when the page starts (the codec and the GPU engine are used by the page and by workers). The codec's WebAssembly is stored compressed (deflate-raw) and inflated before it is compiled. Template markers: `<!--@css:path-->`, `<!--@js:path-->`, `<!--@modules:a,b-->`, `"@WORKER:a,b"`, `"@GLSL:path"`, `@VERSION@`.

| Folder | Content |
|---|---|
| `src/app/` | the page, styles, `boot.js` (runs first: the start field; the build runs the other modules after the first frame), platform checks, `settings.js`, `player.js` (seek, playback clock, store mirror), `gpu-client.js`, `analysis.js` (Mode 2 analysis pass), `export.js` (the export), `preview.js`, `history.js` (undo), `random.js`, `presets.js`, `sources.js` (audio files, pictures, the export sound), `audio.js` (the preview sound), `camera.js` (the built-in camera), `ui/` (timeline, inspector, widgets, curve editor, layout, `shell.js` (the sheet, the mode carousel, the bubble), `idle.js` (the start screen field, from neoascii), line handles, export dialog) |
| `src/gpu/` | `engine.js` (WebGL2: frame store, upload, Time Map render, compositor), `blend.js` (blend modes), `asciifx.js` (ASCII in the engine), `post.js` (the FX stage), `sound.js` (sound links), `slit.js` (slit history, analysis rows, Mode 2 render), `mapgen.js` (map: generate, blur, adjust, thumbnails), `gl.js`, `store.js` (sizes, budget), `gpu-worker.js`, `glsl/` |
| `src/modes/` | `slit.js` (Mode 2: rate types, S and A, line geometry) |
| `src/maps/` | `builtin.js` (the map list and parameters), `curve.js` (monotone curves), `mapsource.js` (image and video maps) |
| `src/mosh/` | Mosh: `codec/` (the H.264 subset of neomosh: encoder, decoder, the WebAssembly kernels as base64; copies, change them in neomosh), `splice.js` (P-frames parsed into block records, and pictures made from the blocks of different P-frames), `mosh-worker.js` (the encoder of the mosh analysis), `look.js` (the mosh settings and size). `src/gpu/moshfx.js` is the mosh in the engine, `src/app/moshpass.js` the analysis pass |
| `src/ascii/` | the ASCII mode: `neoascii.js` (neoascii's engine; changed only to run in a worker and draw into the engine's targets), `ascii.js` (the mode: styles for the sources, values, frames), `controls.js` (the tabs), `source.js` (the sound analysis, frame samples) |
| `src/audio/` | `aac.js` (AAC encoder and decoder, M4A reader and writer) |
| `src/io/` | `demux.js` (MP4/MOV reader), `mp4.js` (MP4 muxer), `timeline.js` (frame order, seek plan), `decode-worker.js`, `clock-worker.js` (the frame clock of a source with no video), `encode-worker.js`, `encoder-config.js` (H.264 level, codecs, export sizes) |
| `tools/` | `build.mjs`, `make-fixtures.mjs` |
| `tests/` | Node tests, FFmpeg checks, Playwright tests |

The MP4 reader, the muxer, the build tool, and the test runner come from [neomosh](https://github.com/neospacial/neomosh).
