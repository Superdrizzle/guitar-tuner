![Guitar Tuner](docs/branding/banner.png)

# Guitar Tuner 🎸

**Plug in. Tune up. Play loud.** Guitar tuner, recorder and simulated pedalboard — an open source Android app (APK) for tuning, recording and playing guitar through digital input or microphone.

[![Release](https://img.shields.io/github/v/release/Superdrizzle/guitar-tuner)](https://github.com/Superdrizzle/guitar-tuner/releases/latest) [![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE) ![Android 8.0+](https://img.shields.io/badge/Android-8.0%2B-green.svg)

**[⬇ Download the latest APK](https://github.com/Superdrizzle/guitar-tuner/releases/latest)** — tap the APK to install; future updates come from inside the app.

## 🎬 Demo — Plug in. Tune up. Play loud.

https://github.com/user-attachments/assets/669682ec-6e83-494d-8351-897105fff3bb

## Features

- 🎸 **Tuner** — accurate chromatic tuning for every string
- 🔌 **Digital guitar input** — plug in via USB audio interface / digital input for clean, direct signal
- 🎤 **Microphone mode** — tune and record acoustic guitar with the phone mic, no cables needed
- ⏺️ **Recorder** — record your playing (pedal sound included) and play it back
- 📹 **Video recorder** — camera video + guitar audio together: front/back preview, processed (pedals + cab) / raw / processed + room-mic audio, 480p/720p/1080p, MP4 when supported (WebM fallback), saved to Movies/GuitarTuner with share; camera off until opened
- 🔁 **Looper / backing track** — record a loop through your pedal chain (free length or 1/2/4/8 bars synced to metronome BPM, with count-in and optional click), overdub layers, undo last layer, clear, save the mix as WAV; or load an MP3/WAV backing track and loop it at 0.5–1.5× speed
- 🎛️ **14 pedals** — noise gate, compressor, wah, overdrive, distortion, fuzz, vibe, EQ, harmonizer, synth, chorus, delay, reverb and cab sim (16 modeled cabinets incl. bass 8x10 incl. Orange-style, tweed 4x10 and full stacks), switch by icon
- 🎸 **Amp + Rig** — 9 amp heads, transpose ±12, stereo doubler, mic/IR loader, 9-band EQ, scenes/setlists, MIDI learn, tone-match EQ
- 🎚️ **Presets** — factory style presets (Vintage Strat, Jimi-Style Strat, Classic Rock Les Paul, Purple Rain + Solo, Grunge, Acoustic, John Mayer Style, Rage Against the Machine Style, Tool Style) plus saveable user presets: save/save-as/rename/delete, export/import JSON; a preset captures every pedal, cabinet and master volume ([recipes](docs/PRESETS.md))
- 🕰️ **Metronome** — tap tempo, 40–220 BPM, beats/bar, practice timer
- 🎼 **Alternate tunings** — Drop D, half/whole step down, Drop C, DADGAD, Open G/D/E
- ⬆️ **Easy updates** — the app checks GitHub Releases and offers one-tap download

## Status

✅ v0.16.0 — Neural DSP gap pass: 9 amp heads (clean/tweed/chime/crunch/high-gain/Orange/boutique/plexi/bass) with gain/tone-stack/presence/master + sag, transpose ±12, stereo doubler, custom IR WAV loader + mic type/distance/position/blend, drag-reorder post chain + parallel delay/reverb, 8 scenes/preset, setlists, preset explorer (search/tags/favorites/recent), Global Lock, undo/redo, Web MIDI learn (wah/master/amp gain/transpose, program=preset, notes=scenes), 9-band EQ + HP/LP, bass amp/cab/presets, tone-match EQ wizard (honestly not Neural Capture). Native + Web DSP parity. Not feasible: ML Neural Capture training, DAW VST/AU, cloud library. v0.15.2 — recording download crash fix (blob: download links killed the app via DownloadManager; takes now stream-save to Music/Movies/GuitarTuner via MediaStore, no storage permission on Android 10+, SAF picker fallback, failures are status messages). v0.15.1 — native compile fix (PCM_FLOAT enum; API 28+ AAudio setters via runtime dlsym, minSdk 26 kept). v0.15.0 — native AAudio low-latency monitor engine (all pedals/cabs in C++, Lowest/Balanced/Stable buffers, latency readout, Web fallback; docs/LATENCY.md). v0.14.0 — camera video recorder (audio+video, processed/raw/room-mic, MP4/WebM, Movies/GuitarTuner save + share; camera permission on open only, input 1 untouched). v0.13.4 — audio input 1 device-blocked fix (exact-device NotAllowed falls through ideal/default instead of stopping; permission steps only if default denied too). v0.13.3 — microphone permission fix (single permission dialog, queued WebView grants, retry on grant, exact Settings steps on denial; either input works once allowed). v0.13.2 — audio input 1 fix (real-device list, input 1 default, getUserMedia fallback chain so stale USB ids / rejected mono-latency requests no longer kill the input). v0.13.1 — phone cabinet selection button (🔊 Cabs in Pedals, current cab labelled, Back to pedals; tablet rail unchanged). v0.13.0 — 10 more modeled cabinets (15 total): Orange-style 4x12, tweed 4x10, British full stack 8x12, Recto-style oversized, 5150-style, vintage-modern, Hiwatt-style, Deluxe-style 1x12, oversized 2x12, metal full stack 8x12 — each with cab image, style models not IRs. v0.12.0 — lag elimination pass: zero-cost bypass pedals, precomputed DSP coefficients, interactive-latency audio (typical preset DSP CPU 46.5% -> 8.7% of a core; docs/LATENCY.md). v0.11.0 — tablet full-width layout, fixed labelled left rail, cabinet images on the cab selector; old pedal icons restored (visible on load) and presets carry pedal icons: picker on save, make-a-preset-from-an-icon quick-create. v0.10.0 — pedal presets (9 factory style tones + Purple Rain Solo, saveable user presets with export/import) and 3 new pedals (wah, vibe, EQ) plus delay time. v0.10.0 remains the previous release. APKs on [GitHub Releases](https://github.com/Superdrizzle/guitar-tuner/releases); history in [CHANGELOG.md](CHANGELOG.md); branding in [docs/branding/BRANDING.md](docs/branding/BRANDING.md).

## Build

Requires JDK 17 and Android SDK 35.

```sh
gradle assembleDebug
# app/build/outputs/apk/debug/app-debug.apk
node tests/looper.test.js   # unit tests, no dependencies
```

Releases are built by the **Build and release APK** GitHub Actions workflow (manual dispatch with a version, or push a `v*` tag). `scripts/build-apk.sh` is a manual fallback for environments where Gradle can't run; it reads the version from `app/build.gradle`.

## Project layout

- `app/src/main/java/` — Android WebView shell (mic/camera permission, video save/share, file download)
- `app/src/main/assets/www/` — the app: `app.js` (tuner/recorder/metronome/updates), `pitch.js` (YIN pitch detection), `pedals.js` (pedal DSP), `presets.js` (factory/user presets), `looper.js`, `video.js` (camera recorder), `index.html`, `style.css`
- `tests/` — Node unit tests
- `docs/branding/` — logo/banner/social assets + generator

Contributions welcome — see [CONTRIBUTING.md](CONTRIBUTING.md).

The tuner/recorder UI lives in `app/src/main/assets/www/` (pitch detection in `pitch.js`, YIN-style), wrapped by a small Android WebView shell that grants microphone access. Audio input selection uses the standard media-devices API, so USB/digital interfaces and the built-in microphone both show up in the picker.

## Credits

Pedal DSP is inspired by [ToobAmp](https://github.com/rerdavies/ToobAmp) by Robin E. R. Davies (MIT) — CE-2-style chorus, damped-feedback delay, Freeverb-style reverb and oversampled gain stages, reimplemented for Web Audio (AudioWorklet) since ToobAmp itself is native LV2 for Raspberry Pi/PiPedal. Cabinets are physical-style models, not captured IRs. Full audit, sources and licenses: [docs/PEDALS-CABINETS.md](docs/PEDALS-CABINETS.md).

## License

MIT — see [LICENSE](LICENSE).

## Support ☕

If this is useful, you can support development: **[buymeacoffee.com/Superdrizzle](https://buymeacoffee.com/Superdrizzle)**

<p align="center"><a href="https://buymeacoffee.com/Superdrizzle"><img src="docs/bmc-qr.svg" alt="Buy Me a Coffee QR code" width="180"></a></p>
