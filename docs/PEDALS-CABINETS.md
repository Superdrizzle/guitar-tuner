# Pedals & cabinets — quality audit and sources

## The repo provided originally

**ToobAmp** — https://github.com/rerdavies/ToobAmp by Robin E. R. Davies
(MIT). A set of high-quality LV2 guitar plugins for Raspberry Pi/PiPedal:
CE-2 chorus replica, damped delay, Freeverb, noise gate, oversampled
gain stages, CabSim EQ modeler and Cab IR convolution. ToobAmp is native
C++/LV2, so this app **reimplements the ideas** for Web Audio
(AudioWorklet) — no ToobAmp code is copied.

## Audit findings (v0.8.1) and fixes (v0.9.0)

| Area | Was | Now |
|---|---|---|
| Oversampling | Zero-stuffing into a one-pole (weak anti-aliasing) | 4x Blackman windowed-sinc FIR interpolation + decimation on overdrive/distortion/fuzz |
| Coefficients | Fixed per-sample constants (behaviour changed with sample rate) | All time constants scaled by sample rate |
| Reverb | 6-comb Schroeder, metallic | Freeverb-style 8 combs + 4 allpasses, predelay, damping |
| Synth | Zero-crossing pitch (octave jumps) | Autocorrelation tracking with octave guard + glide |
| Gate | No hysteresis/hold, chatter | Sidechain highpass, hysteresis, 60 ms hold |
| Delay | Clean feedback | Damped + highpassed + soft-saturated feedback |
| Switching | Instant on/off (clicks), zipper amounts | 12 ms crossfades, 30 ms amount smoothing |
| Levels | Drives ~+10 dB jump, cab +gain, hard clip at ±1 | Level-matched per pedal, DC blocker, soft-knee limiter |
| Cabinets | 2 lowpasses + thump/air blend, dry fizz mixed in | 15 modeled cascades (below), full-wet |

Measured in Node against the real worklet processor (`tests/pedals.test.js`):
bypass level-transparent; every pedal RMS level-matched at amount 0.7;
alias bins < 0.01 at max drive with a 7 kHz probe; all pedals at max,
peak ≤ 1, no NaN; cabinet 10 kHz rolloff −24…−39 dB vs 500 Hz.

## Cabinets — modeled, not captured

The 15 cabinets are **physical-style models**. Original 5: Twin 2×12 open,
AC30 2×12 open, Greenback 4×12 closed, 1×12 open combo, 4×12 slant.
Added v0.13.0 (popular/recommended styles from cab roundups — Guitar World,
Thomann, retailer best-seller lists): Orange-style 4×12 (V30-style, tight
floor-coupled lows, upper-mid bark), tweed 4×10 (loose lows, honking mids),
British full stack 8×12, Recto-style oversized 4×12 (scooped, dark),
5150-style 4×12 (bright upper mids), vintage-modern 4×12 (Greenback/V30 mix),
Hiwatt-style 4×12 (flat, extended top), Deluxe-style 1×12 (scooped, glassy),
oversized 2×12, metal full stack 8×12 (max low weight). Style names only,
no logos/trademark artwork; each card image is generated photo-style art of
that cabinet type. Only the selected cab runs (10 biquads), so extra cabs
cost zero CPU — the v0.12 lag fix is unchanged.
a cascade of biquads for speaker/box resonance, mid character,
cone-breakup presence peak and notch, and three lowpass sections for the
steep real-speaker high-frequency rolloff. The Cab Sim slider is
darkness→brightness. They are **not impulse responses captured from real
cabinets**, and are labeled "modeled" in the UI.

### Highest-quality redistributable IRs found (future upgrade path)

- **Darwin's Cat Guitar Cab Builder** — https://darwinscat.com/audio-tools/guitar-cab-builder
  Physical-model cabinet IRs, ready-made packs at 44.1/48/96 kHz,
  **CC BY 4.0**: usable in software/devices/commercial products with
  credit ("IR: Darwin's Cat, darwinscat.com"). Best license + quality
  combination found. Not bundled yet: archives could not be fetched and
  verified from the build environment, and unverified binaries don't ship.
  Next step: download TOP 12 pack, verify license file in archive, bundle
  3–5 IRs with credit here and in-app, load via ConvolverNode.
- **Adventure Kid AK-SPKRS** — https://www.adventurekid.se/akrt/free-reverb-impulse-responses/
  Real captured speaker/cab IRs, CC BY 4.0 with credit. Older captures,
  quality varies.
- Commercial packs (OwnHammer, Celestion, York Audio) are higher quality
  still but their licenses do **not** allow redistribution in an
  open-source app, so they are not used.

## Honest limits

- Not tested on a real device/digital input in this pass — latency,
  feedback behaviour and perceived quality need Caitlyn's install test.
- Modeled cabinets approximate magnitude response; they lack the
  phase/room detail of a captured IR.
- Harmonizer is a delay-line pitch shifter (formants shift too), synth is
  monophonic. Both are now level-matched and click-free, not studio-grade.
