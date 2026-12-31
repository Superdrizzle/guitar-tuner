// Audio input 1 regression tests (v0.13.2): mock enumerate/getUserMedia.
const test = require("node:test");
const assert = require("node:assert");
const fs = require("node:fs");
const path = require("node:path");
const L = require("../app/src/main/assets/www/input.js");
const www = path.join(__dirname, "..", "app/src/main/assets/www");

function mockDevices(failures) {
  const calls = [];
  return {
    calls,
    async getUserMedia(constraints) {
      calls.push(constraints);
      const err = failures[calls.length - 1];
      if (err) { const e = new Error(err); e.name = err; throw e; }
      return { getAudioTracks: () => [{ label: "USB Input 1" }] };
    }
  };
}

test("normalizeInputs drops empty/pseudo/duplicate ids, keeps order", () => {
  const inputs = L.normalizeInputs([
    { kind: "audioinput", deviceId: "", label: "" },          // pre-permission
    { kind: "audioinput", deviceId: "default", label: "Default" },
    { kind: "audioinput", deviceId: "communications", label: "Comms" },
    { kind: "audioinput", deviceId: "usb1", label: "" },
    { kind: "audioinput", deviceId: "usb1", label: "dupe" },
    { kind: "audiooutput", deviceId: "spk", label: "Speaker" },
    { kind: "audioinput", deviceId: "mic2", label: "Built-in mic" }
  ]);
  assert.deepStrictEqual(inputs, [
    { deviceId: "usb1", label: "Audio input 1" },
    { deviceId: "mic2", label: "Built-in mic" }
  ]);
});

test("pickSelection defaults to Audio input 1, heals stale pick", () => {
  const inputs = [{ deviceId: "usb1" }, { deviceId: "mic2" }];
  assert.strictEqual(L.pickSelection(inputs, ""), "usb1");
  assert.strictEqual(L.pickSelection(inputs, "gone-usb-id"), "usb1");
  assert.strictEqual(L.pickSelection(inputs, "mic2"), "mic2");
  assert.strictEqual(L.pickSelection([], "usb1"), "");
});

test("attempts keep lag settings first, exact device before ideal/default", () => {
  const a = L.buildAttempts("usb1");
  assert.deepStrictEqual(a[0].audio.deviceId, { exact: "usb1" });
  assert.deepStrictEqual(a[0].audio.channelCount, { ideal: 1 });
  assert.deepStrictEqual(a[0].audio.latency, { ideal: 0 });
  assert.strictEqual(a[0].audio.echoCancellation, false);
  assert.deepStrictEqual(a[1].audio.deviceId, { exact: "usb1" });
  assert.strictEqual(a[1].audio.channelCount, undefined);
  assert.deepStrictEqual(a[2].audio.deviceId, { ideal: "usb1" });
  assert.strictEqual(a[a.length - 1].audio, true);
  // Default/pseudo ids never become exact constraints.
  for (const id of ["", "default", "communications"]) {
    assert.ok(L.buildAttempts(id).every(c => !(c.audio && c.audio.deviceId)),
      "no deviceId constraint for " + JSON.stringify(id));
  }
});

test("openInput: exact+mono rejected -> same device plain succeeds", async () => {
  const md = mockDevices(["OverconstrainedError"]);
  const r = await L.openInput(md, "usb1");
  assert.strictEqual(r.attempt, 1);
  assert.strictEqual(r.fellBack, true);
  assert.deepStrictEqual(md.calls[1].audio.deviceId, { exact: "usb1" });
});

test("openInput: stale exact id -> ideal -> default -> bare", async () => {
  const md = mockDevices(["OverconstrainedError", "OverconstrainedError",
    "NotFoundError", "NotReadableError", "TypeError"]);
  const r = await L.openInput(md, "stale-id");
  assert.strictEqual(r.attempt, 5);
  assert.strictEqual(md.calls[5].audio, true);
});

test("openInput: input 1 opens first try, no fallback", async () => {
  const md = mockDevices([]);
  const r = await L.openInput(md, "usb1");
  assert.strictEqual(r.attempt, 0);
  assert.strictEqual(r.fellBack, false);
  assert.strictEqual(md.calls.length, 1);
});

test("openInput rejects only when every attempt fails", async () => {
  const md = mockDevices(Array(6).fill("NotAllowedError"));
  await assert.rejects(L.openInput(md, "usb1"), /NotAllowedError/);
});

test("app wiring: input.js loaded, fallback + input-1 default used", () => {
  const html = fs.readFileSync(path.join(www, "index.html"), "utf8");
  const app = fs.readFileSync(path.join(www, "app.js"), "utf8");
  assert.ok(html.indexOf("input.js") < html.indexOf("app.js"));
  assert.match(app, /AudioInputLogic\.openInput/);
  assert.match(app, /AudioInputLogic\.normalizeInputs/);
  assert.match(app, /autoInput1Tried/);
  assert.doesNotMatch(app, /deviceId = \{ exact:/);
});
