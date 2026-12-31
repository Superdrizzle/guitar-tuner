(function () {
  "use strict";
  var $ = function (id) { return document.getElementById(id); };
  var ctx = null, stream = null, analyser = null, raf = null;
  var recorder = null, chunks = [], recStart = 0, recTimer = null, takeCount = 0;
  var recSession = null, recBytes = 0, recName = "", recMime = "";
  var recPreviewComplete = true;
  var smoothed = 0, tunerPaused = false, tunerEnabled = true, board = null, monitorOn = false;
  var sourceNode = null, userPickedInput = false, openingInput = false, autoInput1Tried = false;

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
    // latencyHint interactive = smallest stable hardware buffer.
    // (Default hint can add 100+ ms on Android WebView.)
    if (!ctx) ctx = new (window.AudioContext || window.webkitAudioContext)(
      { latencyHint: "interactive" });
    if (ctx.state === "suspended") ctx.resume();
    return ctx;
  }

  function setStatus(msg) { $("status").textContent = msg; }

  async function refreshInputs() {
    try {
      var devices = await navigator.mediaDevices.enumerateDevices();
      // Real inputs only: empty/pseudo deviceIds (pre-permission list,
      // "default"/"communications") made "Audio input 1" unselectable.
      var inputs = AudioInputLogic.normalizeInputs(devices);
      var sel = $("inputSelect"), current = sel.value;
      sel.innerHTML = '<option value="">Default microphone</option>';
      inputs.forEach(function (d) {
        var o = document.createElement("option");
        o.value = d.deviceId;
        o.textContent = d.label;
        sel.appendChild(o);
      });
      // Keep the user's pick; if it vanished (USB re-enumerated) or
      // none was made yet, Audio input 1 (first real input) is default.
      sel.value = AudioInputLogic.pickSelection(inputs, userPickedInput ? current : "");
      if (inputs.length > 1 && !stream) setStatus(inputs.length + " inputs found \u2014 pick your digital/USB input or mic.");
      return inputs;
    } catch (e) { return []; /* labels need permission first; defaults still work */ }
  }
  $("refreshInputs").addEventListener("click", function () {
    if (stream) refreshInputs(); else start();
  });
  // Native shell calls this after the Android mic-permission dialog:
  // retry once on grant (the first auto-start raced the dialog and
  // failed NotAllowedError), show the exact fix on denial. No loop:
  // only a fresh grant or a tap retries.
  window.onMicPermissionResult = function (granted) {
    if (granted) { if (!stream) start(); }
    else setStatus("Microphone not allowed. Allow it in Settings > Apps > Guitar Tuner > Permissions > Microphone > Allow, then tap \u21bb Refresh inputs.");
  };
  if (navigator.mediaDevices && navigator.mediaDevices.addEventListener) {
    navigator.mediaDevices.addEventListener("devicechange", refreshInputs);
  }
  refreshInputs();

  async function start() {
    ensureCtx();
    if (openingInput) return;
    openingInput = true;
    try {
      // Learn real deviceIds first so Audio input 1 can be the default
      // (the pre-permission list has empty ids). After permission is
      // granted this also heals a stale saved selection.
      if (!userPickedInput) await refreshInputs();
      var deviceId = $("inputSelect").value;
      stopStream();
      var opened;
      try {
        opened = await AudioInputLogic.openInput(navigator.mediaDevices, deviceId);
      } catch (e) {
        if (e && (e.name === "NotAllowedError" || e.name === "SecurityError")) {
          setStatus("Microphone not allowed. Allow it in Settings > Apps > Guitar Tuner > Permissions > Microphone > Allow, then tap \u21bb Refresh inputs (either input works once allowed).");
        } else {
          setStatus("Couldn't open audio input (" + (e && e.name || e) +
            "). Check USB connection, then tap \u21bb Refresh inputs.");
        }
        return;
      }
      stream = opened.stream;
      if (sourceNode) { try { sourceNode.disconnect(); } catch (e) {} }
      sourceNode = ctx.createMediaStreamSource(stream);
      if (!board) { board = new Pedalboard(ctx); buildPedalUI(); }
      sourceNode.connect(board.input);
      if (analyser) { try { analyser.disconnect(); } catch (e) {} }
      analyser = ctx.createAnalyser();
      analyser.fftSize = 2048;
      analyser.smoothingTimeConstant = 0;
      sourceNode.connect(analyser);
      $("recordBtn").disabled = false;
      var track = stream.getAudioTracks()[0];
      if (track) track.onended = function () {
        setStatus("Audio input disconnected \u2014 reconnect it and tap Refresh inputs.");
        refreshInputs();
      };
      var latMs = Math.round(((ctx.outputLatency || ctx.baseLatency || 0)) * 1000);
      setStatus("Listening: " + (track && track.label ? track.label : "microphone") +
        (opened.deviceBlocked
          ? " (selected input was blocked by the device \u2014 opened this input instead; Microphone permission is not the issue)"
          : opened.fellBack ? " (fallback settings)" : "") +
        (latMs ? " \u00b7 output latency ~" + latMs + " ms" : "") +
        " \u00b7 wired headphones = least lag (Bluetooth adds 100-300 ms)");
      var inputs = await refreshInputs();
      // Audio input 1 is the default: if permission just revealed real
      // deviceIds and we opened a different default device, reopen on
      // input 1 once (never overrides a manual pick).
      var settings = track && track.getSettings ? track.getSettings() : {};
      if (!userPickedInput && !autoInput1Tried && !opened.deviceBlocked && inputs.length &&
          $("inputSelect").value && settings.deviceId &&
          $("inputSelect").value !== settings.deviceId) {
        autoInput1Tried = true;
        openingInput = false;
        return start();
      }
      cancelAnimationFrame(raf);
      loop();
    } finally { openingInput = false; }
  }
  $("inputSelect").addEventListener("change", function () { userPickedInput = true; start(); });

  function stopStream() {
    if (stream) stream.getTracks().forEach(function (t) { t.stop(); });
    stream = null;
  }

  var buf = new Float32Array(2048), lastPitchAt = 0;
  function loop(now) {
    raf = requestAnimationFrame(loop);
    if (!analyser || tunerPaused || !tunerEnabled) return;
    // Pitch at 20 Hz, not 60: detection was ~5 ms/call on the main
    // thread (~30% at 60 fps) and starved the audio/UI. Also skip
    // entirely when the tuner drawer is closed on tablet.
    if (now - lastPitchAt < 50) return;
    if (window.innerWidth >= 700 && !$("tunerCard").classList.contains("rail-show")) return;
    lastPitchAt = now;
    analyser.getFloatTimeDomainData(buf);
    var result = Pitch.detectPitch(buf, ctx.sampleRate);
    if (!result || result.clarity < 0.6) return;
    smoothed = smoothed ? smoothed * 0.7 + result.freq * 0.3 : result.freq;
    if (Math.abs(smoothed - result.freq) / result.freq > 0.06) smoothed = result.freq;
    render(smoothed);
  }

  var elNote = $("noteName"), elFreq = $("freq"), elCents = $("cents"),
      elNeedle = $("needle"), elTune = $("inTune"), elStrings = $("strings"),
      lastRenderKey = "";
  function render(freq) {
    var note = Pitch.freqToNote(freq);
    var good = Math.abs(note.cents) <= 5;
    var near = Pitch.nearestString(freq, currentStrings);
    // Skip DOM writes when nothing visible changed; needle moves via
    // transform (compositor) instead of left:calc (layout every frame).
    var key = note.name + "|" + note.cents + "|" + freq.toFixed(1) + "|" + near.index;
    if (key === lastRenderKey) return;
    lastRenderKey = key;
    elNote.textContent = note.name;
    elNote.className = "note" + (good ? " good" : "");
    elFreq.textContent = freq.toFixed(1) + " Hz";
    elCents.textContent = (note.cents > 0 ? "+" : "") + note.cents + " cents";
    var pct = Math.max(-50, Math.min(50, note.cents));
    elNeedle.style.transform = "translateX(calc(" + pct + "cqw))";
    elNeedle.className = good ? "good" : "";
    elTune.textContent = good ? "✓ In tune" : (note.cents < 0 ? "Tune up ↑" : "Tune down ↓");
    elTune.className = "inTune" + (good ? " good" : "");
    Array.prototype.forEach.call(elStrings.children, function (b) {
      b.className = +b.dataset.index === near.index ? (good && near.cents <= 5 ? "good" : "near") : "";
    });
  }

  // Pedalboard UI: icon row to switch pedals, one panel at a time.
  var PEDAL_ICONS = {
    gate: '<svg viewBox="0 0 48 48"><path d="M8 8v32M8 24h10M30 14v20M30 24h10M18 24h12"/><path d="M18 14l12 10-12 10z"/></svg>',
    compressor: '<svg viewBox="0 0 48 48"><path d="M6 24h4M13 14v20M19 19v10M25 10v28M31 19v10M37 14v20M42 24h2"/><path d="M11 6l4 5M37 6l-4 5M11 42l4-5M37 42l-4-5"/></svg>',
    overdrive: '<svg viewBox="0 0 48 48"><path d="M26 4c2 8-6 11-6 19a8 8 0 0 0 16 0c0-4-2-6-4-9 5 2 8 7 8 13a14 14 0 0 1-28 0C12 16 22 12 26 4z"/></svg>',
    distortion: '<svg viewBox="0 0 48 48"><path d="M27 3 10 28h11l-4 17L36 19H24z"/></svg>',
    fuzz: '<svg viewBox="0 0 48 48"><path d="M4 34V14h8v20h8V14h8v20h8V14h8"/></svg>',
    harmonizer: '<svg viewBox="0 0 48 48"><path d="M4 32c6-8 12-8 18 0s12 8 22 0"/><path d="M4 18c6-8 12-8 18 0s12 8 22 0" opacity=".6"/></svg>',
    synth: '<svg viewBox="0 0 48 48"><rect x="6" y="10" width="36" height="28" rx="3"/><path d="M14 38V24M22 38V24M30 38V24M38 38V24M10 24h28"/></svg>',
    chorus: '<svg viewBox="0 0 48 48"><path d="M4 16c5-7 10-7 15 0s10 7 15 0 7-5 10-2"/><path d="M4 27c5-7 10-7 15 0s10 7 15 0 7-5 10-2" opacity=".65"/><path d="M4 38c5-7 10-7 15 0s10 7 15 0 7-5 10-2" opacity=".35"/></svg>',
    delay: '<svg viewBox="0 0 48 48"><circle cx="10" cy="24" r="5"/><circle cx="24" cy="24" r="4" opacity=".7"/><circle cx="36" cy="24" r="3" opacity=".45"/><circle cx="44" cy="24" r="2" opacity=".25"/></svg>',
    reverb: '<svg viewBox="0 0 48 48"><circle cx="14" cy="24" r="4"/><path d="M22 14a14 14 0 0 1 0 20M30 8a22 22 0 0 1 0 32" opacity=".7"/></svg>',
    wah: '<svg viewBox="0 0 48 48"><path d="M10 38 30 8h8L24 38z"/><path d="M8 42h32"/></svg>',
    vibe: '<svg viewBox="0 0 48 48"><circle cx="24" cy="24" r="6"/><path d="M24 6a18 18 0 0 1 13 8M24 42a18 18 0 0 1-13-8M42 24a18 18 0 0 1-8 13M6 24a18 18 0 0 1 8-13"/></svg>',
    eq: '<svg viewBox="0 0 48 48"><path d="M12 8v32M24 8v32M36 8v32"/><circle cx="12" cy="30" r="4"/><circle cx="24" cy="16" r="4"/><circle cx="36" cy="24" r="4"/></svg>',
    cab: '<svg viewBox="0 0 48 48"><rect x="8" y="6" width="32" height="36" rx="3"/><circle cx="24" cy="28" r="9"/><circle cx="24" cy="28" r="3"/><circle cx="24" cy="13" r="3"/></svg>'
  };
  var PEDAL_DEFS = [
    ["gate", "Noise Gate", 40, "Kills hiss and hum between notes"],
    ["compressor", "Compressor", 45, "Evens out pick attack, adds sustain"],
    ["wah", "Wah", 55, "Auto-wah — amount is sweep sensitivity (low = parked filter), Park is treadle position",
      [["park", "Park position", 50]]],
    ["overdrive", "Overdrive", 45, "Warm, soft clipping — tube-style grit"],
    ["distortion", "Distortion", 55, "Hard clipping — heavy crunch"],
    ["fuzz", "Fuzz", 60, "Thick saturated square-wave fuzz"],
    ["vibe", "Vibe", 45, "Uni-Vibe-style throb — liquid rotating-speaker swirl"],
    ["eq", "EQ", 80, "3-band tone — amount scales the curve, bands are cut/boost",
      [["bass", "Bass", 50], ["mid", "Mid", 50], ["treble", "Treble", 50]]],
    ["harmonizer", "Harmonizer", 71, "Adds a harmony note — slider sets interval (71 = +5 semitones, 79 = +7, 100 = +12 octave)"],
    ["synth", "Synthesizer", 50, "Pitch-tracked synth voice under your guitar"],
    ["chorus", "Chorus", 45, "Detuned shimmer, thicker clean tone"],
    ["delay", "Delay", 45, "Echo repeats that fade out — Time sets 60 ms to 1.4 s",
      [["time", "Time", 55]]],
    ["reverb", "Reverb", 50, "Hall reverb — amount sets size and mix"],
    ["cab", "Cab Sim", 60, "Modeled speaker cabinet — slider is darkness to brightness"]
  ];
  var pedalState = {}, selectedPedal = 0, cabType = "greenback";
  var rigState = Rig.defaultRig();
  function pushRig(){ if(board&&board.setRig)board.setRig(JSON.parse(JSON.stringify(rigState))); }
  PEDAL_DEFS.forEach(function (d) {
    var params = {};
    (d[4] || []).forEach(function (pr) { params[pr[0]] = pr[2]; });
    pedalState[d[0]] = { on: false, amount: d[2], params: params };
  });

  function pushPedal(key) {
    if (!board) return;
    var st = pedalState[key], pedal = board.pedals[key];
    pedal.setAmount(st.amount / 100);
    Object.keys(st.params).forEach(function (k) { pedal.setParam(k, st.params[k] / 100); });
    if (key === "cab") pedal.setType(cabType);
    pedal.setOn(st.on);
  }
  function pushAllPedals() { PEDAL_DEFS.forEach(function (d) { pushPedal(d[0]); }); }

  // --- Native low-latency engine (v0.15.0) ---
  // Monitor on + Native engine: AAudio C++ chain (input 1 -> pedals
  // -> cab -> out), JS stream stopped so tuner pauses while playing.
  // Monitor off: native stops, JS input restarts for tuner/looper.
  // Any native failure falls back to the Web Audio monitor path.
  var nativeOn = false, nativeSyncTimer = null;
  var CAB_ORDER = ["twin","ac30","greenback","champ","slant","orange412",
    "tweed410","britstack","recto412","evh412","friedman412","hiwatt412",
    "deluxe112","bogner212","metalstack"];
  function nativeBridge() {
    return (typeof AndroidNative !== "undefined" && AndroidNative.available &&
      AndroidNative.available()) ? AndroidNative : null;
  }
  function syncNative() {
    var b = nativeBridge(); if (!b) return;
    var pedals = PEDAL_DEFS.map(function (d) {
      var st = pedalState[d[0]], pr = st.params || {};
      var vals = Object.keys(pr).map(function (k) { return pr[k] / 100; });
      while (vals.length < 3) vals.push(0.5);
      return [st.on, st.amount / 100, vals[0], vals[1], vals[2]];
    });
    b.setState(JSON.stringify({
      master: $("masterVol").value / 100,
      cab: Math.max(0, CAB_ORDER.indexOf(cabType)), pedals: pedals, rig: rigState
    }));
  }
  function updateLatencyLabel() {
    var el = $("latencyLabel"); if (!el) return;
    var b = nativeBridge();
    if (nativeOn && b) {
      var ms = b.latencyMs();
      el.textContent = "⚡ Native engine · est. round-trip ~" +
        (ms > 0 ? ms.toFixed(1) + " ms + device" : "?") +
        " · " + b.status() + " · wired headphones = least lag";
    } else if (ctx) {
      var out = Math.round(((ctx.outputLatency || ctx.baseLatency || 0)) * 1000);
      el.textContent = "Web Audio engine · output latency ~" + out +
        " ms (input adds more) · wired headphones = least lag (Bluetooth +100–300 ms)";
    }
  }
  function startNativeMonitor() {
    var b = nativeBridge(); if (!b) return false;
    syncNative();
    var ok = false;
    try { ok = b.start(+$("bufferSelect").value); } catch (e) { ok = false; }
    if (!ok) return false;
    nativeOn = true;
    stopStream(); // free input 1 for the native engine; tuner pauses
    if (board) board.setMonitor(false);
    syncNative();
    clearInterval(nativeSyncTimer);
    nativeSyncTimer = setInterval(function () { syncNative(); updateLatencyLabel(); }, 300);
    updateLatencyLabel();
    setStatus("⚡ Native low-latency monitor on — tuner paused while playing. Monitor off brings the tuner back.");
    return true;
  }
  function stopNativeMonitor(restartJs) {
    var b = nativeBridge();
    if (b) { try { b.stop(); } catch (e) {} }
    nativeOn = false;
    clearInterval(nativeSyncTimer);
    if (restartJs && !stream) start();
  }

  function buildPedalUI() {
    var icons = $("pedalIcons");
    icons.innerHTML = "";
    PEDAL_DEFS.forEach(function (def, i) {
      var btn = document.createElement("button");
      btn.type = "button"; btn.className = "pedalIcon";
      btn.innerHTML = '<span class="dot"></span>' + PEDAL_ICONS[def[0]] + "<span>" + def[1] + "</span>";
      btn.setAttribute("aria-label", "Select " + def[1]);
      btn.title = def[1] + " — tap to select, long-press to make a preset from this icon";
      btn.addEventListener("click", function () { selectedPedal = i; renderPedalPanel(); });
      var pressTimer = null;
      btn.addEventListener("pointerdown", function () {
        pressTimer = setTimeout(function () { makePresetFromIcon(def[0]); }, 650);
      });
      ["pointerup", "pointerleave", "pointercancel"].forEach(function (ev) {
        btn.addEventListener(ev, function () { clearTimeout(pressTimer); });
      });
      icons.appendChild(btn);
    });
    renderPedalPanel();
    pushAllPedals(); pushRig();
    if (board) board.setMaster($("masterVol").value / 100);
  }

  function renderPedalPanel() {
    var def = PEDAL_DEFS[selectedPedal], key = def[0];
    var state = pedalState[key];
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
      (def[4] || []).map(function (pr) {
        return '<label class="paramLabel">' + pr[1] + '</label>' +
          '<input type="range" class="paramSlider" data-param="' + pr[0] +
          '" min="0" max="100" value="' + state.params[pr[0]] +
          '" aria-label="' + def[1] + ' ' + pr[1] + '">';
      }).join("") +
      '<br><button type="button" class="footswitch' + (state.on ? " on" : "") + '">' +
        (state.on ? "● On" : "○ Off") + "</button>" +
      '<div class="pedalNav"><button type="button" data-nav="-1">‹ Prev</button>' +
      '<button type="button" data-nav="1">Next ›</button></div>';
    pushPedal(key);
    panel.querySelector("input").addEventListener("input", function () {
      state.amount = +this.value;
      if (board) board.pedals[key].setAmount(state.amount / 100);
      syncGridPedal(key); markPresetEdited();
    });
    Array.prototype.forEach.call(panel.querySelectorAll(".paramSlider"), function (sl) {
      sl.addEventListener("input", function () {
        state.params[sl.getAttribute("data-param")] = +sl.value;
        if (board) board.pedals[key].setParam(sl.getAttribute("data-param"), +sl.value / 100);
        syncGridPedal(key); markPresetEdited();
      });
    });
    panel.querySelector(".footswitch").addEventListener("click", function () {
      state.on = !state.on;
      if (board) board.pedals[key].setOn(state.on);
      syncGridPedal(key); markPresetEdited();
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
    if (monitorOn && $("engineSelect").value === "native") {
      if (startNativeMonitor()) {
        this.textContent = "⚡ Monitor on (native)";
        return;
      }
      setStatus("Native engine unavailable — using Web Audio monitor.");
    }
    if (!monitorOn && nativeOn) stopNativeMonitor(true);
    board.setMonitor(monitorOn && !nativeOn);
    this.textContent = monitorOn ? "🔊 Monitor on" : "🔇 Monitor off";
    updateLatencyLabel();
  });
  $("engineSelect").addEventListener("change", function () {
    try { localStorage.setItem("gt-engine", this.value); } catch (e) {}
    if (monitorOn) { $("monitorBtn").click(); $("monitorBtn").click(); }
  });
  $("bufferSelect").addEventListener("change", function () {
    try { localStorage.setItem("gt-buffer", this.value); } catch (e) {}
    if (monitorOn && nativeOn) { $("monitorBtn").click(); $("monitorBtn").click(); }
  });
  try {
    var savedEngine = localStorage.getItem("gt-engine");
    if (savedEngine) $("engineSelect").value = savedEngine;
    var savedBuffer = localStorage.getItem("gt-buffer");
    if (savedBuffer !== null) $("bufferSelect").value = savedBuffer;
  } catch (e) {}
  if (!nativeBridge()) $("engineSelect").value = "web";
  $("masterVol").addEventListener("input", function () {
    if (board) board.setMaster(this.value / 100);
    markPresetEdited();
  });

  // Tuner on/off button
  function showTunerOff() {
    $("noteName").textContent = "—";
    $("noteName").className = "note";
    $("freq").textContent = "Tuner off";
    $("cents").textContent = "";
    $("inTune").textContent = "Tap Tuner on to resume";
    $("inTune").className = "inTune";
    $("needle").style.transform = "";
    $("needle").className = "";
    Array.prototype.forEach.call($("strings").children, function (b) { b.className = ""; });
  }
  $("tunerToggle").addEventListener("click", function () {
    tunerEnabled = !tunerEnabled;
    this.textContent = tunerEnabled ? "🎯 Tuner on" : "🎯 Tuner off";
    this.setAttribute("aria-pressed", tunerEnabled ? "true" : "false");
    smoothed = 0;
    if (tunerEnabled) {
      $("freq").textContent = "0.0 Hz";
      $("cents").textContent = "0 cents";
      $("inTune").textContent = "Play a string…";
      setStatus("🎯 Tuner on");
    } else {
      showTunerOff();
      setStatus("🎯 Tuner off — pedals and recorder still work");
    }
  });

  // Recorder. Takes stream to Music/GuitarTuner through the
  // AndroidSaver bridge while recording (saver.js) — a blob:
  // download link here used to crash the whole app in WebView.
  // Preview chunks are retained only up to a cap once streaming is
  // confirmed, so long takes cannot OOM the page.
  var PREVIEW_CAP = 48 * 1024 * 1024;
  $("recordBtn").addEventListener("click", function () {
    if (recorder && recorder.state === "recording") { recorder.stop(); return; }
    if (!stream) return;
    chunks = []; recBytes = 0; recPreviewComplete = true;
    try {
      recorder = new MediaRecorder(board ? board.recordDestination.stream : stream);
    } catch (e) {
      setStatus("Recording not supported here (" + (e.name || e) + ").");
      return;
    }
    recMime = recorder.mimeType || "audio/webm";
    takeCount++;
    var ext = recMime.indexOf("mp4") >= 0 ? "m4a"
      : recMime.indexOf("ogg") >= 0 ? "ogg" : "webm";
    recName = "guitar-take-" + takeCount + "." + ext;
    recSession = null;
    if (window.FileSaver) {
      FileSaver.startStream(recName, recMime, "audio",
        { status: setStatus }).then(function (session) {
          recSession = session;
        }).catch(function () { recSession = null; });
    }
    recorder.ondataavailable = function (e) {
      if (!e.data || !e.data.size) return;
      recBytes += e.data.size;
      var streaming = recSession && recSession.active;
      if (!streaming || recBytes <= PREVIEW_CAP) chunks.push(e.data);
      else recPreviewComplete = false; // streamed to storage instead
      if (recSession) recSession.writeBlob(e.data);
    };
    recorder.onerror = function (e) {
      setStatus("Recorder error (" +
        ((e && e.error && e.error.name) || "unknown") +
        ") — what was captured is being saved.");
      try { if (recorder.state === "recording") recorder.stop(); } catch (err) {}
    };
    recorder.onstop = saveTake;
    try { recorder.start(1000); }
    catch (e) {
      setStatus("Couldn't start recording (" + (e.name || e) + ").");
      if (recSession) recSession.abort();
      return;
    }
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
    $("needle").style.transform = "";
    $("needle").className = "";
    Array.prototype.forEach.call($("strings").children, function (b) { b.className = ""; });
    recStart = Date.now();
    $("recordBtn").textContent = "■ Stop";
    recTimer = setInterval(function () {
      var s = Math.floor((Date.now() - recStart) / 1000);
      $("recTime").textContent = Math.floor(s / 60) + ":" + String(s % 60).padStart(2, "0");
    }, 250);
  });

  async function saveTake() {
    clearInterval(recTimer);
    tunerPaused = false;
    if (!tunerEnabled) showTunerOff();
    $("noteName").textContent = "—";
    $("freq").textContent = "0.0 Hz";
    $("cents").textContent = "0 cents";
    $("inTune").textContent = "Play a string…";
    $("recordBtn").textContent = "● Record";
    $("recTime").textContent = "0:00";
    var type = recMime || (recorder && recorder.mimeType) || "audio/webm";
    var name = recName || ("guitar-take-" + takeCount + ".webm");
    var blob = (chunks.length && recPreviewComplete)
      ? new Blob(chunks, { type: type }) : null;
    var savedWhere = "";
    try {
      if (recSession) savedWhere = await recSession.finish();
    } catch (e) { savedWhere = ""; }
    recSession = null;
    if (!savedWhere && blob && window.FileSaver) {
      // Stream could not open silently (legacy permission / storage
      // error): save the retained take now — this path may ask for
      // storage permission or offer the "Save as" picker, and any
      // failure is a status message, never a crash.
      var res = await FileSaver.saveBlob(blob, name, type, "audio",
        { status: setStatus });
      if (res.ok) savedWhere = res.where;
    }
    var li = document.createElement("li");
    var label = document.createElement("span");
    label.textContent = "Take " + takeCount +
      (savedWhere ? " · " + savedWhere : " · not saved yet");
    li.appendChild(label);
    if (blob) {
      var audio = document.createElement("audio");
      audio.controls = true;
      audio.src = URL.createObjectURL(blob);
      li.appendChild(audio);
    }
    var dl = document.createElement("button");
    dl.type = "button"; dl.textContent = "⬇";
    dl.setAttribute("aria-label", "Save " + name);
    dl.addEventListener("click", async function () {
      try {
        if (savedWhere && !blob) {
          setStatus("Already saved to " + savedWhere + ".");
          return;
        }
        if (!blob || !window.FileSaver) {
          setStatus(savedWhere ? "Already saved to " + savedWhere + "."
            : "Nothing to save for this take.");
          return;
        }
        dl.disabled = true;
        var r = await FileSaver.saveBlob(blob, name, type, "audio",
          { status: setStatus });
        if (r.ok) {
          savedWhere = r.where;
          label.textContent = "Take " + takeCount + " · " + savedWhere;
        }
      } catch (e) {
        setStatus("Couldn't save " + name + " — app is fine, try Share.");
      } finally { dl.disabled = false; }
    });
    li.appendChild(dl);
    if (window.FileSaver && FileSaver.hasBridge()) {
      var sh = document.createElement("button");
      sh.type = "button"; sh.textContent = "Share";
      sh.addEventListener("click", function () {
        FileSaver.shareLast({ status: setStatus });
      });
      li.appendChild(sh);
    }
    $("takes").prepend(li);
    if (savedWhere) setStatus("Take saved to " + savedWhere + ".");
  }

  // Native shell could not hand a download to DownloadManager
  // (e.g. a stray blob: link). Report it; never a crash.
  window.onNativeDownloadBlocked = function () {
    setStatus("That download couldn't start. Recordings save to " +
      "Music/Movies/GuitarTuner — use ⬇/Share on the take.");
  };

  // --- Easy updates: check GitHub Releases, one tap to download the APK ---
  var APP_VERSION='0.16.0';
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

  /* Metronome: soft woodblock click (sine burst, no harsh beep) */
  var metro={on:false,bpm:90,beat:0,next:0,timer:null,started:0,taps:[]};
  function softClick(when,accent){
    var vol=+$("metroVol").value/100*0.5;
    var o=ctx.createOscillator(),g=ctx.createGain(),f=ctx.createBiquadFilter();
    o.type="sine";o.frequency.setValueAtTime(accent?880:660,when);
    o.frequency.exponentialRampToValueAtTime(accent?660:520,when+0.045);
    f.type="lowpass";f.frequency.value=1800;
    g.gain.setValueAtTime(0,when);
    g.gain.linearRampToValueAtTime(vol*(accent?1:0.65),when+0.004);
    g.gain.exponentialRampToValueAtTime(0.0001,when+0.09);
    o.connect(f).connect(g).connect(ctx.destination);
    o.start(when);o.stop(when+0.12);}
  function metroSchedule(){
    while(metro.next<ctx.currentTime+0.15){
      var beats=+$("metroBeats").value;
      softClick(metro.next,metro.beat%beats===0);
      (function(b,when){setTimeout(function(){
        var dots=[];for(var i=0;i<beats;i++)dots.push(i===b%beats?"●":"○");
        $("metroBeat").textContent=dots.join(" ");
      },Math.max(0,(when-ctx.currentTime)*1000));})(metro.beat,metro.next);
      metro.next+=60/metro.bpm;metro.beat++;}
    var s=Math.floor((Date.now()-metro.started)/1000);
    $("practiceTime").textContent="Practice "+Math.floor(s/60)+":"+("0"+s%60).slice(-2);}
  $("metroToggle").addEventListener("click",async function(){
    ensureCtx();await ctx.resume();
    metro.on=!metro.on;
    this.textContent=metro.on?"■ Stop":"▶ Start";
    if(metro.on){metro.beat=0;metro.next=ctx.currentTime+0.06;
      metro.started=Date.now();metro.timer=setInterval(metroSchedule,40);}
    else{clearInterval(metro.timer);$("metroBeat").textContent="○ ○ ○ ○";}});
  $("metroBpm").addEventListener("input",function(){
    metro.bpm=+this.value;$("metroBpmLabel").textContent=metro.bpm+" BPM";});
  $("metroTap").addEventListener("click",function(){
    var now=Date.now();metro.taps=metro.taps.filter(function(x){return now-x<2500;});
    metro.taps.push(now);
    if(metro.taps.length>1){
      var avg=(metro.taps[metro.taps.length-1]-metro.taps[0])/(metro.taps.length-1);
      metro.bpm=Math.max(40,Math.min(220,Math.round(60000/avg)));
      $("metroBpm").value=metro.bpm;
      $("metroBpmLabel").textContent=metro.bpm+" BPM";}});

  /* Tablet: left rail, all-11 pedal grid, swipe to cabinets */
  function buildPedalGrid(){
    var grid=$("pedalGrid");if(!grid||grid.children.length)return;
    PEDAL_DEFS.forEach(function(def){
      var key=def[0],state=pedalState[key];
      var card=document.createElement("div");
      card.className="gridPedal";card.id="grid-"+key;
      card.innerHTML=PEDAL_ICONS[key]+"<h3>"+def[1]+"</h3><p>"+def[3]+"</p>"
        +'<button type="button" class="primary">Off</button>'
        +'<input type="range" min="0" max="100" value="'+state.amount+'" aria-label="'+def[1]+' amount">'
        +(def[4]||[]).map(function(pr){
          return '<label class="paramLabel">'+pr[1]+'</label>'
            +'<input type="range" class="paramSlider" data-param="'+pr[0]
            +'" min="0" max="100" value="'+state.params[pr[0]]
            +'" aria-label="'+def[1]+' '+pr[1]+'">';}).join("");
      var btn=card.querySelector("button"),slider=card.querySelector("input");
      btn.addEventListener("click",function(){
        if(!board){board=new Pedalboard(ctx);buildPedalUI();}
        state.on=!state.on;board.pedals[key].setOn(state.on);
        btn.textContent=state.on?"On":"Off";
        card.classList.toggle("on",state.on);markPresetEdited();renderPedalPanel();});
      slider.addEventListener("input",function(){
        state.amount=+slider.value;
        if(board)board.pedals[key].setAmount(state.amount/100);
        markPresetEdited();});
      card.querySelectorAll(".paramSlider").forEach(function(sl){
        sl.addEventListener("input",function(){
          state.params[sl.getAttribute("data-param")]=+sl.value;
          if(board)board.pedals[key].setParam(sl.getAttribute("data-param"),+sl.value/100);
          markPresetEdited();});});
      grid.appendChild(card);});}
  function syncGridPedal(key){
    var card=$("grid-"+key);if(!card)return;
    var state=pedalState[key];
    card.classList.toggle("on",state.on);
    card.querySelector("button").textContent=state.on?"On":"Off";
    card.querySelector("input").value=state.amount;
    card.querySelectorAll(".paramSlider").forEach(function(sl){
      sl.value=state.params[sl.getAttribute("data-param")];});}
  function syncAllGrid(){PEDAL_DEFS.forEach(function(d){syncGridPedal(d[0]);});}
  buildPedalGrid();
  /* Left rail: every icon verified — Pedals=home, Cabs=full page,
     others toggle a drawer panel. Active + aria-pressed always synced. */
  function setRailActive(target){
    document.querySelectorAll("#rail button").forEach(function(b){
      var on=b.getAttribute("data-rail")===target;
      b.classList.toggle("active",on);
      b.setAttribute("aria-pressed",on?"true":"false");});}
  function closeRailDrawer(){
    document.querySelectorAll(".rail-show").forEach(function(c){c.classList.remove("rail-show");});
    document.body.classList.remove("rail-open");}
  function syncCabUI(){
    var name="Cabinet";
    document.querySelectorAll(".cabCard").forEach(function(c){
      var on=c.getAttribute("data-cab")===cabType;
      c.classList.toggle("selected",on);
      c.setAttribute("aria-pressed",on?"true":"false");
      if(on)name=c.querySelector("h3").textContent;});
    var lbl=$("currentCabLabel");
    if(lbl)lbl.textContent="Cabinet: "+name+" — tap Cabs to change.";
    var btn=$("phoneCabsBtn");
    if(btn){btn.textContent="🔊 Cabs";
      btn.setAttribute("aria-label","Select cabinet, current "+name);
      btn.setAttribute("aria-expanded",
        document.body.classList.contains("cabs")?"true":"false");}}
  function setCabsOpen(open){
    closeRailDrawer();
    document.body.classList.toggle("cabs",open);
    setRailActive(open?"cabs":"pedals");
    syncCabUI();
    if(open){window.scrollTo(0,0);
      var sel=document.querySelector(".cabCard.selected");
      if(sel)sel.focus({preventScroll:true});}
    else{var b=$("phoneCabsBtn");
      if(b&&window.innerWidth<700)b.focus({preventScroll:true});}}
  function railGo(target){
    if(target==="pedals"){closeRailDrawer();document.body.classList.remove("cabs");
      setRailActive("pedals");syncCabUI();return;}
    if(target==="cabs"){setCabsOpen(!document.body.classList.contains("cabs"));return;}
    var card=$(target);
    if(!card){setRailActive("pedals");return;}
    var was=card.classList.contains("rail-show");
    closeRailDrawer();
    document.body.classList.remove("cabs");syncCabUI();
    if(was){setRailActive("pedals");return;}
    card.classList.add("rail-show");
    document.body.classList.add("rail-open");
    setRailActive(target);}
  document.querySelectorAll("#rail button").forEach(function(btn){
    btn.addEventListener("click",function(){railGo(btn.getAttribute("data-rail"));});});
  setRailActive("pedals");
  var phoneCabsBtn=$("phoneCabsBtn");
  if(phoneCabsBtn)phoneCabsBtn.addEventListener("click",function(){setCabsOpen(true);});
  var cabsBackBtn=$("cabsBackBtn");
  if(cabsBackBtn)cabsBackBtn.addEventListener("click",function(){setCabsOpen(false);});
  syncCabUI();
  document.addEventListener("keydown",function(e){
    if(e.key==="Escape")railGo("pedals");});
  /* Edge swipe only (starts at screen edge) so pedal sliders never trigger it */
  var touchX=null;
  document.addEventListener("touchstart",function(e){
    touchX=e.touches[0].clientX<28?e.touches[0].clientX:null;},{passive:true});
  document.addEventListener("touchend",function(e){
    if(touchX===null||window.innerWidth<700)return;
    var dx=e.changedTouches[0].clientX-touchX;touchX=null;
    if(dx>70)railGo("cabs");},{passive:true});
  document.addEventListener("touchend",function(e){
    if(touchX===null||window.innerWidth<900)return;
    var dx=e.changedTouches[0].clientX-touchX;touchX=null;
    if(dx<-70)document.body.classList.add("cabs");
    if(dx>70)document.body.classList.remove("cabs");},{passive:true});
  /* Looper hook: isolated looper.js taps the pedalboard master.
     Exposes only ctx/board/tempo; tuner/pedal/metronome code untouched. */
  window.GuitarTunerApp = {
    ensureCtx: ensureCtx,
    ensureBoard: function () {
      ensureCtx();
      if (!board) { board = new Pedalboard(ctx); buildPedalUI(); }
      return board;
    },
    // Video recorder taps: raw = current input source node (before
    // pedals); processed uses board.recordDestination. Getters, not
    // snapshots, so an input switch is picked up on the next take.
    getStream: function () { return stream; },
    getSourceNode: function () { return sourceNode; },
    getTempo: function () {
      return { bpm: +$("metroBpm").value || 90, beats: +$("metroBeats").value || 4 };
    }
  };


  /* --- Pedal presets: factory style presets + saveable user presets.
     Logic/data in presets.js; this is UI + applying to the board.
     Factory presets are read-only: Save on one makes your own copy. --- */
  var userPresets = [];
  try { userPresets = Presets.loadUserPresets(window.localStorage); } catch (e) {}
  var currentPreset = null; // {id,name,factory} currently loaded
  var selectedPresetIcon = "overdrive";
  var presetEdited = false;

  function presetStatus(msg) { $("presetStatus").textContent = msg; }
  function markPresetEdited() {
    if (!currentPreset || presetEdited) return;
    presetEdited = true;
    presetStatus(currentPreset.name + " (edited — Save to keep your version)");
    renderPresetChips();
  }

  function currentStateAsPreset(name, id) {
    var pedals = {};
    PEDAL_DEFS.forEach(function (d) {
      var st = pedalState[d[0]], params = {};
      Object.keys(st.params).forEach(function (k) { params[k] = st.params[k] / 100; });
      pedals[d[0]] = { on: st.on, amount: st.amount / 100, params: params };
    });
    pedals.cab.type = cabType;
    return Presets.normalizePreset({
      id: id || null, name: name,
      master: +$("masterVol").value / 100, pedals: pedals, icon: selectedPresetIcon,
      rig: JSON.parse(JSON.stringify(rigState)),
      scenes: currentScenes, tags: currentTags, favorite: currentFavorite
    });
  }

  var currentScenes = [], currentTags = [], currentFavorite = false;
  var editHistory = new Rig.History(50), applyingHistory = false;
  function applyPreset(preset) {
    var p = Presets.normalizePreset(preset);
    if ($("globalLock") && $("globalLock").checked && currentPreset) {
      p = Rig.applyGlobalLock(p, currentStateAsPreset(currentPreset.name, currentPreset.id),
        { gate: true, transpose: true, doubler: true, output: true });
    }
    rigState = Rig.normalizeRig(p.rig);
    currentScenes = p.scenes || []; currentTags = p.tags || [];
    currentFavorite = !!p.favorite;
    PEDAL_DEFS.forEach(function (d) {
      var src = p.pedals[d[0]], st = pedalState[d[0]];
      st.on = src.on;
      st.amount = Math.round(src.amount * 100);
      Object.keys(st.params).forEach(function (k) {
        st.params[k] = Math.round(((src.params || {})[k] || 0) * 100);
      });
    });
    cabType = p.pedals.cab.type;
    $("masterVol").value = Math.round(p.master * 100);
    syncCabUI(); syncRigUI();
    if (board) { pushAllPedals(); pushRig(); board.setMaster(p.master); }
    currentPreset = { id: p.id, name: p.name, factory: p.factory };
    selectedPresetIcon = p.icon; renderPresetIconPicker();
    presetEdited = false;
    $("presetName").value = p.name;
    try { window.localStorage.setItem("guitar-tuner-last-preset", p.id || ""); } catch (e) {}
    syncAllGrid();
    if (board) renderPedalPanel();
    renderPresetChips();
    presetStatus("Loaded: " + p.name + (p.description ? " — " + p.description : ""));
    renderScenes(); renderSetlists();
    try {
      var recent = JSON.parse(localStorage.getItem("gt-recent-presets") || "[]");
      recent = [p.id].concat(recent.filter(function (x) { return x !== p.id; })).slice(0, 20);
      localStorage.setItem("gt-recent-presets", JSON.stringify(recent));
    } catch (e) {}
    if (!applyingHistory) editHistory.push(currentStateAsPreset(p.name, p.id));
  }

  function renderPresetIconPicker() {
    var wrap = $("presetIconPicker");
    if (!wrap) return;
    wrap.innerHTML = "";
    PEDAL_DEFS.forEach(function (def) {
      var b = document.createElement("button");
      b.type = "button";
      b.className = "presetIconBtn" + (def[0] === selectedPresetIcon ? " selected" : "");
      b.setAttribute("role", "radio");
      b.setAttribute("aria-checked", def[0] === selectedPresetIcon ? "true" : "false");
      b.title = def[1] + " icon — tap to use for your preset, double-tap to make a preset from it";
      b.innerHTML = PEDAL_ICONS[def[0]] + "<span>" + def[1] + "</span>";
      b.addEventListener("click", function () {
        selectedPresetIcon = def[0]; renderPresetIconPicker();
      });
      b.addEventListener("dblclick", function () { makePresetFromIcon(def[0]); });
      wrap.appendChild(b);
    });
  }

  // Quick-create: a saved user preset built around one pedal icon —
  // that pedal on at its default amount, cab on, everything else off.
  function makePresetFromIcon(key) {
    var def = PEDAL_DEFS.find(function (d) { return d[0] === key; });
    if (!def) return;
    var pedals = {};
    PEDAL_DEFS.forEach(function (d) {
      var params = {};
      (d[4] || []).forEach(function (pr) { params[pr[0]] = pr[2] / 100; });
      pedals[d[0]] = { on: d[0] === key || d[0] === "cab",
        amount: d[2] / 100, params: params };
    });
    pedals.cab.type = cabType;
    if (key === "cab") pedals.cab.on = true;
    var name = def[1] + " preset";
    var saved = Presets.saveUserPreset(window.localStorage,
      Presets.normalizePreset({ name: name, icon: key,
        master: +$("masterVol").value / 100, pedals: pedals }));
    refreshUserPresets();
    applyPreset(saved);
    presetStatus("Made preset from the " + def[1] + " icon: " + saved.name +
      " — tweak the board and Save to refine it.");
  }
  $("presetFromIcon").addEventListener("click", function () {
    makePresetFromIcon(selectedPresetIcon);
  });

  function renderPresetChips() {
    var wrap = $("presetChips");
    wrap.innerHTML = "";
    var allPresets = Presets.FACTORY_PRESETS.concat(userPresets);
    var recentIds = [];
    try { recentIds = JSON.parse(localStorage.getItem("gt-recent-presets") || "[]"); } catch (e) {}
    Rig.filterPresets(allPresets, $("presetSearch") ? $("presetSearch").value : "",
      { favoritesOnly: $("presetFavOnly") && $("presetFavOnly").checked, recent: recentIds })
    .forEach(function (p) {
      var b = document.createElement("button");
      b.type = "button";
      b.className = "presetChip" +
        (currentPreset && currentPreset.id === p.id ? " selected" : "") +
        (p.factory ? " factory" : " user");
      b.innerHTML = '<span class="presetChipIcon">' +
        (PEDAL_ICONS[p.icon] || PEDAL_ICONS.overdrive) + "</span>" +
        (p.favorite ? "★ " : p.factory ? "" : "☆ ") + p.name.replace(/</g, "&lt;") +
        (currentPreset && currentPreset.id === p.id && presetEdited ? " •" : "");
      b.title = p.description || p.name;
      b.addEventListener("click", function () { applyPreset(p); });
      wrap.appendChild(b);
    });
    var isUser = currentPreset && !currentPreset.factory;
    $("presetRename").disabled = !isUser;
    $("presetDelete").disabled = !isUser;
    $("presetSave").textContent = currentPreset && currentPreset.factory
      ? "💾 Save as my copy" : "💾 Save preset";
  }

  function refreshUserPresets() {
    try { userPresets = Presets.loadUserPresets(window.localStorage); } catch (e) {}
    renderPresetChips();
  }

  $("presetSave").addEventListener("click", function () {
    var name = $("presetName").value.trim();
    if (currentPreset && !currentPreset.factory) {
      // Overwrite the loaded user preset with the current board state.
      var saved = Presets.saveUserPreset(window.localStorage,
        currentStateAsPreset(name || currentPreset.name, currentPreset.id));
      currentPreset = { id: saved.id, name: saved.name, factory: false };
      presetEdited = false;
      refreshUserPresets();
      presetStatus("Saved: " + saved.name);
    } else {
      if (!name || (currentPreset && name === currentPreset.name)) {
        name = (currentPreset ? currentPreset.name : "My preset") + " copy";
        $("presetName").value = name;
      }
      var copy = Presets.saveUserPreset(window.localStorage,
        currentStateAsPreset(name, null));
      currentPreset = { id: copy.id, name: copy.name, factory: false };
      presetEdited = false;
      refreshUserPresets();
      presetStatus("Saved your copy: " + copy.name + " (factory preset unchanged)");
    }
  });
  $("presetSaveAs").addEventListener("click", function () {
    var name = $("presetName").value.trim() || "My preset";
    var saved = Presets.saveUserPreset(window.localStorage,
      currentStateAsPreset(name, null));
    currentPreset = { id: saved.id, name: saved.name, factory: false };
    presetEdited = false;
    refreshUserPresets();
    presetStatus("Saved new preset: " + saved.name);
  });
  $("presetRename").addEventListener("click", function () {
    if (!currentPreset || currentPreset.factory) return;
    var renamed = Presets.renameUserPreset(window.localStorage,
      currentPreset.id, $("presetName").value);
    if (renamed) {
      currentPreset.name = renamed.name;
      refreshUserPresets();
      presetStatus("Renamed to: " + renamed.name);
    } else presetStatus("Type a new name first, then Rename.");
  });
  $("presetDelete").addEventListener("click", function () {
    if (!currentPreset || currentPreset.factory) return;
    if (Presets.deleteUserPreset(window.localStorage, currentPreset.id)) {
      presetStatus("Deleted: " + currentPreset.name + " (board settings kept)");
      currentPreset = null; presetEdited = false;
      refreshUserPresets();
    }
  });
  $("presetExport").addEventListener("click", function () {
    var box = $("presetJson");
    box.hidden = false;
    box.value = Presets.exportPresets(userPresets.length
      ? userPresets : [currentStateAsPreset($("presetName").value.trim() || "My preset", null)]);
    box.select();
    presetStatus(userPresets.length
      ? "Exported " + userPresets.length + " saved preset(s) — copy the JSON below."
      : "No saved presets yet — exported the current board. Copy the JSON below.");
  });
  function importFromText(text) {
    try {
      var imported = Presets.importPresets(text,
        userPresets.map(function (p) { return p.id; }));
      imported.forEach(function (p) {
        Presets.saveUserPreset(window.localStorage, p);
      });
      refreshUserPresets();
      presetStatus("Imported " + imported.length + " preset(s).");
      if (imported.length) applyPreset(imported[0]);
    } catch (e) {
      presetStatus("Import failed: " + e.message);
    }
  }
  $("presetImport").addEventListener("click", function () {
    var box = $("presetJson");
    if (box.hidden || !box.value.trim()) {
      box.hidden = false; box.value = "";
      presetStatus("Paste preset JSON below, then tap Import again — or pick a file.");
      box.focus();
      return;
    }
    importFromText(box.value);
  });
  $("presetImportFile").addEventListener("change", function () {
    var file = this.files && this.files[0];
    if (!file) return;
    var reader = new FileReader();
    reader.onload = function () { importFromText(String(reader.result)); };
    reader.readAsText(file);
    this.value = "";
  });

  /* --- Rig UI v0.16.0: amps, transpose/doubler, mic/IR, 9-band EQ,
     chain order/parallel, scenes, setlists, MIDI, tone-match --- */
  function rigChanged() { pushRig(); markPresetEdited(); }
  function sliderRow(label, value, oninput) {
    var wrap = document.createElement("div");
    wrap.innerHTML = '<label class="paramLabel">' + label + "</label>";
    var sl = document.createElement("input");
    sl.type = "range"; sl.min = 0; sl.max = 100; sl.value = Math.round(value * 100);
    sl.setAttribute("aria-label", label);
    sl.addEventListener("input", function () { oninput(+sl.value / 100); rigChanged(); });
    wrap.appendChild(sl);
    return { wrap: wrap, slider: sl };
  }
  var ampSliders = {};
  function buildRigUI() {
    var grid = $("ampGrid"); if (!grid || grid.children.length) return;
    Rig.AMP_MODELS.forEach(function (amp) {
      var b = document.createElement("button");
      b.type = "button"; b.className = "ampCard"; b.dataset.amp = amp.id;
      b.innerHTML = '<div class="ampSwatch" style="background:' + amp.color + '"></div>' +
        "<strong>" + amp.name + "</strong><br><small>" + amp.desc + "</small>";
      b.addEventListener("click", function () {
        rigState.amp.type = amp.id; rigState.amp.on = true;
        ["bass", "mid", "treble", "presence"].forEach(function (k) { rigState.amp[k] = amp[k]; });
        if (amp.cab) { cabType = amp.cab; pedalState.cab.on = true; syncCabUI();
          if (board) { board.pedals.cab.setType(cabType); board.pedals.cab.setOn(true); } }
        syncRigUI(); rigChanged();
      });
      grid.appendChild(b);
    });
    var box = $("ampSliders");
    [["gain", "Amp gain"], ["bass", "Amp bass"], ["mid", "Amp mid"],
     ["treble", "Amp treble"], ["presence", "Amp presence"], ["master", "Amp master"]]
    .forEach(function (def) {
      var row = sliderRow(def[1], rigState.amp[def[0]], function (v) { rigState.amp[def[0]] = v; });
      ampSliders[def[0]] = row.slider; box.appendChild(row.wrap);
    });
    var eqBox = $("eq9Sliders");
    [63, 125, 250, 500, 1000, 2000, 4000, 8000, 12000].forEach(function (f, i) {
      var lab = document.createElement("label");
      lab.textContent = f >= 1000 ? (f / 1000) + "k" : f;
      var sl = document.createElement("input");
      sl.type = "range"; sl.min = 0; sl.max = 100; sl.value = 50;
      sl.className = "eq9Slider"; sl.dataset.band = i;
      sl.setAttribute("aria-label", "EQ " + f + " Hz");
      sl.addEventListener("input", function () {
        rigState.eq9[i] = +sl.value / 100;
        pedalState.eq.on = true; if (board) board.pedals.eq.setOn(true);
        rigChanged();
      });
      lab.appendChild(sl); eqBox.appendChild(lab);
    });
    $("ampToggle").addEventListener("click", function () {
      rigState.amp.on = !rigState.amp.on; syncRigUI(); rigChanged();
    });
    $("transposeSlider").addEventListener("input", function () {
      rigState.transpose = +this.value;
      $("transposeLabel").textContent = (rigState.transpose > 0 ? "+" : "") + rigState.transpose;
      rigChanged();
    });
    $("doublerSlider").addEventListener("input", function () {
      rigState.doubler = +this.value / 100; rigChanged();
    });
    $("micType").addEventListener("change", function () { rigState.mic.type = this.value; rigChanged(); });
    [["micDistance", "distance"], ["micPosition", "position"], ["micBlend", "blend"]]
    .forEach(function (def) {
      $(def[0]).addEventListener("input", function () {
        rigState.mic[def[1]] = +this.value / 100; rigChanged();
      });
    });
    $("irMix").addEventListener("input", function () { rigState.ir.mix = +this.value / 100; rigChanged(); });
    $("eqHp").addEventListener("input", function () { rigState.hp = +this.value / 100; rigChanged(); });
    $("eqLp").addEventListener("input", function () { rigState.lp = +this.value / 100; rigChanged(); });
    $("parallelSlider").addEventListener("input", function () {
      rigState.parallel = +this.value / 100; rigChanged();
    });
    $("irFile").addEventListener("change", function () {
      var file = this.files && this.files[0]; if (!file) return;
      ensureCtx();
      file.arrayBuffer().then(function (buf) { return ctx.decodeAudioData(buf); })
      .then(function (audio) {
        var ch = audio.getChannelData(0), taps = [], peak = 0;
        var n = Math.min(ch.length, 512);
        for (var i = 0; i < n; i++) peak = Math.max(peak, Math.abs(ch[i]));
        for (var j = 0; j < n; j++) taps.push(peak ? ch[j] / peak * 0.7 : 0);
        rigState.ir = { name: file.name, mix: Math.max(rigState.ir.mix, 0.7), taps: taps };
        pedalState.cab.on = true; if (board) board.pedals.cab.setOn(true);
        syncRigUI(); rigChanged();
        presetStatus("Custom IR loaded: " + file.name + " (" + n + " taps, mix " +
          Math.round(rigState.ir.mix * 100) + "%)");
      }).catch(function (e) { presetStatus("IR load failed: " + e.message); });
      this.value = "";
    });
    renderOrder();
    syncRigUI();
  }
  function renderOrder() {
    var row = $("orderRow"); if (!row) return;
    row.innerHTML = "";
    rigState.order.forEach(function (name, i) {
      var chip = document.createElement("span");
      chip.className = "orderChip"; chip.draggable = true; chip.textContent = name;
      chip.title = "Drag to reorder post effects";
      chip.addEventListener("dragstart", function (e) { e.dataTransfer.setData("text/plain", i); });
      chip.addEventListener("dragover", function (e) { e.preventDefault(); });
      chip.addEventListener("drop", function (e) {
        e.preventDefault();
        var from = +e.dataTransfer.getData("text/plain");
        var moved = rigState.order.splice(from, 1)[0];
        rigState.order.splice(i, 0, moved);
        renderOrder(); rigChanged();
      });
      var left = document.createElement("button");
      left.type = "button"; left.textContent = "◀"; left.setAttribute("aria-label", "Move " + name + " earlier");
      left.addEventListener("click", function () {
        if (i === 0) return;
        var t = rigState.order[i - 1]; rigState.order[i - 1] = name; rigState.order[i] = t;
        renderOrder(); rigChanged();
      });
      chip.appendChild(left); row.appendChild(chip);
    });
  }
  function syncRigUI() {
    if (!$("ampGrid")) return;
    document.querySelectorAll(".ampCard").forEach(function (c) {
      c.classList.toggle("selected", c.dataset.amp === rigState.amp.type && rigState.amp.on);
    });
    $("ampToggle").textContent = rigState.amp.on ? "● Amp on" : "○ Amp off";
    $("ampName").textContent = Rig.ampById(rigState.amp.type).name;
    Object.keys(ampSliders).forEach(function (k) {
      ampSliders[k].value = Math.round(rigState.amp[k] * 100);
    });
    $("transposeSlider").value = rigState.transpose;
    $("transposeLabel").textContent = (rigState.transpose > 0 ? "+" : "") + rigState.transpose;
    $("doublerSlider").value = Math.round(rigState.doubler * 100);
    $("micType").value = rigState.mic.type;
    $("micDistance").value = Math.round(rigState.mic.distance * 100);
    $("micPosition").value = Math.round(rigState.mic.position * 100);
    $("micBlend").value = Math.round(rigState.mic.blend * 100);
    $("irMix").value = Math.round(rigState.ir.mix * 100);
    $("irName").textContent = rigState.ir.name ? "IR: " + rigState.ir.name : "No custom IR";
    document.querySelectorAll(".eq9Slider").forEach(function (sl) {
      sl.value = Math.round((rigState.eq9[+sl.dataset.band] || 0.5) * 100);
    });
    $("eqHp").value = Math.round(rigState.hp * 100);
    $("eqLp").value = Math.round(rigState.lp * 100);
    $("parallelSlider").value = Math.round(rigState.parallel * 100);
    renderOrder();
  }
  /* Scenes + setlists */
  function renderScenes() {
    var row = $("sceneRow"); if (!row) return;
    row.innerHTML = "";
    for (var i = 0; i < 8; i++) (function (i) {
      var b = document.createElement("button");
      b.type = "button";
      b.textContent = currentScenes[i] ? currentScenes[i].name : "Scene " + (i + 1);
      b.disabled = !currentScenes[i];
      b.addEventListener("click", function () {
        var base = currentStateAsPreset(currentPreset ? currentPreset.name : "Scene",
          currentPreset ? currentPreset.id : null);
        applyPreset(Rig.applyScene(base, currentScenes[i]));
        presetStatus("Scene: " + currentScenes[i].name);
      });
      row.appendChild(b);
    })(i);
  }
  function loadSetlists() {
    try { return Rig.normalizeSetlists(JSON.parse(localStorage.getItem("gt-setlists") || "[]")); }
    catch (e) { return []; }
  }
  function renderSetlists() {
    var sel = $("setlistSelect"); if (!sel) return;
    var lists = loadSetlists();
    if (!lists.length) lists = [{ name: "My setlist", presetIds: [] }];
    sel.innerHTML = "";
    lists.forEach(function (l, i) {
      var o = document.createElement("option");
      o.value = i; o.textContent = l.name + " (" + l.presetIds.length + ")";
      sel.appendChild(o);
    });
  }
  /* Explorer / favorite / undo-redo */
  function wireExplorer() {
    if ($("presetSearch")) $("presetSearch").addEventListener("input", renderPresetChips);
    if ($("presetFavOnly")) $("presetFavOnly").addEventListener("change", renderPresetChips);
    if ($("presetFav")) $("presetFav").addEventListener("click", function () {
      currentFavorite = !currentFavorite;
      this.textContent = currentFavorite ? "★ Favorite" : "☆ Favorite";
      markPresetEdited();
    });
    if ($("undoBtn")) $("undoBtn").addEventListener("click", function () {
      var s = editHistory.undo();
      if (s) { applyingHistory = true; applyPreset(s); applyingHistory = false; }
    });
    if ($("redoBtn")) $("redoBtn").addEventListener("click", function () {
      var s = editHistory.redo();
      if (s) { applyingHistory = true; applyPreset(s); applyingHistory = false; }
    });
    if ($("sceneSave")) $("sceneSave").addEventListener("click", function () {
      if (currentScenes.length >= 8) { presetStatus("8 scenes max — delete by saving a new preset."); return; }
      var pedals = {};
      PEDAL_DEFS.forEach(function (d) {
        pedals[d[0]] = { on: pedalState[d[0]].on, amount: pedalState[d[0]].amount / 100 };
      });
      currentScenes.push({ name: "Scene " + (currentScenes.length + 1), pedals: pedals });
      renderScenes(); markPresetEdited();
      presetStatus("Scene saved (" + currentScenes.length + "/8) — Save preset to keep it.");
    });
    if ($("setlistAdd")) $("setlistAdd").addEventListener("click", function () {
      if (!currentPreset || !currentPreset.id) { presetStatus("Load/save a preset first."); return; }
      var lists = loadSetlists();
      if (!lists.length) lists = [{ name: "My setlist", presetIds: [] }];
      lists[0].presetIds.push(currentPreset.id);
      try { localStorage.setItem("gt-setlists", JSON.stringify(lists)); } catch (e) {}
      renderSetlists(); presetStatus("Added to setlist (" + lists[0].presetIds.length + ").");
    });
    if ($("setlistNext")) $("setlistNext").addEventListener("click", function () {
      var lists = loadSetlists(); if (!lists.length || !lists[0].presetIds.length) return;
      var ids = lists[0].presetIds;
      var idx = currentPreset ? ids.indexOf(currentPreset.id) : -1;
      var nextId = ids[(idx + 1) % ids.length];
      var next = Presets.FACTORY_PRESETS.concat(userPresets)
        .find(function (p) { return p.id === nextId; });
      if (next) applyPreset(next);
    });
  }
  /* MIDI / expression (Web MIDI; Android USB MIDI surfaces here too) */
  var midiMap = {}, midiLearnTarget = null;
  try { midiMap = JSON.parse(localStorage.getItem("gt-midi-map") || "{}"); } catch (e) {}
  function midiApply(target, v) {
    if (target === "wah") { pedalState.wah.on = true; pedalState.wah.amount = Math.round(v * 100);
      if (board) { board.pedals.wah.setOn(true); board.pedals.wah.setAmount(v); } syncGridPedal("wah"); }
    else if (target === "master") { $("masterVol").value = Math.round(v * 100);
      if (board) board.setMaster(v); }
    else if (target === "ampGain") { rigState.amp.gain = v; rigState.amp.on = true; syncRigUI(); pushRig(); }
    else if (target === "transpose") { rigState.transpose = Math.round(v * 24 - 12); syncRigUI(); pushRig(); }
  }
  function wireMidi() {
    if (!$("midiBtn")) return;
    $("midiLearn").addEventListener("click", function () {
      midiLearnTarget = $("midiTarget").value;
      $("midiStatus").textContent = "Move a MIDI CC / expression pedal to learn " + midiLearnTarget + "…";
    });
    $("midiBtn").addEventListener("click", function () {
      if (!navigator.requestMIDIAccess) {
        $("midiStatus").textContent = "Web MIDI not available in this browser/WebView.";
        return;
      }
      navigator.requestMIDIAccess().then(function (access) {
        var count = 0;
        access.inputs.forEach(function (input) {
          count++;
          input.onmidimessage = function (msg) {
            var data = Array.from(msg.data);
            if (midiLearnTarget && (data[0] & 0xf0) === 0xb0) {
              midiMap[data[1]] = midiLearnTarget;
              try { localStorage.setItem("gt-midi-map", JSON.stringify(midiMap)); } catch (e) {}
              $("midiStatus").textContent = "Learned CC" + data[1] + " → " + midiLearnTarget;
              midiLearnTarget = null; return;
            }
            var act = Rig.midiAction(data, midiMap);
            if (!act) return;
            if (act.type === "cc") midiApply(act.target, act.value);
            else if (act.type === "program") {
              var all = Presets.FACTORY_PRESETS.concat(userPresets);
              if (all[act.program % all.length]) applyPreset(all[act.program % all.length]);
            } else if (act.type === "note") {
              var scene = currentScenes[act.note % 8];
              if (scene) applyPreset(Rig.applyScene(
                currentStateAsPreset("Scene", currentPreset && currentPreset.id), scene));
            }
          };
        });
        $("midiStatus").textContent = "MIDI connected: " + count + " input(s).";
      }).catch(function (e) { $("midiStatus").textContent = "MIDI failed: " + e.message; });
    });
  }
  /* Tone-match wizard (EQ match only, honestly labeled) */
  var tmDiSpec = null, tmTargetSpec = null;
  function tmLoad(file, which) {
    if (!file) return;
    ensureCtx();
    file.arrayBuffer().then(function (b) { return ctx.decodeAudioData(b); })
    .then(function (audio) {
      var spec = Rig.spectrum(audio.getChannelData(0), audio.sampleRate);
      if (which === "di") tmDiSpec = spec; else tmTargetSpec = spec;
      $("tmStatus").textContent = which.toUpperCase() + " loaded: " + file.name;
    }).catch(function (e) { $("tmStatus").textContent = "Load failed: " + e.message; });
  }
  function wireToneMatch() {
    if (!$("tmRun")) return;
    $("tmDi").addEventListener("change", function () { tmLoad(this.files[0], "di"); });
    $("tmTarget").addEventListener("change", function () { tmLoad(this.files[0], "target"); });
    $("tmRun").addEventListener("click", function () {
      if (!tmDiSpec || !tmTargetSpec) {
        $("tmStatus").textContent = "Load both DI and target files first."; return;
      }
      rigState.eq9 = Rig.toneMatchEq(tmDiSpec, tmTargetSpec);
      pedalState.eq.on = true; if (board) board.pedals.eq.setOn(true);
      syncRigUI(); rigChanged();
      $("tmStatus").textContent = "EQ match applied to 9-band EQ — save as a preset to keep this profile.";
    });
  }
  buildRigUI(); wireExplorer(); wireMidi(); wireToneMatch();
  renderScenes(); renderSetlists();


  renderPresetIconPicker();
  renderPresetChips();
  buildPedalUI(); // old pedal icon row visible immediately, no audio needed
  // Restore the last loaded preset (board state only until audio starts).
  try {
    var lastId = window.localStorage.getItem("guitar-tuner-last-preset");
    var last = Presets.FACTORY_PRESETS.concat(userPresets)
      .find(function (p) { return p.id === lastId; });
    if (last) applyPreset(last);
  } catch (e) {}

  document.querySelectorAll(".cabCard").forEach(function(card){
    card.addEventListener("click",function(){
      if(!ctx)ensureCtx();
      if(!board){board=new Pedalboard(ctx);buildPedalUI();}
      pedalState.cab.on=true;
      cabType=card.getAttribute("data-cab");
      syncCabUI();
      board.pedals.cab.setType(cabType);
      markPresetEdited();
      board.pedals.cab.setOn(true);
      var g=$("grid-cab");
      if(g){g.classList.add("on");g.querySelector("button").textContent="On";}
      setStatus("🔊 Cabinet loaded: "+card.querySelector("h3").textContent);});
    card.addEventListener("keydown",function(e){
      if(e.key==="Enter"||e.key===" "){e.preventDefault();card.click();}});});

})();

