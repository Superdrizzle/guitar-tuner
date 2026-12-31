// Camera video recorder for Guitar Tuner (v0.14.0).
//
// Records camera video + guitar audio in ONE MediaRecorder stream, so
// audio/video share container timestamps (sync). Audio sources:
//   processed  - pedalboard master (pedals + cab), via the existing
//                board.recordDestination tap. Camera is opened
//                video-only, so it can never steal/conflict with
//                Audio input 1. This is the default.
//   raw        - selected input tapped before the pedals.
//   room       - processed guitar mixed with the camera microphone
//                (only mode that asks the camera stream for audio).
// Camera/recording are OFF until the user opens the preview: no camera
// stream, no extra DSP, zero cost to the lag-fixed audio path.
(function (global) {
  "use strict";

  /* ---------- pure helpers (unit-tested in tests/video.test.js) ---------- */

  // Prefer MP4 (plays everywhere / shares cleanly), fall back to WebM.
  var MIME_CANDIDATES = [
    "video/mp4;codecs=avc1.640028,mp4a.40.2",
    "video/mp4;codecs=avc1,mp4a.40.2",
    "video/mp4",
    "video/webm;codecs=vp9,opus",
    "video/webm;codecs=vp8,opus",
    "video/webm"
  ];

  function pickMime(isTypeSupported) {
    if (typeof isTypeSupported !== "function") return "";
    for (var i = 0; i < MIME_CANDIDATES.length; i++) {
      try { if (isTypeSupported(MIME_CANDIDATES[i])) return MIME_CANDIDATES[i]; }
      catch (e) { /* keep trying */ }
    }
    return ""; // let MediaRecorder choose its default
  }

  function extensionFor(mime) {
    mime = String(mime || "").toLowerCase();
    if (mime.indexOf("mp4") >= 0) return "mp4";
    if (mime.indexOf("webm") >= 0) return "webm";
    if (mime.indexOf("quicktime") >= 0) return "mov";
    return "webm";
  }

  var RESOLUTIONS = {
    "480": { width: 854, height: 480, videoBitsPerSecond: 2500000 },
    "720": { width: 1280, height: 720, videoBitsPerSecond: 5000000 },
    "1080": { width: 1920, height: 1080, videoBitsPerSecond: 8000000 }
  };

  function resolutionFor(key) {
    return RESOLUTIONS[key] || RESOLUTIONS["720"];
  }

  // Camera constraints. Audio is requested ONLY for the room-mic mode;
  // processed/raw keep the existing guitar input exactly as-is
  // (Audio input 1 fix untouched: no second audio open).
  function buildConstraints(facing, resKey, audioMode) {
    var res = resolutionFor(resKey);
    var c = {
      video: {
        facingMode: { ideal: facing === "environment" ? "environment" : "user" },
        width: { ideal: res.width },
        height: { ideal: res.height },
        frameRate: { ideal: 30, max: 30 }
      },
      audio: false
    };
    if (audioMode === "room") {
      c.audio = { echoCancellation: false, noiseSuppression: false, autoGainControl: false };
    }
    return c;
  }

  // Which audio tracks/nodes a mode needs, without touching devices.
  function audioPlan(mode) {
    if (mode === "raw") return { tap: "raw", cameraAudio: false, mix: false };
    if (mode === "room") return { tap: "processed", cameraAudio: true, mix: true };
    return { tap: "processed", cameraAudio: false, mix: false };
  }

  function formatTime(sec) {
    sec = Math.max(0, Math.floor(sec || 0));
    return Math.floor(sec / 60) + ":" + String(sec % 60).padStart(2, "0");
  }

  function takeName(count, mime, date) {
    var d = date || new Date();
    function p(n) { return String(n).padStart(2, "0"); }
    return "guitar-video-" + d.getFullYear() + p(d.getMonth() + 1) + p(d.getDate()) +
      "-" + p(d.getHours()) + p(d.getMinutes()) + p(d.getSeconds()) +
      (count > 1 ? "-" + count : "") + "." + extensionFor(mime);
  }

  // Chunked base64 (for the Android save bridge); avoids call-stack
  // limits of String.fromCharCode.apply on a whole chunk.
  function bytesToBase64(bytes) {
    var bin = "", STEP = 0x8000;
    for (var i = 0; i < bytes.length; i += STEP) {
      bin += String.fromCharCode.apply(null, bytes.subarray(i, i + STEP));
    }
    return typeof btoa === "function" ? btoa(bin)
      : Buffer.from(bin, "binary").toString("base64");
  }

  var Pure = {
    MIME_CANDIDATES: MIME_CANDIDATES,
    pickMime: pickMime,
    extensionFor: extensionFor,
    resolutionFor: resolutionFor,
    buildConstraints: buildConstraints,
    audioPlan: audioPlan,
    formatTime: formatTime,
    takeName: takeName,
    bytesToBase64: bytesToBase64
  };
  if (typeof module !== "undefined" && module.exports) module.exports = Pure;
  global.VideoRecorderLogic = Pure;

  /* ---------- UI (browser only) ---------- */
  if (typeof document === "undefined" || !document.getElementById) return;
  var $ = function (id) { return document.getElementById(id); };
  if (!$("videoCard")) return;

  var camStream = null, recorder = null, chunks = [], takeCount = 0;
  var facing = "user", recStart = 0, recTimer = null;
  var mixNodes = null; // {dest, sources:[], gains:[]} torn down after take
  var bridgeSession = null, lastSavedName = "", previewComplete = true;
  var PREVIEW_CAP = 64 * 1024 * 1024;

  function status(msg) { $("videoStatus").textContent = msg; }
  function bridge() {
    return (global.AndroidSaver || global.AndroidVideoSaver) || null;
  }

  function setPreviewUI(on) {
    $("videoPreviewWrap").hidden = !on;
    $("videoOpenBtn").textContent = on ? "📷 Camera on" : "📷 Open camera";
    $("videoOpenBtn").setAttribute("aria-pressed", on ? "true" : "false");
    $("videoFlipBtn").disabled = !on;
    $("videoCloseBtn").disabled = !on;
    $("videoRecBtn").disabled = !on;
    $("videoPrivacy").hidden = !on;
  }

  async function openCamera() {
    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
      status("Camera is not available in this browser/WebView.");
      return;
    }
    var mode = $("videoAudioMode").value;
    status("Opening camera…");
    try {
      camStream = await navigator.mediaDevices.getUserMedia(
        buildConstraints(facing, $("videoRes").value, mode));
    } catch (e) {
      // Room-mic audio can be the part that fails (mic busy with the
      // guitar input): retry video-only, keep processed guitar audio.
      if (mode === "room") {
        try {
          camStream = await navigator.mediaDevices.getUserMedia(
            buildConstraints(facing, $("videoRes").value, "processed"));
          status("Camera mic unavailable — recording processed guitar only. " +
            "Pick Processed/Raw, or free the mic and reopen.");
        } catch (e2) { camError(e2); return; }
      } else { camError(e); return; }
    }
    var v = $("videoPreview");
    v.srcObject = camStream;
    v.classList.toggle("mirror", facing === "user");
    try { await v.play(); } catch (e) { /* autoplay muted; tap play */ }
    setPreviewUI(true);
    var track = camStream.getVideoTracks()[0];
    var s = track && track.getSettings ? track.getSettings() : {};
    status("Camera on" + (s.width ? " · " + s.width + "×" + s.height : "") +
      " · audio: " + $("videoAudioMode").selectedOptions[0].textContent +
      ". Nothing records until you tap Record video.");
  }

  function camError(e) {
    var name = e && e.name || String(e);
    if (name === "NotAllowedError" || name === "SecurityError") {
      status("Camera not allowed. Allow it in Settings > Apps > Guitar Tuner > " +
        "Permissions > Camera > Allow (Microphone too for room-mic mode), then tap Open camera.");
    } else if (name === "NotFoundError" || name === "OverconstrainedError") {
      status("No camera found at that setting — try the other camera or 720p.");
    } else {
      status("Couldn't open camera (" + name + ").");
    }
    setPreviewUI(false);
  }

  function closeCamera() {
    if (recorder && recorder.state === "recording") recorder.stop();
    if (camStream) camStream.getTracks().forEach(function (t) { t.stop(); });
    camStream = null;
    $("videoPreview").srcObject = null;
    setPreviewUI(false);
    status("Camera off. Guitar input and pedals unchanged.");
  }

  // Build the single recording stream: camera video track + one audio
  // track (processed / raw / processed+room mix). One MediaRecorder =
  // A/V timestamps stay in sync in the file.
  function buildRecordStream() {
    var app = global.GuitarTunerApp;
    if (!app) throw new Error("audio app not ready");
    var ctx = app.ensureCtx();
    var board = app.ensureBoard();
    var mode = $("videoAudioMode").value;
    var plan = audioPlan(mode);
    var tracks = camStream.getVideoTracks().slice();
    mixNodes = null;

    if (plan.tap === "raw") {
      var src = app.getSourceNode && app.getSourceNode();
      if (!src) throw new Error("no guitar input open — check Audio input first");
      var rawDest = ctx.createMediaStreamDestination();
      src.connect(rawDest);
      mixNodes = { dest: rawDest, disconnect: [function () {
        try { src.disconnect(rawDest); } catch (e) {} }] };
      tracks.push(rawDest.stream.getAudioTracks()[0]);
    } else if (plan.mix && camStream.getAudioTracks().length) {
      var dest = ctx.createMediaStreamDestination();
      var roomSrc = ctx.createMediaStreamSource(
        new MediaStream(camStream.getAudioTracks()));
      var roomGain = ctx.createGain(); roomGain.gain.value = 0.7;
      board.master.connect(dest);
      roomSrc.connect(roomGain); roomGain.connect(dest);
      mixNodes = { dest: dest, disconnect: [
        function () { try { board.master.disconnect(dest); } catch (e) {} },
        function () { try { roomSrc.disconnect(); roomGain.disconnect(); } catch (e) {} }
      ] };
      tracks.push(dest.stream.getAudioTracks()[0]);
    } else {
      // Processed: existing post-pedal/cab tap, zero extra DSP nodes.
      tracks.push(board.recordDestination.stream.getAudioTracks()[0]);
    }
    return new MediaStream(tracks);
  }

  function teardownMix() {
    if (mixNodes) mixNodes.disconnect.forEach(function (f) { f(); });
    mixNodes = null;
  }

  function startRecording() {
    if (!camStream) return;
    var stream;
    try { stream = buildRecordStream(); }
    catch (e) { status("Can't record: " + e.message); teardownMix(); return; }
    var mime = (typeof MediaRecorder !== "undefined")
      ? pickMime(MediaRecorder.isTypeSupported &&
          MediaRecorder.isTypeSupported.bind(MediaRecorder)) : "";
    var res = resolutionFor($("videoRes").value);
    var opts = { videoBitsPerSecond: res.videoBitsPerSecond,
                 audioBitsPerSecond: 160000 };
    if (mime) opts.mimeType = mime;
    try { recorder = new MediaRecorder(stream, opts); }
    catch (e) {
      try { recorder = new MediaRecorder(stream); }
      catch (e2) { status("Video recording not supported here (" + e2.name + ").");
        teardownMix(); return; }
    }
    chunks = []; takeCount++; previewComplete = true;
    var name = takeName(takeCount, recorder.mimeType || mime);
    lastSavedName = name;
    var bytes = 0;
    bridgeSession = null;
    if (global.FileSaver) {
      // Stream to Movies/GuitarTuner chunk-by-chunk while recording
      // (saver.js). No blob: download links — those crashed WebView.
      FileSaver.startStream(name, recorder.mimeType || mime || "video/mp4",
        "video", { status: status }).then(function (session) {
          bridgeSession = session;
        }).catch(function () { bridgeSession = null; });
    }
    recorder.ondataavailable = function (e) {
      if (!e.data || !e.data.size) return;
      bytes += e.data.size;
      var streaming = bridgeSession && bridgeSession.active;
      if (!streaming || bytes <= PREVIEW_CAP) chunks.push(e.data);
      else previewComplete = false; // streamed to storage instead
      if (bridgeSession) bridgeSession.writeBlob(e.data);
    };
    recorder.onerror = function (e) {
      status("Recorder error (" +
        ((e && e.error && e.error.name) || "unknown") +
        ") — what was captured is being saved.");
      try { if (recorder.state === "recording") recorder.stop(); } catch (err) {}
    };
    recorder.onstop = function () { finishTake(name); };
    recorder.start(1000); // 1s chunks: bridge save + crash safety
    recStart = Date.now();
    $("videoRecBtn").textContent = "■ Stop video";
    $("videoRecDot").hidden = false;
    $("videoFlipBtn").disabled = true;
    $("videoAudioMode").disabled = true;
    $("videoRes").disabled = true;
    clearInterval(recTimer);
    recTimer = setInterval(function () {
      $("videoTime").textContent = formatTime((Date.now() - recStart) / 1000);
    }, 250);
    status("● Recording video + " +
      $("videoAudioMode").selectedOptions[0].textContent + "…");
  }

  async function finishTake(name) {
    clearInterval(recTimer);
    $("videoTime").textContent = "0:00";
    $("videoRecBtn").textContent = "● Record video";
    $("videoRecDot").hidden = true;
    $("videoFlipBtn").disabled = !camStream;
    $("videoAudioMode").disabled = false;
    $("videoRes").disabled = false;
    teardownMix();
    var type = (recorder && recorder.mimeType) || "video/webm";
    var blob = (chunks.length && previewComplete)
      ? new Blob(chunks, { type: type }) : null;
    var savedWhere = "";
    try {
      if (bridgeSession) savedWhere = await bridgeSession.finish();
    } catch (e) { savedWhere = ""; }
    bridgeSession = null;
    if (!savedWhere && blob && global.FileSaver) {
      var res = await FileSaver.saveBlob(blob, name, type, "video",
        { status: status });
      if (res.ok) savedWhere = res.where;
    }
    var savedNote = savedWhere ? " Saved to " + savedWhere + "."
      : " Not saved yet — tap ⬇ to save.";
    var li = document.createElement("li");
    var label = document.createElement("span");
    label.textContent = name;
    if (blob) {
      var vid = document.createElement("video");
      vid.controls = true; vid.playsInline = true;
      vid.src = URL.createObjectURL(blob);
      vid.className = "videoTake";
      li.appendChild(vid);
    }
    var dl = document.createElement("button");
    dl.type = "button"; dl.textContent = "⬇";
    dl.setAttribute("aria-label", "Save " + name);
    dl.addEventListener("click", async function () {
      try {
        if (!blob) {
          status(savedWhere ? "Already saved to " + savedWhere + "."
            : "Preview too large to re-save — use Share.");
          return;
        }
        dl.disabled = true;
        var r = await FileSaver.saveBlob(blob, name, type, "video",
          { status: status });
        if (r.ok) savedWhere = r.where;
      } catch (e) {
        status("Couldn't save " + name + " — app is fine, try Share.");
      } finally { dl.disabled = false; }
    });
    li.appendChild(dl);
    if (bridge()) {
      var sh = document.createElement("button");
      sh.type = "button"; sh.textContent = "Share";
      sh.addEventListener("click", function () {
        if (global.FileSaver) FileSaver.shareLast({ status: status });
      });
      li.appendChild(sh);
    } else if (navigator.canShare && blob) {
      var sh2 = document.createElement("button");
      sh2.type = "button"; sh2.textContent = "Share";
      sh2.addEventListener("click", function () {
        var file = new File([blob], name, { type: type });
        if (navigator.canShare({ files: [file] })) {
          navigator.share({ files: [file], title: name }).catch(function () {});
        } else status("Sharing files is not supported here — use Download.");
      });
      li.appendChild(sh2);
    }
    $("videoTakes").prepend(li);
    status("Take " + (savedWhere ? "saved" : "ready") + ": " + name + " (" +
      (type.indexOf("mp4") >= 0 ? "MP4" : "WebM") +
      (blob ? ", " + Math.max(1, Math.round(blob.size / 104857.6) / 10) + " MB" : "") +
      ")." + savedNote);
  }

  $("videoOpenBtn").addEventListener("click", function () {
    if (camStream) return;
    openCamera();
  });
  $("videoCloseBtn").addEventListener("click", closeCamera);
  $("videoFlipBtn").addEventListener("click", async function () {
    facing = facing === "user" ? "environment" : "user";
    var wasRecording = recorder && recorder.state === "recording";
    if (wasRecording) return;
    if (camStream) camStream.getTracks().forEach(function (t) { t.stop(); });
    camStream = null;
    await openCamera();
  });
  $("videoRecBtn").addEventListener("click", function () {
    if (recorder && recorder.state === "recording") recorder.stop();
    else startRecording();
  });
  // Changing audio mode/resolution reopens the camera with the new
  // constraints (room mode is the only one requesting camera audio).
  ["videoAudioMode", "videoRes"].forEach(function (id) {
    $(id).addEventListener("change", async function () {
      if (!camStream || (recorder && recorder.state === "recording")) return;
      camStream.getTracks().forEach(function (t) { t.stop(); });
      camStream = null;
      await openCamera();
    });
  });
  // Native shell: camera permission granted/denied after the dialog.
  global.onCameraPermissionResult = function (granted) {
    if (!granted) {
      status("Camera not allowed. Allow it in Settings > Apps > Guitar Tuner > " +
        "Permissions > Camera > Allow, then tap Open camera.");
    }
  };
  setPreviewUI(false);
})(typeof window !== "undefined" ? window : globalThis);
