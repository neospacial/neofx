// AacCodec v1.0.0 (AAC-LC encode and decode, M4A read and write), copied as it is from
// tests/ref/aac-codec-v1.0.0.html (the script, without the demo). Change it there first; keep this a copy.
// The only change: the module export at the end.
/*
 * AacCodec v1.0.0: AAC audio encoding and decoding for the browser, in one file with no dependencies.
 * Taken from neocut (its export audio path). Plain JS; uses only standard web APIs.
 *
 * ---------------------------------------------------------------------------------------------------------
 * WHAT IT DOES
 *   Encode:  PCM (or a WAV / any audio file the browser can open) -> AAC-LC -> M4A file (audio-only MP4).
 *            Uses the browser's AAC encoder (WebCodecs AudioEncoder) when it has one and its delay can be
 *            measured, else the built-in AAC-LC encoder (runs in a Worker). Same output format either way.
 *   Decode:  M4A (or raw AAC frames from encode) -> PCM, with the encoder delay (priming) removed so the
 *            audio lines up sample for sample with the input. Uses the browser's decoder: WebCodecs
 *            AudioDecoder when it supports AAC, else decodeAudioData (which applies the M4A edit list).
 *            decode() also opens anything else the browser can (MP3, WAV, OGG, the audio of an MP4...).
 *   WAV:     read (8/16/24/32-bit integer, 32/64-bit float, mono to any channel count) and write (16-bit or
 *            32-bit float).
 *
 * ---------------------------------------------------------------------------------------------------------
 * DATA SHAPES
 *   PCM      { sampleRate, planes: [Float32Array, ...] }   one plane per channel, samples in -1..1.
 *   Encoded  { sampleRate, channelCount, asc, priming, length, frames, bitrate, encoder }
 *              asc       Uint8Array, the AudioSpecificConfig (the decoder's "description", the esds payload)
 *              priming   samples at the start that are encoder delay (the M4A edit list skips them)
 *              length    samples of real audio (after the priming); the last frame's extra samples are cut
 *              frames    [Uint8Array], one raw AAC frame (raw_data_block) per 1024 samples
 *              bitrate   requested bits per second;  encoder: 'native' | 'builtin'
 *
 * ---------------------------------------------------------------------------------------------------------
 * API (all on the global AacCodec)
 *   await AacCodec.encode(input, options) -> Encoded + { blob }      blob: the M4A file (audio/mp4)
 *       input: PCM | AudioBuffer | Blob/File | ArrayBuffer (WAV is read directly; anything else goes through
 *       the browser's decodeAudioData). options: see OPTIONS below, plus onProgress(fraction 0..1).
 *       Input that is not 44.1/48 kHz is resampled to 48 kHz, more than 2 channels are mixed to stereo
 *       (both by the browser's OfflineAudioContext).
 *   AacCodec.createEncoder({ sampleRate, channels, bitrate, encoder }) -> Promise<streaming encoder>
 *       { encoder, sampleRate, channelCount, push(planes) (Promise), finish() -> Encoded, close() }
 *       For long input: push Float32Array planes of any length, in order. sampleRate 44100 or 48000 for the
 *       built-in encoder (the browser's may take more).
 *   await AacCodec.decode(input, { sampleRate }) -> PCM
 *       input: Encoded | Blob/File | ArrayBuffer. M4A with AAC: priming and padding removed (exact length).
 *       Other files: as the browser decodes them, at options.sampleRate (default 48000) for those whose
 *       rate it cannot read here.
 *   AacCodec.writeM4a(encoded) -> Blob            AacCodec.readM4a(arrayBuffer) -> Encoded (null if no AAC)
 *   AacCodec.readWav(arrayBuffer) -> PCM          AacCodec.writeWav(pcm, { float: false }) -> Blob
 *   await AacCodec.resample(pcm, sampleRate, channelCount) -> PCM
 *   AacCodec.toAudioBuffer(pcm) -> AudioBuffer    AacCodec.fromAudioBuffer(audioBuffer) -> PCM
 *   await AacCodec.support() -> { nativeEncoder, nativeDecoder, nativeDelay }
 *       nativeDelay: the browser encoder's measured priming in samples, or null (then 'auto' uses built-in).
 *   AacCodec.OPTIONS   every encode option with its choices, default, and a line on what it does. A settings
 *                      panel can be made from this list alone (the demo at the bottom does).
 *   AacCodec.parseAsc(asc) -> { objectType, sampleRate, channelCount }
 *
 * ---------------------------------------------------------------------------------------------------------
 * PIPELINE
 *   encode: input -> toPcm (WAV reader | decodeAudioData | AudioBuffer) -> conform (resample, mix to 2 ch)
 *           -> createEncoder: 'native' (AudioEncoder, priming = measured delay) | 'builtin' (Worker,
 *              priming = 1024) -> frames -> writeM4a (edit list: skip `priming`, play `length` samples)
 *   decode: Encoded | M4A -> readM4a -> AudioDecoder (all frames, then cut priming..priming+length)
 *           | decodeAudioData of the M4A (the browser applies the edit list itself)
 *
 * SHARED STATE (module level, created on first use)
 *   workerUrl   a blob: URL for the built-in encoder's Worker (its source is this file's encoder core)
 *   delays      Map "rate/channels" -> Promise of the browser encoder's measured delay (or null)
 *
 * LIMITS
 *   Built-in encoder: AAC-LC, 44.1 or 48 kHz, mono or stereo, long blocks only (no short-window switching,
 *   so sharp transients pre-echo a little more than in the browser's encoder). Decoding needs the browser:
 *   every current Chromium, Firefox and Safari decodes AAC in M4A. Frames are kept in memory (192 kb/s is
 *   about 1.4 MB a minute). M4A files over 4 GB (co64) are read but not written.
 * ---------------------------------------------------------------------------------------------------------
 */
const AacCodec = (() => {
  // =========================================================================================================
  // Built-in AAC-LC encoder (from neocut, unchanged). TABLES: ISO/IEC 14496-3 spectral and scalefactor
  // Huffman codebooks and the long-window band offsets for 44.1/48 kHz. aacCore: MDCT, psychoacoustic model,
  // M/S stereo per band, rate loop with a bit reservoir, bitstream writer; frame() returns one raw AAC frame.
  // workerMain: the Worker side, keeps the samples the next frame still needs (each frame reads 1024 back).
  // aacCore and workerMain use no outside names: their source text is the Worker's source.
  // =========================================================================================================
  const TABLES = {"sizes": [81, 81, 81, 81, 81, 81, 64, 64, 169, 169, 289], "codes": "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", "bits": "CwkLCgcKCwkLCgcKBwUHCQcKCwkLCQcJCwkLCQcJBwUHCQcJBwUHBQEFBwUHCQcJBwUHCQcJCwkLCQcJCwkLCgcJBwUHCQcKCwkLCgcJCwkLCQcJCAYICQgJCAYHBgUGBwYICQcICAYICQcJCAYHBgUGBwYIBgUGBQMFBgUGCAYHBgUGCAYICQcJCAYICAcJCAYHBgQGCAYHCQcJBwYICQcJAQQIBAUICQkKBAYJBgYJCQkKCQoNCQkLCwoMBAYKBgcKCgoMBQcLBgcKCQkLCQoNCAkMCgsMCAoPCQsPDQ4QCAoOCQoODAwPCwwQCgsPDAwPBAUIBQQICQgLBQUIBQQICAcKCQgLCAgKCwoLBAUIBAQICAgKBAQIBAQHCAcJCAgKBwcJCgkKCAgLCAcKCwoMCAcKBwcJCgkLCwoMCgkLCwoLDQwLCwoLCwwNDAsKCQgJCgsMDAoJCAcICQoLCwkIBQQFCAkLCggHBAEEBwgLCwkIBQQFCAkLCwoJCAcICQoLDAsKCQgJCgsMDQwMCwoKCwwNCwoJCQkJCQoLCgkIBwcHCAkKCQgGBgYGBggJCQcGBAQEBgcJCQcGBAQEBgcJCQcGBAQEBgcJCQgGBgYGBggJCgkIBwcHBwgKCwoJCQkJCQoLAQMGBwgJCgsDBAYHCAgJCQYGBwgICQkKBwcICAkJCgoICAkJCgoKCwkICQkKCgsLCgkJCgoLDAwLCgoKCwsMDAUEBQYHCAkKBAMEBQYHBwgFBAQFBgcHCAYFBQYGBwgIBwYGBgcHCAkIBwYHBwgICgkHBwgICAkJCggICAkJCQoBAwYICQoKCwsMDA0NAwQGBwgICQoKCgsMDAYGBwgICQoKCgsMDAwIBwgJCQoKCwsLDAwNCQgJCQoKCwsLDAwMDQoJCQoLCwsMCwwMDQ0LCQoLCwsMDAwMDQ0NCwoKCwsMDA0NDQ0NDQsKCgsLCwwMDQ0ODQ4LCgsLDAwMDA0NDg4ODAsLDAwMDQ0NDg4ODwwLDAwMDQ0NDQ4ODw8NDAwMDQ0NDQ4ODg4PBgUGBgcICQoKCgsLDAUEBAUGBwcICAkKCgsGBAUFBgYHCAgJCQoKBgUFBQYHBwgICQkKCgcGBgYGBwcICAkJCgoIBwYHBwcICAgJCgoLCQcHBwcICAkJCQoKCwkICAgICAkJCQoKCwsJCAgICAgJCQoKCgsLCgkJCQkJCQoKCgsLDAoJCQkJCgoKCgsLCwwLCgkKCgoKCgsLCwsMCwoKCgoKCgsLDAwMDAQFBgcICAkKCgoLCwwLDAwKBQQFBgcHCAgJCQkKCgoKCwgGBQUGBwcICAgJCQkKCgoKCAcGBgYHBwgICAkJCQoKCgoICAcHBwcICAgICQkJCgoKCggIBwcHBwgICAkJCQkKCgoKCAkICAgICAgICQkJCgoKCgoICQgICAgICAkJCQoKCgoKCggKCQgICQkJCQkKCgoKCgoLCAoJCQkJCQkJCgoKCgoKCwsICwkJCQkJCQoKCgoKCwoLCwgLCgkJCgkKCgoKCgsLCwsLCAsKCgoKCgoKCgoKCwsLCwsJCwoJCQoKCgoKCgsLCwsLCwkLCgoKCgoKCgoKCwsLCwsLCQwKCgoKCgoKCwsLCwsLDAwJCQgICAgICAgICAgICAgICQU=", "sfCodes": "6P8DAOb/AwDn/wMA5f8DAPX/BwDx/wcA7f8HAPb/BwDu/wcA7/8HAPD/BwD8/wcA/f8HAP//BwD+/wcA9/8HAPj/BwD7/wcA+f8HAOT/AwD6/wcA4/8DAO//AQDw/wEA9f8AAO7/AQDy/wAA8/8AAPT/AADx/wAA9n8AAPd/AAD5PwAA9T8AAPc/AADzPwAA9j8AAPI/AAD3HwAA9R8AAPkPAAD3DwAA9g8AAPkHAAD0DwAA+AcAAPkDAAD3AwAA9QMAAPgBAAD3AQAA+gAAAPgAAAD2AAAAeQAAADoAAAA4AAAAGgAAAAsAAAAEAAAAAAAAAAoAAAAMAAAAGwAAADkAAAA7AAAAeAAAAHoAAAD3AAAA+QAAAPYBAAD5AQAA9AMAAPYDAAD4AwAA9QcAAPQHAAD2BwAA9wcAAPUPAAD4DwAA9B8AAPYfAAD4HwAA+D8AAPQ/AADw/wAA9H8AAPb/AAD1fwAA4v8DANn/BwDa/wcA2/8HANz/BwDd/wcA3v8HANj/BwDS/wcA0/8HANT/BwDV/wcA1v8HAPL/BwDf/wcA5/8HAOj/BwDp/wcA6v8HAOv/BwDm/wcA4P8HAOH/BwDi/wcA4/8HAOT/BwDl/wcA1/8HAOz/BwD0/wcA8/8HAA==", "sfBits": "EhISEhMTExMTExMTExMTExMTExITEhEREBEQEBAQDw8ODg4ODg4NDQwMDAsMCwoKCgkJCAgIBwYGBQQDAQQEBQYGBwcICAkJCgoKCwsLCwwMDQ0NDg4QDxAPEhMTExMTExMTExMTExMTExMTExMTExMTExMTExMTEw==", "swb48": [0, 4, 8, 12, 16, 20, 24, 28, 32, 36, 40, 48, 56, 64, 72, 80, 88, 96, 108, 120, 132, 144, 160, 176, 196, 216, 240, 264, 292, 320, 352, 384, 416, 448, 480, 512, 544, 576, 608, 640, 672, 704, 736, 768, 800, 832, 864, 896, 928, 1024]};

  // The encoder core. Self-contained (no outside names): its source is also the Worker's.
  function aacCore(T, sampleRate, channels, bitrate) {
    const N = 1024, N2 = 2048;
    // ---------- tables ----------
    const b64 = s => Uint8Array.from(atob(s), c => c.charCodeAt(0));
    const u32 = s => { const b = b64(s); return new Uint32Array(b.buffer, b.byteOffset, b.length / 4); };
    const allCodes = u32(T.codes), allBits = b64(T.bits);
    const CB = [null];                  // CB[cb] = { codes, bits }
    { let o = 0; for (const n of T.sizes) { CB.push({ codes: allCodes.subarray(o, o + n), bits: allBits.subarray(o, o + n) }); o += n; } }
    const SFC = u32(T.sfCodes), SFB = b64(T.sfBits);
    const SWB = T.swb48;                 // band offsets (48 and 44.1 kHz: same table), last = 1024
    const NB = SWB.length - 1;
    // Codebook shapes: [dimension, signed, LAV]
    const SHAPE = [null, [4, 1, 1], [4, 1, 1], [4, 0, 2], [4, 0, 2], [2, 1, 4], [2, 1, 4], [2, 0, 7], [2, 0, 7], [2, 0, 12], [2, 0, 12], [2, 0, 16]];
  
    // ---------- MDCT (2048 -> 1024, sine window) via a 256-point complex FFT ----------
    const win = new Float64Array(N2);
    for (let n = 0; n < N2; n++) win[n] = Math.sin(Math.PI / N2 * (n + 0.5));
    const H = N / 2;                    // complex FFT size for the DCT-IV of length N: N/2 = 512
    // Pre-twiddle exp(-i pi (n + 1/4) / N), post-twiddle exp(-i pi k / N).
    const twr = new Float64Array(H), twi = new Float64Array(H), pwr = new Float64Array(H), pwi = new Float64Array(H);
    for (let n = 0; n < H; n++) { const a = -Math.PI * (n + 0.25) / N; twr[n] = Math.cos(a); twi[n] = Math.sin(a); pwr[n] = Math.cos(-Math.PI * n / N); pwi[n] = Math.sin(-Math.PI * n / N); }
    const fr = new Float64Array(H), fi = new Float64Array(H);
    const rev = new Uint32Array(H);
    { const bitsN = Math.log2(H); for (let i = 0; i < H; i++) { let r = 0; for (let b = 0; b < bitsN; b++) r |= ((i >> b) & 1) << (bitsN - 1 - b); rev[i] = r; } }
    const cosT = new Float64Array(H / 2), sinT = new Float64Array(H / 2);
    for (let i = 0; i < H / 2; i++) { cosT[i] = Math.cos(2 * Math.PI * i / H); sinT[i] = -Math.sin(2 * Math.PI * i / H); }
    function fft() {
      for (let i = 0; i < H; i++) { const j = rev[i]; if (j > i) { let t = fr[i]; fr[i] = fr[j]; fr[j] = t; t = fi[i]; fi[i] = fi[j]; fi[j] = t; } }
      for (let size = 2; size <= H; size <<= 1) {
        const half = size >> 1, step = H / size;
        for (let i = 0; i < H; i += size) for (let j = 0; j < half; j++) {
          const k = j * step, wr = cosT[k], wi = sinT[k];
          const a = i + j, b = a + half;
          const xr = fr[b] * wr - fi[b] * wi, xi = fr[b] * wi + fi[b] * wr;
          fr[b] = fr[a] - xr; fi[b] = fi[a] - xi; fr[a] += xr; fi[a] += xi;
        }
      }
    }
    // DCT-IV of v (length N): X[k] = sum v[n] cos(pi/N (n+1/2)(k+1/2)).
    function dct4(v, X) {
      for (let n = 0; n < H; n++) {
        const re = v[2 * n], im = v[N - 1 - 2 * n];
        fr[n] = re * twr[n] - im * twi[n]; fi[n] = re * twi[n] + im * twr[n];
      }
      fft();
      for (let k = 0; k < H; k++) {
        const re = fr[k] * pwr[k] - fi[k] * pwi[k], im = fr[k] * pwi[k] + fi[k] * pwr[k];
        X[2 * k] = re; X[N - 1 - 2 * k] = -im;
      }
    }
    const fold = new Float64Array(N);
    // x: 2048 windowed-in samples (not yet windowed). MDCT: X[k] = 2 * sum x[n] w[n] cos(pi/N (n + 1/2 + N/2)(k + 1/2)).
    function mdct(x, X) {
      const h = N / 2;
      for (let n = 0; n < h; n++) {
        // (a, b, c, d) quarters: v = (-c_r - d, a - b_r)
        fold[n] = -x[3 * h - 1 - n] * win[3 * h - 1 - n] - x[3 * h + n] * win[3 * h + n];
        fold[h + n] = x[n] * win[n] - x[N - 1 - n] * win[N - 1 - n];
      }
      dct4(fold, X);
      for (let k = 0; k < N; k++) X[k] *= SCALE;
    }
    // Scale so that the decoder's output (float, full scale 1.0) matches the input: spectral values are in
    // 16-bit PCM units (x 32768) with the forward transform's factor 2 (ISO 14496-3, 4.6.11).
    const SCALE = 2 * 32768;
  
    // ---------- psychoacoustics (simple model) ----------
    const bandW = new Int32Array(NB);
    for (let b = 0; b < NB; b++) bandW[b] = SWB[b + 1] - SWB[b];
    // Absolute threshold of hearing per band, as energy per coefficient in the spectral units.
    const ath = new Float64Array(NB);
    for (let b = 0; b < NB; b++) {
      const f = Math.max(0.02, (SWB[b] + SWB[b + 1]) / 2 * sampleRate / N2 / 1000);
      const db = 3.64 * Math.pow(f, -0.8) - 6.5 * Math.exp(-0.6 * (f - 3.3) * (f - 3.3)) + 1e-3 * Math.pow(f, 4);
      // 96 dB SPL = full scale (amplitude 32768); per-coefficient energy of white noise at that power.
      ath[b] = Math.pow(10, (Math.min(db, 90) - 96) / 10) * 32768 * 32768 / 2;     // x ATH_K below
    }
    // ATH_K: per-coefficient energy of white noise of unit power through mdct() (set below after a probe).
    let ATH_K = 1;
  
    // ---------- bit writer ----------
    const out = new Uint8Array(8192);
    let pos = 0;           // bit position
    function put(v, n) {
      for (let i = n - 1; i >= 0; i--) {
        if ((pos & 7) === 0) out[pos >> 3] = 0;
        if ((v >>> i) & 1) out[pos >> 3] |= 0x80 >> (pos & 7);
        pos++;
      }
    }
  
    // ---------- quantization ----------
    const Q = [new Int32Array(N), new Int32Array(N)];
    function quantBand(X, q, b, sf) {
      const step = Math.pow(2, -0.1875 * (sf - 100));          // (2^(-(sf-100)/4))^0.75
      let maxq = 0;
      for (let k = SWB[b]; k < SWB[b + 1]; k++) {
        const a = Math.abs(X[k]);
        let v = Math.floor(Math.pow(a, 0.75) * step + 0.4054);
        if (v > 8191) v = 8191;
        q[k] = X[k] < 0 ? -v : v;
        if (v > maxq) maxq = v;
      }
      return maxq;
    }
    function bandNoise(X, q, b, sf) {
      const g = Math.pow(2, 0.25 * (sf - 100));
      let e = 0;
      for (let k = SWB[b]; k < SWB[b + 1]; k++) {
        const v = q[k], r = (v < 0 ? -1 : 1) * Math.pow(Math.abs(v), 4 / 3) * g;
        e += (X[k] - r) * (X[k] - r);
      }
      return e;
    }
    // Bits of band b with codebook cb (Infinity if cb cannot code it).
    function bandBits(q, b, cb) {
      if (cb === 0) { for (let k = SWB[b]; k < SWB[b + 1]; k++) if (q[k]) return Infinity; return 0; }
      const [dim, signed, lav] = SHAPE[cb], bits = CB[cb].bits;
      let total = 0;
      for (let k = SWB[b]; k < SWB[b + 1]; k += dim) {
        let idx = 0;
        for (let j = 0; j < dim; j++) {
          let v = q[k + j];
          if (signed) { if (v > lav || v < -lav) return Infinity; idx = idx * (2 * lav + 1) + v + lav; }
          else {
            let a = Math.abs(v);
            if (cb === 11) { if (a >= 16) { total += escBits(a); a = 16; } }
            else if (a > lav) return Infinity;
            idx = idx * (lav + 1) + a;
            if (v) total++;
          }
        }
        total += bits[idx];
      }
      return total;
    }
    function escBits(a) { const n = Math.floor(Math.log2(a)) - 4; return 2 * n + 5; }    // n ones, a zero, n+4 bits
    function bestCb(q, b, maxq) {
      if (maxq === 0) return [0, 0];
      const first = maxq <= 1 ? 1 : maxq <= 2 ? 3 : maxq <= 4 ? 5 : maxq <= 7 ? 7 : maxq <= 12 ? 9 : 11;
      let best = 11, bb = Infinity;
      for (let cb = first; cb <= 11; cb++) { const x = bandBits(q, b, cb); if (x < bb) { bb = x; best = cb; } }
      return [best, bb];
    }
  
    // Per channel analysis state.
    const st = [];
    for (let c = 0; c < channels; c++) st.push({ X: new Float64Array(N), E: new Float64Array(NB), thr: new Float64Array(NB), sf: new Int32Array(NB), cb: new Int32Array(NB), maxq: new Int32Array(NB) });
    const meanBits = Math.floor(bitrate * N / sampleRate);
    const maxFrameBits = 6144 * channels;
    let reservoir = 0, delta = 0;
    const RES_MAX = Math.max(0, maxFrameBits - meanBits);
  
    // Thresholds (allowed noise energy per band).
    function analyse(s) {
      const { X, E, thr } = s;
      for (let b = 0; b < NB; b++) { let e = 0; for (let k = SWB[b]; k < SWB[b + 1]; k++) e += X[k] * X[k]; E[b] = e; }
      for (let b = 0; b < NB; b++) {
        const spread = E[b] + 0.05 * (b > 0 ? E[b - 1] : 0) + 0.02 * (b + 1 < NB ? E[b + 1] : 0);
        thr[b] = Math.max(spread * 0.02, ath[b] * bandW[b]);       // SMR 17 dB, never below the ATH
      }
    }
    // Scalefactor for band b meeting its noise threshold (coarsest that fits), then + delta.
    function chooseSf(s, ch, b, d) {
      const { X, E, thr } = s, q = Q[ch];
      if (E[b] <= ath[b] * bandW[b]) return -1;                // below the threshold of hearing: zero band
      let amax = 0; for (let k = SWB[b]; k < SWB[b + 1]; k++) amax = Math.max(amax, Math.abs(X[k]));
      // Lowest sf with |q| <= 8191.
      const lo = Math.max(0, Math.ceil(100 + 4 * Math.log2(amax / Math.pow(8191, 4 / 3)) + 1e-9));
      let a = lo, z = 255;
      while (a < z) {                                           // largest sf with noise <= thr
        const m = (a + z + 1) >> 1;
        quantBand(X, q, b, m);
        if (bandNoise(X, q, b, m) <= thr[b]) a = m; else z = m - 1;
      }
      return Math.min(255, Math.max(lo, a + d));
    }
  
    // Codes one channel's quantized bands into the stream (section data, scalefactors, spectrum).
    function writeIcs(s, ch, maxSfb, gain, info) {
      const q = Q[ch];
      put(gain, 8);
      if (info) info();                         // SCE: ics_info follows global_gain
      // section_data: runs of equal codebooks
      let b = 0;
      while (b < maxSfb) {
        let e = b; while (e < maxSfb && s.cb[e] === s.cb[b]) e++;
        put(s.cb[b], 4);
        let len = e - b; while (len >= 31) { put(31, 5); len -= 31; } put(len, 5);
        b = e;
      }
      // scale_factor_data
      let last = gain;
      for (let i = 0; i < maxSfb; i++) {
        if (!s.cb[i]) continue;
        const d = s.sf[i] - last; last = s.sf[i];
        put(SFC[d + 60], SFB[d + 60]);
      }
      put(0, 1); put(0, 1); put(0, 1);          // pulse, tns, gain control: none
      // spectral_data
      for (let i = 0; i < maxSfb; i++) {
        const cb = s.cb[i]; if (!cb) continue;
        const [dim, signed, lav] = SHAPE[cb], tab = CB[cb];
        for (let k = SWB[i]; k < SWB[i + 1]; k += dim) {
          let idx = 0;
          for (let j = 0; j < dim; j++) {
            const v = q[k + j];
            if (signed) idx = idx * (2 * lav + 1) + v + lav;
            else idx = idx * (lav + 1) + Math.min(Math.abs(v), cb === 11 ? 16 : lav);
          }
          put(tab.codes[idx], tab.bits[idx]);
          if (!signed) {
            for (let j = 0; j < dim; j++) if (q[k + j]) put(q[k + j] < 0 ? 1 : 0, 1);
            if (cb === 11) for (let j = 0; j < dim; j++) {
              const a = Math.abs(q[k + j]);
              if (a < 16) continue;
              const n = Math.floor(Math.log2(a)) - 4;
              for (let t = 0; t < n; t++) put(1, 1);
              put(0, 1); put(a - (1 << (n + 4)), n + 4);
            }
          }
        }
      }
    }
  
    // Quantize all bands of channel ch with the chosen sfs; returns bits (estimate of spectrum + sf + sections).
    function quantChannel(s, ch, sfs) {
      const q = Q[ch];
      let bits = 8 + 3, last = -1, lastCb = -1;
      for (let b = 0; b < NB; b++) {
        if (sfs[b] < 0) { for (let k = SWB[b]; k < SWB[b + 1]; k++) q[k] = 0; s.cb[b] = 0; s.maxq[b] = 0; }
        else {
          const mq = quantBand(s.X, q, b, sfs[b]);
          const [cb, bb] = bestCb(q, b, mq);
          s.cb[b] = cb; s.maxq[b] = mq; bits += bb;
        }
        s.sf[b] = sfs[b];
        if (s.cb[b] !== lastCb) { bits += 9; lastCb = s.cb[b]; }
        if (s.cb[b]) bits += last < 0 ? 1 : Math.min(19, 2 + 2 * Math.abs(sfs[b] - last) / 3);
        if (s.cb[b]) last = sfs[b];
      }
      return bits;
    }
    // Scalefactor differences between coded bands must stay within +-60; the first coded sf is global gain.
    function fixSf(s) {
      let last = -1;
      for (let b = 0; b < NB; b++) {
        if (!s.cb[b]) continue;
        if (last >= 0) s.sf[b] = Math.max(last - 60, Math.min(last + 60, s.sf[b]));
        last = s.sf[b];
      }
    }
    function maxSfbOf(s) { let m = 0; for (let b = 0; b < NB; b++) if (s.cb[b]) m = b + 1; return m; }
  
    const ms = new Uint8Array(NB);
    const buf = channels === 2 ? [new Float64Array(N2), new Float64Array(N2)] : [new Float64Array(N2)];
  
    // planes: Float32Array per channel; the frame's 2048 input samples are planes[c][start - 1024 .. start + 1024)
    // (samples outside the array are zero). Returns the raw_data_block bytes.
    function frame(planes, start) {
      for (let c = 0; c < channels; c++) {
        const p = planes[c], x = buf[c];
        for (let n = 0; n < N2; n++) { const i = start - N + n; x[n] = i >= 0 && i < p.length ? p[i] : 0; }
        mdct(x, st[c].X);
      }
      // M/S per band (stereo): when the side carries much less than the mid.
      if (channels === 2) {
        const L = st[0].X, R = st[1].X;
        for (let b = 0; b < NB; b++) {
          let el = 0, er = 0, em = 0, es = 0;
          for (let k = SWB[b]; k < SWB[b + 1]; k++) { const l = L[k], r = R[k], m = (l + r) / 2, s = (l - r) / 2; el += l * l; er += r * r; em += m * m; es += s * s; }
          ms[b] = Math.min(em, es) < 0.15 * Math.min(el, er) ? 1 : 0;
        }
        for (const c of [0, 1]) analyse(st[c]);
        for (let b = 0; b < NB; b++) {
          if (!ms[b]) continue;
          const t = Math.min(st[0].thr[b], st[1].thr[b]) / 2;
          for (let k = SWB[b]; k < SWB[b + 1]; k++) { const l = L[k], r = R[k]; L[k] = (l + r) / 2; R[k] = (l - r) / 2; }
          let e0 = 0, e1 = 0; for (let k = SWB[b]; k < SWB[b + 1]; k++) { e0 += L[k] * L[k]; e1 += R[k] * R[k]; }
          st[0].E[b] = e0; st[1].E[b] = e1; st[0].thr[b] = t; st[1].thr[b] = t;
        }
      } else analyse(st[0]);
  
      // Base scalefactors at delta 0, then the rate loop moves delta.
      const base = st.map((s, c) => { const a = new Int32Array(NB); for (let b = 0; b < NB; b++) a[b] = chooseSf(s, c, b, 0); return a; });
      const budget = Math.min(maxFrameBits - 64, meanBits + Math.floor(reservoir / 2));
      // delta moves every band's noise by 1.5 dB per step; bands under their (moved) threshold are not coded.
      const tryDelta = d => {
        let bits = 32 + (channels === 2 ? 2 + NB : 0);
        const k = Math.pow(2, d / 2);
        for (let c = 0; c < channels; c++) {
          const s = st[c];
          const sfs = base[c].map((v, b) => v < 0 || s.E[b] <= s.thr[b] * k ? -1 : Math.min(255, v + d));
          bits += quantChannel(st[c], c, sfs);
        }
        return bits;
      };
      let d = delta, bits = tryDelta(d), passes = 0;
      if (bits > budget) { while (bits > budget && passes++ < 20) { d += 2; bits = tryDelta(d); } }
      else {
        while (passes++ < 10 && d > -60) {
          const b2 = tryDelta(d - 2);
          if (b2 > budget) { bits = tryDelta(d); break; }
          d -= 2; bits = b2;
        }
      }
      delta = d;
      // Common window: both channels code the same number of bands.
      for (let c = 0; c < channels; c++) fixSf(st[c]);
      for (let c = 0; c < channels; c++) for (let b = 0; b < NB; b++) if (st[c].cb[b] && base[c][b] >= 0) { const mq = quantBand(st[c].X, Q[c], b, st[c].sf[b]); const [cb] = bestCb(Q[c], b, mq); st[c].cb[b] = cb; }
      const maxSfb = Math.max(...st.map(maxSfbOf));
  
      pos = 0;
      if (channels === 2) {
        put(1, 3); put(0, 4); put(1, 1);               // CPE, tag 0, common_window
        put(0, 1); put(0, 2); put(0, 1); put(maxSfb, 6); put(0, 1);   // ics_info: long, sine, max_sfb, no prediction
        put(1, 2);                                      // ms_mask_present: per band
        for (let b = 0; b < maxSfb; b++) put(ms[b], 1);
        for (const c of [0, 1]) writeIcs(st[c], c, maxSfb, gainOf(st[c], maxSfb));
      } else {
        put(0, 3); put(0, 4);                           // SCE, tag 0
        writeIcs(st[0], 0, maxSfb, gainOf(st[0], maxSfb), () => { put(0, 1); put(0, 2); put(0, 1); put(maxSfb, 6); put(0, 1); });
      }
      put(7, 3);                                        // END
      while (pos & 7) put(0, 1);
      const used = pos;
      reservoir = Math.max(0, Math.min(RES_MAX, reservoir + meanBits - used));
      return out.slice(0, pos >> 3);
    }
    function gainOf(s, maxSfb) { for (let b = 0; b < maxSfb; b++) if (s.cb[b]) return s.sf[b]; return 100; }
    // Probe the transform gain for white noise (for the ATH scale).
    {
      let seed = 1; const rnd = () => ((seed = (seed * 1103515245 + 12345) >>> 0) / 4294967296) * 2 - 1;
      const x = new Float64Array(N2), X = new Float64Array(N);
      let ex = 0; for (let n = 0; n < N2; n++) { x[n] = rnd(); }
      for (let n = 0; n < N2; n++) ex += x[n] * x[n];
      ATH_K = 1; mdct(x, X);
      let e = 0; for (let k = 0; k < N; k++) e += X[k] * X[k];
      ATH_K = (e / N) / (ex / N2) / (32768 * 32768);    // per-coefficient energy per unit sample power (in /32768 units)
      for (let b = 0; b < NB; b++) ath[b] *= ATH_K;
    }
  
    return { frame, mdct, N, priming: N, meanBits, get delta() { return delta; } };
  }

  // Worker side: keeps the samples that the next frame still needs (each frame reads 1024 samples back).
  function workerMain() {
    let enc = null, tail = null, next = 0, base = 0, k = 0, ch = 2;
    const run = (planes, final) => {
      // planes: new samples; tail holds samples from `base` on.
      const all = [];
      for (let c = 0; c < ch; c++) {
        const t = tail ? tail[c] : new Float32Array(0), p = planes ? planes[c] : new Float32Array(0);
        const a = new Float32Array(t.length + p.length); a.set(t); a.set(p, t.length); all.push(a);
      }
      const total = base + all[0].length, frames = [], buffers = [];
      // A frame at `next` covers [next - 1024, next + 1024). The last one ends past the last sample.
      while (final ? next < total + 1024 : next + 1024 <= total) {
        const f = enc.frame(all, next - base);
        frames.push({ bytes: f, pts: k++ * 1024 }); buffers.push(f.buffer);
        next += 1024;
      }
      const keep = Math.max(0, next - 1024 - base);
      tail = all.map(a => a.slice(keep)); base += keep;
      postMessage({ frames }, buffers);
    };
    onmessage = e => {
      const m = e.data;
      try {
        if (m.init) { ch = m.channels; enc = aacCore(m.tables, m.sampleRate, m.channels, m.bitrate); postMessage({ ready: true }); }
        else if (m.planes) run(m.planes, false);
        else if (m.finish) run(null, true);
      } catch (err) { postMessage({ error: String(err && err.message || err) }); }
    };
  }

  // =========================================================================================================
  // Built-in encoder: the Worker. One Worker per encoder; one request at a time.
  // =========================================================================================================
  let workerUrl = null;
  function builtinWorkerUrl() {
    if (!workerUrl) workerUrl = URL.createObjectURL(new Blob([aacCore.toString() + '\n(' + workerMain.toString() + ')();'], { type: 'text/javascript' }));
    return workerUrl;
  }
  function builtinEncoder(sampleRate, channelCount, bitrate) {
    if (sampleRate !== 48000 && sampleRate !== 44100) throw new Error('Built-in AAC encoder: 44100 or 48000 Hz only');
    if (channelCount !== 1 && channelCount !== 2) throw new Error('Built-in AAC encoder: 1 or 2 channels only');
    const w = new Worker(builtinWorkerUrl()), frames = [];
    let waiting = null;
    w.onmessage = e => { const r = waiting; waiting = null; if (r) r(e.data); };
    w.onerror = e => { const r = waiting; waiting = null; if (r) r({ error: e.message || 'worker error' }); };
    const call = (msg, transfer) => new Promise((res, rej) => {
      waiting = d => d.error ? rej(new Error(d.error)) : res(d);
      w.postMessage(msg, transfer || []);
    });
    const ready = call({ init: true, tables: TABLES, sampleRate, channels: channelCount, bitrate });
    let length = 0;
    return {
      encoder: 'builtin', sampleRate, channelCount,
      async push(planes) {
        await ready;
        const copies = planes.map(p => Float32Array.from(p));
        length += copies[0].length;
        for (const f of (await call({ planes: copies }, copies.map(p => p.buffer))).frames) frames.push(f.bytes);
      },
      async finish() {
        await ready;
        try { for (const f of (await call({ finish: true })).frames) frames.push(f.bytes); } finally { w.terminate(); }
        return { sampleRate, channelCount, asc: makeAsc(sampleRate, channelCount), priming: 1024, length, frames, bitrate, encoder: 'builtin' };
      },
      close() { w.terminate(); }
    };
  }

  // =========================================================================================================
  // AudioSpecificConfig: write (AAC-LC) and read (object type, rate, channels).
  // =========================================================================================================
  const RATES = [96000, 88200, 64000, 48000, 44100, 32000, 24000, 22050, 16000, 12000, 11025, 8000, 7350];
  function makeAsc(sampleRate, channelCount) {
    const fi = RATES.indexOf(sampleRate);
    if (fi < 0) throw new Error('AAC: no sampling frequency index for ' + sampleRate);
    return new Uint8Array([(2 << 3) | (fi >> 1), ((fi & 1) << 7) | (channelCount << 3)]);
  }
  function parseAsc(asc) {
    let bit = 0;
    const read = n => { let v = 0; for (let i = 0; i < n; i++, bit++) v = (v << 1) | ((asc[bit >> 3] >> (7 - (bit & 7))) & 1); return v; };
    let objectType = read(5);
    if (objectType === 31) objectType = 32 + read(6);
    const fi = read(4), sampleRate = fi === 15 ? read(24) : RATES[fi] || 0;
    return { objectType, sampleRate, channelCount: read(4) };
  }

  // =========================================================================================================
  // Browser encoder (WebCodecs AudioEncoder) and its delay. Encoders add a platform-specific delay before
  // the first real sample (priming). It is measured once per rate/channel count: an impulse is encoded,
  // decoded with AudioDecoder, and its shift is the priming. null if it cannot be measured (no AAC decoder,
  // odd result): then 'auto' uses the built-in encoder, whose delay is known (1024).
  // =========================================================================================================
  const delays = new Map();
  async function nativeConfig(sampleRate, channelCount, bitrate) {
    if (typeof AudioEncoder !== 'function') return null;
    const cfg = { codec: 'mp4a.40.2', sampleRate, numberOfChannels: channelCount, bitrate, aac: { format: 'aac' } };
    try { const r = await AudioEncoder.isConfigSupported(cfg); return r && r.supported ? cfg : null; } catch (e) { return null; }
  }
  function nativeDelay(sampleRate, channelCount) {
    const key = sampleRate + '/' + channelCount;
    if (!delays.has(key)) delays.set(key, (async () => {
      try {
        const cfg = await nativeConfig(sampleRate, channelCount, channelCount > 1 ? 192000 : 96000);
        if (!cfg || typeof AudioDecoder !== 'function') return null;
        const R = sampleRate, L = Math.round(R / 2), at = 4800, chunks = [];
        let desc = null;
        const enc = new AudioEncoder({ output: (c, m) => { if (m && m.decoderConfig && m.decoderConfig.description) desc = new Uint8Array(m.decoderConfig.description); const b = new Uint8Array(c.byteLength); c.copyTo(b); chunks.push({ b, ts: c.timestamp }); }, error: () => {} });
        enc.configure(cfg);
        for (let i = 0; i < L; i += 1024) {
          const n = Math.min(1024, L - i), d = new Float32Array(n * channelCount);
          if (at >= i && at < i + n) for (let c = 0; c < channelCount; c++) d[c * n + at - i] = 0.9;
          const a = new AudioData({ format: 'f32-planar', sampleRate: R, numberOfFrames: n, numberOfChannels: channelCount, timestamp: Math.round(i * 1e6 / R), data: d });
          enc.encode(a); a.close();
        }
        await enc.flush(); enc.close();
        const dcfg = { codec: 'mp4a.40.2', sampleRate: R, numberOfChannels: channelCount, description: desc || makeAsc(R, channelCount) };
        if (!(await AudioDecoder.isConfigSupported(dcfg)).supported) return null;
        const out = [];
        const dec = new AudioDecoder({ output: a => { const p = new Float32Array(a.numberOfFrames); a.copyTo(p, { planeIndex: 0, format: 'f32-planar' }); out.push(p); a.close(); }, error: () => {} });
        dec.configure(dcfg);
        for (const c of chunks) dec.decode(new EncodedAudioChunk({ type: 'key', timestamp: c.ts, data: c.b }));
        await dec.flush(); dec.close();
        let i = 0, best = -1, peak = 0;
        for (const p of out) for (let j = 0; j < p.length; j++, i++) if (Math.abs(p[j]) > peak) { peak = Math.abs(p[j]); best = i; }
        const d = best - at;
        return peak > 0.1 && d >= 0 && d <= 4096 ? d : null;
      } catch (e) { return null; }
    })());
    return delays.get(key);
  }
  function nativeEncoder(cfg, priming) {
    const frames = [];
    let desc = null, err = null, length = 0;
    const enc = new AudioEncoder({
      output: (chunk, meta) => {
        if (meta && meta.decoderConfig && meta.decoderConfig.description) desc = new Uint8Array(meta.decoderConfig.description.slice ? meta.decoderConfig.description.slice(0) : meta.decoderConfig.description);
        const b = new Uint8Array(chunk.byteLength); chunk.copyTo(b); frames.push(b);
      },
      error: e => { err = e; }
    });
    enc.configure(cfg);
    const R = cfg.sampleRate, C = cfg.numberOfChannels;
    return {
      encoder: 'native', sampleRate: R, channelCount: C,
      async push(planes) {
        const len = planes[0].length;
        for (let i = 0; i < len; i += 1024) {
          const n = Math.min(1024, len - i), data = new Float32Array(n * C);
          planes.forEach((p, c) => data.set(p.subarray(i, i + n), c * n));
          const ad = new AudioData({ format: 'f32-planar', sampleRate: R, numberOfFrames: n, numberOfChannels: C, timestamp: Math.round((length + i) * 1e6 / R), data });
          enc.encode(ad); ad.close();
          while (enc.encodeQueueSize > 16) await new Promise(r => enc.addEventListener('dequeue', r, { once: true }));
          if (err) throw err;
        }
        length += len;
      },
      async finish() {
        await enc.flush();
        if (err) throw err;
        enc.close();
        return { sampleRate: R, channelCount: C, asc: desc || makeAsc(R, C), priming, length, frames, bitrate: cfg.bitrate, encoder: 'native' };
      },
      close() { if (enc.state !== 'closed') enc.close(); }
    };
  }

  // =========================================================================================================
  // Encoder choice. encoder: 'auto' (the browser's if it can and its delay is known, else built-in),
  // 'native' (the browser's or an error), 'builtin'.
  // =========================================================================================================
  async function createEncoder({ sampleRate = 48000, channels = 2, bitrate = null, encoder = 'auto' } = {}) {
    const br = bitrate || (channels > 1 ? 192000 : 96000);
    if (encoder !== 'builtin') {
      const cfg = await nativeConfig(sampleRate, channels, br);
      const delay = cfg ? await nativeDelay(sampleRate, channels) : null;
      if (cfg && delay != null) return nativeEncoder(cfg, delay);
      if (encoder === 'native') throw new Error(cfg ? 'The browser\'s AAC encoder delay could not be measured (no AAC AudioDecoder).' : 'This browser has no AAC AudioEncoder for ' + sampleRate + ' Hz, ' + channels + ' channel(s).');
    }
    return builtinEncoder(sampleRate, channels, br);
  }

  async function support() {
    const nativeEncoder = !!(await nativeConfig(48000, 2, 192000));
    let nativeDecoder = false;
    try { nativeDecoder = typeof AudioDecoder === 'function' && !!(await AudioDecoder.isConfigSupported({ codec: 'mp4a.40.2', sampleRate: 48000, numberOfChannels: 2, description: makeAsc(48000, 2) })).supported; } catch (e) { /* none */ }
    return { nativeEncoder, nativeDecoder, nativeDelay: nativeEncoder ? await nativeDelay(48000, 2) : null };
  }

  // =========================================================================================================
  // PCM helpers: AudioBuffer in and out, resampling and channel mixing (the browser's OfflineAudioContext:
  // its resampler, and the Web Audio "speakers" up/down-mix rules).
  // =========================================================================================================
  function toAudioBuffer(pcm) {
    const b = new AudioBuffer({ numberOfChannels: pcm.planes.length, length: Math.max(1, pcm.planes[0].length), sampleRate: pcm.sampleRate });
    pcm.planes.forEach((p, c) => b.copyToChannel(p, c));
    return b;
  }
  function fromAudioBuffer(b) {
    const planes = [];
    for (let c = 0; c < b.numberOfChannels; c++) planes.push(Float32Array.from(b.getChannelData(c)));
    return { sampleRate: b.sampleRate, planes };
  }
  async function resample(pcm, sampleRate, channelCount = pcm.planes.length) {
    if (sampleRate === pcm.sampleRate && channelCount === pcm.planes.length) return pcm;
    const n = pcm.planes[0].length, out = Math.max(1, Math.round(n * sampleRate / pcm.sampleRate));
    const ctx = new OfflineAudioContext(channelCount, out, sampleRate);
    const src = ctx.createBufferSource();
    src.buffer = toAudioBuffer(pcm); src.connect(ctx.destination); src.start();
    const r = fromAudioBuffer(await ctx.startRendering());
    return r;
  }

  // =========================================================================================================
  // WAV. read: PCM 8/16/24/32-bit, IEEE float 32/64, WAVE_FORMAT_EXTENSIBLE; write: 16-bit PCM or 32-bit float.
  // =========================================================================================================
  function readWav(ab) {
    const dv = new DataView(ab), tag = o => String.fromCharCode(dv.getUint8(o), dv.getUint8(o + 1), dv.getUint8(o + 2), dv.getUint8(o + 3));
    if (ab.byteLength < 12 || tag(0) !== 'RIFF' || tag(8) !== 'WAVE') return null;
    let fmt = null, data = null;
    for (let p = 12; p + 8 <= ab.byteLength;) {
      const id = tag(p), size = dv.getUint32(p + 4, true);
      if (id === 'fmt ') fmt = p + 8;
      else if (id === 'data') { data = { start: p + 8, size: Math.min(size, ab.byteLength - p - 8) }; }
      p += 8 + size + (size & 1);
    }
    if (fmt === null || !data) throw new Error('WAV: no fmt or data chunk');
    let format = dv.getUint16(fmt, true);
    const C = dv.getUint16(fmt + 2, true), sampleRate = dv.getUint32(fmt + 4, true), bits = dv.getUint16(fmt + 14, true);
    if (format === 0xfffe) format = dv.getUint16(fmt + 24, true);         // extensible: the sub-format's first 2 bytes
    const bps = bits / 8, n = Math.floor(data.size / (bps * C)), planes = [];
    for (let c = 0; c < C; c++) planes.push(new Float32Array(n));
    const get = format === 3 ? (bits === 64 ? o => dv.getFloat64(o, true) : o => dv.getFloat32(o, true))
      : bits === 8 ? o => (dv.getUint8(o) - 128) / 128
      : bits === 16 ? o => dv.getInt16(o, true) / 32768
      : bits === 24 ? o => ((dv.getUint8(o + 2) << 24 | dv.getUint8(o + 1) << 16 | dv.getUint8(o) << 8) >> 8) / 8388608
      : bits === 32 ? o => dv.getInt32(o, true) / 2147483648 : null;
    if ((format !== 1 && format !== 3) || !get) throw new Error(`WAV: format ${format}, ${bits}-bit is not supported`);
    for (let i = 0, o = data.start; i < n; i++) for (let c = 0; c < C; c++, o += bps) planes[c][i] = get(o);
    return { sampleRate, planes };
  }
  function writeWav(pcm, { float = false } = {}) {
    const C = pcm.planes.length, n = pcm.planes[0].length, bps = float ? 4 : 2;
    const ab = new ArrayBuffer(44 + n * C * bps), dv = new DataView(ab), str = (o, s) => [...s].forEach((ch, i) => dv.setUint8(o + i, ch.charCodeAt(0)));
    str(0, 'RIFF'); dv.setUint32(4, 36 + n * C * bps, true); str(8, 'WAVE'); str(12, 'fmt ');
    dv.setUint32(16, 16, true); dv.setUint16(20, float ? 3 : 1, true); dv.setUint16(22, C, true); dv.setUint32(24, pcm.sampleRate, true);
    dv.setUint32(28, pcm.sampleRate * C * bps, true); dv.setUint16(32, C * bps, true); dv.setUint16(34, bps * 8, true);
    str(36, 'data'); dv.setUint32(40, n * C * bps, true);
    for (let i = 0, o = 44; i < n; i++) for (let c = 0; c < C; c++, o += bps) {
      const v = pcm.planes[c][i];
      if (float) dv.setFloat32(o, v, true);
      else dv.setInt16(o, Math.max(-32768, Math.min(32767, Math.round(v * 32768))), true);
    }
    return new Blob([ab], { type: 'audio/wav' });
  }

  // =========================================================================================================
  // M4A (ISO BMFF, audio only). write: ftyp, moov, mdat (fast start); one track, timescale = sample rate,
  // all frames in one chunk; the edit list skips `priming` samples and plays `length`. read: the first AAC
  // track's frames, AudioSpecificConfig, and edit list (no edit list: priming 0, length = all frames).
  // =========================================================================================================
  class Writer {
    constructor(n = 4096) { this.b = new Uint8Array(n); this.dv = new DataView(this.b.buffer); this.p = 0; }
    need(k) { if (this.p + k <= this.b.length) return; const nb = new Uint8Array(Math.max(this.b.length * 2, this.p + k)); nb.set(this.b); this.b = nb; this.dv = new DataView(nb.buffer); }
    u8(v) { this.need(1); this.b[this.p++] = v; }
    u16(v) { this.need(2); this.dv.setUint16(this.p, v); this.p += 2; }
    u24(v) { this.u8(v >>> 16 & 255); this.u16(v & 0xffff); }
    u32(v) { this.need(4); this.dv.setUint32(this.p, v >>> 0); this.p += 4; }
    i32(v) { this.need(4); this.dv.setInt32(this.p, v); this.p += 4; }
    str(s) { for (let i = 0; i < s.length; i++) this.u8(s.charCodeAt(i)); }
    bytes(a) { this.need(a.length); this.b.set(a, this.p); this.p += a.length; }
    zeros(n) { this.need(n); this.b.fill(0, this.p, this.p + n); this.p += n; }
    box(type, fn) { const s = this.p; this.u32(0); this.str(type); fn(); this.dv.setUint32(s, this.p - s); }
    full(type, v, flags, fn) { this.box(type, () => { this.u8(v); this.u24(flags); fn(); }); }
    out() { return this.b.slice(0, this.p); }
  }
  function writeM4a(e) {
    const n = e.frames.length, R = e.sampleRate, mediaDur = n * 1024;
    const dataSize = e.frames.reduce((a, f) => a + f.length, 0);
    const showDur = Math.min(e.length, Math.max(0, mediaDur - e.priming));
    const ftyp = new Writer(64);
    ftyp.box('ftyp', () => { ftyp.str('M4A '); ftyp.u32(0); ftyp.str('M4A isommp42'); });
    const ftypB = ftyp.out();
    const build = offset => {
      const w = new Writer(1024 + n * 4);
      const MATRIX = [0x10000, 0, 0, 0, 0x10000, 0, 0, 0, 0x40000000];
      w.box('moov', () => {
        w.full('mvhd', 0, 0, () => { w.u32(0); w.u32(0); w.u32(R); w.u32(showDur); w.u32(0x10000); w.u16(0x100); w.zeros(10); MATRIX.forEach(x => w.i32(x | 0)); w.zeros(24); w.u32(2); });
        w.box('trak', () => {
          w.full('tkhd', 0, 3, () => { w.u32(0); w.u32(0); w.u32(1); w.u32(0); w.u32(showDur); w.zeros(8); w.u16(0); w.u16(1); w.u16(0x100); w.u16(0); MATRIX.forEach(x => w.i32(x | 0)); w.u32(0); w.u32(0); });
          w.box('edts', () => w.full('elst', 0, 0, () => { w.u32(1); w.u32(showDur); w.i32(e.priming); w.u32(0x10000); }));
          w.box('mdia', () => {
            w.full('mdhd', 0, 0, () => { w.u32(0); w.u32(0); w.u32(R); w.u32(mediaDur); w.u16(0x55c4); w.u16(0); });
            w.full('hdlr', 0, 0, () => { w.u32(0); w.str('soun'); w.zeros(12); w.str('SoundHandler'); w.u8(0); });
            w.box('minf', () => {
              w.full('smhd', 0, 0, () => w.zeros(4));
              w.box('dinf', () => w.full('dref', 0, 0, () => { w.u32(1); w.full('url ', 0, 1, () => {}); }));
              w.box('stbl', () => {
                w.full('stsd', 0, 0, () => {
                  w.u32(1);
                  w.box('mp4a', () => {
                    w.zeros(6); w.u16(1); w.zeros(8); w.u16(e.channelCount); w.u16(16); w.u16(0); w.u16(0); w.u32((R & 0xffff) * 0x10000);
                    // esds: ES_Descriptor > DecoderConfigDescriptor (AAC, audio stream) > DecoderSpecificInfo (the ASC).
                    const desc = (tag, len, fn) => { w.u8(tag); w.u8(0x80); w.u8(0x80); w.u8(0x80); w.u8(len); fn(); };
                    const dsi = 5 + e.asc.length, dcd = 13 + dsi, es = 3 + 5 + dcd + 6, br = e.bitrate || 0;
                    w.full('esds', 0, 0, () => desc(3, es, () => {
                      w.u16(0); w.u8(0);
                      desc(4, dcd, () => { w.u8(0x40); w.u8(0x15); w.u24(0); w.u32(br); w.u32(br); desc(5, e.asc.length, () => w.bytes(e.asc)); });
                      desc(6, 1, () => w.u8(2));
                    }));
                  });
                });
                w.full('stts', 0, 0, () => { w.u32(1); w.u32(n); w.u32(1024); });
                w.full('stsc', 0, 0, () => { w.u32(1); w.u32(1); w.u32(n); w.u32(1); });
                w.full('stsz', 0, 0, () => { w.u32(0); w.u32(n); e.frames.forEach(f => w.u32(f.length)); });
                w.full('stco', 0, 0, () => { w.u32(1); w.u32(offset); });
              });
            });
          });
        });
      });
      return w.out();
    };
    const moovSize = build(0).length;
    if (ftypB.length + moovSize + 8 + dataSize > 0xffffffff) throw new Error('M4A over 4 GB');
    const moov = build(ftypB.length + moovSize + 8);
    const mdat = new Writer(8); mdat.u32(8 + dataSize); mdat.str('mdat');
    return new Blob([ftypB, moov, mdat.out(), ...e.frames], { type: 'audio/mp4' });
  }
  function readM4a(ab) {
    const dv = new DataView(ab), u8 = new Uint8Array(ab);
    const cc = o => String.fromCharCode(u8[o], u8[o + 1], u8[o + 2], u8[o + 3]);
    const boxes = (start, end) => {
      const out = [];
      for (let p = start; p + 8 <= end;) {
        let size = dv.getUint32(p), hdr = 8;
        if (size === 1) { size = Number(dv.getBigUint64(p + 8)); hdr = 16; } else if (size === 0) size = end - p;
        if (size < hdr || p + size > end) break;
        out.push({ type: cc(p + 4), body: p + hdr, end: p + size });
        p += size;
      }
      return out;
    };
    const child = (B, t) => B.find(b => b.type === t);
    if (ab.byteLength < 8 || cc(4) !== 'ftyp') return null;
    const moov = child(boxes(0, ab.byteLength), 'moov');
    if (!moov) return null;
    const M = boxes(moov.body, moov.end), mvhd = child(M, 'mvhd');
    const movieTs = mvhd ? dv.getUint32(mvhd.body + (u8[mvhd.body] === 1 ? 20 : 12)) : 1000;
    for (const trak of M.filter(b => b.type === 'trak')) {
      const T = boxes(trak.body, trak.end), mdia = child(T, 'mdia');
      if (!mdia) continue;
      const D = boxes(mdia.body, mdia.end), hdlr = child(D, 'hdlr'), mdhd = child(D, 'mdhd'), minf = child(D, 'minf');
      if (!hdlr || cc(hdlr.body + 8) !== 'soun' || !mdhd || !minf) continue;
      const ts = dv.getUint32(mdhd.body + (u8[mdhd.body] === 1 ? 20 : 12));
      const stbl = child(boxes(minf.body, minf.end), 'stbl');
      if (!stbl) continue;
      const S = boxes(stbl.body, stbl.end), stsd = child(S, 'stsd');
      if (!stsd || cc(stsd.body + 12) !== 'mp4a') continue;
      // mp4a sample entry: version 0/1/2 sound description, then its boxes (esds; QuickTime: inside wave).
      const e = stsd.body + 8, eEnd = e + dv.getUint32(e), ver = dv.getUint16(e + 16);
      let kids = boxes(e + (ver === 1 ? 52 : ver === 2 ? 72 : 36), eEnd);
      const wave = child(kids, 'wave'); if (wave) kids = kids.concat(boxes(wave.body, wave.end));
      const esds = child(kids, 'esds');
      if (!esds) continue;
      // esds: find the DecoderSpecificInfo (tag 5) inside the DecoderConfigDescriptor (tag 4, AAC = 0x40).
      let p = esds.body + 4, asc = null, oti = 0;
      const len = () => { let v = 0; for (let i = 0; i < 4; i++) { const x = u8[p++]; v = (v << 7) | (x & 127); if (!(x & 128)) break; } return v; };
      while (p < esds.end) {
        const tag = u8[p++], l = len(), end = p + l;
        if (tag === 3) { p += 2; const f = u8[p++]; if (f & 128) p += 2; if (f & 64) p += 1 + u8[p]; if (f & 32) p += 2; continue; }
        if (tag === 4) { oti = u8[p]; p += 13; continue; }
        if (tag === 5) { asc = u8.slice(p, end); }
        p = end;
      }
      if (oti !== 0x40 || !asc) continue;
      const stsz = child(S, 'stsz'), stsc = child(S, 'stsc'), stco = child(S, 'stco') || child(S, 'co64');
      if (!stsz || !stsc || !stco) continue;
      const fixed = dv.getUint32(stsz.body + 4), n = dv.getUint32(stsz.body + 8), sizes = new Uint32Array(n);
      for (let i = 0; i < n; i++) sizes[i] = fixed || dv.getUint32(stsz.body + 12 + 4 * i);
      const big = stco.type === 'co64', nc = dv.getUint32(stco.body + 4), ne = dv.getUint32(stsc.body + 4), frames = [];
      const chunk = k => big ? Number(dv.getBigUint64(stco.body + 8 + 8 * k)) : dv.getUint32(stco.body + 8 + 4 * k);
      for (let x = 0, i = 0; x < ne; x++) {
        const first = dv.getUint32(stsc.body + 8 + 12 * x) - 1, per = dv.getUint32(stsc.body + 12 + 12 * x);
        const last = x + 1 < ne ? dv.getUint32(stsc.body + 8 + 12 * (x + 1)) - 1 : nc;
        for (let k = first; k < last && i < n; k++) { let o = chunk(k); for (let j = 0; j < per && i < n; j++) { frames.push(u8.slice(o, o + sizes[i])); o += sizes[i]; i++; } }
      }
      // Edit list: empty edits (media time -1) are skipped; the first media edit gives priming and length.
      let priming = 0, length = n * 1024;
      const edts = child(T, 'edts'), elst = edts && child(boxes(edts.body, edts.end), 'elst');
      if (elst) {
        const v = u8[elst.body], c = dv.getUint32(elst.body + 4);
        for (let k = 0, q = elst.body + 8; k < c; k++, q += v === 1 ? 20 : 12) {
          const segDur = v === 1 ? Number(dv.getBigUint64(q)) : dv.getUint32(q), mt = v === 1 ? Number(dv.getBigInt64(q + 8)) : dv.getInt32(q + 4);
          if (mt === -1) continue;
          priming = mt;
          length = Math.min(Math.round(segDur * ts / movieTs), n * 1024 - priming);
          break;
        }
      }
      const a = parseAsc(asc), sampleRate = a.sampleRate || ts;
      if (ts !== sampleRate) { priming = Math.round(priming * sampleRate / ts); length = Math.round(length * sampleRate / ts); }
      return { sampleRate, channelCount: a.channelCount || dv.getUint16(e + 24), asc, priming, length, frames, bitrate: 0, encoder: null, objectType: a.objectType };
    }
    return null;
  }

  // =========================================================================================================
  // Input to PCM: PCM, AudioBuffer, WAV (read here), or anything decodeAudioData opens.
  // =========================================================================================================
  async function toPcm(input, sampleRate = 48000) {
    if (input && input.planes) return input;
    if (typeof AudioBuffer === 'function' && input instanceof AudioBuffer) return fromAudioBuffer(input);
    const ab = input instanceof ArrayBuffer ? input : await input.arrayBuffer();
    const wav = readWav(ab);
    if (wav) return wav;
    return fromAudioBuffer(await new OfflineAudioContext(2, 1, sampleRate).decodeAudioData(ab.slice(0)));
  }

  // =========================================================================================================
  // encode: input -> PCM -> 44.1/48 kHz, 1-2 channels -> AAC frames -> M4A.
  // =========================================================================================================
  async function encode(input, opts = {}) {
    let pcm = await toPcm(input);
    const rate = opts.sampleRate || (pcm.sampleRate === 44100 || pcm.sampleRate === 48000 ? pcm.sampleRate : 48000);
    const ch = opts.channels || Math.min(2, pcm.planes.length);
    pcm = await resample(pcm, rate, ch);
    const enc = await createEncoder({ sampleRate: rate, channels: ch, bitrate: opts.bitrate, encoder: opts.encoder || 'auto' });
    const n = pcm.planes[0].length, step = rate;           // 1 s blocks
    try {
      for (let i = 0; i < n; i += step) {
        await enc.push(pcm.planes.map(p => p.subarray(i, Math.min(n, i + step))));
        if (opts.onProgress) opts.onProgress(Math.min(1, (i + step) / n));
      }
      const r = await enc.finish();
      r.blob = writeM4a(r);
      return r;
    } catch (e) { enc.close(); throw e; }
  }

  // =========================================================================================================
  // decode: Encoded or M4A -> PCM with the priming removed. AudioDecoder when it takes this ASC (all frames
  // decoded, then cut to priming .. priming + length), else decodeAudioData of the M4A (the browser applies
  // the edit list). Other files: decodeAudioData at opts.sampleRate (default 48000).
  // =========================================================================================================
  async function decodeFrames(e) {
    const cfg = { codec: 'mp4a.40.' + (parseAsc(e.asc).objectType || 2), sampleRate: e.sampleRate, numberOfChannels: e.channelCount, description: e.asc };
    try { if (typeof AudioDecoder !== 'function' || !(await AudioDecoder.isConfigSupported(cfg)).supported) return null; } catch (x) { return null; }
    const out = [];
    let err = null, rate = e.sampleRate, C = e.channelCount;
    const dec = new AudioDecoder({
      output: a => {
        rate = a.sampleRate; C = a.numberOfChannels;
        const planes = [];
        for (let c = 0; c < C; c++) { const p = new Float32Array(a.numberOfFrames); a.copyTo(p, { planeIndex: c, format: 'f32-planar' }); planes.push(p); }
        out.push(planes); a.close();
      },
      error: x => { err = x; }
    });
    dec.configure(cfg);
    e.frames.forEach((f, i) => dec.decode(new EncodedAudioChunk({ type: 'key', timestamp: Math.round(i * 1024 * 1e6 / e.sampleRate), data: f })));
    await dec.flush(); dec.close();
    if (err) throw err;
    // HE-AAC: the decoder may output at twice the ASC rate; priming and length scale with it.
    const k = rate / e.sampleRate, start = Math.round(e.priming * k), len = Math.round(e.length * k);
    const planes = [];
    for (let c = 0; c < C; c++) {
      const p = new Float32Array(len);
      let pos = 0;
      for (const b of out) {
        const src = b[c], s0 = Math.max(0, start - pos), s1 = Math.min(src.length, start + len - pos);
        if (s1 > s0) p.set(src.subarray(s0, s1), pos + s0 - start);
        pos += src.length;
      }
      planes.push(p);
    }
    return { sampleRate: rate, planes };
  }
  async function decode(input, opts = {}) {
    let e = input && input.frames && input.asc ? input : null, ab = null;
    if (!e) { ab = input instanceof ArrayBuffer ? input : await input.arrayBuffer(); e = readM4a(ab); }
    if (e) {
      const r = await decodeFrames(e);
      if (r) return r;
      const bytes = ab || await writeM4a(e).arrayBuffer();
      return fromAudioBuffer(await new OfflineAudioContext(e.channelCount, 1, e.sampleRate).decodeAudioData(bytes.slice(0)));
    }
    return toPcm(ab, opts.sampleRate || 48000);
  }

  // =========================================================================================================
  // Encode options: a settings panel can be built from this list. def null = chosen from the input.
  // =========================================================================================================
  const OPTIONS = [
    { key: 'encoder', label: 'Encoder', type: 'select', opts: [['auto', 'Auto'], ['native', 'Browser'], ['builtin', 'Built-in']], def: 'auto',
      desc: "Auto: the browser's AAC encoder when it has one and its delay can be measured, else the built-in one. Browser: the browser's or an error. Built-in: always this file's encoder (same output on every browser)." },
    { key: 'bitrate', label: 'Bitrate', type: 'select', opts: [[null, 'Auto'], [64000, '64 kb/s'], [96000, '96 kb/s'], [128000, '128 kb/s'], [160000, '160 kb/s'], [192000, '192 kb/s'], [256000, '256 kb/s'], [320000, '320 kb/s']], def: null,
      desc: 'Target bits per second for all channels. Auto: 192 kb/s stereo, 96 kb/s mono.' },
    { key: 'sampleRate', label: 'Sample rate', type: 'select', opts: [[null, 'Auto'], [44100, '44.1 kHz'], [48000, '48 kHz']], def: null,
      desc: "Output rate. Auto: the input's if it is 44.1 or 48 kHz, else 48 kHz (other rates are resampled)." },
    { key: 'channels', label: 'Channels', type: 'select', opts: [[null, 'Auto'], [1, 'Mono'], [2, 'Stereo']], def: null,
      desc: "Output channels. Auto: the input's, at most 2 (more are mixed down to stereo)." }
  ];

  return { encode, decode, createEncoder, support, readM4a, writeM4a, readWav, writeWav, resample, toAudioBuffer, fromAudioBuffer, parseAsc, OPTIONS, version: '1.0.0' };
})();

export { AacCodec };
