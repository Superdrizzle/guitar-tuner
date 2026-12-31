// Pitch detection (YIN-style difference function) + note math.
// Pure functions, also loadable in Node for tests.
(function (global) {
  "use strict";
  var NOTE_NAMES = ["C", "C#", "D", "D#", "E", "F", "F#", "G", "G#", "A", "A#", "B"];
  function s(name, freq) { return { name: name, freq: freq }; }
  var TUNINGS = {
    "Standard (E A D G B e)": [s("E",82.41),s("A",110.00),s("D",146.83),s("G",196.00),s("B",246.94),s("e",329.63)],
    "Drop D (D A D G B e)": [s("D",73.42),s("A",110.00),s("D",146.83),s("G",196.00),s("B",246.94),s("e",329.63)],
    "Half step down (Eb Ab Db Gb Bb eb)": [s("Eb",77.78),s("Ab",103.83),s("Db",138.59),s("Gb",185.00),s("Bb",233.08),s("eb",311.13)],
    "Whole step down (D G C F A d)": [s("D",73.42),s("G",98.00),s("C",130.81),s("F",174.61),s("A",220.00),s("d",293.66)],
    "Drop C (C G C F A d)": [s("C",65.41),s("G",98.00),s("C",130.81),s("F",174.61),s("A",220.00),s("d",293.66)],
    "DADGAD (D A D G A d)": [s("D",73.42),s("A",110.00),s("D",146.83),s("G",196.00),s("A",220.00),s("d",293.66)],
    "Open G (D G D G B d)": [s("D",73.42),s("G",98.00),s("D",146.83),s("G",196.00),s("B",246.94),s("d",293.66)],
    "Open D (D A D F# A d)": [s("D",73.42),s("A",110.00),s("D",146.83),s("F#",185.00),s("A",220.00),s("d",293.66)],
    "Open E (E B E G# B e)": [s("E",82.41),s("B",123.47),s("E",164.81),s("G#",207.65),s("B",246.94),s("e",329.63)]
  };
  var STRINGS = TUNINGS["Standard (E A D G B e)"];

  // Returns {freq, clarity} or null. Range covers low E (82 Hz) with drop
  // tunings down to ~55 Hz up to high harmonics region ~1200 Hz.
  function detectPitch(buf, sampleRate) {
    var size = buf.length, rms = 0, i;
    for (i = 0; i < size; i++) rms += buf[i] * buf[i];
    rms = Math.sqrt(rms / size);
    if (rms < 0.01) return null;

    var minPeriod = Math.floor(sampleRate / 1200);
    var maxPeriod = Math.min(Math.ceil(sampleRate / 50), size - 1);
    // Reused scratch (was 2 allocations per call at 60 fps).
    if (!detectPitch._diff || detectPitch._diff.length < maxPeriod + 1) {
      detectPitch._diff = new Float32Array(maxPeriod + 1);
      detectPitch._cmnd = new Float32Array(maxPeriod + 1);
    }
    var diff = detectPitch._diff;
    for (var tau = minPeriod; tau <= maxPeriod; tau++) {
      var sum = 0;
      for (i = 0; i + tau < size; i++) {
        var d = buf[i] - buf[i + tau];
        sum += d * d;
      }
      diff[tau] = sum;
    }
    // Cumulative mean normalized difference.
    var cmnd = detectPitch._cmnd;
    cmnd[minPeriod] = 1;
    var running = 0;
    for (tau = minPeriod + 1; tau <= maxPeriod; tau++) {
      running += diff[tau];
      cmnd[tau] = running === 0 ? 1 : diff[tau] * (tau - minPeriod) / running;
    }
    var threshold = 0.12, bestTau = -1;
    for (tau = minPeriod + 1; tau < maxPeriod; tau++) {
      if (cmnd[tau] < threshold) {
        while (tau + 1 < maxPeriod && cmnd[tau + 1] < cmnd[tau]) tau++;
        bestTau = tau;
        break;
      }
    }
    if (bestTau === -1) {
      var minVal = Infinity;
      for (tau = minPeriod + 1; tau <= maxPeriod; tau++) {
        if (cmnd[tau] < minVal) { minVal = cmnd[tau]; bestTau = tau; }
      }
      if (minVal > 0.35) return null;
    }
    // Parabolic interpolation for sub-sample period.
    var shift = 0;
    if (bestTau > minPeriod && bestTau < maxPeriod) {
      var a = cmnd[bestTau - 1], b = cmnd[bestTau], c = cmnd[bestTau + 1];
      var denom = a - 2 * b + c;
      if (denom !== 0) shift = 0.5 * (a - c) / denom;
    }
    return { freq: sampleRate / (bestTau + shift), clarity: 1 - cmnd[bestTau], rms: rms };
  }

  function freqToNote(freq, a4) {
    a4 = a4 || 440;
    var midi = 69 + 12 * Math.log2(freq / a4);
    var rounded = Math.round(midi);
    var cents = Math.round((midi - rounded) * 100);
    return {
      name: NOTE_NAMES[((rounded % 12) + 12) % 12],
      octave: Math.floor(rounded / 12) - 1,
      midi: rounded, cents: cents,
      targetFreq: a4 * Math.pow(2, (rounded - 69) / 12)
    };
  }

  function nearestString(freq, strings) {
    var best = null;
    (strings || STRINGS).forEach(function (s, i) {
      var cents = Math.abs(1200 * Math.log2(freq / s.freq));
      if (!best || cents < best.cents) best = { name: s.name, freq: s.freq, cents: cents, index: i };
    });
    return best;
  }

  var api = { detectPitch: detectPitch, freqToNote: freqToNote, nearestString: nearestString, STRINGS: STRINGS, TUNINGS: TUNINGS };
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  global.Pitch = api;
})(typeof window !== "undefined" ? window : globalThis);
