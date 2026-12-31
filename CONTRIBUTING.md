# Contributing

Thanks for helping Guitar Tuner. Keep changes small and protect the working core: tuner input, pedals, looper, metronome and in-app updates must not regress.

## Setup
- JDK 17 + Android SDK 35, `gradle assembleDebug`
- The app UI/DSP is plain JS in `app/src/main/assets/www/` — no build step, no dependencies.
- Tests: `node tests/looper.test.js` (add tests for pure logic you touch).

## Rules that keep releases safe
- One feature/fix per commit; don't mix a label/icon change with audio-path changes.
- Bump `versionCode`/`versionName` in `app/build.gradle` and `APP_VERSION` in `app.js` together for a release.
- Test on a real device with digital input if you touch audio; say plainly what you couldn't test.
- Branding: black pick / cyan waveform / grey glass — see `docs/branding/BRANDING.md`.
