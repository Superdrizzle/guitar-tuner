(function () {
  "use strict";
  var $ = function (id) { return document.getElementById(id); };
  var ctx = null, stream = null, analyser = null, raf = null;
  var recorder = null, chunks = [], recStart = 0, recTimer = null, takeCount = 0;
  var smoothed = 0, tunerPaused = false, board = null, monitorOn = false;

  // Tuning menu + string buttons + reference tones
  var currentStrings = Pitch.STRINGS;
  Object.keys(Pitch.TUNINGS).forEach(function (name) {
    var o = document.createElement("option");
    o.value = name; o.textContent = name;
    $("tuningSelect").appendChild(o);
  });
  function renderStrings() {
    $("strings").innerHTML = "";
    currentStrings.forEach(function (s, i) {
      var b = document.createElement("button");
      b.type = "button"; b.textContent = s.name;
      b.dataset.freq = s.freq; b.dataset.index = i;
      b.addEventListener("click", function () { playTone(s.freq); });
      $("strings").appendChild(b);
    });
  }
  renderStrings();
  $("tuningSelect").addEventListener("change", function () {
    currentStrings = Pitch.TUNINGS[this.value] || Pitch.STRINGS;
    renderStrings();
    setStatus("Tuning: " + this.value);
  });

  function playTone(freq) {
    ensureCtx();
    var osc = ctx.createOscillator(), gain = ctx.createGain();
    osc.type = "triangle"; osc.frequency.value = freq;
    gain.gain.setValueAtTime(0.0001, ctx.currentTime);
    gain.gain.exponentialRampToValueAtTime(0.25, ctx.currentTime + 0.03);
    gain.gain.exponentialRampToValueAtTime(0.0001, ctx.currentTime + 2.2);
    osc.connect(gain).connect(ctx.destination);
    osc.start(); osc.stop(ctx.currentTime + 2.3);
  }

  function ensureCtx() {
    if (!ctx) ctx = new (window.AudioContext || window.webkitAudioContext)();
    if (ctx.state === "suspended") ctx.resume();
    return ctx;
  }

  function setStatus(msg) { $("status").textContent = msg; }

  async function refreshInputs() {
    try {
      var devices = await navigator.mediaDevices.enumerateDevices();
      var inputs = devices.filter(function (d) { return d.kind === "audioinput"; });
      var sel = $("inputSelect"), current = sel.value;
      sel.innerHTML = '<option value="">Default microphone</option>';
      inputs.forEach(function (d, i) {
        var o = document.createElement("option");
        o.value = d.deviceId;
        o.textContent = d.label || ("Audio input " + (i + 1));
        sel.appendChild(o);
      });
      sel.value = current;
      if (inputs.length > 1) setStatus(inputs.length + " inputs found — pick your digital/USB input or mic.");
    } catch (e) { /* labels need permission first; defaults still work */ }
  }
  $("refreshInputs").addEventListener("click", refreshInputs);
  if (navigator.mediaDevices && navigator.mediaDevices.addEventListener) {
    navigator.mediaDevices.addEventListener("devicechange", refreshInputs);
  }
  refreshInputs();

  async function start() {
    ensureCtx();
    stopStream();
    var deviceId = $("inputSelect").value;
    var audio = {
      echoCancellation: false, noiseSuppression: false, autoGainControl: false
    };
    if (deviceId) audio.deviceId = { exact: deviceId };
    try {
      stream = await navigator.mediaDevices.getUserMedia({ audio: audio });
    } catch (e) {
      setStatus("Couldn't open that input (" + e.name + "). Try the default microphone.");
      return;
    }
    var source = ctx.createMediaStreamSource(stream);
    if (!board) { board = new Pedalboard(ctx); buildPedalUI(); }
    source.connect(board.input);
    analyser = ctx.createAnalyser();
    analyser.fftSize = 4096;
    source.connect(analyser);
    $("recordBtn").disabled = false;
    var track = stream.getAudioTracks()[0];
    setStatus("Listening: " + (track && track.label ? track.label : "microphone"));
    refreshInputs();
    cancelAnimationFrame(raf);
    loop();
  }
  $("inputSelect").addEventListener("change", start);

  function stopStream() {
    if (stream) stream.getTracks().forEach(function (t) { t.stop(); });
    stream = null;
  }

  var buf = new Float32Array(4096);
  function loop() {
    raf = requestAnimationFrame(loop);
    if (!analyser || tunerPaused) return;
    analyser.getFloatTimeDomainData(buf);
    var result = Pitch.detectPitch(buf, ctx.sampleRate);
    if (!result || result.clarity < 0.6) return;
    smoothed = smoothed ? smoothed * 0.7 + result.freq * 0.3 : result.freq;
    if (Math.abs(smoothed - result.freq) / result.freq > 0.06) smoothed = result.freq;
    render(smoothed);
  }

  function render(freq) {
    var note = Pitch.freqToNote(freq);
    var good = Math.abs(note.cents) <= 5;
    $("noteName").textContent = note.name;
    $("noteName").className = "note" + (good ? " good" : "");
    $("freq").textContent = freq.toFixed(1) + " Hz";
    $("cents").textContent = (note.cents > 0 ? "+" : "") + note.cents + " cents";
    var pct = 50 + Math.max(-50, Math.min(50, note.cents)) ;
    var needle = $("needle");
    needle.style.left = "calc(" + pct + "% - 3px)";
    needle.className = good ? "good" : "";
    var tune = $("inTune");
    tune.textContent = good ? "✓ In tune" : (note.cents < 0 ? "Tune up ↑" : "Tune down ↓");
    tune.className = "inTune" + (good ? " good" : "");
    var near = Pitch.nearestString(freq, currentStrings);
    Array.prototype.forEach.call($("strings").children, function (b) {
      b.className = +b.dataset.index === near.index ? (good && near.cents <= 5 ? "good" : "near") : "";
    });
  }

  // Pedalboard UI
  var PEDAL_DEFS = [
    ["compressor", "Compressor", 45], ["overdrive", "Overdrive", 45],
    ["distortion", "Distortion", 55], ["chorus", "Chorus", 45], ["delay", "Delay", 45]
  ];
  function buildPedalUI() {
    var list = $("pedalList");
    list.innerHTML = "";
    PEDAL_DEFS.forEach(function (def) {
      var key = def[0], pedal = board.pedals[key];
      var row = document.createElement("div"); row.className = "pedal";
      var name = document.createElement("span"); name.className = "name"; name.textContent = def[1];
      var slider = document.createElement("input");
      slider.type = "range"; slider.min = 0; slider.max = 100; slider.value = def[2];
      slider.setAttribute("aria-label", def[1] + " amount");
      pedal.setAmount(def[2] / 100);
      slider.addEventListener("input", function () { pedal.setAmount(this.value / 100); });
      var btn = document.createElement("button");
      btn.type = "button"; btn.textContent = "Off";
      btn.addEventListener("click", function () {
        var on = btn.textContent !== "On";
        btn.textContent = on ? "On" : "Off";
        btn.className = on ? "on" : "";
        pedal.setOn(on);
      });
      row.appendChild(name); row.appendChild(slider); row.appendChild(btn);
      list.appendChild(row);
    });
    board.setMaster($("masterVol").value / 100);
  }
  $("monitorBtn").addEventListener("click", function () {
    ensureCtx();
    if (!board) { board = new Pedalboard(ctx); buildPedalUI(); }
    monitorOn = !monitorOn;
    board.setMonitor(monitorOn);
    this.textContent = monitorOn ? "🔊 Monitor on" : "🔇 Monitor off";
  });
  $("masterVol").addEventListener("input", function () {
    if (board) board.setMaster(this.value / 100);
  });

  // Recorder
  $("recordBtn").addEventListener("click", function () {
    if (recorder && recorder.state === "recording") { recorder.stop(); return; }
    if (!stream) return;
    chunks = [];
    recorder = new MediaRecorder(board ? board.recordDestination.stream : stream);
    recorder.ondataavailable = function (e) { if (e.data.size) chunks.push(e.data); };
    recorder.onstop = saveTake;
    recorder.start();
    // Tuner off while recording: stop pitch detection/rendering so the
    // needle doesn't chase the take and the mic path stays clean.
    tunerPaused = true;
    smoothed = 0;
    $("noteName").textContent = "⏺";
    $("noteName").className = "note";
    $("freq").textContent = "Recording…";
    $("cents").textContent = "tuner off";
    $("inTune").textContent = "Tuner paused while recording";
    $("inTune").className = "inTune";
    $("needle").style.left = "calc(50% - 4px)";
    $("needle").className = "";
    Array.prototype.forEach.call($("strings").children, function (b) { b.className = ""; });
    recStart = Date.now();
    $("recordBtn").textContent = "■ Stop";
    recTimer = setInterval(function () {
      var s = Math.floor((Date.now() - recStart) / 1000);
      $("recTime").textContent = Math.floor(s / 60) + ":" + String(s % 60).padStart(2, "0");
    }, 250);
  });

  function saveTake() {
    clearInterval(recTimer);
    tunerPaused = false;
    $("noteName").textContent = "—";
    $("freq").textContent = "0.0 Hz";
    $("cents").textContent = "0 cents";
    $("inTune").textContent = "Play a string…";
    $("recordBtn").textContent = "● Record";
    $("recTime").textContent = "0:00";
    var type = recorder.mimeType || "audio/webm";
    var blob = new Blob(chunks, { type: type });
    var url = URL.createObjectURL(blob);
    takeCount++;
    var ext = type.indexOf("mp4") >= 0 ? "m4a" : type.indexOf("ogg") >= 0 ? "ogg" : "webm";
    var li = document.createElement("li");
    var label = document.createElement("span");
    label.textContent = "Take " + takeCount;
    var audio = document.createElement("audio");
    audio.controls = true; audio.src = url;
    var a = document.createElement("a");
    a.href = url; a.download = "guitar-take-" + takeCount + "." + ext; a.textContent = "⬇";
    li.appendChild(label); li.appendChild(audio); li.appendChild(a);
    $("takes").prepend(li);
  }

  // --- Easy updates: check GitHub Releases, one tap to download the APK ---
  var APP_VERSION = "0.2.0";
  var updateUrl = null;
  function newer(a, b) { // is a > b ?
    var pa = a.split(".").map(Number), pb = b.split(".").map(Number);
    for (var i = 0; i < 3; i++) { if ((pa[i]||0) !== (pb[i]||0)) return (pa[i]||0) > (pb[i]||0); }
    return false;
  }
  async function checkForUpdate(manual) {
    var el = $("updateStatus");
    if (manual) el.textContent = "Checking for updates…";
    try {
      var r = await fetch("https://api.github.com/repos/Superdrizzle/guitar-tuner/releases/latest",
        { headers: { "Accept": "application/vnd.github+json" } });
      if (!r.ok) throw new Error(r.status);
      var rel = await r.json();
      var latest = (rel.tag_name || "").replace(/^v/, "");
      var apk = (rel.assets || []).find(function (a) { return /\.apk$/i.test(a.name); });
      if (latest && apk && newer(latest, APP_VERSION)) {
        updateUrl = apk.browser_download_url;
        el.textContent = "Update available: v" + latest + " (you have v" + APP_VERSION + ").";
        $("updateBtn").hidden = false;
        $("updateBtn").textContent = "⬇ Download v" + latest;
      } else {
        el.textContent = "You're up to date (v" + APP_VERSION + ").";
        $("updateBtn").hidden = true;
      }
    } catch (e) {
      el.textContent = "Couldn't check for updates (offline?). You have v" + APP_VERSION + ".";
    }
  }
  $("checkUpdateBtn").addEventListener("click", function () { checkForUpdate(true); });
  $("updateBtn").addEventListener("click", function () {
    if (!updateUrl) return;
    $("updateStatus").textContent = "Downloading… tap the finished-download notification to install.";
    window.location.href = updateUrl;
  });
  checkForUpdate(false);

  // Start with the tuner on (record is ready as soon as the input opens;
  // pressing Record turns the tuner off, stopping brings it back).
  start();
})();
