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
  for (const cab of ["twin", "ac30", "greenback", "champ", "slant",
      "orange412", "tweed410", "britstack", "recto412", "evh412",
      "friedman412", "hiwatt412", "deluxe112", "bogner212", "metalstack"]) {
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
  // v0.13 cabs distinct: Hiwatt brightest top, Recto/metal dark + scooped,
  // Orange upper-mid bark, tweed mid-forward vs Deluxe scooped.
  assert.ok(resp.hiwatt412[10000] > resp.recto412[10000] + 3, "hiwatt brighter than recto");
  assert.ok(resp.orange412[3000] > resp.recto412[3000] + 1.5, "orange bark");
  assert.ok(resp.tweed410[500] > resp.deluxe112[500] + 1, "tweed mids vs deluxe scoop");
  const sigs = new Set(Object.values(resp).map(r =>
    [r[500], r[3000], r[10000]].map(v => v.toFixed(1)).join("/")));
  assert.strictEqual(sigs.size, 15, "all 15 cab responses distinct");
});

test("sample-rate independence: 44.1k vs 48k cab response close", () => {
  const measure = sr => {
    const p = makeProc(sr);
    p.state.cab.on = true; p.state.cab.type = "greenback"; p.state.cab.amount = 0.6;
    return rms(tail(run(p, sine(1000, 0.3, sr, sr))));
  };
  assert.ok(Math.abs(measure(44100) - measure(48000)) < 0.03);
});

test("new pedals wah/vibe/eq: finite, unclipped, level-matched", () => {
  for (const pedal of ["wah", "vibe", "eq"]) {
    const p = makeProc();
    p.state[pedal].on = true; p.state[pedal].amount = 0.7;
    const out = run(p, sine(220, 0.3, 96000));
    assert.ok(out.every(Number.isFinite), pedal + " finite");
    assert.ok(peak(tail(out)) <= 1, pedal + " peak");
    const r = rms(tail(out));
    assert.ok(r > 0.05 && r < 0.5, pedal + " rms level-matched: " + r);
  }
});

test("wah parked position moves the resonant peak", () => {
  const respAt = (park, f) => {
    const p = makeProc();
    p.state.wah.on = true; p.state.wah.amount = 0; p.state.wah.park = park;
    return rms(tail(run(p, sine(f, 0.3, 48000))));
  };
  // heel-down park emphasises low mids, toe-down emphasises upper mids
  assert.ok(respAt(0.1, 400) > respAt(0.1, 1600) * 1.3, "heel peak low");
  assert.ok(respAt(0.9, 1600) > respAt(0.9, 400) * 1.3, "toe peak high");
});

test("EQ bands boost and cut where they should", () => {
  const respAt = (eq, f) => {
    const p = makeProc();
    Object.assign(p.state.eq, { on: true, amount: 1 }, eq);
    return rms(tail(run(p, sine(f, 0.2, 48000))));
  };
  const flat = respAt({ bass: 0.5, mid: 0.5, treble: 0.5 }, 100);
  assert.ok(respAt({ bass: 1, mid: 0.5, treble: 0.5 }, 100) > flat * 1.8, "bass boost");
  assert.ok(respAt({ bass: 0, mid: 0.5, treble: 0.5 }, 100) < flat * 0.6, "bass cut");
  const flatMid = respAt({ bass: 0.5, mid: 0.5, treble: 0.5 }, 750);
  assert.ok(respAt({ bass: 0.5, mid: 1, treble: 0.5 }, 750) > flatMid * 1.8, "mid boost");
  const flatHi = respAt({ bass: 0.5, mid: 0.5, treble: 0.5 }, 6000);
  assert.ok(respAt({ bass: 0.5, mid: 0.5, treble: 1 }, 6000) > flatHi * 1.8, "treble boost");
});

test("vibe modulates: output level breathes over time", () => {
  const p = makeProc();
  p.state.vibe.on = true; p.state.vibe.amount = 0.6;
  const out = run(p, sine(440, 0.3, 192000));
  const windows = [];
  for (let o = 48000; o < out.length; o += 12000)
    windows.push(rms(out.subarray(o, o + 12000)));
  assert.ok(Math.max(...windows) > Math.min(...windows) * 1.25,
    "throb depth: " + windows.map(w => w.toFixed(3)).join(","));
});

test("delay time param sets echo spacing", () => {
  const echoAt = time => {
    const p = makeProc();
    p.state.delay.on = true; p.state.delay.amount = 0.5; p.state.delay.time = time;
    const inp = new Float32Array(96000); inp[0] = 0.9; // impulse
    const out = run(p, inp);
    // strongest sample after 40 ms is the first echo
    let best = 0, at = 0;
    for (let i = 1920; i < out.length; i++)
      if (Math.abs(out[i]) > best) { best = Math.abs(out[i]); at = i; }
    return at / 48000;
  };
  assert.ok(Math.abs(echoAt(0.55) - 0.34) < 0.03, "default 340ms: " + echoAt(0.55));
  assert.ok(Math.abs(echoAt(0.2) - 0.113) < 0.03, "short: " + echoAt(0.2));
  assert.ok(Math.abs(echoAt(0.85) - 0.874) < 0.05, "long: " + echoAt(0.85));
});

test("every factory preset renders finite and unclipped", () => {
  const Presets = require("../app/src/main/assets/www/presets.js");
  // guitar-ish probe: harmonics + pick transients
  const n = 96000, inp = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    const t = i / 48000, env = Math.exp(-(t % 0.5) * 6);
    inp[i] = env * (0.32 * Math.sin(2 * Math.PI * 110 * t) +
      0.18 * Math.sin(2 * Math.PI * 220 * t) +
      0.09 * Math.sin(2 * Math.PI * 330 * t));
  }
  for (const preset of Presets.FACTORY_PRESETS) {
    const p = makeProc();
    for (const key of Presets.PEDAL_KEYS) {
      const src = preset.pedals[key];
      p.state[key].on = src.on; p.state[key].amount = src.amount;
      if (src.params) Object.assign(p.state[key], src.params);
      if (key === "cab") p.state.cab.type = src.type;
    }
    if (preset.rig) { p.rig = preset.rig; p.rigDirty = true; }
    const out = run(p, inp);
    assert.ok(out.every(Number.isFinite), preset.name + " finite");
    assert.ok(peak(out) <= 1, preset.name + " peak " + peak(out));
    // preset output level = chain x master; masters are level-matched
    const r = rms(tail(out)) * preset.master;
    assert.ok(r > 0.05 && r < 0.25, preset.name + " level-matched rms: " + r.toFixed(3));
  }
});
