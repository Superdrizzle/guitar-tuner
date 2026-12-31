# Pedal presets — recipes, research, honest limits

Factory style presets (v0.10.0, pedal icons v0.11.0) plus saveable user presets. A preset
captures **every** pedal (on/off, amount, extra params: wah park
position, EQ bass/mid/treble, delay time), the cabinet choice and
master volume. Factory presets are read-only — tweak one and Save to
keep your own copy. User presets persist in localStorage, can be
renamed/deleted, and export/import as JSON (paste or file).

These are original recipes *inspired by* well-known rigs, mapped onto
this app's 14 pedals and 15 modeled cabinets. No artist endorsement.
Amounts below are 0–100 slider values; unlisted pedals are off.

## New pedals added for these tones (v0.10.0)

The v0.9.0 board (11 pedals) was missing three effects these tones
need, so they were added at the same quality standard (smoothed
switching, level matching, sample-rate-scaled coefficients):

- **Wah** — resonant state-variable filter. Amount = envelope sweep
  sensitivity; **Park** = treadle position the sweep starts from.
  Amount near 0 = parked static filter (Morello/Jones style).
- **Vibe** — Uni-Vibe-style 4-stage allpass phaser, asymmetric throb
  LFO, staggered stages, feedback. Also stands in for slow flanger.
- **EQ** — 3-band lowshelf (160 Hz) / mid peak (750 Hz) / highshelf
  (3.4 kHz), ±12 dB per band; amount scales the whole curve.
- **Delay** gained a **Time** param: 60 ms–1.4 s (default 340 ms).

Signal chain: gate → compressor → wah → overdrive → distortion →
fuzz → vibe → EQ → harmonizer → synth → chorus → delay → reverb → cab.

## The presets

### Vintage Strat
Glassy single-coil clean, edge-of-breakup. Compressor 35, Overdrive
28, EQ 80 (bass 48 / mid 55 / treble 62), Reverb 38, Twin 2×12 cab
62, master 95. Neck or neck+middle pickup; guitar volume rides
clean-to-grit, like a pushed blackface combo.

### Jimi-Style Strat
Research: Strat into cranked Marshall Super Lead stacks, Dallas
Arbiter Fuzz Face near max (cleans up from the guitar volume), Vox/
Cry Baby wah, Shin-Ei Uni-Vibe, Octavia for octave solos, Eb tuning.
Recipe: Wah 78 (park 42), Fuzz 82, Vibe 48, EQ 85 (55/68/58),
Reverb 30, Greenback 4×12 cab 58, master 50. Harmonizer is parked
**off at 100 (+12)** — stomp it for Octavia-style octave solos.
Sources: https://tonemuse.app/blog/jimi-hendrix-little-wing-voodoo-child-guitar-tone ·
https://rigrecipe.app/players/jimi-hendrix/

### Classic Rock Les Paul
Humbucker crunch into a Marshall 4×12: Compressor 25, Overdrive 55,
EQ 85 (56/66/55 — forward mids), Delay 22 (time 50 ≈ 290 ms),
Reverb 30, Greenback cab 55, master 65. Bridge pickup.

### Purple Rain (+ Purple Rain Solo)
Research: the song is two tones. Wendy Melvoin's clean verse is
Boss chorus + delay + reverb over a clean amp; Prince's solo is
Boss DS-1 distortion (with BF-2 flanger, CE-2 chorus, DM-2 delay in
the live rig) into a Mesa/Boogie Mark IIC+ and 4×12.
- **Purple Rain** (clean): Compressor 40, EQ 80 (47/58/52),
  Chorus 42, Delay 38 (time 58 ≈ 375 ms), Reverb 48, Twin cab 60, master 95.
  Neck+middle pickup, open strings ringing.
- **Purple Rain Solo**: Compressor 35, Wah 15 parked at 50,
  Distortion 52, Vibe 30 (flanger-ish swirl), EQ 85 (50/65/55),
  Delay 35 (375 ms), Reverb 42, 4×12 Slant cab 55, master 45.
Sources: https://musicstrive.com/prince-guitar-tone/ ·
https://www.toneadapt.com/community/purple-rain-live-in-syracuse-march-30-1985-2022-re--prince-the-revolution--riff--distorted--guitar

### Grunge
Research: Cobain's distortion came from a Boss DS-1/DS-2 (dist ~7–8,
tone below noon) into a clean/pushed amp, EHX Small Clone chorus
**after** the distortion, mid-scooped EQ, Marshall 4×12s live.
Recipe: Distortion 78, EQ 85 (58/38/60 — scooped), Chorus 55
(after distortion in this chain, as in his), Reverb 18, Greenback
cab 62, master 50. Verse trick: stomp Distortion off, leave Chorus
on for the watery clean.
Sources: https://www.guitarchalk.com/amp-settings-smells-like-teen-spirit-nirvana/ ·
https://tonemuse.app/blog/nirvana-smells-like-teen-spirit-come-as-you-are-guitar-tone

### Acoustic
Full-range: Compressor 50, EQ 90 (44/52/66 — presence lift, low cut),
Chorus 15 (barely-there width), Reverb 42, **cab off on purpose**
so a piezo/mic keeps its top end, master 100.

### John Mayer Style
Research: huge clean headroom (Two-Rock/Dumble-style), always-on
compression, Tube Screamer as low-drive mid-push boost (drive near
minimum), subtle analog delay (~380 ms, low mix), spring/plate
reverb under 30%, neck pickup.
Recipe: Compressor 45, Overdrive 22, EQ 85 (52/64/54), Delay 30
(time 57 ≈ 360 ms), Reverb 36, Twin cab 58, master 95.
Sources: https://faderandknob.com/blog/john-mayer-clean-tone-settings ·
https://rigrecipe.app/players/john-mayer/

### Rage Against the Machine Style
Research: Morello's JCM800 2205 crunch is tight and controlled, not
maxed; mids forward, bass tight, almost no reverb; Cry Baby wah
often parked half-cocked as a static filter; DigiTech Whammy for
octave effects; DOD EQ as boost; drop D riffs; kill-switch stutters
from the pickup toggle.
Recipe: Gate 45, Wah 12 parked at 62, Distortion 62, EQ 90
(40/70/56), Delay 18 (time 42 ≈ 225 ms), 4×12 Slant cab 55,
master 62. Harmonizer parked **off at 100 (+12)** for Whammy-style
octave-up solos.
Sources: https://faderandknob.com/blog/tom-morello-rage-tone-recipe ·
https://rigrecipe.app/players/tom-morello/

### Tool Style
Research: Adam Jones blends amps at once (Diezel VH4 grind +
Marshall Super Bass clarity) into Mesa 4×12s — thick, mid-heavy,
saturated but not fizzy, less gain than expected; Boss GE-7 EQ,
Ibanez flanger and digital delay (~450–500 ms), 535Q wah as filter,
drop D, bridge humbucker.
Recipe: Gate 40, Compressor 20, Overdrive 38 **stacked into**
Distortion 58 (the two-amp blend), Vibe 25 (slow flanger swirl),
EQ 70 (62/78/52), Delay 34 (time 62 ≈ 430 ms), Reverb 22,
4×12 Slant cab 50 (dark), master 42. Wah ready off at 30/park 50.
Sources: https://rigrecipe.app/players/adam-jones/ ·
https://faderandknob.com/recipe/jones-stinkfist-drop-d-crush

Master levels are level-matched by measurement (same probe signal
through every preset) so switching presets does not blast or vanish;
clean presets sit slightly quieter than high gain, as on records.

## Honest limits

- These approximate recorded tones with this app's pedal/cab models.
  Your guitar, pickups and input level matter as much as the preset:
  a Strat preset on a Les Paul (or vice versa) will not sound like
  the record. Pickup/tuning notes in each preset description help.
- Wah is envelope-driven (auto-wah) or parked — there is no treadle.
  Whammy/Octavia are approximated by the harmonizer at +12 (the real
  Whammy solo is two octaves up; +12 is this board's max).
- Vibe approximates both Uni-Vibe and slow flanger; it is neither
  circuit exactly. Cabinets are models, not captured IRs
  (see PEDALS-CABINETS.md).
- Not tested on a real device/digital input in this pass — perceived
  closeness needs Caitlyn's install test; amounts are starting points
  to tweak and re-save.
