// Simulated guitar pedalboard for digital input (Web Audio).
// Chain: input -> compressor -> overdrive -> distortion -> chorus -> delay -> master -> out
// Each pedal is a dry/wet pair so bypass is clean. Monitor is off by default:
// turn it on with headphones / digital input to avoid feedback.
(function (global) {
  "use strict";

  function driveCurve(amount, soft) {
    var n = 1024, curve = new Float32Array(n), k = amount * (soft ? 18 : 60);
    for (var i = 0; i < n; i++) {
      var x = (i / (n - 1)) * 2 - 1;
      curve[i] = soft ? Math.tanh(k * x) / Math.tanh(k)
                      : Math.max(-1, Math.min(1, x * (1 + k * 0.14)));
    }
    return curve;
  }

  function makePedal(ctx, build) {
    var input = ctx.createGain(), output = ctx.createGain();
    var dry = ctx.createGain(), wet = ctx.createGain();
    dry.gain.value = 1; wet.gain.value = 0;
    input.connect(dry); dry.connect(output);
    var wetIn = ctx.createGain(), wetOut = ctx.createGain();
    input.connect(wetIn); wetOut.connect(wet); wet.connect(output);
    var api = build(ctx, wetIn, wetOut) || {};
    api.input = input; api.output = output;
    api.setOn = function (on) {
      var t = ctx.currentTime;
      wet.gain.setTargetAtTime(on ? 1 : 0, t, 0.02);
      dry.gain.setTargetAtTime(on ? 0 : 1, t, 0.02);
    };
    return api;
  }

  function Pedalboard(ctx) {
    this.ctx = ctx;
    this.input = ctx.createGain();
    this.master = ctx.createGain();
    this.master.gain.value = 0.9;
    this.monitorGain = ctx.createGain();
    this.monitorGain.gain.value = 0;
    this.master.connect(this.monitorGain);
    // Recorder tap: takes capture the pedal sound, not just the dry input.
    this.recordDestination = ctx.createMediaStreamDestination();
    this.master.connect(this.recordDestination);
    this.monitorGain.connect(ctx.destination);

    var self = this;
    this.pedals = {
      compressor: makePedal(ctx, function (ctx, i, o) {
        var c = ctx.createDynamicsCompressor();
        c.threshold.value = -24; c.ratio.value = 4; c.attack.value = 0.003; c.release.value = 0.24;
        var makeup = ctx.createGain(); makeup.gain.value = 1.4;
        i.connect(c); c.connect(makeup); makeup.connect(o);
        return { setAmount: function (v) { // 0..1
          c.threshold.value = -8 - v * 32; c.ratio.value = 1.5 + v * 10;
          makeup.gain.value = 1 + v * 0.9;
        }};
      }),
      overdrive: makePedal(ctx, function (ctx, i, o) {
        var pre = ctx.createBiquadFilter(); pre.type = "highpass"; pre.frequency.value = 120;
        var shaper = ctx.createWaveShaper(); shaper.curve = driveCurve(0.45, true);
        shaper.oversample = "4x";
        var tone = ctx.createBiquadFilter(); tone.type = "lowpass"; tone.frequency.value = 3800;
        var level = ctx.createGain(); level.gain.value = 0.8;
        i.connect(pre); pre.connect(shaper); shaper.connect(tone); tone.connect(level); level.connect(o);
        return { setAmount: function (v) {
          shaper.curve = driveCurve(0.08 + v * 0.85, true);
          tone.frequency.value = 2400 + v * 2600;
        }};
      }),
      distortion: makePedal(ctx, function (ctx, i, o) {
        var shaper = ctx.createWaveShaper(); shaper.curve = driveCurve(0.55, false);
        shaper.oversample = "4x";
        var tone = ctx.createBiquadFilter(); tone.type = "lowpass"; tone.frequency.value = 5200;
        var level = ctx.createGain(); level.gain.value = 0.55;
        i.connect(shaper); shaper.connect(tone); tone.connect(level); level.connect(o);
        return { setAmount: function (v) {
          shaper.curve = driveCurve(0.1 + v * 0.9, false);
          level.gain.value = 0.7 - v * 0.3;
        }};
      }),
      chorus: makePedal(ctx, function (ctx, i, o) {
        var dry = ctx.createGain(); dry.gain.value = 0.7;
        var delay = ctx.createDelay(0.06); delay.delayTime.value = 0.022;
        var lfo = ctx.createOscillator(); lfo.frequency.value = 0.8;
        var depth = ctx.createGain(); depth.gain.value = 0.004;
        var wet = ctx.createGain(); wet.gain.value = 0.55;
        lfo.connect(depth); depth.connect(delay.delayTime); lfo.start();
        i.connect(dry); dry.connect(o);
        i.connect(delay); delay.connect(wet); wet.connect(o);
        return { setAmount: function (v) { // rate + depth
          lfo.frequency.value = 0.25 + v * 2.4;
          depth.gain.value = 0.0015 + v * 0.006;
          wet.gain.value = 0.35 + v * 0.4;
        }};
      }),
      delay: makePedal(ctx, function (ctx, i, o) {
        var dry = ctx.createGain(); dry.gain.value = 1;
        var delay = ctx.createDelay(1.2); delay.delayTime.value = 0.34;
        var feedback = ctx.createGain(); feedback.gain.value = 0.36;
        var damp = ctx.createBiquadFilter(); damp.type = "lowpass"; damp.frequency.value = 3200;
        var wet = ctx.createGain(); wet.gain.value = 0.4;
        i.connect(dry); dry.connect(o);
        i.connect(delay); delay.connect(damp); damp.connect(feedback); feedback.connect(delay);
        delay.connect(wet); wet.connect(o);
        return { setAmount: function (v) { // mix + feedback
          wet.gain.value = 0.15 + v * 0.55;
          feedback.gain.value = 0.15 + v * 0.5;
        }, setTime: function (seconds) { delay.delayTime.value = seconds; } };
      })
    };

    var order = ["compressor", "overdrive", "distortion", "chorus", "delay"];
    var node = this.input;
    order.forEach(function (name) {
      node.connect(self.pedals[name].input);
      node = self.pedals[name].output;
    });
    node.connect(this.master);
  }

  Pedalboard.prototype.setMonitor = function (on) {
    this.monitorGain.gain.setTargetAtTime(on ? 1 : 0, this.ctx.currentTime, 0.03);
  };
  Pedalboard.prototype.setMaster = function (v) { this.master.gain.value = v; };

  global.Pedalboard = Pedalboard;
  if (typeof module !== "undefined" && module.exports) module.exports = Pedalboard;
})(typeof window !== "undefined" ? window : globalThis);
