// DSP quality tests: run the real AudioWorklet processor in Node.
const test = require("node:test");
const assert = require("node:assert");
const Pedalboard = require("../app/src/main/assets/www/pedals.js");

function makeProc(sr = 48000) {
  let Proc;
  global.sampleRate = sr;
  global.AudioWorkletProcessor = class { constructor() { this.port = {}; } };
  global.registerProcessor = (n, c) => { Proc = c; };
  eval(Pedalboard.WORKLET_SRC);
  return new Proc();
}
function run(proc, input) {
  const out = new Float32Array(input.length);
  for (let o = 0; o < input.length; o += 128) {
    const len = Math.min(128, input.length - o);
    const outp = [new Float32Array(len)];
    proc.process([[input.subarray(o, o + len)]], [outp]);
    out.set(outp[0], o);
  }
  return out;
}
const sine = (f, amp = 0.3, n = 48000, sr = 48000) =>
  Float32Array.from({ length: n }, (_, i) => amp * Math.sin(2 * Math.PI * f * i / sr));
const rms = a => Math.sqrt(a.reduce((s, v) => s + v * v, 0) / a.length);
const tail = a => a.subarray(a.length >> 1);
const peak = a => Math.max(...Array.from(a, Math.abs));
function goertzel(a, f, sr = 48000) {
  let re = 0, im = 0;
  for (let i = 0; i < a.length; i++) {
    re += a[i] * Math.cos(2 * Math.PI * f * i / sr);
    im -= a[i] * Math.sin(2 * Math.PI * f * i / sr);
  }
  return 2 * Math.hypot(re, im) / a.length;
}

test("bypass is level-transparent", () => {
  const inp = sine(440), out = run(makeProc(), inp);
  assert.ok(Math.abs(rms(tail(out)) - rms(tail(inp))) < 0.01);
  assert.ok(out.every(Number.isFinite));
});

test("every pedal: finite, unclipped, level-matched at amount 0.7", () => {
  for (const pedal of ["gate","compressor","overdrive","distortion","fuzz",
      "harmonizer","synth","chorus","delay","reverb","cab"]) {
    const p = makeProc();
    p.state[pedal].on = true; p.state[pedal].amount = 0.7;
    const out = run(p, sine(220, 0.3, 96000));
    assert.ok(out.every(Number.isFinite), pedal + " finite");
    assert.ok(peak(tail(out)) <= 1, pedal + " peak " + peak(tail(out)));
    const r = rms(tail(out));
    assert.ok(r > 0.08 && r < 0.45, pedal + " rms level-matched: " + r);
  }
});

test("all pedals max: no NaN, no hard clipping", () => {
  const p = makeProc();
  for (const k in p.state) { p.state[k].on = true; p.state[k].amount = 1; }
  const out = run(p, sine(110, 0.9, 96000));
  assert.ok(out.every(Number.isFinite));
  assert.ok(peak(out) <= 1);
});

test("drive aliasing suppressed at max gain (7 kHz probe)", () => {
  for (const pedal of ["overdrive", "distortion", "fuzz"]) {
    const p = makeProc();
    p.state[pedal].on = true; p.state[pedal].amount = 1;
    const out = tail(run(p, sine(7000, 0.5, 96000)));
    // alias products of harmonics fold to non-harmonic bins
    assert.ok(goertzel(out, 6000) < 0.01, pedal + " alias 6k");
    assert.ok(goertzel(out, 13000) < 0.01, pedal + " alias 13k");
  }
});

test("cabinets: speaker HF rolloff + distinct voicings", () => {
  const resp = {};
  for (const cab of ["twin", "ac30", "greenback", "champ", "slant"]) {
    resp[cab] = {};
    for (const f of [500, 3000, 10000]) {
      const p = makeProc();
      p.state.cab.on = true; p.state.cab.type = cab; p.state.cab.amount = 0.6;
      const out = run(p, sine(f, 0.3, 48000));
      resp[cab][f] = 20 * Math.log10(rms(tail(out)) / (0.3 / Math.SQRT2));
    }
    assert.ok(resp[cab][10000] < resp[cab][500] - 18,
      cab + " 10k rolloff " + resp[cab][10000].toFixed(1) + "dB");
    assert.ok(Math.abs(resp[cab][500]) < 6, cab + " mid level sane");
  }
  // AC30 brighter than Greenback at 3 kHz; Greenback darker at 10 kHz
  assert.ok(resp.ac30[3000] > resp.greenback[3000] + 2);
  assert.ok(resp.greenback[10000] < resp.twin[10000]);
});

test("sample-rate independence: 44.1k vs 48k cab response close", () => {
  const measure = sr => {
    const p = makeProc(sr);
    p.state.cab.on = true; p.state.cab.type = "greenback"; p.state.cab.amount = 0.6;
    return rms(tail(run(p, sine(1000, 0.3, sr, sr))));
  };
  assert.ok(Math.abs(measure(44100) - measure(48000)) < 0.03);
});
