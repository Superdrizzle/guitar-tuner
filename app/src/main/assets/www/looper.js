// Backing-track looper for Guitar Tuner.
//
// Isolated module: taps the pedalboard master output (post-pedals) for
// capture, plays the loop straight to the destination. It never touches
// tuner pitch detection, pedal DSP, metronome or update code — app.js
// only exposes a small hook (window.GuitarTunerApp) for ctx/board/tempo.
//
// Layers are kept as separate Float32Arrays so undo-last-layer is exact.
// First pass defines the loop length (free) or a fixed bar count synced
// to the metronome BPM. Overdubs write at the current loop position.
(function (global) {
  "use strict";

  /* ---------- pure loop math (unit-tested in tests/looper.test.js) ---------- */

  function loopLengthSamples(bars, beatsPerBar, bpm, sampleRate) {
    if (!(bars > 0) || !(beatsPerBar > 0) || !(bpm > 0) || !(sampleRate > 0)) return 0;
    return Math.round(bars * beatsPerBar * (60 / bpm) * sampleRate);
  }

  // Sum layers sample-by-sample with soft clipping so stacked overdubs
  // saturate instead of hard-clipping. Returns a new Float32Array.
  function mixLayers(layers) {
    if (!layers || !layers.length) return new Float32Array(0);
    var len = layers[0].length, out = new Float32Array(len);
    for (var l = 0; l < layers.length; l++) {
      var layer = layers[l], n = Math.min(len, layer.length);
      for (var i = 0; i < n; i++) out[i] += layer[i];
    }
    for (var j = 0; j < len; j++) out[j] = Math.tanh(out[j]);
    return out;
  }

  // Short raised-cosine fades at both ends so a free-length loop wraps
  // without a click. Mutates and returns the buffer.
  function crossfadeEnds(buf, fadeSamples) {
    var n = Math.min(fadeSamples || 256, Math.floor(buf.length / 2));
    for (var i = 0; i < n; i++) {
      var g = 0.5 - 0.5 * Math.cos(Math.PI * i / n);
      buf[i] *= g;
      buf[buf.length - 1 - i] *= g;
    }
    return buf;
  }

  // Write chunk into layer at pos, wrapping around the loop end.
  // Returns the new write position.
  function writeWrapped(layer, pos, chunk) {
    var len = layer.length;
    if (!len) return 0;
    for (var i = 0; i < chunk.length; i++) {
      layer[(pos + i) % len] += chunk[i];
    }
    return (pos + chunk.length) % len;
  }

  // 16-bit PCM WAV encoding of a mono Float32 buffer.
  function encodeWav(samples, sampleRate) {
    var bytes = 44 + samples.length * 2;
    var buf = new ArrayBuffer(bytes), v = new DataView(buf);
    function str(off, s) { for (var i = 0; i < s.length; i++) v.setUint8(off + i, s.charCodeAt(i)); }
    str(0, "RIFF"); v.setUint32(4, bytes - 8, true); str(8, "WAVE");
    str(12, "fmt "); v.setUint32(16, 16, true); v.setUint16(20, 1, true);
    v.setUint16(22, 1, true); v.setUint32(24, sampleRate, true);
    v.setUint32(28, sampleRate * 2, true); v.setUint16(32, 2, true);
    v.setUint16(34, 16, true); str(36, "data");
    v.setUint32(40, samples.length * 2, true);
    for (var i = 0; i < samples.length; i++) {
      var s = Math.max(-1, Math.min(1, samples[i]));
      v.setInt16(44 + i * 2, s < 0 ? s * 0x8000 : s * 0x7fff, true);
    }
    return buf;
  }

  var Pure = {
    loopLengthSamples: loopLengthSamples,
    mixLayers: mixLayers,
    crossfadeEnds: crossfadeEnds,
    writeWrapped: writeWrapped,
    encodeWav: encodeWav
  };
  if (typeof module !== "undefined" && module.exports) { module.exports = Pure; return; }

  /* ---------- browser looper ---------- */

  var CAPTURE_SRC = `
class LoopCapture extends AudioWorkletProcessor {
  constructor(){ super(); this.buf=new Float32Array(4096); this.n=0; }
  process(inputs){
    const ch=inputs[0]&&inputs[0][0];
    if(ch){ for(let i=0;i<ch.length;i++){ this.buf[this.n++]=ch[i];
      if(this.n>=this.buf.length){ this.port.postMessage(this.buf.slice(0)); this.n=0; } } }
    return true;
  }
}
registerProcessor('loop-capture',LoopCapture);`;

  function $(id) { return document.getElementById(id); }

  var L = {
    state: "empty", // empty | countin | recording | playing | overdub | stopped
    layers: [], loopLen: 0, captureNode: null, captureReady: null,
    freeChunks: [], freeLen: 0, writePos: 0, overdubLayer: null,
    source: null, playStartCtx: 0, playStartOffset: 0,
    gain: null, countTimer: null, clickTimer: null, nextClick: 0, clickBeat: 0,
    backing: { buffer: null, source: null, gain: null, startedAt: 0, offset: 0, playing: false, name: "" }
  };

  function app() { return global.GuitarTunerApp; }
  function ctx() { return app().ensureCtx(); }
  function tempo() { return app().getTempo(); } // {bpm, beats}

  function setStatus(msg) { var el = $("loopStatus"); if (el) el.textContent = msg; }

  function render() {
    var btn = $("loopBtn");
    var labels = {
      empty: "● Record loop", countin: "✕ Cancel count-in",
      recording: "▶ Finish & play", playing: "● Overdub",
      overdub: "▶ Play", stopped: "▶ Play loop"
    };
    btn.textContent = labels[L.state] || "● Record loop";
    btn.classList.toggle("loopRec", L.state === "recording" || L.state === "overdub" || L.state === "countin");
    $("loopUndo").disabled = !L.layers.length || L.state === "recording";
    $("loopClear").disabled = !L.layers.length && L.state === "empty";
    $("loopStop").disabled = !(L.state === "playing" || L.state === "overdub");
    $("loopSave").disabled = !L.layers.length;
    var secs = L.loopLen && app() ? (L.loopLen / ctx().sampleRate) : 0;
    $("loopLayers").textContent = L.layers.length
      ? L.layers.length + (L.layers.length === 1 ? " layer" : " layers") + " · " + secs.toFixed(1) + "s loop"
      : "No loop yet";
  }

  function ensureGain() {
    if (!L.gain) {
      L.gain = ctx().createGain();
      L.gain.gain.value = $("loopVol").value / 100;
      L.gain.connect(ctx().destination);
      L.backing.gain = ctx().createGain();
      L.backing.gain.gain.value = $("loopVol").value / 100;
      L.backing.gain.connect(ctx().destination);
    }
    return L.gain;
  }

  // Capture tap on the pedalboard master (post-pedals, pre-monitor).
  function ensureCapture() {
    if (L.captureReady) return L.captureReady;
    var board = app().ensureBoard(), c = ctx();
    L.captureReady = new Promise(function (resolve) {
      function scriptFallback() {
        var node = c.createScriptProcessor(4096, 1, 1);
        node.onaudioprocess = function (e) {
          onChunk(new Float32Array(e.inputBuffer.getChannelData(0)));
        };
        board.master.connect(node);
        var mute = c.createGain(); mute.gain.value = 0;
        node.connect(mute); mute.connect(c.destination);
        L.captureNode = node; resolve(true);
      }
      if (!c.audioWorklet) { scriptFallback(); return; }
      var url = URL.createObjectURL(new Blob([CAPTURE_SRC], { type: "application/javascript" }));
      c.audioWorklet.addModule(url).then(function () {
        var node = new AudioWorkletNode(c, "loop-capture", { numberOfInputs: 1, numberOfOutputs: 1, outputChannelCount: [1] });
        node.port.onmessage = function (e) { onChunk(e.data); };
        board.master.connect(node);
        var mute = c.createGain(); mute.gain.value = 0;
        node.connect(mute); mute.connect(c.destination);
        L.captureNode = node; resolve(true);
      }).catch(scriptFallback);
    });
    return L.captureReady;
  }

  function onChunk(chunk) {
    if (L.state === "recording") {
      if (L.loopLen > 0) { // fixed bars: fill, auto-finish at the end
        var room = L.loopLen - L.writePos;
        var take = chunk.subarray(0, Math.min(room, chunk.length));
        L.overdubLayer.set(take, L.writePos);
        L.writePos += take.length;
        if (L.writePos >= L.loopLen) finishFirstPass();
      } else { // free length
        L.freeChunks.push(chunk); L.freeLen += chunk.length;
        if (L.freeLen > ctx().sampleRate * 120) finishFirstPass(); // 2 min cap
      }
    } else if (L.state === "overdub" && L.overdubLayer) {
      L.writePos = writeWrapped(L.overdubLayer, L.writePos, chunk);
    }
  }

  function click(when, accent) {
    var c = ctx(), o = c.createOscillator(), g = c.createGain();
    o.type = "sine"; o.frequency.setValueAtTime(accent ? 880 : 660, when);
    o.frequency.exponentialRampToValueAtTime(accent ? 660 : 520, when + 0.045);
    g.gain.setValueAtTime(0, when);
    g.gain.linearRampToValueAtTime(accent ? 0.32 : 0.2, when + 0.004);
    g.gain.exponentialRampToValueAtTime(0.0001, when + 0.09);
    o.connect(g); g.connect(c.destination);
    o.start(when); o.stop(when + 0.12);
  }

  // Optional click track while a bar-synced loop plays/records.
  // Clicks go to destination only, never into the capture tap.
  function startClickTrack(fromCtxTime) {
    stopClickTrack();
    if (!$("loopClick").checked || !L.loopLen) return;
    var t = tempo(), beatDur = 60 / t.bpm;
    L.nextClick = fromCtxTime; L.clickBeat = 0;
    L.clickTimer = setInterval(function () {
      while (L.nextClick < ctx().currentTime + 0.15) {
        click(L.nextClick, L.clickBeat % t.beats === 0);
        L.nextClick += beatDur; L.clickBeat++;
      }
    }, 40);
  }
  function stopClickTrack() {
    if (L.clickTimer) clearInterval(L.clickTimer);
    L.clickTimer = null;
  }

  function startRecording() {
    ensureCapture().then(function () {
      var bars = +$("loopBars").value, t = tempo();
      L.freeChunks = []; L.freeLen = 0; L.writePos = 0;
      if (bars > 0) {
        L.loopLen = loopLengthSamples(bars, t.beats, t.bpm, ctx().sampleRate);
        L.overdubLayer = new Float32Array(L.loopLen);
        startClickTrack(ctx().currentTime + 0.05);
        setStatus("Recording " + bars + (bars === 1 ? " bar" : " bars") + " @ " + t.bpm + " BPM…");
      } else {
        L.loopLen = 0; L.overdubLayer = null;
        setStatus("Recording free loop — tap Finish & play on the downbeat.");
      }
      L.state = "recording"; render();
    });
  }

  function finishFirstPass() {
    var layer;
    if (L.loopLen > 0) {
      layer = L.overdubLayer;
    } else {
      layer = new Float32Array(L.freeLen);
      var off = 0;
      L.freeChunks.forEach(function (ch) { layer.set(ch, off); off += ch.length; });
      L.freeChunks = []; L.freeLen = 0;
      if (layer.length < ctx().sampleRate * 0.25) {
        L.state = "empty"; setStatus("Loop too short — record at least a beat or two.");
        render(); return;
      }
      crossfadeEnds(layer, 256);
      L.loopLen = layer.length;
    }
    L.overdubLayer = null;
    L.layers = [layer];
    startPlayback(0);
    setStatus("Looping — tap Overdub to add a layer. Use headphones on mic input.");
  }

  function loopPosition() {
    if (!L.loopLen || (L.state !== "playing" && L.state !== "overdub")) return 0;
    var elapsed = (ctx().currentTime - L.playStartCtx) * ctx().sampleRate + L.playStartOffset;
    return ((elapsed % L.loopLen) + L.loopLen) % L.loopLen;
  }

  function startPlayback(offsetSamples) {
    stopSource();
    ensureGain();
    var c = ctx(), mixed = mixLayers(L.layers);
    var buffer = c.createBuffer(1, mixed.length, c.sampleRate);
    buffer.getChannelData(0).set(mixed);
    var src = c.createBufferSource();
    src.buffer = buffer; src.loop = true;
    src.connect(L.gain);
    var offsetSec = (offsetSamples || 0) / c.sampleRate;
    src.start(0, offsetSec);
    L.source = src;
    L.playStartCtx = c.currentTime;
    L.playStartOffset = offsetSamples || 0;
    L.state = "playing";
    startClickTrack(c.currentTime - offsetSec);
    render();
  }

  function stopSource() {
    if (L.source) { try { L.source.stop(); } catch (e) {} L.source.disconnect(); L.source = null; }
  }

  function startOverdub() {
    ensureCapture().then(function () {
      L.overdubLayer = new Float32Array(L.loopLen);
      L.writePos = Math.floor(loopPosition());
      L.state = "overdub";
      setStatus("Overdubbing layer " + (L.layers.length + 1) + " — tap Play to keep it.");
      render();
    });
  }

  function finishOverdub() {
    if (L.overdubLayer) { L.layers.push(L.overdubLayer); L.overdubLayer = null; }
    startPlayback(Math.floor(loopPosition()));
    setStatus("Looping " + L.layers.length + " layers.");
  }

  function countInThenRecord() {
    var t = tempo(), beatDur = 60 / t.bpm, start = ctx().currentTime + 0.08;
    for (var i = 0; i < t.beats; i++) click(start + i * beatDur, i === 0);
    L.state = "countin";
    setStatus("Count-in… " + t.beats + " beats @ " + t.bpm + " BPM");
    render();
    L.countTimer = setTimeout(function () {
      if (L.state === "countin") startRecording();
    }, t.beats * beatDur * 1000);
  }

  /* ---------- backing track file ---------- */

  function stopBacking() {
    if (L.backing.source) { try { L.backing.source.stop(); } catch (e) {} L.backing.source.disconnect(); L.backing.source = null; }
    L.backing.playing = false;
    $("backingBtn").textContent = "▶ Backing";
  }
  function playBacking() {
    if (!L.backing.buffer) return;
    ensureGain(); stopBacking();
    var c = ctx(), src = c.createBufferSource();
    src.buffer = L.backing.buffer; src.loop = true;
    src.playbackRate.value = +$("backingSpeed").value / 100;
    src.connect(L.backing.gain);
    var dur = L.backing.buffer.duration;
    src.start(0, L.backing.offset % dur);
    L.backing.source = src; L.backing.startedAt = c.currentTime; L.backing.playing = true;
    $("backingBtn").textContent = "⏸ Backing";
  }
  function pauseBacking() {
    if (!L.backing.playing) return;
    var rate = +$("backingSpeed").value / 100;
    L.backing.offset += (ctx().currentTime - L.backing.startedAt) * rate;
    stopBacking();
  }

  /* ---------- wiring ---------- */

  function init() {
    if (!$("loopBtn")) return;
    $("loopBtn").addEventListener("click", function () {
      if (!app()) return;
      ctx();
      if (L.state === "empty") {
        if ($("loopCountIn").checked) countInThenRecord(); else startRecording();
      } else if (L.state === "countin") {
        clearTimeout(L.countTimer); L.state = "empty"; setStatus("Count-in cancelled."); render();
      } else if (L.state === "recording") finishFirstPass();
      else if (L.state === "playing") startOverdub();
      else if (L.state === "overdub") finishOverdub();
      else if (L.state === "stopped") { startPlayback(0); setStatus("Looping."); }
    });
    $("loopStop").addEventListener("click", function () {
      if (L.state === "overdub") { L.overdubLayer = null; } // discard partial layer
      stopSource(); stopClickTrack();
      L.state = L.layers.length ? "stopped" : "empty";
      setStatus("Stopped. Loop kept — Play, Undo or Clear.");
      render();
    });
    $("loopUndo").addEventListener("click", function () {
      if (!L.layers.length) return;
      var pos = Math.floor(loopPosition()), wasPlaying = L.state === "playing";
      L.layers.pop();
      if (!L.layers.length) {
        stopSource(); stopClickTrack(); L.loopLen = 0; L.state = "empty";
        setStatus("All layers undone.");
      } else {
        if (wasPlaying) startPlayback(pos);
        setStatus("Undid last layer — " + L.layers.length + " left.");
      }
      render();
    });
    $("loopClear").addEventListener("click", function () {
      clearTimeout(L.countTimer);
      stopSource(); stopClickTrack();
      L.layers = []; L.loopLen = 0; L.overdubLayer = null; L.freeChunks = []; L.freeLen = 0;
      L.state = "empty"; setStatus("Loop cleared."); render();
    });
    $("loopVol").addEventListener("input", function () {
      ensureGain();
      L.gain.gain.value = this.value / 100;
      L.backing.gain.gain.value = this.value / 100;
    });
    $("loopSave").addEventListener("click", async function () {
      if (!L.layers.length) return;
      // Stream through the AndroidSaver bridge (Music/GuitarTuner).
      // A blob: download link crashes Android WebView's download
      // listener; FileSaver catches every failure as a status.
      var btn = this;
      try {
        btn.disabled = true;
        var wav = encodeWav(mixLayers(L.layers), ctx().sampleRate);
        var blob = new Blob([wav], { type: "audio/wav" });
        if (window.FileSaver) {
          var res = await FileSaver.saveBlob(blob, "guitar-loop.wav",
            "audio/wav", "audio", { status: setStatus });
          if (res.ok) {
            setStatus("Saved to " + res.where + " (" +
              L.layers.length + " layers mixed).");
          }
        } else {
          setStatus("Saving is not available here.");
        }
      } catch (e) {
        setStatus("Couldn't save the loop — app is fine, try again.");
      } finally { btn.disabled = !L.layers.length; }
    });
    $("backingFile").addEventListener("change", function () {
      var file = this.files && this.files[0];
      if (!file) return;
      ctx();
      file.arrayBuffer().then(function (data) { return ctx().decodeAudioData(data); })
        .then(function (buffer) {
          stopBacking();
          L.backing.buffer = buffer; L.backing.offset = 0; L.backing.name = file.name;
          $("backingBtn").disabled = false;
          setStatus("Backing loaded: " + file.name + " (" + buffer.duration.toFixed(1) + "s, loops).");
          playBacking();
        })
        .catch(function () { setStatus("Couldn't decode that file — try MP3 or WAV."); });
    });
    $("backingBtn").addEventListener("click", function () {
      if (L.backing.playing) pauseBacking(); else playBacking();
    });
    $("backingSpeed").addEventListener("input", function () {
      $("backingSpeedLabel").textContent = (+this.value / 100).toFixed(2) + "×";
      if (L.backing.source) L.backing.source.playbackRate.value = +this.value / 100;
    });
    // Progress bar at 10 Hz via transform, only while a loop is
    // active (was a 60 fps rAF + layout write forever, even idle).
    var bar = $("loopProgressFill"), lastBarAt = 0;
    (function progress(now) {
      requestAnimationFrame(progress);
      if (!bar || now - lastBarAt < 100) return;
      lastBarAt = now;
      var pct = 0;
      if (L.state === "recording" && L.loopLen) pct = L.writePos / L.loopLen * 100;
      else if (L.loopLen) pct = loopPosition() / L.loopLen * 100;
      bar.style.transform = "scaleX(" + (pct / 100).toFixed(3) + ")";
      bar.className = (L.state === "recording" || L.state === "overdub") ? "rec" : "";
    })(0);
    render();
  }

  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", init);
  else init();

  global.LooperPure = Pure;
})(typeof window !== "undefined" ? window : globalThis);
