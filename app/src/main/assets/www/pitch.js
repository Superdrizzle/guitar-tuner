// Pitch detection (YIN-style difference function) + note math.
// Pure functions, also loadable in Node for tests.
(function (global) {
  "use strict";
  var NOTE_NAMES = ["C", "C#", "D", "D#", "E", "F", "F#", "G", "G#", "A", "A#", "B"];
  var STRINGS = [
    { name: "E2", freq: 82.41 }, { name: "A2", freq: 110.0 },
    { name: "D3", freq: 146.83 }, { name: "G3", freq: 196.0 },
    { name: "B3", freq: 246.94 }, { name: "E4", freq: 329.63 }
  ];

  // Returns {freq, clarity} or null. Range covers low E (82 Hz) with drop
  // tunings down to ~55 Hz up to high harmonics region ~1200 Hz.
  function detectPitch(buf, sampleRate) {
    var size = buf.length, rms = 0, i;
    for (i = 0; i < size; i++) rms += buf[i] * buf[i];
    rms = Math.sqrt(rms / size);
    if (rms < 0.01) return null;

    var minPeriod = Math.floor(sampleRate / 1200);
    var maxPeriod = Math.min(Math.ceil(sampleRate / 50), size - 1);
    var diff = new Float32Array(maxPeriod + 1);
    for (var tau = minPeriod; tau <= maxPeriod; tau++) {
      var sum = 0;
      for (i = 0; i + tau < size; i++) {
        var d = buf[i] - buf[i + tau];
        sum += d * d;
      }
      diff[tau] = sum;
    }
    // Cumulative mean normalized difference.
    var cmnd = new Float32Array(maxPeriod + 1);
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

  function nearestString(freq) {
    var best = null;
    STRINGS.forEach(function (s) {
      var cents = Math.abs(1200 * Math.log2(freq / s.freq));
      if (!best || cents < best.cents) best = { name: s.name, freq: s.freq, cents: cents };
    });
    return best;
  }

  var api = { detectPitch: detectPitch, freqToNote: freqToNote, nearestString: nearestString, STRINGS: STRINGS };
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  global.Pitch = api;
})(typeof window !== "undefined" ? window : globalThis);
