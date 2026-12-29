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

  function inputLabel(d, i) {
    var label = (d.label || "").trim();
    var low = label.toLowerCase();
    if (/usb|digital|interface|headset|wired|line.?in|guitar/.test(low)) {
      return "🎸 Audio input — " + label;
    }
    if (/default/.test(low) || d.deviceId === "default") return "🎤 Microphone (default)";
    if (/mic|built.?in|internal/.test(low)) return "🎤 " + label;
    if (label) return "🎸 Audio input — " + label;
    return "🎸 Audio input " + (i + 1) + " (digital)";
  }
  function isDigitalOption(o) {
    return o && o.textContent.indexOf("Audio input") !== -1;
  }
  var autoSwitchedToDigital = false;
  async function refreshInputs() {
    try {
      var devices = await navigator.mediaDevices.enumerateDevices();
      var seen = {}, inputs = [];
      devices.forEach(function (d) {
        if (d.kind !== "audioinput") return;
        var key = d.deviceId || d.label;
        if (!key || seen[key]) return;
        seen[key] = true; inputs.push(d);
      });
      var sel = $("inputSelect"), current = sel.value;
      sel.innerHTML = "";
      if (!inputs.length) {
        sel.innerHTML = '<option value="">🎤 Microphone (default)</option>';
        return;
      }
      inputs.forEach(function (d, i) {
        var o = document.createElement("option");
        o.value = d.deviceId;
        o.textContent = inputLabel(d, i);
        sel.appendChild(o);
      });
      // Keep the user's selection across refreshes when it still exists.
      var stillThere = Array.prototype.some.call(sel.options, function (o) { return o.value === current; });
      if (stillThere && current) sel.value = current;
      // A digital/USB input appearing means a guitar is plugged in: use it.
      var digital = Array.prototype.filter.call(sel.options, isDigitalOption)[0];
      if (digital && !autoSwitchedToDigital && sel.value !== digital.value && !current) {
        autoSwitchedToDigital = true;
        sel.value = digital.value;
        setStatus("🎸 Audio input detected — switching to it.");
        start();
        return;
      }
      if (inputs.length > 1) {
        setStatus(inputs.length + " inputs found — pick 🎸 Audio input for digital, 🎤 for microphone.");
      }
    } catch (e) { /* labels need permission first; defaults still work */ }
  }
  $("refreshInputs").addEventListener("click", function () {
    autoSwitchedToDigital = false;
    refreshInputs();
  });
  if (navigator.mediaDevices && navigator.mediaDevices.addEventListener) {
    navigator.mediaDevices.addEventListener("devicechange", refreshInputs);
  }

  async function start() {
    ensureCtx();
    stopStream();
    var sel = $("inputSelect");
    var deviceId = sel.value;
    var chosen = sel.options[sel.selectedIndex];
    var base = { echoCancellation: false, noiseSuppression: false, autoGainControl: false };
    var attempts = [];
    if (deviceId) {
      attempts.push(Object.assign({ deviceId: { exact: deviceId } }, base));
      attempts.push(Object.assign({ deviceId: { ideal: deviceId } }, base));
    }
    attempts.push(base);
    var lastErr = null;
    for (var i = 0; i < attempts.length; i++) {
      try {
        stream = await navigator.mediaDevices.getUserMedia({ audio: attempts[i] });
        lastErr = null;
        break;
      } catch (e) { lastErr = e; }
    }
    if (!stream) {
      setStatus("Couldn't open that input (" + (lastErr && lastErr.name) + "). Try 🎤 Microphone.");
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
    var trackLabel = track && track.label ? track.label : "";
    if (isDigitalOption(chosen) || /usb|digital|interface|headset|wired/i.test(trackLabel)) {
      setStatus("🎸 Listening: Audio input" + (trackLabel ? " — " + trackLabel : " (digital)"));
    } else {
      setStatus("🎤 Listening: " + (trackLabel || "Microphone"));
    }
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

  // Pedalboard UI: icon row to switch pedals, one panel at a time.
  var PEDAL_ICONS = {
    compressor: '<svg viewBox="0 0 48 48"><path d="M6 24h4M13 14v20M19 19v10M25 10v28M31 19v10M37 14v20M42 24h2"/><path d="M11 6l4 5M37 6l-4 5M11 42l4-5M37 42l-4-5"/></svg>',
    overdrive: '<svg viewBox="0 0 48 48"><path d="M26 4c2 8-6 11-6 19a8 8 0 0 0 16 0c0-4-2-6-4-9 5 2 8 7 8 13a14 14 0 0 1-28 0C12 16 22 12 26 4z"/></svg>',
    distortion: '<svg viewBox="0 0 48 48"><path d="M27 3 10 28h11l-4 17L36 19H24z"/></svg>',
    chorus: '<svg viewBox="0 0 48 48"><path d="M4 16c5-7 10-7 15 0s10 7 15 0 7-5 10-2"/><path d="M4 27c5-7 10-7 15 0s10 7 15 0 7-5 10-2" opacity=".65"/><path d="M4 38c5-7 10-7 15 0s10 7 15 0 7-5 10-2" opacity=".35"/></svg>',
    delay: '<svg viewBox="0 0 48 48"><circle cx="10" cy="24" r="5"/><circle cx="24" cy="24" r="4" opacity=".7"/><circle cx="36" cy="24" r="3" opacity=".45"/><circle cx="44" cy="24" r="2" opacity=".25"/></svg>'
  };
  var PEDAL_DEFS = [
    ["compressor", "Compressor", 45, "Evens out pick attack, adds sustain"],
    ["overdrive", "Overdrive", 45, "Warm, soft clipping — tube-style grit"],
    ["distortion", "Distortion", 55, "Hard clipping — heavy crunch"],
    ["chorus", "Chorus", 45, "Detuned shimmer, thicker clean tone"],
    ["delay", "Delay", 45, "Echo repeats that fade out"]
  ];
  var pedalState = {}, selectedPedal = 0;
  PEDAL_DEFS.forEach(function (d) { pedalState[d[0]] = { on: false, amount: d[2] }; });

  function buildPedalUI() {
    var icons = $("pedalIcons");
    icons.innerHTML = "";
    PEDAL_DEFS.forEach(function (def, i) {
      var btn = document.createElement("button");
      btn.type = "button"; btn.className = "pedalIcon";
      btn.innerHTML = '<span class="dot"></span>' + PEDAL_ICONS[def[0]] + "<span>" + def[1] + "</span>";
      btn.setAttribute("aria-label", "Select " + def[1]);
      btn.addEventListener("click", function () { selectedPedal = i; renderPedalPanel(); });
      icons.appendChild(btn);
    });
    renderPedalPanel();
    board.setMaster($("masterVol").value / 100);
  }

  function renderPedalPanel() {
    var def = PEDAL_DEFS[selectedPedal], key = def[0];
    var state = pedalState[key], pedal = board.pedals[key];
    Array.prototype.forEach.call($("pedalIcons").children, function (btn, i) {
      btn.classList.toggle("selected", i === selectedPedal);
      btn.classList.toggle("enabled", pedalState[PEDAL_DEFS[i][0]].on);
    });
    var panel = $("pedalPanel");
    panel.className = "pedalPanel";
    panel.innerHTML =
      '<div class="bigIcon">' + PEDAL_ICONS[key] + "</div>" +
      "<h3>" + def[1] + "</h3>" +
      '<p class="desc">' + def[3] + "</p>" +
      '<input type="range" min="0" max="100" value="' + state.amount + '" aria-label="' + def[1] + ' amount">' +
      '<br><button type="button" class="footswitch' + (state.on ? " on" : "") + '">' +
        (state.on ? "● On" : "○ Off") + "</button>" +
      '<div class="pedalNav"><button type="button" data-nav="-1">‹ Prev</button>' +
      '<button type="button" data-nav="1">Next ›</button></div>';
    pedal.setAmount(state.amount / 100);
    panel.querySelector("input").addEventListener("input", function () {
      state.amount = +this.value;
      pedal.setAmount(state.amount / 100);
    });
    panel.querySelector(".footswitch").addEventListener("click", function () {
      state.on = !state.on;
      pedal.setOn(state.on);
      renderPedalPanel();
    });
    Array.prototype.forEach.call(panel.querySelectorAll("[data-nav]"), function (btn) {
      btn.addEventListener("click", function () {
        selectedPedal = (selectedPedal + (+btn.getAttribute("data-nav")) + PEDAL_DEFS.length) % PEDAL_DEFS.length;
        renderPedalPanel();
      });
    });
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
  var APP_VERSION = "0.3.1";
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
