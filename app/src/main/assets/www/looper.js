// Backing-track looper for Guitar Tuner.
//
// Multi-layer design (v0.15.2+ commit): every layer is its OWN looping
// BufferSource + gain, all anchored to one master transport start.
// Layers may have different lengths (e.g. a 1-bar rhythm under a 4-bar
// lead) and all play at the same time, each wrapping at its own length
// while staying phase-locked to the transport. Recording a new layer
// never stops or restarts the layers already playing, and the finished
// layer joins playback immediately at the correct transport phase —
// no gap, no restart (the old design mixed everything into one buffer
// and restarted playback on every overdub, which broke layering).
//
// A layer's `phase` is the transport position (samples) at which its
// sample 0 was recorded, so at transport position P it plays index
// ((P - phase) mod length). Master Play from stopped re-anchors every
// layer to phase 0 so all layers start together.
//
// Isolated module: taps the pedalboard master (post-pedals) for capture,
// plays layers straight to the destination. app.js only exposes a small
// hook (window.GuitarTunerApp) for ctx/board/tempo.
(function (global) {
  "use strict";

  var MAX_LAYERS = 32;

  /* ---------- pure loop math (unit-tested in tests/looper.test.js) ---------- */

  function loopLengthSamples(bars, beatsPerBar, bpm, sampleRate) {
    if (!(bars > 0) || !(beatsPerBar > 0) || !(bpm > 0) || !(sampleRate > 0)) return 0;
    return Math.round(bars * beatsPerBar * (60 / bpm) * sampleRate);
  }

  function layerData(layer) { return layer && layer.data ? layer.data : layer; }
  function layerAudible(layer) { return !(layer && layer.muted); }
  function layerVolume(layer) {
    return layer && typeof layer.volume === "number" ? layer.volume : 1;
  }
  function layerPhase(layer) {
    return layer && typeof layer.phase === "number" ? layer.phase : 0;
  }

  // Index into a layer of `len` samples at transport position `pos`,
  // given the layer's sample 0 was recorded at transport `phase`.
  function layerOffsetAt(pos, phase, len) {
    if (!len) return 0;
    return (((pos - phase) % len) + len) % len;
  }

  // Mixdown of all audible layers. Output length = longest audible
  // layer (or `outLen` if given); shorter layers repeat (loop) inside
  // it at their transport phase, volumes applied, soft-clipped.
  // Accepts plain Float32Arrays (legacy) or layer objects.
  function mixLayers(layers, outLen) {
    if (!layers || !layers.length) return new Float32Array(0);
    var audible = layers.filter(function (l) {
      var d = layerData(l);
      return d && d.length && layerAudible(l);
    });
    if (!audible.length) return new Float32Array(0);
    var len = outLen > 0 ? Math.floor(outLen) : 0;
    if (!len) audible.forEach(function (l) { len = Math.max(len, layerData(l).length); });
    var out = new Float32Array(len);
    audible.forEach(function (l) {
      var d = layerData(l), vol = layerVolume(l), phase = layerPhase(l);
      for (var i = 0; i < len; i++) {
        out[i] += d[layerOffsetAt(i, phase, d.length)] * vol;
      }
    });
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
    MAX_LAYERS: MAX_LAYERS,
    loopLengthSamples: loopLengthSamples,
    layerOffsetAt: layerOffsetAt,
    mixLayers: mixLayers,
    crossfadeEnds: crossfadeEnds,
    writeWrapped: writeWrapped,
    encodeWav: encodeWav
  };
  if (typeof module !== "undefined" && module.exports) { module.exports = Pure; return; }

  /* ---------- browser looper ---------- */

  var CAPTURE_SRC = `
class LoopCapture extends AudioWorkletProcessor {
  constructor(){ super(); this.buf=new Float32Array(1024); this.n=0; }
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
    layers: [],            // [{id,name,data,phase,volume,muted,source,gain}]
    nextId: 1,
    playing: false,        // master transport running
    recording: false,      // capturing a new layer (others keep playing)
    countin: false,
    transportStartCtx: 0,  // ctx time of transport sample 0
    rec: null,             // {fixedLen,buf,writePos,chunks,len,phase,startCtx}
    captureNode: null, captureReady: null,
    masterGain: null,
    countTimer: null, clickTimer: null, nextClick: 0, clickBeat: 0,
    backing: { buffer: null, source: null, gain: null, startedAt: 0, offset: 0, playing: false, name: "" }
  };

  function app() { return global.GuitarTunerApp; }
  function ctx() { return app().ensureCtx(); }
  function tempo() { return app().getTempo(); } // {bpm, beats}
  function setStatus(msg) { var el = $("loopStatus"); if (el) el.textContent = msg; }

  function transportPos() {
    if (!L.playing) return 0;
    return Math.max(0, (ctx().currentTime - L.transportStartCtx) * ctx().sampleRate);
  }
  function longestLen() {
    var m = 0;
    L.layers.forEach(function (l) { m = Math.max(m, l.data.length); });
    return m;
  }

  function ensureMaster() {
    if (!L.masterGain) {
      L.masterGain = ctx().createGain();
      L.masterGain.gain.value = $("loopVol").value / 100;
      L.masterGain.connect(ctx().destination);
      L.backing.gain = ctx().createGain();
      L.backing.gain.gain.value = $("loopVol").value / 100;
      L.backing.gain.connect(ctx().destination);
    }
    return L.masterGain;
  }

  /* ---------- per-layer playback ---------- */

  function startLayerSource(layer) {
    stopLayerSource(layer);
    ensureMaster();
    var c = ctx();
    if (!layer.gain) {
      layer.gain = c.createGain();
      layer.gain.connect(L.masterGain);
    }
    layer.gain.gain.value = layer.muted ? 0 : layer.volume;
    var buffer = c.createBuffer(1, layer.data.length, c.sampleRate);
    buffer.getChannelData(0).set(layer.data);
    var src = c.createBufferSource();
    src.buffer = buffer; src.loop = true;
    src.connect(layer.gain);
    var offset = layerOffsetAt(transportPos(), layer.phase, layer.data.length);
    src.start(0, offset / c.sampleRate);
    layer.source = src;
  }
  function stopLayerSource(layer) {
    if (layer.source) {
      try { layer.source.stop(); } catch (e) {}
      try { layer.source.disconnect(); } catch (e) {}
      layer.source = null;
    }
  }

  // Master play: re-anchor every layer to phase 0 so all lengths
  // start together, then start each at offset 0.
  function playAll() {
    if (!L.layers.length) return;
    ensureMaster();
    L.transportStartCtx = ctx().currentTime;
    L.playing = true;
    L.layers.forEach(function (l) { l.phase = 0; startLayerSource(l); });
    startClickTrack(L.transportStartCtx);
    render();
  }

  // Master stop: silence every layer, keep them all.
  function stopAll() {
    L.layers.forEach(stopLayerSource);
    L.playing = false;
    stopClickTrack();
    render();
  }

  /* ---------- capture ---------- */

  function ensureCapture() {
    if (L.captureReady) return L.captureReady;
    var board = app().ensureBoard(), c = ctx();
    L.captureReady = new Promise(function (resolve) {
      function scriptFallback() {
        var node = c.createScriptProcessor(2048, 1, 1);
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
    if (!L.recording || !L.rec) return;
    var rec = L.rec;
    if (rec.fixedLen > 0) {
      var room = rec.fixedLen - rec.writePos;
      var take = chunk.subarray(0, Math.min(room, chunk.length));
      rec.buf.set(take, rec.writePos);
      rec.writePos += take.length;
      if (rec.writePos >= rec.fixedLen) finishLayer();
    } else {
      rec.chunks.push(chunk); rec.len += chunk.length;
      if (rec.len > ctx().sampleRate * 120) finishLayer(); // 2 min cap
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

  function startClickTrack(fromCtxTime) {
    stopClickTrack();
    if (!$("loopClick").checked || !longestLen()) return;
    var t = tempo(), beatDur = 60 / t.bpm;
    L.nextClick = fromCtxTime; L.clickBeat = 0;
    L.clickTimer = setInterval(function () {
      while (L.nextClick < ctx().currentTime + 0.15) {
        if (L.nextClick >= ctx().currentTime - 0.05) {
          click(Math.max(L.nextClick, ctx().currentTime), L.clickBeat % t.beats === 0);
        }
        L.nextClick += beatDur; L.clickBeat++;
      }
    }, 40);
  }
  function stopClickTrack() {
    if (L.clickTimer) clearInterval(L.clickTimer);
    L.clickTimer = null;
  }

  /* ---------- recording a layer ---------- */

  function startLayerRecording() {
    if (L.layers.length >= MAX_LAYERS) {
      setStatus("Layer limit reached (" + MAX_LAYERS + ") — delete or clear a layer first.");
      return;
    }
    ensureCapture().then(function () {
      var bars = +$("loopBars").value, t = tempo(), c = ctx();
      // If nothing is playing yet, the transport starts with this
      // layer: anchor it so sample 0 is transport 0.
      if (!L.playing) {
        L.transportStartCtx = c.currentTime;
        L.playing = true;
        L.layers.forEach(function (l) { l.phase = 0; startLayerSource(l); });
      }
      L.rec = {
        fixedLen: bars > 0 ? loopLengthSamples(bars, t.beats, t.bpm, c.sampleRate) : 0,
        buf: null, writePos: 0, chunks: [], len: 0,
        phase: Math.floor(transportPos()), startCtx: c.currentTime
      };
      if (L.rec.fixedLen > 0) L.rec.buf = new Float32Array(L.rec.fixedLen);
      L.recording = true;
      if (bars > 0) {
        setStatus("Recording layer " + (L.layers.length + 1) + " — " + bars +
          (bars === 1 ? " bar" : " bars") + " @ " + t.bpm + " BPM" +
          (L.layers.length ? ", other layers keep playing…" : "…"));
      } else {
        setStatus("Recording layer " + (L.layers.length + 1) +
          " (free length) — tap Finish layer on the downbeat." +
          (L.layers.length ? " Other layers keep playing." : ""));
      }
      render();
    });
  }

  function finishLayer() {
    if (!L.rec) return;
    var rec = L.rec, data;
    L.rec = null; L.recording = false;
    if (rec.fixedLen > 0) {
      data = rec.buf;
    } else {
      data = new Float32Array(rec.len);
      var off = 0;
      rec.chunks.forEach(function (ch) { data.set(ch, off); off += ch.length; });
      if (data.length < ctx().sampleRate * 0.25) {
        setStatus("Layer too short — record at least a beat or two.");
        if (!L.layers.length) { L.playing = false; }
        render(); return;
      }
      crossfadeEnds(data, 256);
    }
    var layer = {
      id: L.nextId++, name: "Layer",
      data: data, phase: rec.phase, volume: 1, muted: false,
      source: null, gain: null
    };
    layer.name = "Layer " + (L.layers.length + 1);
    L.layers.push(layer);
    // Join playback NOW at the correct transport phase. Every other
    // layer keeps playing untouched — no restart, no gap.
    if (L.playing) startLayerSource(layer);
    setStatus("Layer " + L.layers.length + " looping (" +
      (data.length / ctx().sampleRate).toFixed(1) + "s) with " +
      (L.layers.length - 1) + " other" + (L.layers.length === 2 ? "" : "s") +
      " — record another, any length.");
    render();
  }

  function cancelRecording() {
    L.rec = null; L.recording = false;
    if (!L.layers.length) L.playing = false;
    setStatus("Recording cancelled. Layers kept.");
    render();
  }

  function countInThenRecord() {
    var t = tempo(), beatDur = 60 / t.bpm, start = ctx().currentTime + 0.08;
    for (var i = 0; i < t.beats; i++) click(start + i * beatDur, i === 0);
    L.countin = true;
    setStatus("Count-in… " + t.beats + " beats @ " + t.bpm + " BPM");
    render();
    L.countTimer = setTimeout(function () {
      L.countin = false;
      startLayerRecording();
    }, t.beats * beatDur * 1000);
  }

  /* ---------- layer list UI ---------- */

  function renderLayerList() {
    var list = $("loopLayerList");
    if (!list) return;
    list.innerHTML = "";
    L.layers.forEach(function (layer, idx) {
      var row = document.createElement("div");
      row.className = "loopLayerRow" + (layer.muted ? " muted" : "");

      var name = document.createElement("span");
      name.className = "loopLayerName";
      name.textContent = (idx + 1) + ". " + layer.name + " · " +
        (layer.data.length / ctx().sampleRate).toFixed(1) + "s";
      row.appendChild(name);

      var vol = document.createElement("input");
      vol.type = "range"; vol.min = "0"; vol.max = "100";
      vol.value = String(Math.round(layer.volume * 100));
      vol.setAttribute("aria-label", layer.name + " volume");
      vol.addEventListener("input", function () {
        layer.volume = this.value / 100;
        if (layer.gain && !layer.muted) layer.gain.gain.value = layer.volume;
      });
      row.appendChild(vol);

      var mute = document.createElement("button");
      mute.type = "button";
      mute.textContent = layer.muted ? "🔇" : "🔊";
      mute.title = layer.muted ? "Unmute layer" : "Mute layer";
      mute.setAttribute("aria-label", mute.title + " " + (idx + 1));
      mute.setAttribute("aria-pressed", String(layer.muted));
      mute.addEventListener("click", function () {
        layer.muted = !layer.muted;
        if (layer.gain) layer.gain.gain.value = layer.muted ? 0 : layer.volume;
        render();
      });
      row.appendChild(mute);

      var del = document.createElement("button");
      del.type = "button"; del.textContent = "✕";
      del.title = "Delete layer";
      del.setAttribute("aria-label", "Delete layer " + (idx + 1));
      del.addEventListener("click", function () {
        stopLayerSource(layer);
        L.layers = L.layers.filter(function (l) { return l !== layer; });
        if (!L.layers.length && !L.recording) { L.playing = false; stopClickTrack(); }
        setStatus("Deleted " + layer.name + " — " + L.layers.length + " left.");
        render();
      });
      row.appendChild(del);
      list.appendChild(row);
    });
  }

  function render() {
    var btn = $("loopBtn");
    if (!btn) return;
    if (L.countin) btn.textContent = "✕ Cancel count-in";
    else if (L.recording) btn.textContent = "▶ Finish layer";
    else if (!L.layers.length) btn.textContent = "● Record loop";
    else if (L.playing) btn.textContent = "● Record new layer";
    else btn.textContent = "▶ Play all layers";
    btn.classList.toggle("loopRec", L.recording || L.countin);
    $("loopUndo").disabled = !L.layers.length || L.recording;
    $("loopClear").disabled = !L.layers.length && !L.recording;
    $("loopStop").disabled = !L.playing && !L.recording;
    $("loopSave").disabled = !L.layers.length;
    var secs = longestLen() && app() ? longestLen() / ctx().sampleRate : 0;
    $("loopLayers").textContent = L.layers.length
      ? L.layers.length + (L.layers.length === 1 ? " layer" : " layers") +
        " playing together · longest " + secs.toFixed(1) + "s" +
        (L.playing ? "" : " · stopped")
      : "No loop yet";
    renderLayerList();
  }

  /* ---------- backing track file ---------- */

  function stopBacking() {
    if (L.backing.source) { try { L.backing.source.stop(); } catch (e) {} L.backing.source.disconnect(); L.backing.source = null; }
    L.backing.playing = false;
    $("backingBtn").textContent = "▶ Backing";
  }
  function playBacking() {
    if (!L.backing.buffer) return;
    ensureMaster(); stopBacking();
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
      if (L.countin) {
        clearTimeout(L.countTimer); L.countin = false;
        setStatus("Count-in cancelled."); render();
      } else if (L.recording) finishLayer();
      else if (L.layers.length && !L.playing) {
        playAll();
        setStatus("Playing all " + L.layers.length + " layers together.");
      } else if ($("loopCountIn").checked && !L.layers.length) countInThenRecord();
      else startLayerRecording();
    });
    $("loopStop").addEventListener("click", function () {
      if (L.recording) cancelRecording();
      stopAll();
      setStatus(L.layers.length
        ? "Stopped. All " + L.layers.length + " layers kept — Play all, record more, or Clear."
        : "Stopped.");
      render();
    });
    $("loopUndo").addEventListener("click", function () {
      if (!L.layers.length) return;
      var layer = L.layers.pop();
      stopLayerSource(layer);
      if (!L.layers.length && !L.recording) { L.playing = false; stopClickTrack(); }
      setStatus("Undid " + layer.name + " — " + L.layers.length + " left.");
      render();
    });
    $("loopClear").addEventListener("click", function () {
      clearTimeout(L.countTimer); L.countin = false;
      L.rec = null; L.recording = false;
      stopAll();
      L.layers = [];
      setStatus("All layers cleared.");
      render();
    });
    $("loopVol").addEventListener("input", function () {
      ensureMaster();
      L.masterGain.gain.value = this.value / 100;
      L.backing.gain.gain.value = this.value / 100;
    });
    $("loopSave").addEventListener("click", async function () {
      if (!L.layers.length) return;
      var btn = this;
      try {
        btn.disabled = true;
        var wav = encodeWav(mixLayers(L.layers), ctx().sampleRate);
        var blob = new Blob([wav], { type: "audio/wav" });
        if (window.FileSaver) {
          var res = await FileSaver.saveBlob(blob, "guitar-loop.wav",
            "audio/wav", "audio", { status: setStatus });
          if (res.ok) {
            setStatus("Saved to " + res.where + " (" + L.layers.length +
              " layers mixed, shorter layers looped inside).");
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
    // Progress bar at 10 Hz via transform, only while active.
    var bar = $("loopProgressFill"), lastBarAt = 0;
    (function progress(now) {
      requestAnimationFrame(progress);
      if (!bar || now - lastBarAt < 100) return;
      lastBarAt = now;
      var pct = 0;
      if (L.recording && L.rec && L.rec.fixedLen) pct = L.rec.writePos / L.rec.fixedLen * 100;
      else if (L.playing && longestLen()) pct = (transportPos() % longestLen()) / longestLen() * 100;
      bar.style.transform = "scaleX(" + (pct / 100).toFixed(3) + ")";
      bar.className = L.recording ? "rec" : "";
    })(0);
    render();
  }

  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", init);
  else init();

  global.LooperPure = Pure;
})(typeof window !== "undefined" ? window : globalThis);
