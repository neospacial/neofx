# neofx — Sub-modes: Echo, Motion smear, Difference, RGB time split, Sound, more maps (plan, draft 1)

Status: **agreed** (answers in §10). Built: the panel changes, Echo, Difference, RGB time split, Motion smear, Sound links (Time Map and Slit Scan), the 10 new maps, 20 new presets (a new FX group). ASCII in the GPU worker, with Echo and Motion smear (§11).

## 1. Goal

Add new looks without new modes. The app keeps three modes (ASCII, Time Map, Slit Scan); every
item here is a **sub-mode**: an option inside a mode, like Mosh.

| Sub-mode | Time Map | Slit Scan | ASCII |
|---|---|---|---|
| Echo (Mix / Lighten / Darken) | yes | yes | yes |
| Motion smear | yes | yes | yes (§10, question 1) |
| Difference | yes | yes | no |
| RGB time split | yes | yes | no (ASCII has its own colour split, FX tab) |
| Sound-driven controls | yes | yes | no (its sound styles and beat pulse already react) |
| More built-in maps | yes | — | — |

Mosh stays where it is (Time Map and Slit Scan). All sub-modes work with Mosh on, except RGB time
split (§5.3).

Target size: about 20–30 KB more in the minified page (504 KB now).

## 2. Where they go in the pipeline

Today each mode draws straight to the preview canvas. New order, for each frame:

1. **The mode** draws its result (Time Map or Slit Scan, with Mosh and RGB time split inside it).
2. **Difference** compares that result with the current source frame (§5.1).
3. **Motion smear** drags the picture along the motion of the video (§4).
4. **Echo** mixes in the previous output (§3).
5. **The view** (Result / Original / Split / Map) and the canvas.

The mode draws into a texture (not the canvas) only when one of steps 2–4 is on: with them all off,
the render is the same as today, at the same cost.

Difference before Echo makes glowing trails of motion; Smear before Echo makes the smear build up.
The order is fixed (no reordering UI).

**ASCII:** its picture is a 2D canvas of its own, not the GPU engine. The user decided to rebuild ASCII
on the GPU after the sub-modes (§10); Echo and Motion smear come to ASCII then, on the GPU path (no
2D-canvas Echo now).

## 3. Echo (video feedback, light trails)

Each output frame = the mode's result mixed with the previous output, transformed.

| Control | Range | Default |
|---|---|---|
| Echo | on / off | off |
| Blend | Mix / Lighten / Darken | Mix |
| Amount (how much of the last output stays) | 0–0.97 | 0.6 |
| Zoom | 0.8–1.25 | 1.02 |
| Rotate | −10° to 10° per frame | 0 |
| Move x / y | −20 to 20 px per frame | 0 |

- **Mix:** out = mix(result, prev', amount). Tunnels, spirals and feedback when zoomed or rotated.
- **Lighten:** out = max(result, prev' × amount). With zoom 1 and rotate 0 this is the **light
  trails** (long exposure) look: bright moving things leave streaks; still areas stay sharp.
- **Darken:** out = min(result, prev' fading toward white). Dark trails.
- prev' = the previous output sampled through the zoom / rotate / offset (around the centre).

GPU: two canvas-size RGBA16F textures (swapped each frame): 2 × 16 MB at 1080p. A frame costs one
more full-screen pass.

### 3.1 Seek and step back

Echo depends on all earlier frames, like Mosh. Because Amount < 1, a frame k steps back adds at
most amount^k to the picture; after k = ceil(log(1/512) / log(amount)) frames, it changes no 8-bit
value. So a seek **runs in** from k frames before the target (the mode's result for each), and the
picture is the same as playing in order, to the 8-bit value.

- Amount 0.6: 13 frames. 0.9: 60. 0.97 (the maximum): 205.
- Run-in longer than 60 frames: the preview runs in 60 only (an exact picture would make seeks
  slow); playback and the export are exact. The plan notes this.
- The run-in needs the source frames in the frame store; the store already holds Max delay frames
  of history. Without them, it runs in from what the store has.
- Playing forward (the next frame): no run-in.
- The export renders from its first frame in order: exact, no run-in needed, except a range that
  starts mid-video, which runs in like a seek.

No checkpoints (unlike Mosh): the run-in is a few renders, and it is exact.

## 4. Motion smear

The picture is dragged along the motion of the video: things stretch and streak behind themselves.

- The motion: the mosh analysis's motion vectors (one per 16 × 16 block, from the P-frames), as a
  small vector texture (width/16 × height/16), smoothed (a blur of 1–2 blocks) so the smear is
  soft, not blocky.
- Each frame: out = mix(result, prev sampled at (pixel − vector × length), amount). It builds up
  over frames, along the path of the motion.
- It needs the mosh analysis, also when Mosh is off. The first use of Smear on a video starts that
  analysis (the same pass as Mosh: once per video and mosh size; 300 frames of 720p take about 5 s).
  Until it is done, the smear is off and the analysis bar shows progress.
- Seek: the same run-in as Echo (§3.1), with the same rule.

| Control | Range | Default |
|---|---|---|
| Motion smear | on / off | off |
| Length | 0–8 (× the motion of one frame) | 2 |
| Amount (how much of the last output stays) | 0–0.97 | 0.7 |
| Smoothing | 0–3 blocks | 1 |

It looks soft (smoothed, like the per-pixel mosh test the user did not like for Mosh). Here soft is
the intended look.

## 5. Time Map and Slit Scan sub-modes

### 5.1 Difference (motion extraction)

Show how the mode's result differs from the current source frame.

| Control | Range | Default |
|---|---|---|
| Difference | on / off | off |
| Style | Grey (signed: 0.5 + (now − result) / 2) / Glow (absolute, on black) | Grey |
| Gain | 1–8 | 2 |
| Colour | on / off (off: luma only) | on |

- **Time Map:** the classic motion-extraction look (still areas flat grey, only movement shows),
  and with a map the delay changes across the picture.
- **Slit Scan:** only the parts the scan changed show.
- In the GPU: a few lines at the end of timemap.frag and slitscan.frag (the current frame is in the
  store), not a pass of its own.

### 5.2 RGB time split

Red, green and blue each come from a different time.

- **Time Map:** a channel spread s (frames): red uses delay + s, green the delay, blue delay − s
  (each clamped to 0 – Max delay). Three store samples where there is one now. Option: Spread
  mode **Add** (frames, as above) or **Scale** (red × (1 + s), blue × (1 − s)).
- **Slit Scan:** the same on the age of each pixel (Time On), or an offset of the line for each
  channel (Time Off).
- The store holds Y and Cb/Cr: each channel's sample is converted to RGB and only its own channel
  is kept.

| Control | Range | Default |
|---|---|---|
| RGB split | on / off | off |
| Spread | 0–60 frames (Add) or 0–1 (Scale) | 4 / 0.2 |
| Mode | Add / Scale | Add |

### 5.3 With Mosh

- Difference, Echo and Smear: work on the moshed result.
- RGB split: **off while Mosh is on** (the moshed picture is one picture, built in order; three
  moshed pictures would triple the mosh cost). The control shows as disabled with a note.

## 6. Sound-driven controls

The sound analysis that ASCII already does (level, bass, mid, high, beat, beat envelope; once per
audio source, about 1.2 s for 3 minutes) drives the sliders of Time Map and Slit Scan.

- **Links:** up to 4. Each: Source (Level / Bass / Mid / High / Beat) → Target (a slider) ×
  Amount (−1 to 1 of the slider's range), Smoothing (0–1).
- The value of a target at frame t = its setting + amount × range × source(t). The source is
  looked up at the frame's time, so playback, seeks and the export give the same picture.
- As built: the main thread sends the sound table and the frame times to the engine once (a new
  source, a new analysis, a GPU restart); the engine applies the links to its settings for each
  frame it draws (`gpu/sound.js`), so there is no message per frame, no undo step, no redraw of the
  panel. The frames the engine keeps (the Echo history, the mosh state) are keyed by the settings
  without the links. The smoothing is a one-pole filter along the whole table (0–0.95): the value at
  a row depends on the rows before it only. A link up to Max delay keeps the frames of the highest
  value it can reach.
- **Allowed targets:** only sliders that change the render, not the analysis:
  - Time Map: Max delay (within the store), Delay steps, the map's own sliders (phase, angle,
    position, scale ...), Map adjustments (black / white / gamma / contrast / offset), Opacity,
    Offset.
  - Slit Scan: Warp (twist, drift, spread, wave), Opacity, Age brightness, and Max age.
  - Echo, Smear, Difference and RGB split sliders.
  - Not: the Slit Scan line position and angle (they need a new analysis pass of the video), the
    mosh size and look (a new mosh analysis).
- Needs sound: the video's own track or a replacement audio file. With no sound, the section says
  so and the links do nothing.
- A small meter beside each link shows the source moving. (Not built: it would need a redraw of the
  panel during playback.)

## 7. More built-in maps

There are 20 now (Linear, Mirrored, Radial, Angular, Spiral, Box, Four corners, Stripes, Sine
waves, Rings, Checkerboard, Value noise, Ridged noise, Cellular, Voronoi, Random blocks, Random rows,
Bayer, Video luminance, Motion). New, each a few lines in mapgen.frag:

| Map | Params |
|---|---|
| Hexagons (each cell one value, random or by distance) | Scale, Seed, Fill (random / centre distance) |
| Triangles | Scale, Seed |
| Bricks | Width, Height, Mortar, Seed |
| Zigzag / chevron | Count, Angle, Sharpness |
| Star / flower (radial with angular waves) | Centre, Points, Depth, Rotation |
| Polar grid (rings × spokes, checker) | Centre, Rings, Spokes |
| Plasma (summed sines) | Scale, Complexity, Seed |
| Warped noise (noise pushed by noise: flowing marble) | Scale, Warp, Seed |
| Truchet (random quarter-circle tiles: maze-like curves) | Cells, Seed |
| Video edges (the edges of the current frame, like Video luminance) | Strength, Smooth |

They all work with the map adjustments and the animation (phase, rotation, pulse, seed change).
Each gets a thumbnail like the others.

## 8. UI

- Time Map and Slit Scan get one new tab, **FX**: sections Echo, Motion smear, Difference, RGB
  split, Sound. Each section has its on/off switch in its title, the dice and the lock like the
  other sections.
- ASCII: Echo (and Smear, §10) as a section in its own FX tab.
- New presets (about 8) that use them: Light trails, Tunnel, Motion extract, Chroma time, Beat
  tunnel, ...
- Randomize: the sub-modes take part, but each is switched on with a low chance, so Randomize does
  not turn everything on.
- Settings: new keys `echo`, `smear`, `diff`, `rgbSplit`, `sound` (shared by Time Map and Slit
  Scan, like `composite` and `look`); `migrateSettings` adds their defaults to old settings and
  preset files.

## 9. Phases and tests

1. **Pipeline + Echo** (§2, §3): result to a texture, the Echo pass, run-in on seek, ASCII Echo on
   the 2D canvas. Tests: off = the same pixels as today; seek = play in order (to the 8-bit value)
   for Amount ≤ 0.9; the export = the preview played in order; memory (the two textures freed on a
   new video).
2. **Difference + RGB time split** (§5). Tests: Difference of a still video = flat grey; RGB split
   with spread 0 = the same pixels as off; each channel's delay on the frame-number video.
3. **More maps** (§7). Tests: each new map renders, its thumbnail, its range of values (0..1), the
   animation.
4. **Motion smear** (§4). Tests: a moving square smears in its direction; a still video does not
   change; seek = play in order.
5. **Sound** (§6). Tests: the same frame gives the same picture after different playback histories
   and in the export; a link to Max delay follows the level of a test tone; no sound = no change.
6. README, plan, presets, the full suite, screenshots, the size of the page.

Each phase is pushed to the branch with its tests passing.

## 10. Answers (planning chat)

1. Motion smear in ASCII: yes, after ASCII is rebuilt on the GPU (the CPU drawing is slow, and it
   draws a still picture many times). Order: the panel fixes, the sub-modes, ASCII on the GPU, then
   Motion smear (and Echo) in ASCII.
2. Echo run-in: 60 frames in the preview is enough.
3. Sound targets: as listed.
4. New maps: as listed.

Panel changes (built first): the Mosh tab is FX, the last tab; Time Map's Look section is in Mix (its
Look tab goes); the Preview resolution is in the bottom bar, left of OPEN; the sections of a tab are
centred; a short second row of tabs is centred; the time and frame number are bold.

## 10a. Open questions (draft 1)

1. **Motion smear in ASCII.** ASCII draws on a 2D canvas; smearing it needs the GPU (the ASCII
   picture uploaded each frame, about 2–4 ms at 1080p) and a new path for ASCII. Build it, or keep
   Smear to Time Map and Slit Scan?
2. **Echo run-in limit** (§3.1): 60 frames in the preview, exact in playback and the export. OK?
3. **Sound targets** (§6): is the list right? Should Max delay be one (it changes which frames the
   store must hold, within the current limit)?
4. **New maps** (§7): the list of 10 — any to drop or add?

## 11. ASCII in the GPU worker (as built)

Measured before the change (1080p clip, 1280×720 preview): a still or a paused video drew nothing (0
paints in 3 s); playback drew once per frame. neoascii already draws with WebGL2 (GLPaint: a glyph
pass, the glow, a mix pass); its CPU part (the grid) is 0.1–2.5 ms a frame. The cost was on the main
thread: it was blocked 515–619 ms of each second during ASCII playback (the browser's WebGL work for
the ASCII canvas, and the draw of each decoded frame into a 2D canvas), against 0 in Time Map.

So ASCII was not rebuilt; it moved:
- neoascii's frame build and its painter run in the GPU worker (`gpu/asciifx.js`), on the engine's
  own WebGL context. Changes to `neoascii.js`: canvases from `newCanvas()` (an OffscreenCanvas in a
  worker) and `GLPaint.setOutput(fb)` (the last pass draws into the engine's target).
- The picture of a frame: the stored frame, drawn at most 480 wide and read back for Asciify (once
  per frame). A still comes as an ImageBitmap. An audio file or a still (a clock) configures the
  engine with a store of one frame.
- One canvas for all modes (the ASCII canvas is gone); the Preview resolution sets ASCII's size.
- The export draws ASCII through the engine like the other modes.
- The main thread keeps an ASCII instance for the panel, the sound analysis and Save picture.
- ASCII has the Original and Split views like the other modes: the source frame, or a still (put
  in layer 0 of its one-frame store). An audio file alone has no view switch. Map is Time Map's: in
  ASCII it shows the ASCII picture.
- The FX stage runs on ASCII: Echo, and Motion smear with a video (it starts the mosh analysis).
  Difference and RGB split stay off in ASCII.

After (same clip; software GPU in the test browser): the main thread is blocked 0 ms a second;
ASCII plays as fast as Time Map at each preview size (720p: 13.7 frames/s against 9.5 before).
