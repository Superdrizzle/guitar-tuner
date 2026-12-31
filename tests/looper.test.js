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


t("many layers cap is 32", () => assert.strictEqual(L.MAX_LAYERS, 32));
t("different lengths loop together: short layer repeats inside long", () => {
  const short={data:new Float32Array([1,0]),volume:1,muted:false,phase:0};
  const long={data:new Float32Array([0,0,0,0,0,0]),volume:1,muted:false,phase:0};
  const out=L.mixLayers([short,long]);
  assert.strictEqual(out.length,6);
  // short hits at 0,2,4 — repeats 3x inside the 6-sample layer
  [0,2,4].forEach(i=>assert.ok(Math.abs(out[i]-Math.tanh(1))<1e-6, "hit "+i));
  [1,3,5].forEach(i=>assert.strictEqual(out[i],0));
});
t("phase sync: layer recorded later stays anchored to transport", () => {
  // layer len 4 recorded at transport 6: at pos 6 plays 0, pos 7 plays 1, pos 10 wraps to 0
  assert.strictEqual(L.layerOffsetAt(6,6,4),0);
  assert.strictEqual(L.layerOffsetAt(7,6,4),1);
  assert.strictEqual(L.layerOffsetAt(10,6,4),0);
  assert.strictEqual(L.layerOffsetAt(0,6,4),2);
  // two layers different lengths share transport: pos 12 both at 0 (lcm sync)
  assert.strictEqual(L.layerOffsetAt(12,0,4),0);
  assert.strictEqual(L.layerOffsetAt(12,0,6),0);
  assert.strictEqual(L.layerOffsetAt(13,0,4),1);
  assert.strictEqual(L.layerOffsetAt(13,0,6),1);
});
t("mixdown respects per-layer volume and mute", () => {
  const a={data:new Float32Array([1,1]),volume:0.5,muted:false,phase:0};
  const b={data:new Float32Array([1,1]),volume:1,muted:true,phase:0};
  const out=L.mixLayers([a,b]);
  assert.ok(Math.abs(out[0]-Math.tanh(0.5))<1e-6);
  assert.strictEqual(L.mixLayers([b]).length,0); // all muted = silence
});
t("mixdown phase offset shifts short layer inside long", () => {
  const short={data:new Float32Array([1,0,0,0]),volume:1,muted:false,phase:2};
  const long={data:new Float32Array(8),volume:1,muted:false,phase:0};
  const out=L.mixLayers([short,long]);
  assert.ok(Math.abs(out[2]-Math.tanh(1))<1e-6);
  assert.ok(Math.abs(out[6]-Math.tanh(1))<1e-6);
  assert.strictEqual(out[0],0);
});
t("32 layers mix finite and bounded", () => {
  const layers=Array.from({length:32},(_,i)=>({data:new Float32Array([0.5,-0.5,0.25]),volume:1,muted:false,phase:i}));
  const out=L.mixLayers(layers);
  out.forEach(v=>{assert.ok(Number.isFinite(v));assert.ok(Math.abs(v)<=1);});
});

console.log(pass + " tests passed");
