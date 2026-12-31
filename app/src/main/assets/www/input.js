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

  // Category of an attempt, for NotAllowed handling below.
  function attemptKind(c) {
    if (c.audio === true) return "bare";
    var d = c.audio && c.audio.deviceId;
    if (d && d.exact) return "exact";
    if (d && d.ideal) return "ideal";
    return "default";
  }

  // Try attempts until one opens. Resolves {stream, attempt, fellBack,
  // deviceBlocked}; rejects with the last error only if all fail.
  //
  // NotAllowedError is NOT always a permission denial: Android
  // WebView can return it for one specific (USB/digital) deviceId
  // while the default input opens fine and Microphone permission is
  // already allowed (Caitlyn, v0.13.3: "Microphone is allowed in
  // permissions, audio 1 input is being blocked"). Stopping after
  // the first NotAllowed (v0.13.3) therefore blocked the fallback
  // that would have worked. Now a device-specific NotAllowed skips
  // to the next category -- exact -> ideal (closest match to input
  // 1) -> default -> bare -- trying each category at most once, so
  // a genuine permission denial still cannot re-prompt in a loop
  // (max 4 asks, one per category), and permission steps are only
  // shown when the default input is denied too.
  async function openInput(mediaDevices, deviceId) {
    var attempts = buildAttempts(deviceId), lastErr = null;
    var deviceBlocked = false;
    for (var i = 0; i < attempts.length; i++) {
      try {
        var stream = await mediaDevices.getUserMedia(attempts[i]);
        return { stream: stream, attempt: i, fellBack: i > 0,
                 deviceBlocked: deviceBlocked };
      } catch (e) {
        lastErr = e;
        if (e && (e.name === "NotAllowedError" || e.name === "SecurityError")) {
          var kind = attemptKind(attempts[i]);
          if (kind === "exact" || kind === "ideal") deviceBlocked = true;
          // Skip remaining attempts of this category; try the next
          // category once. No next category = truly denied.
          var next = -1;
          for (var j = i + 1; j < attempts.length; j++) {
            if (attemptKind(attempts[j]) !== kind) { next = j; break; }
          }
          if (next < 0) break;
          i = next - 1;
        }
      }
    }
    if (lastErr) lastErr.deviceBlocked = deviceBlocked;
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
