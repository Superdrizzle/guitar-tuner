// Crash-proof recording saver for Guitar Tuner (v0.15.2).
//
// Why this exists: audio takes / looper WAV / video takes used
// <a download href="blob:..."> links. In Android WebView that fires
// the native download listener with a blob: URL, and feeding that to
// DownloadManager throws (it only accepts http/https) — uncaught,
// it shut the whole app down. It was never an SD-card permission
// problem on modern Android: MediaStore needs no storage permission.
//
// All saves now stream through the AndroidSaver bridge in small
// base64 slices (MediaStore Music/Movies/Downloads/GuitarTuner on
// API 29+, public folder + save-time permission on API 26-28, SAF
// "Save as" picker fallback). Every failure is caught and reported
// as a status message; nothing here throws to the caller. In a
// desktop browser (no bridge) it falls back to a normal download.
(function (global) {
  "use strict";

  var CHUNK = 256 * 1024; // bytes per bridge write (base64 ~341 KB)

  /* ---------- pure helpers (unit-tested in tests/saver.test.js) ---------- */

  function bytesToBase64(bytes) {
    var bin = "", STEP = 0x8000;
    for (var i = 0; i < bytes.length; i += STEP) {
      bin += String.fromCharCode.apply(null, bytes.subarray(i, i + STEP));
    }
    return typeof btoa === "function" ? btoa(bin)
      : Buffer.from(bin, "binary").toString("base64");
  }

  // Strip path separators / control chars so a take name can never
  // escape the GuitarTuner folder or confuse MediaStore.
  function sanitizeName(name, fallback) {
    var n = String(name == null ? "" : name)
      .replace(/[\\/:*?"<>|\u0000-\u001f]/g, "-")
      .replace(/^\.+/, "").trim();
    if (n.length > 120) n = n.slice(0, 120);
    return n || fallback || "guitar-take";
  }

  function kindForMime(mime) {
    mime = String(mime || "").toLowerCase();
    if (mime.indexOf("video/") === 0) return "video";
    if (mime.indexOf("audio/") === 0) return "audio";
    return "download";
  }

  function chunkRanges(size, chunk) {
    var ranges = [], step = chunk || CHUNK;
    for (var off = 0; off < size; off += step) {
      ranges.push([off, Math.min(size, off + step)]);
    }
    if (!ranges.length) ranges.push([0, 0]);
    return ranges;
  }

  var Pure = {
    CHUNK: CHUNK,
    bytesToBase64: bytesToBase64,
    sanitizeName: sanitizeName,
    kindForMime: kindForMime,
    chunkRanges: chunkRanges
  };
  if (typeof module !== "undefined" && module.exports) module.exports = Pure;

  /* ---------- bridge plumbing ---------- */

  function bridge(opts) {
    if (opts && opts.bridge !== undefined) return opts.bridge;
    var b = global.AndroidSaver || global.AndroidVideoSaver;
    return (b && typeof b.start === "function") ? b : null;
  }

  function say(opts, msg) {
    try { if (opts && opts.status) opts.status(msg); } catch (e) {}
  }

  // One-shot native callbacks (storage permission / SAF picker).
  // The native shell calls window.onStoragePermissionResult(granted)
  // / window.onSavePickerResult(ok). A timeout resolves false so a
  // lost callback can never hang a save forever.
  var waiters = { storage: null, picker: null };
  function waitFor(key, timeoutMs) {
    return new Promise(function (resolve) {
      var done = false;
      var timer = setTimeout(function () { finish(false); }, timeoutMs || 120000);
      function finish(v) {
        if (done) return;
        done = true;
        clearTimeout(timer);
        if (waiters[key] === finish) waiters[key] = null;
        resolve(!!v);
      }
      waiters[key] = finish;
    });
  }
  global.onStoragePermissionResult = function (granted) {
    if (waiters.storage) waiters.storage(granted);
  };
  global.onSavePickerResult = function (ok) {
    if (waiters.picker) waiters.picker(ok);
  };

  // Ask the native shell to open a save stream. Returns "ok",
  // "permission" (API 26-28 storage not granted yet) or "error".
  // Older bridge builds only have start(name, mime) -> boolean.
  function bridgeStart(b, name, mime, kind) {
    try {
      if (typeof b.start2 === "function") {
        return String(b.start2(name, mime, kind) || "error");
      }
      return b.start(name, mime) ? "ok" : "error";
    } catch (e) { return "error"; }
  }

  async function openStream(b, name, mime, kind, opts) {
    var r = bridgeStart(b, name, mime, kind);
    if (r === "permission" && !(opts && opts.noPermission) &&
        typeof b.requestStoragePermission === "function") {
      // Legacy Android only: ask at save time, then retry once.
      say(opts, "Allow storage so the take can save to " +
        (kind === "video" ? "Movies" : kind === "audio" ? "Music" : "Downloads") +
        "/GuitarTuner…");
      var granted = false;
      try {
        if (b.requestStoragePermission()) granted = true;
        else granted = await waitFor("storage");
      } catch (e) { granted = false; }
      if (granted) r = bridgeStart(b, name, mime, kind);
    }
    if (r === "ok") return true;
    // SAF fallback: user picks the destination ("Save as" picker).
    // No storage permission needed on any Android version.
    if (!(opts && opts.noPicker) && typeof b.startPicker === "function") {
      try {
        if (b.startPicker(name, mime)) {
          say(opts, "Choose where to save " + name + "…");
          return await waitFor("picker");
        }
      } catch (e) { /* fall through */ }
    }
    return false;
  }

  async function writeBlob(b, blob) {
    var ranges = chunkRanges(blob.size);
    for (var i = 0; i < ranges.length; i++) {
      var slice = blob.slice(ranges[i][0], ranges[i][1]);
      var buf = await slice.arrayBuffer();
      var ok = false;
      try { ok = !!b.write(bytesToBase64(new Uint8Array(buf))); }
      catch (e) { ok = false; }
      if (!ok) throw new Error("write failed");
    }
  }

  function bridgeFinish(b) {
    try { return String(b.finish() || ""); } catch (e) { return ""; }
  }
  function bridgeAbort(b) {
    try { if (typeof b.abort === "function") b.abort(); } catch (e) {}
  }

  function anchorDownload(blob, name, opts) {
    var doc = (opts && opts.document) ||
      (typeof document !== "undefined" ? document : null);
    if (!doc || typeof URL === "undefined" || !URL.createObjectURL) return false;
    try {
      var url = URL.createObjectURL(blob);
      var a = doc.createElement("a");
      a.href = url; a.download = name;
      doc.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(function () { URL.revokeObjectURL(url); }, 4000);
      return true;
    } catch (e) { return false; }
  }

  // Save a finished Blob. Never throws: resolves
  // {ok:true, where:"Music/GuitarTuner/x.m4a"} or {ok:false,error}.
  async function saveBlob(blob, name, mime, kind, opts) {
    opts = opts || {};
    name = sanitizeName(name);
    mime = String(mime || (blob && blob.type) || "application/octet-stream")
      .split(";")[0];
    kind = kind || kindForMime(mime);
    try {
      if (!blob) throw new Error("nothing to save");
      var b = bridge(opts);
      if (!b) {
        if (anchorDownload(blob, name, opts)) {
          say(opts, "Saved " + name + ".");
          return { ok: true, where: name };
        }
        throw new Error("saving is not available here");
      }
      if (!(await openStream(b, name, mime, kind, opts))) {
        throw new Error("could not open a save location");
      }
      try {
        await writeBlob(b, blob);
      } catch (e) {
        bridgeAbort(b);
        throw e;
      }
      var where = bridgeFinish(b);
      if (!where) throw new Error("save did not finish");
      say(opts, "Saved to " + where + ".");
      return { ok: true, where: where };
    } catch (e) {
      var msg = "Couldn't save " + name + " (" +
        (e && e.message || e) + "). The take is still here — " +
        "try Share, or free up space and tap ⬇ again.";
      say(opts, msg);
      return { ok: false, error: msg };
    }
  }

  // Streaming session for recorders: chunks are written to storage
  // as they arrive, so a long take never has to fit in memory as one
  // Blob. If the stream can't open, session.active is false and the
  // caller keeps its chunks and saveBlob()s at the end instead.
  function startStream(name, mime, kind, opts) {
    opts = opts || {};
    name = sanitizeName(name);
    mime = String(mime || "application/octet-stream").split(";")[0];
    kind = kind || kindForMime(mime);
    var b = bridge(opts);
    var session = {
      active: false, name: name, queue: Promise.resolve(), failed: false,
      ready: null,
      writeBlob: function (blob) {
        if (!blob || !blob.size) return session.queue;
        session.queue = session.queue.then(function () {
          return session.ready;
        }).then(function () {
          if (!session.active) return; // caller keeps chunks, saves at end
          return writeBlob(b, blob);
        }).catch(function () {
          session.failed = true;
          session.active = false;
          bridgeAbort(b);
        });
        return session.queue;
      },
      finish: async function () {
        if (!session.active && !session.queue) return "";
        try { await session.queue; } catch (e) {}
        if (session.failed || !b) return "";
        var where = bridgeFinish(b);
        session.active = false;
        return where;
      },
      abort: function () {
        session.active = false;
        if (b) bridgeAbort(b);
      }
    };
    // No permission dialog / picker while recording: if the stream
    // cannot open silently, the caller retains chunks and saveBlob()
    // at the end asks then. ready resolves before the first 1s chunk.
    session.ready = !b ? Promise.resolve(session)
      : openStream(b, name, mime, kind,
          { status: opts.status, noPermission: true, noPicker: true })
          .then(function (ok) { session.active = !!ok; return session; })
          .catch(function () { return session; });
    return session.ready;
  }

  function shareLast(opts) {
    opts = opts || {};
    try {
      var b = bridge(opts);
      if (b && typeof b.share === "function" && b.share()) return true;
    } catch (e) { /* reported below */ }
    say(opts, "Nothing to share yet — save a take first.");
    return false;
  }

  global.FileSaver = {
    saveBlob: saveBlob,
    startStream: startStream,
    shareLast: shareLast,
    sanitizeName: sanitizeName,
    kindForMime: kindForMime,
    hasBridge: function () { return !!bridge(null); }
  };
})(typeof window !== "undefined" ? window : globalThis);
