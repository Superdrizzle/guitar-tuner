// Audio input selection logic (pure + mockable; used by app.js).
// v0.13.2 fix: "Audio input 1" could silently die —
//  * enumerateDevices() before permission returns empty deviceIds, so
//    every "Audio input N" option had value "" (same as Default) and
//    selecting it fired no change / opened the wrong device.
//  * Chrome/WebView pseudo-devices ("default"/"communications") were
//    listed as real inputs; {deviceId:{exact:"default"}} can throw
//    OverconstrainedError in Android WebView.
//  * A stale exact deviceId (USB interface re-enumerated with a new id)
//    threw OverconstrainedError and start() gave up with no stream.
// Fix: normalize the device list, default to the first real input
// (Audio input 1), and open with a fallback chain that keeps the
// chosen device as long as possible before degrading gracefully.
(function (global) {
  "use strict";

  var PSEUDO = { "": 1, "default": 1, "communications": 1 };

  // Real, selectable audio inputs only, de-duplicated, order preserved
  // (first entry = "Audio input 1", the most-used input).
  function normalizeInputs(devices) {
    var seen = {}, out = [];
    (devices || []).forEach(function (d) {
      if (!d || d.kind !== "audioinput") return;
      var id = d.deviceId || "";
      if (PSEUDO[id] || seen[id]) return;
      seen[id] = 1;
      out.push({ deviceId: id, label: d.label || ("Audio input " + (out.length + 1)) });
    });
    return out;
  }

  // Which option should be selected after a refresh: keep the user's
  // pick if it still exists, otherwise Audio input 1 (first real
  // input), otherwise Default ("").
  function pickSelection(inputs, current) {
    if (current && inputs.some(function (d) { return d.deviceId === current; })) return current;
    return inputs.length ? inputs[0].deviceId : "";
  }

  var PROCESSING_OFF = {
    echoCancellation: false, noiseSuppression: false, autoGainControl: false
  };
  function withProcessing(extra) {
    var a = {}, k;
    for (k in PROCESSING_OFF) a[k] = PROCESSING_OFF[k];
    for (k in extra) a[k] = extra[k];
    return a;
  }

  // Ordered getUserMedia attempts for a chosen deviceId ("" = default).
  // Lag settings (mono + latency ideal 0, processing off) are requested
  // first and only dropped if the device rejects them.
  function buildAttempts(deviceId) {
    var attempts = [];
    if (deviceId && !PSEUDO[deviceId]) {
      attempts.push({ audio: withProcessing({
        deviceId: { exact: deviceId },
        channelCount: { ideal: 1 }, latency: { ideal: 0 } }) });
      // Same device, no channel/latency demands (some USB interfaces
      // reject mono/zero-latency requests outright).
      attempts.push({ audio: withProcessing({ deviceId: { exact: deviceId } }) });
      // Stale id: let the browser pick the closest match.
      attempts.push({ audio: withProcessing({
        deviceId: { ideal: deviceId },
        channelCount: { ideal: 1 }, latency: { ideal: 0 } }) });
    }
    attempts.push({ audio: withProcessing({
      channelCount: { ideal: 1 }, latency: { ideal: 0 } }) });
    attempts.push({ audio: withProcessing({}) });
    attempts.push({ audio: true });
    return attempts;
  }

  // Try each attempt until one opens. Resolves {stream, attempt,
  // fellBack}; rejects with the last error only if every attempt fails.
  async function openInput(mediaDevices, deviceId) {
    var attempts = buildAttempts(deviceId), lastErr = null;
    for (var i = 0; i < attempts.length; i++) {
      try {
        var stream = await mediaDevices.getUserMedia(attempts[i]);
        return { stream: stream, attempt: i, fellBack: i > 0 };
      } catch (e) {
        lastErr = e;
        // Permission denied will not change between attempts: stop
        // after ONE ask instead of re-prompting for every fallback
        // (repeated WebView permission requests get auto-denied).
        if (e && (e.name === "NotAllowedError" || e.name === "SecurityError")) break;
      }
    }
    throw lastErr || new Error("getUserMedia unavailable");
  }

  var api = {
    normalizeInputs: normalizeInputs,
    pickSelection: pickSelection,
    buildAttempts: buildAttempts,
    openInput: openInput
  };
  global.AudioInputLogic = api;
  if (typeof module !== "undefined" && module.exports) module.exports = api;
})(typeof window !== "undefined" ? window : globalThis);
