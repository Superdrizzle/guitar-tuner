// Unit tests for looper pure math. Run: node tests/looper.test.js
"use strict";
const assert = require("assert");
const L = require("../app/src/main/assets/www/looper.js");

let pass = 0;
function t(name, fn) { fn(); pass++; console.log("ok -", name); }

t("bar length: 4 bars 4/4 @120bpm 48k = 8s", () => {
  assert.strictEqual(L.loopLengthSamples(4, 4, 120, 48000), 384000);
});
t("bar length: 1 bar 3/4 @90bpm 44.1k = 2s", () => {
  assert.strictEqual(L.loopLengthSamples(1, 3, 90, 44100), 88200);
});
t("bar length invalid input = 0", () => {
  assert.strictEqual(L.loopLengthSamples(0, 4, 120, 48000), 0);
  assert.strictEqual(L.loopLengthSamples(4, 4, 0, 48000), 0);
});
t("mix sums layers with soft clip", () => {
  const out = L.mixLayers([new Float32Array([0.5, -0.5, 2]), new Float32Array([0.5, 0.5, 2])]);
  assert.ok(Math.abs(out[0] - Math.tanh(1)) < 1e-6);
  assert.strictEqual(out[1], 0);
  assert.ok(out[2] < 1 && out[2] > 0.99); // saturated, not clipped flat
});
t("mix empty = empty", () => assert.strictEqual(L.mixLayers([]).length, 0));
t("undo = mix without last layer restores prior mix", () => {
  const a = new Float32Array([0.2, 0.3]), b = new Float32Array([0.9, 0.9]);
  const before = L.mixLayers([a]);
  const layers = [a, b]; layers.pop();
  assert.deepStrictEqual([...L.mixLayers(layers)], [...before]);
});
t("writeWrapped wraps around loop end", () => {
  const layer = new Float32Array(5);
  const pos = L.writeWrapped(layer, 3, new Float32Array([1, 2, 3, 4]));
  assert.deepStrictEqual([...layer], [3, 4, 0, 1, 2]);
  assert.strictEqual(pos, 2);
});
t("writeWrapped overdub adds onto existing", () => {
  const layer = new Float32Array([1, 1, 1]);
  L.writeWrapped(layer, 0, new Float32Array([0.5, 0.5]));
  assert.deepStrictEqual([...layer], [1.5, 1.5, 1]);
});
t("crossfadeEnds fades both ends, keeps middle", () => {
  const buf = new Float32Array(1000).fill(1);
  L.crossfadeEnds(buf, 100);
  assert.strictEqual(buf[0], 0);
  assert.strictEqual(buf[999], 0);
  assert.strictEqual(buf[500], 1);
  assert.ok(buf[50] > 0.4 && buf[50] < 0.6);
});
t("encodeWav header + samples", () => {
  const wav = L.encodeWav(new Float32Array([0, 1, -1, 0.5]), 48000);
  const v = new DataView(wav);
  assert.strictEqual(wav.byteLength, 44 + 8);
  assert.strictEqual(String.fromCharCode(v.getUint8(0), v.getUint8(1), v.getUint8(2), v.getUint8(3)), "RIFF");
  assert.strictEqual(v.getUint32(24, true), 48000);
  assert.strictEqual(v.getInt16(44, true), 0);
  assert.strictEqual(v.getInt16(46, true), 32767);
  assert.strictEqual(v.getInt16(48, true), -32768);
});
t("seamless wrap: fixed-bar layer length exact, no drift over cycles", () => {
  const len = L.loopLengthSamples(2, 4, 90, 48000);
  let pos = 0;
  for (let cycle = 0; cycle < 100; cycle++) {
    const layer = new Float32Array(len);
    pos = L.writeWrapped(layer, pos, new Float32Array(len));
  }
  assert.strictEqual(pos, 0);
});

console.log(pass + " tests passed");
