// v0.16.0 rig layer: amps, transpose/doubler, IR/mic, scenes,
// setlists, explorer, global lock, undo, MIDI, tone-match, bass.
const test = require("node:test");
const assert = require("node:assert");
const fs = require("node:fs");
const Rig = require("../app/src/main/assets/www/rig.js");
const Presets = require("../app/src/main/assets/www/presets.js");
const Pedalboard = require("../app/src/main/assets/www/pedals.js");

function makeProc(sr = 48000) {
  let Proc;
  global.sampleRate = sr;
  global.AudioWorkletProcessor = class { constructor() { this.port = {}; } };
  global.registerProcessor = (n, c) => { Proc = c; };
  eval(Pedalboard.WORKLET_SRC);
  return new Proc();
}
function run(proc, input, stereo) {
  const out = new Float32Array(input.length), outR = new Float32Array(input.length);
  for (let o = 0; o < input.length; o += 128) {
    const len = Math.min(128, input.length - o);
    const outp = [new Float32Array(len), new Float32Array(len)];
    proc.process([[input.subarray(o, o + len)]], [outp]);
    out.set(outp[0], o); outR.set(outp[1], o);
  }
  return stereo ? [out, outR] : out;
}
const sine = (f, amp = 0.3, n = 96000) =>
  Float32Array.from({ length: n }, (_, i) => amp * Math.sin(2 * Math.PI * f * i / 48000));
const rms = a => Math.sqrt(a.reduce((s, v) => s + v * v, 0) / a.length);
const tail = a => a.subarray(a.length >> 1);
function goertzel(a, f) {
  let re = 0, im = 0;
  for (let i = 0; i < a.length; i++) {
    re += a[i] * Math.cos(2 * Math.PI * f * i / 48000);
    im -= a[i] * Math.sin(2 * Math.PI * f * i / 48000);
  }
  return 2 * Math.hypot(re, im) / a.length;
}

test("amp models: 9 heads incl bass, distinct gain staging", () => {
  assert.strictEqual(Rig.AMP_MODELS.length, 9);
  assert.ok(Rig.AMP_IDS.includes("bass"));
  const levels = {};
  for (const amp of Rig.AMP_MODELS) {
    const p = makeProc();
    p.rig = Rig.normalizeRig({ amp: { on: true, type: amp.id, gain: 0.6 } });
    p.rigDirty = true;
    const out = run(p, sine(220));
    assert.ok(out.every(Number.isFinite), amp.id);
    levels[amp.id] = rms(tail(out));
    assert.ok(levels[amp.id] > 0.03 && levels[amp.id] < 0.5, amp.id + " " + levels[amp.id]);
  }
  // high gain saturates more (more 3rd harmonic) than clean
  const harm = id => {
    const p = makeProc();
    p.rig = Rig.normalizeRig({ amp: { on: true, type: id, gain: 0.8 } });
    p.rigDirty = true;
    const out = tail(run(p, sine(220, 0.3)));
    return goertzel(out, 660) / Math.max(1e-6, goertzel(out, 220));
  };
  assert.ok(harm("highgain") > harm("clean") * 1.5, "highgain more saturated");
});

test("transpose shifts pitch +-12, doubler makes stereo differ", () => {
  const p = makeProc();
  p.rig = Rig.normalizeRig({ transpose: 12 }); p.rigDirty = true;
  const up = tail(run(p, sine(220)));
  assert.ok(goertzel(up, 440) > goertzel(up, 220), "octave up dominant");
  const p2 = makeProc();
  p2.rig = Rig.normalizeRig({ transpose: -12 }); p2.rigDirty = true;
  const down = tail(run(p2, sine(440)));
  assert.ok(goertzel(down, 220) > goertzel(down, 440), "octave down dominant");
  const p3 = makeProc();
  p3.rig = Rig.normalizeRig({ doubler: 1 }); p3.rigDirty = true;
  const [l, r] = run(p3, sine(220), true);
  let diff = 0;
  for (let i = 48000; i < l.length; i++) diff += Math.abs(l[i] - r[i]);
  assert.ok(diff / 48000 > 0.01, "doubler L/R differ");
});

test("custom IR convolution + mic position change response", () => {
  const p = makeProc();
  const taps = new Array(128).fill(0); taps[0] = 0.5; taps[48] = 0.5; // comb
  p.rig = Rig.normalizeRig({ ir: { name: "test.wav", mix: 1, taps } });
  p.rigDirty = true;
  const inp = new Float32Array(48000); inp[0] = 0.9;
  const out = run(p, inp);
  assert.ok(Math.abs(out[48]) > 0.1, "IR echo tap present: " + out[48]);
  const resp = pos => {
    const q = makeProc();
    q.state.cab.on = true; q.state.cab.type = "greenback";
    q.rig = Rig.normalizeRig({ mic: { type: "dynamic", distance: 0.2, position: pos, blend: 1 } });
    q.rigDirty = true;
    return rms(tail(run(q, sine(6000, 0.3, 48000))));
  };
  assert.ok(resp(0) > resp(1) * 1.3, "center brighter than edge");
});

test("9-band EQ + hp/lp, order + parallel run finite", () => {
  const p = makeProc();
  p.state.eq.on = true;
  p.rig = Rig.normalizeRig({ eq9: [1,1,0.5,0.5,0.5,0.5,0.5,0,0], hp: 0.2, lp: 0.8,
    order: ["reverb", "chorus", "delay"], parallel: 0.7 });
  p.rigDirty = true;
  p.state.chorus.on = p.state.delay.on = p.state.reverb.on = true;
  const out = run(p, sine(220));
  assert.ok(out.every(Number.isFinite));
  assert.ok(Math.max(...Array.from(out, Math.abs)) <= 1);
  const bass = f => {
    const q = makeProc(); q.state.eq.on = true;
    q.rig = Rig.normalizeRig({ eq9: [1,0.5,0.5,0.5,0.5,0.5,0.5,0.5,0.5] });
    q.rigDirty = true;
    return rms(tail(run(q, sine(f, 0.2, 48000))));
  };
  assert.ok(bass(63) > 0.2, "63Hz band boosts");
});

test("scenes, setlists, explorer, global lock, undo/redo", () => {
  const preset = Presets.normalizePreset({ name: "X",
    pedals: { overdrive: { on: true, amount: 0.5 } },
    scenes: [{ name: "Lead", pedals: { overdrive: { on: true, amount: 0.9 },
      delay: { on: true, amount: 0.4 } } }] });
  assert.strictEqual(preset.scenes.length, 1);
  const lead = Rig.applyScene(preset, preset.scenes[0]);
  assert.strictEqual(lead.pedals.overdrive.amount, 0.9);
  assert.strictEqual(lead.pedals.delay.on, true);
  assert.deepStrictEqual(
    Rig.normalizeSetlists([{ name: "Gig", presetIds: ["a", 5, "b"] }])[0].presetIds,
    ["a", "b"]);
  const all = Presets.FACTORY_PRESETS;
  assert.ok(Rig.filterPresets(all, "bass").length >= 2);
  assert.ok(Rig.filterPresets(all, "", { tag: "metal" }).length >= 1);
  const locked = Rig.applyGlobalLock(
    Presets.normalizePreset({ master: 0.3, rig: { transpose: -2 } }),
    Presets.normalizePreset({ master: 0.9, rig: { transpose: 0 },
      pedals: { gate: { on: true, amount: 0.7 } } }),
    { gate: true, transpose: true, output: true });
  assert.strictEqual(locked.master, 0.9);
  assert.strictEqual(locked.rig.transpose, 0);
  assert.strictEqual(locked.pedals.gate.amount, 0.7);
  const h = new Rig.History(3);
  h.push({ a: 1 }); h.push({ a: 2 }); h.push({ a: 3 });
  assert.deepStrictEqual(h.undo(), { a: 2 });
  assert.deepStrictEqual(h.redo(), { a: 3 });
});

test("MIDI mapping + tone-match EQ", () => {
  assert.deepStrictEqual(Rig.midiAction([0xb0, 11, 127], { 11: "wah" }),
    { type: "cc", cc: 11, target: "wah", value: 1 });
  assert.strictEqual(Rig.midiAction([0xc0, 3], {}).program, 3);
  assert.strictEqual(Rig.midiAction([0x90, 60, 100], {}).note, 60);
  const di = new Array(64).fill(1), target = new Array(64).fill(1);
  for (let i = 0; i < 8; i++) target[i] = 4; // target bass-heavy
  const eq = Rig.toneMatchEq(di, target);
  assert.strictEqual(eq.length, 9);
  assert.ok(eq[0] > 0.6, "bass band boosted toward target");
  assert.ok(Math.abs(eq[8] - 0.5) < 0.05);
});

test("preset rig roundtrip + bass cab + factory amp presets", () => {
  const p = Presets.normalizePreset({ name: "Riggy", tags: ["metal"], favorite: true,
    rig: { amp: { on: true, type: "highgain", gain: 0.8 }, transpose: -2,
      doubler: 0.5, order: ["delay", "reverb", "chorus"], parallel: 0.5 },
    pedals: { cab: { on: true, amount: 0.6, type: "bass810" } } });
  assert.strictEqual(p.rig.amp.type, "highgain");
  assert.strictEqual(p.rig.transpose, -2);
  assert.deepStrictEqual(p.rig.order, ["delay", "reverb", "chorus"]);
  assert.strictEqual(p.pedals.cab.type, "bass810");
  assert.ok(Presets.FACTORY_PRESETS.length >= 21);
  assert.ok(Presets.FACTORY_PRESETS.some(x => x.rig && x.rig.amp.on));
  assert.ok(Presets.FACTORY_PRESETS.some(x => (x.tags || []).includes("bass")));
  // legacy preset without rig still normalizes
  const legacy = Presets.normalizePreset({ name: "Old", pedals: {} });
  assert.strictEqual(legacy.rig.amp.on, false);
  assert.strictEqual(legacy.rig.transpose, 0);
});

test("UI/native wiring for rig layer", () => {
  const html = fs.readFileSync("app/src/main/assets/www/index.html", "utf8");
  for (const id of ["ampGrid", "transposeSlider", "doublerSlider", "irFile",
      "eq9Sliders", "orderRow", "midiBtn", "tmRun", "presetSearch",
      "sceneRow", "setlistSelect", "globalLock", "undoBtn"])
    assert.ok(html.includes('id="' + id + '"'), id);
  assert.ok(html.includes("not Neural Capture"));
  assert.ok(html.includes('data-cab="bass810"'));
  const app = fs.readFileSync("app/src/main/assets/www/app.js", "utf8");
  assert.ok(app.includes("rig: rigState"));
  assert.ok(app.includes("requestMIDIAccess"));
  const java = fs.readFileSync(
    "app/src/main/java/com/superdrizzle/guitartuner/NativeEngine.java", "utf8");
  assert.ok(java.includes("nativeSetRig"));
  const dsp = fs.readFileSync("app/src/main/cpp/dsp.h", "utf8");
  assert.ok(dsp.includes("processStereo"));
  assert.ok(dsp.includes("ampOn"));
});
