![Guitar Tuner](docs/branding/banner.png)

# Guitar Tuner 🎸

**Plug in. Tune up. Play loud.** Guitar tuner, recorder and simulated pedalboard — an open source Android app (APK) for tuning, recording and playing guitar through digital input or microphone.

**[⬇ Download the latest APK](https://github.com/Superdrizzle/guitar-tuner/releases/latest)** · Android 8.0+ · MIT

## 🎬 Demo — Plug in. Tune up. Play loud.

https://github.com/user-attachments/assets/669682ec-6e83-494d-8351-897105fff3bb

## Features

- 🎸 **Tuner** — accurate chromatic tuning for every string
- 🔌 **Digital guitar input** — plug in via USB audio interface / digital input for clean, direct signal
- 🎤 **Microphone mode** — tune and record acoustic guitar with the phone mic, no cables needed
- ⏺️ **Recorder** — record your playing (pedal sound included) and play it back
- 🔁 **Looper / backing track** — record a loop through your pedal chain (free length or 1/2/4/8 bars synced to metronome BPM, with count-in and optional click), overdub layers, undo last layer, clear, save the mix as WAV; or load an MP3/WAV backing track and loop it at 0.5–1.5× speed
- 🎛️ **Pedals** — Compressor, Overdrive, Distortion, Chorus and Delay for digital input, switch by icon
- 🎼 **Alternate tunings** — Drop D, half/whole step down, Drop C, DADGAD, Open G/D/E
- ⬆️ **Easy updates** — the app checks GitHub Releases and offers one-tap download

## Status

✅ v0.8.0 — backing-track looper (record/overdub/undo, bar-synced lengths, count-in, WAV export, backing-file player). Black pick / cyan waveform icon, grey-glass branding, tuner, recorder, pedalboard, alternate tunings and in-app updates. v0.7.1 remains the previous release. APKs on [GitHub Releases](https://github.com/Superdrizzle/guitar-tuner/releases). Branding in [docs/branding/BRANDING.md](docs/branding/BRANDING.md).

## Build

Requires JDK 17 and Android SDK 35.

```sh
gradle assembleDebug
# app/build/outputs/apk/debug/app-debug.apk
```

The tuner/recorder UI lives in `app/src/main/assets/www/` (pitch detection in `pitch.js`, YIN-style), wrapped by a small Android WebView shell that grants microphone access. Audio input selection uses the standard media-devices API, so USB/digital interfaces and the built-in microphone both show up in the picker.

## Credits

Pedal DSP is inspired by [ToobAmp](https://github.com/rerdavies/ToobAmp) by Robin E. R. Davies (MIT) — CE-2-style chorus with bucket-brigade smoothing, damped-feedback delay, and oversampled gain stages, reimplemented for Web Audio (AudioWorklet) since ToobAmp itself is native LV2 for Raspberry Pi/PiPedal.

## License

MIT — see [LICENSE](LICENSE).

## Support ☕

If this is useful, you can support development: **[buymeacoffee.com/Superdrizzle](https://buymeacoffee.com/Superdrizzle)**

<p align="center"><a href="https://buymeacoffee.com/Superdrizzle"><img src="docs/bmc-qr.svg" alt="Buy Me a Coffee QR code" width="180"></a></p>
