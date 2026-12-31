// Recording download crash fix (v0.15.2): blob: download links fed
// DownloadManager a non-http URL and shut the app down. Saves now
// stream through the AndroidSaver bridge; every failure is a status
// message, never a throw/crash.
const test = require("node:test");
const assert = require("node:assert");
const fs = require("node:fs");
const path = require("node:path");
const root = path.join(__dirname, "..");
const read = (p) => fs.readFileSync(path.join(root, p), "utf8");
const Pure = require("../app/src/main/assets/www/saver.js");
const FileSaver = globalThis.FileSaver;

function mockBridge(overrides) {
  const b = {
    writes: [], started: null, aborted: false, finished: false,
    start2(name, mime, kind) { b.started = { name, mime, kind }; return "ok"; },
    write(b64) { b.writes.push(Buffer.from(b64, "base64")); return true; },
    finish() { b.finished = true; return "Music/GuitarTuner/" + b.started.name; },
    abort() { b.aborted = true; return true; },
    share() { return true; }
  };
  return Object.assign(b, overrides || {});
}

test("pure helpers: sanitize, kind, chunk ranges, base64", () => {
  assert.strictEqual(Pure.sanitizeName("../../etc/passwd"), "-..-etc-passwd");
  assert.strictEqual(Pure.sanitizeName("a/b\\c:d.wav"), "a-b-c-d.wav");
  assert.strictEqual(Pure.sanitizeName(""), "guitar-take");
  assert.strictEqual(Pure.kindForMime("audio/wav"), "audio");
  assert.strictEqual(Pure.kindForMime("video/mp4;codecs=avc1"), "video");
  assert.strictEqual(Pure.kindForMime("application/zip"), "download");
  assert.deepStrictEqual(Pure.chunkRanges(10, 4), [[0, 4], [4, 8], [8, 10]]);
  assert.deepStrictEqual(Pure.chunkRanges(0, 4), [[0, 0]]);
  const bytes = new Uint8Array(700000);
  for (let i = 0; i < bytes.length; i++) bytes[i] = i % 251;
  assert.deepStrictEqual(
    new Uint8Array(Buffer.from(Pure.bytesToBase64(bytes), "base64")), bytes);
});

test("saveBlob streams in slices and reassembles exactly", async () => {
  const data = new Uint8Array(600000);
  for (let i = 0; i < data.length; i++) data[i] = (i * 7) % 256;
  const b = mockBridge();
  const msgs = [];
  const res = await FileSaver.saveBlob(
    new Blob([data], { type: "audio/wav" }), "guitar-loop.wav",
    "audio/wav", "audio", { bridge: b, status: (m) => msgs.push(m) });
  assert.strictEqual(res.ok, true);
  assert.strictEqual(res.where, "Music/GuitarTuner/guitar-loop.wav");
  assert.ok(b.writes.length >= 3, "chunked, not one giant write");
  assert.ok(b.writes.every((w) => w.length <= Pure.CHUNK));
  assert.deepStrictEqual(new Uint8Array(Buffer.concat(b.writes)), data);
  assert.match(msgs.join(" "), /Saved to Music\/GuitarTuner/);
});

test("legacy permission: asked at save time, retry succeeds", async () => {
  let calls = 0;
  const b = mockBridge({
    start2(name, mime, kind) {
      b.started = { name, mime, kind };
      return ++calls === 1 ? "permission" : "ok";
    },
    requestStoragePermission() {
      setTimeout(() => globalThis.onStoragePermissionResult(true), 5);
      return false;
    }
  });
  const res = await FileSaver.saveBlob(new Blob(["x"]), "take.m4a",
    "audio/mp4", "audio", { bridge: b, status: () => {} });
  assert.strictEqual(res.ok, true);
  assert.strictEqual(calls, 2);
});

test("SAF picker fallback when MediaStore start fails", async () => {
  const b = mockBridge({
    start2() { return "error"; },
    startPicker() {
      setTimeout(() => globalThis.onSavePickerResult(true), 5);
      return true;
    },
    finish() { return "take.m4a"; }
  });
  const res = await FileSaver.saveBlob(new Blob(["hello"]), "take.m4a",
    "audio/mp4", "audio", { bridge: b, status: () => {} });
  assert.strictEqual(res.ok, true);
  assert.strictEqual(Buffer.concat(b.writes).toString(), "hello");
});

test("throwing bridge / failed write: result, not a crash", async () => {
  const boom = mockBridge({
    start2() { throw new Error("native boom"); },
    startPicker() { throw new Error("no picker"); }
  });
  const msgs = [];
  const res = await FileSaver.saveBlob(new Blob(["x"]), "take.m4a",
    "audio/mp4", "audio", { bridge: boom, status: (m) => msgs.push(m) });
  assert.strictEqual(res.ok, false);
  assert.match(msgs.join(" "), /Couldn't save take\.m4a/);

  const badWrite = mockBridge({ write() { return false; } });
  const res2 = await FileSaver.saveBlob(new Blob(["x"]), "take.m4a",
    "audio/mp4", "audio", { bridge: badWrite, status: () => {} });
  assert.strictEqual(res2.ok, false);
  assert.strictEqual(badWrite.aborted, true, "partial save aborted/cleaned");

  const noBridge = await FileSaver.saveBlob(new Blob(["x"]), "take.m4a",
    "audio/mp4", "audio", { bridge: null, document: null, status: () => {} });
  assert.strictEqual(noBridge.ok, false);
});

test("startStream: chunks written in order, finish reports path", async () => {
  const b = mockBridge();
  const session = await FileSaver.startStream("guitar-take-1.m4a",
    "audio/mp4", "audio", { bridge: b, status: () => {} });
  assert.strictEqual(session.active, true);
  session.writeBlob(new Blob(["aaa"]));
  session.writeBlob(new Blob(["bbb"]));
  const where = await session.finish();
  assert.strictEqual(where, "Music/GuitarTuner/guitar-take-1.m4a");
  assert.strictEqual(Buffer.concat(b.writes).toString(), "aaabbb");
});

test("static: no blob download links outside desktop fallback", () => {
  for (const f of ["app.js", "looper.js", "video.js"]) {
    const s = read("app/src/main/assets/www/" + f);
    assert.doesNotMatch(s, /\.download\s*=/, f + " must not blob-download");
    assert.match(s, /FileSaver/, f + " saves via FileSaver");
  }
  const saver = read("app/src/main/assets/www/saver.js");
  assert.match(saver, /AndroidSaver/);
  const html = read("app/src/main/assets/www/index.html");
  assert.ok(html.indexOf("saver.js") < html.indexOf("app.js"),
    "saver.js loads before app.js");
});

test("static: native download guard, MediaStore, legacy permission, SAF, provider", () => {
  const j = read("app/src/main/java/com/superdrizzle/guitartuner/MainActivity.java");
  // DownloadManager only ever sees http/https; blob: is reported.
  assert.match(j, /url\.startsWith\("https:\/\/"\)/);
  assert.match(j, /onNativeDownloadBlocked/);
  assert.match(j, /catch \(Throwable/);
  // Unified saver: Music/Movies/Downloads GuitarTuner via MediaStore.
  assert.match(j, /MediaStore\.Audio\.Media\.EXTERNAL_CONTENT_URI/);
  assert.match(j, /MediaStore\.Video\.Media\.EXTERNAL_CONTENT_URI/);
  assert.match(j, /MediaStore\.Downloads\.EXTERNAL_CONTENT_URI/);
  assert.match(j, /RELATIVE_PATH/);
  assert.match(j, /IS_PENDING/);
  assert.match(j, /"AndroidSaver"/);
  assert.match(j, /"AndroidVideoSaver"/); // back-compat
  // SAF picker fallback + save-time legacy permission, single dialog.
  assert.match(j, /ACTION_CREATE_DOCUMENT/);
  assert.match(j, /WRITE_EXTERNAL_STORAGE/);
  assert.strictEqual((j.match(/requestPermissions\(/g) || []).length, 1);
  // Share via content provider, not file://.
  assert.match(j, /FileShareProvider\.uriFor/);
  const m = read("app/src/main/AndroidManifest.xml");
  assert.match(m, /WRITE_EXTERNAL_STORAGE"[\s\S]*?android:maxSdkVersion="28"/);
  assert.match(m, /FileShareProvider/);
  assert.match(m, /grantUriPermissions="true"/);
  const provider = read(
    "app/src/main/java/com/superdrizzle/guitartuner/FileShareProvider.java");
  assert.match(provider, /getCanonicalFile/);
  assert.match(provider, /outside GuitarTuner folders/);
});

test("version bumped to 0.16.0 everywhere", () => {
  assert.match(read("app/build.gradle"), /versionName "0\.16\.0"/);
  assert.match(read("app/build.gradle"), /versionCode 35/);
  assert.match(read("app/src/main/assets/www/app.js"),
    /APP_VERSION='0\.16\.0'/);
});
