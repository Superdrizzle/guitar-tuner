// Camera video recorder tests (v0.14.0): mime fallback, constraints
// (camera audio only in room mode so Audio input 1 is never stolen),
// audio-mode plan, naming, native permission/save bridge statics.
const test = require("node:test");
const assert = require("node:assert");
const fs = require("node:fs");
const path = require("node:path");
const root = path.join(__dirname, "..");
const read = (p) => fs.readFileSync(path.join(root, p), "utf8");
const V = require("../app/src/main/assets/www/video.js");

test("pickMime prefers MP4, falls back WebM, then recorder default", () => {
  assert.match(V.pickMime(() => true), /^video\/mp4/);
  assert.strictEqual(
    V.pickMime((m) => m.indexOf("webm") >= 0 && m.indexOf("vp8") >= 0),
    "video/webm;codecs=vp8,opus");
  assert.strictEqual(V.pickMime(() => false), "");
  assert.strictEqual(V.pickMime(null), "");
  assert.strictEqual(V.pickMime(() => { throw new Error("x"); }), "");
});

test("extensionFor maps mime to file extension", () => {
  assert.strictEqual(V.extensionFor("video/mp4;codecs=avc1"), "mp4");
  assert.strictEqual(V.extensionFor("video/webm;codecs=vp9,opus"), "webm");
  assert.strictEqual(V.extensionFor(""), "webm");
});

test("constraints: processed/raw open camera video-only (input 1 untouched)", () => {
  for (const mode of ["processed", "raw"]) {
    const c = V.buildConstraints("user", "720", mode);
    assert.strictEqual(c.audio, false, mode + " must not request camera audio");
    assert.strictEqual(c.video.facingMode.ideal, "user");
    assert.strictEqual(c.video.width.ideal, 1280);
    assert.strictEqual(c.video.frameRate.max, 30);
  }
  const back = V.buildConstraints("environment", "1080", "processed");
  assert.strictEqual(back.video.facingMode.ideal, "environment");
  assert.strictEqual(back.video.height.ideal, 1080);
  // Unknown resolution falls back to 720p.
  assert.strictEqual(V.buildConstraints("user", "bogus", "processed").video.width.ideal, 1280);
});

test("constraints: room mode requests camera mic with processing off", () => {
  const c = V.buildConstraints("user", "720", "room");
  assert.strictEqual(c.audio.echoCancellation, false);
  assert.strictEqual(c.audio.noiseSuppression, false);
  assert.strictEqual(c.audio.autoGainControl, false);
});

test("audioPlan: processed default, raw tap, room mix", () => {
  assert.deepStrictEqual(V.audioPlan("processed"),
    { tap: "processed", cameraAudio: false, mix: false });
  assert.deepStrictEqual(V.audioPlan("raw"),
    { tap: "raw", cameraAudio: false, mix: false });
  assert.deepStrictEqual(V.audioPlan("room"),
    { tap: "processed", cameraAudio: true, mix: true });
  assert.deepStrictEqual(V.audioPlan("bogus"), V.audioPlan("processed"));
});

test("formatTime + takeName", () => {
  assert.strictEqual(V.formatTime(0), "0:00");
  assert.strictEqual(V.formatTime(65), "1:05");
  assert.strictEqual(V.formatTime(600), "10:00");
  const name = V.takeName(1, "video/mp4", new Date(2026, 11, 31, 6, 30, 5));
  assert.strictEqual(name, "guitar-video-20261231-063005.mp4");
  assert.match(V.takeName(2, "video/webm", new Date(2026, 0, 1, 0, 0, 0)),
    /-2\.webm$/);
});

test("bytesToBase64 round-trips chunked data", () => {
  const bytes = new Uint8Array(100000);
  for (let i = 0; i < bytes.length; i++) bytes[i] = i % 251;
  const decoded = Buffer.from(V.bytesToBase64(bytes), "base64");
  assert.deepStrictEqual(new Uint8Array(decoded), bytes);
});

test("manifest + native: CAMERA permission, video grant, save bridge", () => {
  const m = read("app/src/main/AndroidManifest.xml");
  assert.match(m, /android\.permission\.CAMERA/);
  assert.match(m, /android\.hardware\.camera" android:required="false"/);
  assert.match(m, /android\.permission\.RECORD_AUDIO/);
  const j = read("app/src/main/java/com/superdrizzle/guitartuner/MainActivity.java");
  assert.match(j, /RESOURCE_VIDEO_CAPTURE/);
  assert.match(j, /RESOURCE_AUDIO_CAPTURE/);
  assert.match(j, /onCameraPermissionResult\(/);
  assert.match(j, /AndroidVideoSaver/);
  assert.match(j, /RELATIVE_PATH/);
  assert.match(j, /Movies\/GuitarTuner|DIRECTORY_MOVIES \+ "\/GuitarTuner"/);
  // Still exactly one permission-dialog call site (v0.13.3 race fix).
  assert.strictEqual((j.match(/requestPermissions\(/g) || []).length, 1);
  // Camera not requested up front: launch asks mic only.
  assert.match(j, /requestMicPermissionOnce\(\);/);
});

test("UI: video card, rail entry, preview, modes, privacy indicator", () => {
  const h = read("app/src/main/assets/www/index.html");
  assert.match(h, /id="videoCard"/);
  assert.match(h, /data-rail="videoCard"/);
  assert.match(h, /id="videoPreview"[^>]*autoplay muted playsinline/);
  assert.match(h, /value="processed" selected/);
  assert.match(h, /value="raw"/);
  assert.match(h, /value="room"/);
  assert.match(h, /id="videoPrivacy"/);
  assert.match(h, /id="videoRecDot"/);
  assert.match(h, /video\.js/);
  const css = read("app/src/main/assets/www/style.css");
  assert.match(css, /#videoCard/);
  assert.match(css, /#videoPreview\.mirror/);
});

test("video.js: one recorder stream, processed tap, bridge save, no auto-open", () => {
  const s = read("app/src/main/assets/www/video.js");
  assert.match(s, /board\.recordDestination\.stream/);
  assert.match(s, /getSourceNode/);
  assert.match(s, /new MediaRecorder\(stream/);
  assert.match(s, /recorder\.start\(1000\)/);
  assert.match(s, /AndroidVideoSaver/);
  // Camera opens only from the button handler, never on load.
  assert.strictEqual((s.match(/openCamera\(\)/g) || []).length >= 2, true);
  assert.doesNotMatch(s, /setPreviewUI\(false\);\s*openCamera/);
});
