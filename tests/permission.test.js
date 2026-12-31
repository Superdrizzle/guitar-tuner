// Mic permission regression tests (v0.13.3): "couldn't open audio
// input (not allowed)" — permission race + repeated re-asks.
const test = require("node:test");
const assert = require("node:assert");
const fs = require("node:fs");
const path = require("node:path");
const root = path.join(__dirname, "..");
const read = (p) => fs.readFileSync(path.join(root, p), "utf8");
const { openInput } = require("../app/src/main/assets/www/input.js");

test("manifest declares mic permissions", () => {
  const m = read("app/src/main/AndroidManifest.xml");
  assert.match(m, /android\.permission\.RECORD_AUDIO/);
  assert.match(m, /android\.permission\.MODIFY_AUDIO_SETTINGS/);
});

test("native: one dialog at a time, queued WebView requests, audio-only grant, JS notified", () => {
  const j = read("app/src/main/java/com/superdrizzle/guitartuner/MainActivity.java");
  assert.match(j, /permissionInFlight/);
  assert.match(j, /List<PermissionRequest> pendingRequests/);
  assert.match(j, /RESOURCE_AUDIO_CAPTURE/);
  assert.match(j, /onPermissionRequestCanceled/);
  assert.match(j, /onMicPermissionResult\(/);
  // No unguarded second requestPermissions call site.
  assert.strictEqual((j.match(/requestPermissions\(/g) || []).length, 1);
});

test("JS: denial shows exact Settings steps; grant retries once; refresh retries", () => {
  const a = read("app/src/main/assets/www/app.js");
  assert.match(a, /Settings > Apps > Guitar Tuner > Permissions > Microphone > Allow/);
  assert.match(a, /window\.onMicPermissionResult/);
  assert.match(a, /if \(stream\) refreshInputs\(\); else start\(\);/);
});

test("openInput: exact-device NotAllowed -> ideal/default opens (mic allowed, input 1 blocked)", async () => {
  // Caitlyn v0.13.3: Microphone allowed, Audio input 1 blocked.
  // Exact deviceId NotAllowed must not stop the fallback.
  const seen = [];
  const md = { getUserMedia: async (c) => {
    seen.push(c.audio === true ? "bare" :
      c.audio.deviceId && c.audio.deviceId.exact ? "exact" :
      c.audio.deviceId && c.audio.deviceId.ideal ? "ideal" : "default");
    if (seen[seen.length - 1] === "exact" || seen[seen.length - 1] === "ideal") {
      const e = new Error("blocked"); e.name = "NotAllowedError"; throw e;
    }
    return { id: "default-stream" };
  } };
  const r = await openInput(md, "usb1");
  assert.strictEqual(r.stream.id, "default-stream");
  assert.strictEqual(r.deviceBlocked, true);
  assert.deepStrictEqual(seen, ["exact", "ideal", "default"]);
});

test("openInput: genuine denial tries each category once, no re-prompt loop", async () => {
  const seen = [];
  const md = { getUserMedia: async (c) => {
    seen.push(c.audio === true ? "bare" :
      c.audio.deviceId && c.audio.deviceId.exact ? "exact" :
      c.audio.deviceId && c.audio.deviceId.ideal ? "ideal" : "default");
    const e = new Error("denied"); e.name = "NotAllowedError"; throw e;
  } };
  await assert.rejects(openInput(md, "usb1"), /denied/);
  assert.deepStrictEqual(seen, ["exact", "ideal", "default", "bare"]);
  // Default-only open: one default ask + one bare ask, then stop.
  seen.length = 0;
  await assert.rejects(openInput(md, ""), /denied/);
  assert.deepStrictEqual(seen, ["default", "bare"]);
});

test("openInput still falls back on OverconstrainedError", async () => {
  let calls = 0;
  const md = { getUserMedia: async () => {
    calls++;
    if (calls < 3) { const e = new Error("no"); e.name = "OverconstrainedError"; throw e; }
    return { id: "stream" };
  } };
  const r = await openInput(md, "usb1");
  assert.strictEqual(r.stream.id, "stream");
  assert.strictEqual(calls, 3);
});
