# Latency — lag pass v0.12.0

Caitlyn reported horrible lag on tablet (v0.11.0). Root cause was CPU,
not one big buffer: the pedal worklet ran **all 14 pedals on every
sample even when switched off**, calling `exp`/`log`/`pow`/trig and
allocating (EQ key string, drive closures) per sample. When the audio
thread can't keep up, Android/WebView grows its buffers — that growth
is the lag you feel, and it gets worse the longer you play.

## Measured (Node, 48 kHz, 128-sample blocks, % of one desktop core)

| Scenario | v0.11.0 | v0.12.0 |
|---|---|---|
| All off (bypass) | 19.2% | **0.3%** |
| Cab only | 19.3% | 0.7% |
| Overdrive + cab | 25.0% | 3.8% |
| Typical preset (od/chorus/delay/reverb/cab) | 46.5% | **8.7%** |
| Jimi (fuzz/wah/vibe/cab) | 52.7% | 9.0% |
| All 14 on at once | 80.6% | 52.3% |

A tablet core is several times slower than the bench core, so v0.11.0
typical presets were at/over the real-time budget on device.
Tuner pitch detection was 4.7 ms/call at 60 fps (~28% of the main
thread); now 2.0 ms at 20 Hz (~4%), and skipped while the tuner
drawer is closed on tablet.

## What changed

- **Zero-cost bypass**: off pedals (after their 12 ms crossfade) are
  skipped entirely; state is reset on switch-on so frozen delay/reverb
  tails can't burst back.
- **Precomputed coefficients/tables**: no `exp`/`log`/`pow`/trig or
  allocation in the per-sample loop; compressor/wah/EQ/synth/delay-time
  control updates run per-block or at 16-sample control rate.
- **Numeric state arrays** instead of string-keyed object lookups per
  sample; mix/amount smoothing only for pedals actually transitioning.
- **Oversampler**: mask ring buffers, inlined waveshapers (no closure
  per sample). Still 4x FIR — pedal sound/alias tests unchanged.
- **`latencyHint: "interactive"`** AudioContext (smallest stable
  hardware buffer; the default hint can add 100+ ms on Android).
- **getUserMedia**: mono, `latency: {ideal: 0}`, echo cancellation /
  noise suppression / auto-gain all off (they were already off).
- **UI**: tuner 20 Hz + change-only DOM writes + transform needle;
  looper progress 10 Hz transform, idle-cheap; cab images async decode.
- **Android**: keep-screen-on + hardware layer for the WebView.
- The status line now shows measured output latency
  (`ctx.outputLatency`) when the device reports it.

## Latency budget (typical, wired)

| Stage | ~ms |
|---|---|
| USB/digital input or mic ADC | 3–10 |
| getUserMedia + worklet block (128 @ 48k) | 3–8 |
| Pedal DSP (no lookahead; oversampler FIR group delay) | ~1 |
| Output buffer (interactive hint) | 5–20 |
| DAC + wired headphones | 1–3 |
| **Total** | **~15–40** |

Bluetooth headphones/speakers add 100–300 ms on their own — no app
setting can fix that. Use wired headphones or the tablet speaker.

## Settings to check if it still lags

1. Wired headphones (not Bluetooth).
2. Monitor on, and pick the digital/USB input in the Input panel.
3. Close other apps; plug in power (battery saver throttles CPU).
4. Check the status line's reported output latency after starting.
5. All-14-pedals-at-once is still heavy by design (3 oversampled
   drives + synth tracking + harmonizer); normal presets are ~9%.

Not yet tested on Caitlyn's tablet — first install is the real test.

## v0.15.0 — native AAudio engine (lag still reported after v0.12)

v0.12 fixed CPU, but the WebView path itself has a floor no JS can
remove. Quantified remaining sources (48 kHz):

| Stage | Web Audio path | Native AAudio path |
|---|---|---|
| ADC / USB interface transport | 3–10 ms | 3–10 ms (same hardware) |
| Capture stack | getUserMedia/WebView: typically 20–60 ms, sometimes 100+ | AAudio input buffer: 2 bursts ≈ 4–8 ms |
| Worklet quantum (128 frames) | 2.7 ms + scheduling | — (callback = burst) |
| Sample-rate conversion | if ctx rate ≠ device rate: 2–10 ms | matched to device native rate: 0 |
| Drive oversampler FIR group delay | 4x/64-tap: 15.75 samples ≈ 0.33 ms | 2x/16-tap: 7.5 samples ≈ 0.16 ms |
| Reverb pre-delay / harmonizer window | intentional effect, not lag | same |
| Analyser (2048) | parallel tap, 0 ms on monitor path; CPU only | not running in native monitor |
| Output buffer | outputLatency typically 10–40 ms WebView | 2 bursts ≈ 4–8 ms |
| DAC + wired headphones | 1–3 ms | 1–3 ms |
| Bluetooth out | +100–300 ms | +100–300 ms (unchanged — use wired) |
| **Estimated total (wired)** | **~40–120 ms** | **~10–25 ms** |

### What shipped

- **Native engine (default for Monitor)**: C++ AAudio duplex —
  `LOW_LATENCY` performance mode, exclusive sharing with shared
  fallback, unprocessed input preset, device native sample rate,
  buffer = burst × 2 (Lowest) / × 4 (Balanced) / × 8 (Stable).
  Input device = Audio input 1 (USB/wired first, same rule as JS);
  if that device id refuses, retries shared then system default —
  input 1 fallback preserved. All 14 pedals + 15 modeled cabs
  ported (same chain/levels; drives 2x oversampled, host-measured
  typical preset ≈2% of a desktop core, cab 10 kHz −44 dB).
- **Engine + Buffer selectors** in Pedals card, persisted.
  Latency readout shows estimated native round-trip + stream info,
  or Web output latency in Web mode.
- **Fallback**: native start failure → Web Audio monitor, status
  says so. Web engine remains for looper/recorder/video (they tap
  the JS stream); tuner pauses during native monitor and returns
  when Monitor turns off (JS input restarts automatically).
- If Lowest crackles on your tablet, Balanced adds ~4–8 ms and is
  usually rock solid; Stable for all-14-pedals presets.

Honest limits: not yet measured on Caitlyn's tablet/USB interface —
the readout's burst/buffer numbers after install are the real
figures. Exclusive mode may be refused by some USB interfaces
(shared fallback is automatic). Bluetooth still dominates
everything; wired headphones or speaker only.
