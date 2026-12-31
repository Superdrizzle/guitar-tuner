# Changelog

## v0.16.0
- Neural DSP feasible-gap pass. Amp heads: 9 style models (American Clean, Tweed, British Chime, British Crunch, Modern High Gain, Orange-style, Boutique Smooth, Plexi Stack, Bass Amp) with gain/bass/mid/treble/presence/master, power-supply sag, amp images (color cards), native C++ + Web worklet parity, 11 new factory presets (21 total).
- Transpose ±12 semitones (full-wet pitch shift) + stereo Doubler (native stereo output + Web 2-channel worklet).
- Custom IR loader: user WAV decoded, peak-normalized, first 512 taps FIR convolution with mix control (native + web); mic type (dynamic/ribbon/condenser), distance, center-to-edge position and blend reshape modeled cabs. Darwin's Cat CC BY IRs still not fetched/verified, so loader only — no unverified binaries shipped.
- Chain: drag/button reorder of chorus/delay/reverb post chain + parallel delay/reverb blend.
- Scenes (8 per preset, save/recall pedal snapshots), setlists (add/next), Preset Explorer (search, tags, favorites, recent-first), Global Lock (gate/transpose/doubler/output), undo/redo edit history.
- MIDI/expression: Web MIDI connect + CC learn for wah/master/amp gain/transpose, program change selects preset, notes recall scenes. Android USB MIDI surfaces via Web MIDI where the WebView supports it.
- 9-band EQ (63 Hz–12 kHz) + high/low-pass extending the 3-band EQ pedal; old presets compatible.
- Bass mode: bass amp head, bass 8x10 modeled cab (16 cabs), bass factory presets.
- Tone-match wizard: DI vs target file spectrum -> 9-band EQ match profile. Honestly labeled EQ match, NOT Neural Capture (no ML capture training, no DAW VST/AU plugin, no cloud library — not feasible in this app).
- Looper layers untouched (phase-reset-on-restart left as-is per direction). Input 1 fallback and native low-latency path preserved.

## v0.15.2
- Recording download crash fix: tapping download on a take shut the app down. Root cause was not SD-card permission — audio takes, looper WAV and video takes used blob: download links, and the WebView download listener fed the blob: URL to DownloadManager (http/https only), throwing uncaught. All saves now stream in 256 KB slices through a unified AndroidSaver bridge: MediaStore Music/GuitarTuner (audio + looper), Movies/GuitarTuner (video), Downloads/GuitarTuner (other), no storage permission on Android 10+ (scoped storage); WRITE_EXTERNAL_STORAGE is declared maxSdkVersion 28 and requested at save time only on Android 8-9, with a SAF "Save as" picker fallback everywhere. Audio/video takes auto-save while recording (preview retained only up to a cap, so long takes cannot OOM), looper WAV and take download buttons save through the bridge, Share uses a content:// provider for legacy files, the download listener ignores non-http URLs, and every native/JS save failure is caught and shown as a status message instead of crashing. Includes the v0.15.1 native compile fix.

## v0.15.1
- Native compile fix: AAUDIO_FORMAT_FLOAT -> AAUDIO_FORMAT_PCM_FLOAT; AAudioStreamBuilder_setInputPreset/setUsage/setContentType (API 28+) are now resolved at runtime via dlsym behind an API-level check, so the engine compiles and runs on minSdk 26 while API 28+ devices still get unprocessed input / game usage / music content type. No behavior change otherwise.

## v0.15.0
- Native low-latency engine (lag still present after v0.12 CPU pass): Monitor now defaults to a C++ AAudio duplex engine — LOW_LATENCY mode, exclusive sharing with shared fallback, unprocessed input, device native sample rate, buffer = burst x2/x4/x8 (Lowest/Balanced/Stable selector). All 14 pedals + 15 modeled cabs ported to native DSP (same chain/levels, drives 2x oversampled for half the FIR group delay; host-measured typical preset ~2% CPU). Audio input 1 (USB/wired first) with shared/default fallback preserved; any native failure falls back to Web Audio monitor automatically. Engine selector (Native/Web) + latency readout in Pedals card. Tuner pauses during native monitor (JS input freed for the native engine) and returns on Monitor off; looper/recorder/video stay on the Web engine. Estimated wired round-trip ~10-25 ms native vs ~40-120 ms WebView (docs/LATENCY.md). Wired headphones still required — Bluetooth adds 100-300 ms no engine can fix. Not yet measured on device.

## v0.14.0
- Camera video recorder: record audio + video together (📹 Video card / tablet rail). Camera preview with front/back toggle, mirror on front camera, privacy indicator (camera-on / ● REC), timer, 480p/720p (default)/1080p at 30 fps. Audio modes: Processed guitar (pedals + cab, default), Raw guitar input, or Processed + camera mic (room). Processed/Raw open the camera video-only, so Audio input 1 is never stolen or re-opened; only room mode asks for the camera microphone, with a video-only fallback if the mic is busy. One MediaRecorder stream (camera video track + chosen audio track) keeps audio/video in sync. Saves MP4 when the device supports it, otherwise WebM; on Android takes stream to Movies/GuitarTuner with a Share button (blob downloads don't work in WebView), plus in-app playback and download. Camera permission is only requested when the camera is opened (never at launch), through the same single-dialog queued WebView grant as the mic (audio + video capture). Camera/recording off by default: no camera stream or extra DSP when not in use, lag fix untouched. Not yet tested on a real device camera.

## v0.13.4
- Audio input 1 blocked despite Microphone permission allowed: Android WebView can return NotAllowedError for one specific USB/digital deviceId while the default input opens fine, and v0.13.3 stopped after the first NotAllowedError, blocking the fallback. Now a device-specific NotAllowed skips exact -> ideal (closest match to input 1) -> default -> bare, each category tried once (genuine permission denial still cannot re-prompt in a loop), status says the selected input was blocked by the device and names the input actually opened, and the auto-retry of input 1 no longer fights a device-blocked fallback. Permission steps are shown only when the default input is denied too.

## v0.13.3
- Microphone permission fix ("couldn't open audio input — not allowed"): the page auto-started and called getUserMedia while the Android permission dialog was still up, the shell asked for permission a second time (Android auto-denies that), and every fallback attempt re-asked. Now: one system dialog at a time, WebView permission requests queued and granted audio-capture-only, page retries opening the input once on grant, denial shows exact steps (Settings > Apps > Guitar Tuner > Permissions > Microphone > Allow, then tap ↻), and getUserMedia stops after one NotAllowedError instead of re-prompting. Either input (default or Audio input 1) works once allowed.

## v0.13.2
- Audio input 1 fix: input list now drops empty/pseudo deviceIds (pre-permission enumeration made "Audio input 1" unselectable, same value as Default), Audio input 1 (first real input) is the default and a stale USB deviceId heals to it instead of a dead selection. Opening an input uses a fallback chain — exact device with mono/zero-latency, exact device plain, ideal device, default, bare — so a rejected channel/latency request or re-enumerated USB id no longer kills the input; status names the actual device and notes fallback settings. Old source/analyser nodes disconnected on switch; disconnects reported. Lag settings unchanged on the first attempt.

## v0.13.1
- Phone cabinet selection: obvious 🔊 Cabs button in the Pedals card (current cabinet named underneath) opens the 15-cab image selector; tap a cab to load it, ← Back to pedals returns. Preset loads and cab taps keep the button label, card highlight and aria-pressed in sync. Tablet left-rail Cabs unchanged.

## v0.13.0
- 10 more high-quality modeled cabinets (15 total), popular/recommended styles: Orange-style 4x12 (V30-style), tweed 4x10, British full stack 8x12, Recto-style oversized 4x12, 5150-style 4x12, vintage-modern (Greenback/V30-mix) 4x12, Hiwatt-style 4x12, Deluxe-style 1x12, oversized 2x12, metal full stack 8x12. Each a distinct multi-resonator model with measured response and a photo-style cab image (no logos); style models, not captured IRs. Selector grid handles 15 on tablet + phone; presets backward compatible; unselected cabs cost zero CPU (lag fix kept).

## v0.12.0
- Lag elimination pass (see docs/LATENCY.md): off pedals are now truly zero-cost (all 14 ran every sample before, even in bypass), coefficients precomputed, no per-sample exp/log/allocations in the audio thread, numeric state arrays. Measured DSP CPU: bypass 19.2% -> 0.3% of a core, typical preset 46.5% -> 8.7%, Jimi preset 52.7% -> 9.0%. Pedal sound unchanged (4x oversampling kept, alias/level tests pass).
- AudioContext uses latencyHint interactive (smallest stable buffer); getUserMedia mono + zero-latency request, processing off; status line shows measured output latency. Wired headphones recommended — Bluetooth adds 100-300 ms.
- Tuner pitch detection 20 Hz (was 60), 2048 buffer, skipped while tuner drawer closed on tablet; change-only DOM writes, transform needle/looper bar. Android keep-screen-on + hardware layer.

## v0.11.0
- Tablet layout fixed: full-width on tablets (700px+, landscape and portrait) instead of the narrow 560px phone column — pedal grid fills the screen, panels open as drawers beside the left rail.
- Left rail icons fixed and labelled (Pedals home, Tuner, Metro, Input, Record, Looper, Cabs): every icon opens/closes its panel, active state + aria-pressed stay in sync, Escape returns to Pedals, swipe-to-cabs only from the screen edge so sliders no longer trigger it.
- Cabinet images: each of the 5 modeled cabs now shows a photo-style image of that cabinet type (2x12 silver-grille combo, British diamond-grille 2x12, 4x12 salt-and-pepper, 1x12 combo, 4x12 slant; no logos) on its selector card, on tablet and phone. Keyboard selectable.
- Old pedal icons back front and centre: the original v0.2.1 icon row (compressor/overdrive/distortion/chorus/delay artwork unchanged, same style for the newer pedals) now shows immediately on load, before audio/monitor starts.
- Presets off those icons: every preset (factory + yours) carries a pedal icon shown on its chip; icon picker on save, "Make preset from selected icon" quick-create (that pedal + cab on), double-tap a picker icon or long-press a pedal icon to make a preset from it. Icon persists in save/export/import JSON; older presets without one get their first switched-on pedal's icon.

## v0.10.0

- Pedal presets: 9 factory style presets (Vintage Strat, Jimi-Style Strat, Classic Rock Les Paul, Purple Rain, Grunge, Acoustic, John Mayer Style, Rage Against the Machine Style, Tool Style) + Purple Rain Solo, researched from the original rigs and documented in docs/PRESETS.md. Save your own presets (every pedal, cabinet and master captured), save-as/rename/delete, export/import JSON, last preset restored on launch. Factory presets are read-only; saving one makes your copy.
- 3 new pedals at the v0.9 quality standard: wah (envelope sweep + park position), vibe (Uni-Vibe-style throb), 3-band EQ; delay gained a time control (60 ms–1.4 s).

## v0.9.0
- Pedal/cabinet quality pass: proper 4x FIR oversampling on overdrive/distortion/fuzz, sample-rate-scaled coefficients everywhere, smoothed on/off + amounts, level-matched outputs, soft-knee limiter.
- Reverb upgraded to Freeverb-style 8-comb/4-allpass; synth pitch tracking via autocorrelation; gate hysteresis/hold; delay saturated feedback.
- Cabinets: 5 modeled cabs (Twin 2x12, AC30 2x12, Greenback 4x12, 1x12 combo, 4x12 slant) as multi-resonator cascades, full-wet, slider = darkness to brightness. Models, not captured IRs — see docs/PEDALS-CABINETS.md.

## v0.8.1
- Repo cleanup: accurate README (11 pedals, metronome), CONTRIBUTING, issue/PR templates, duplicate branding files removed, build script reads version from Gradle.
- Accessibility: aria labels on rail/refresh buttons, live regions for status lines. No audio changes.

## v0.8.0
- Backing-track looper: record through pedal chain, overdub, undo/clear, free or 1/2/4/8 bars synced to metronome, count-in, optional click, save WAV, load backing track at 0.5–1.5×.

## v0.7.1
- Black pick / cyan waveform icon, matching grey-glass branding.

## Earlier
- Tuner (alternate tunings, reference tones), recorder, 11 simulated pedals + cab sim, metronome, digital/USB + microphone input, tablet layout, in-app updates. See GitHub Releases for each version.
