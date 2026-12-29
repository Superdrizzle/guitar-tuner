# Guitar Tuner 🎸

**Guitar tuner, recorder.** An open source Android app (APK) for tuning and recording guitar.

## Features

- 🎸 **Tuner** — accurate chromatic tuning for every string
- 🔌 **Digital guitar input** — plug in via USB audio interface / digital input for clean, direct signal
- 🎤 **Microphone mode** — tune and record acoustic guitar with the phone mic, no cables needed
- ⏺️ **Recorder** — record your playing and play it back

## Status

🚧 v0.1.0 in development — tuner, recorder, input picker and reference tones work; APK releases will be published here on GitHub Releases.

## Build

Requires JDK 17 and Android SDK 35.

```sh
gradle assembleDebug
# app/build/outputs/apk/debug/app-debug.apk
```

The tuner/recorder UI lives in `app/src/main/assets/www/` (pitch detection in `pitch.js`, YIN-style), wrapped by a small Android WebView shell that grants microphone access. Audio input selection uses the standard media-devices API, so USB/digital interfaces and the built-in microphone both show up in the picker.

## License

MIT — see [LICENSE](LICENSE).

## Support ☕

If this is useful, you can support development: **[buymeacoffee.com/Superdrizzle](https://buymeacoffee.com/Superdrizzle)**

<p align="center"><a href="https://buymeacoffee.com/Superdrizzle"><img src="docs/bmc-qr.svg" alt="Buy Me a Coffee QR code" width="180"></a></p>
