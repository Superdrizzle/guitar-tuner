// Lag-pass regression tests: zero-cost bypass must stay zero-cost in
// behaviour (off pedals don't colour sound, stale tails don't burst),
// and the hot loop must not reintroduce per-sample exp/log/alloc.
const test = require("node:test");
const assert = require("node:assert");
const fs = require("node:fs");
const Pedalboard = require("../app/src/main/assets/www/pedals.js");
function makeProc(sr = 48000) {
  let Proc; global.sampleRate = sr;
  global.AudioWorkletProcessor = class { constructor() { this.port = {}; } };
  global.registerProcessor = (n, c) => { Proc = c; };
  eval(Pedalboard.WORKLET_SRC); return new Proc();
}
function run(proc, input) {
  const out = new Float32Array(input.length);
  for (let o = 0; o < input.length; o += 128) {
    const len = Math.min(128, input.length - o);
    const outp = [new Float32Array(len)];
    proc.process([[input.subarray(o, o + len)]], [outp]);
    out.set(outp[0], o);
  } return out;
}
const sine = (f, amp = 0.3, n = 48000) =>
  Float32Array.from({ length: n }, (_, i) => amp * Math.sin(2 * Math.PI * f * i / 48000));
const rms = a => Math.sqrt(a.reduce((s, v) => s + v * v, 0) / a.length);

test("bypass after using pedals returns to transparent", () => {
  const p = makeProc();
  p.state.overdrive.on = true; p.state.reverb.on = true; p.state.cab.on = true;
  run(p, sine(220, 0.3, 48000));
  p.state.overdrive.on = false; p.state.reverb.on = false; p.state.cab.on = false;
  run(p, sine(440, 0.3, 48000)); // crossfades settle
  const inp = sine(440), out = run(p, inp);
  assert.ok(Math.abs(rms(out.subarray(24000)) - rms(inp.subarray(24000))) < 0.01);
});

test("re-enabling delay does not burst a stale tail", () => {
  const p = makeProc();
  p.state.delay.on = true; p.state.delay.amount = 0.9;
  run(p, sine(220, 0.8, 48000));
  p.state.delay.on = false;
  run(p, new Float32Array(48000)); // off + silent: tail frozen/skipped
  p.state.delay.on = true;
  const out = run(p, new Float32Array(4800));
  assert.ok(rms(out) < 0.001, "stale echo leaked: rms " + rms(out));
});

test("hot loop has no per-sample exp/log/tauCoeff/alloc patterns", () => {
  const src = Pedalboard.WORKLET_SRC;
  const body = src.slice(src.indexOf("process(inputs,outputs)"));
  // tauCoeff/exp only allowed in per-block control section (before sample loop)
  const sampleLoop = body.slice(body.indexOf("for(let i=0;i<out.length;i++)"));
  assert.ok(!sampleLoop.includes("tauCoeff("), "tauCoeff in sample loop");
  assert.ok(!sampleLoop.includes("new Float32Array"), "alloc in sample loop");
  // exp/log allowed only inside the 16-sample control-rate branch
  assert.ok((sampleLoop.match(/Math\.exp\(/g) || []).length <= 1);
  assert.ok(sampleLoop.indexOf("Math.exp(") > sampleLoop.indexOf("if(ctrl16)"));
  const app = fs.readFileSync("app/src/main/assets/www/app.js", "utf8");
  assert.ok(app.includes('latencyHint: "interactive"'));
  const input = fs.readFileSync("app/src/main/assets/www/input.js", "utf8");
  assert.ok(input.includes("echoCancellation: false")); // constraints live in input.js since v0.13.2
});
