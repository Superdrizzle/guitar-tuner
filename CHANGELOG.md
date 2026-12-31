# Changelog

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
