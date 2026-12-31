// Pedal presets: factory style presets + saveable user presets.
// Pure logic (no DOM) so it is unit-tested in Node; app.js owns the UI,
// localStorage persistence calls and applying a preset to the pedalboard.
//
// A preset captures EVERY pedal: on/off, amount, extra params
// (wah park position, EQ bass/mid/treble, delay time), the cabinet
// choice (pedals.cab.type) and master volume. Factory presets are
// read-only in the UI; saving one creates a user copy.
//
// Style presets are original recipes inspired by well-known rigs —
// no artist endorsement. See docs/PRESETS.md for each recipe, the
// research behind it and honest limitations.
(function (global) {
  "use strict";
  if (typeof Rig === "undefined" && typeof require !== "undefined") {
    try { global.Rig = require("./rig.js"); } catch (e) {}
  }

  var PEDAL_KEYS = ["gate", "compressor", "wah", "overdrive", "distortion",
    "fuzz", "vibe", "eq", "harmonizer", "synth", "chorus", "delay",
    "reverb", "cab"];
  var CAB_TYPES = ["twin", "ac30", "greenback", "champ", "slant",
    "orange412", "tweed410", "britstack", "recto412", "evh412",
    "friedman412", "hiwatt412", "deluxe112", "bogner212", "metalstack", "bass810"];
  // Extra per-pedal params beyond on/amount, with defaults (0..1).
  var PEDAL_PARAMS = {
    wah: { park: 0.5 },
    eq: { bass: 0.5, mid: 0.5, treble: 0.5 },
    delay: { time: 0.55 }
  };
  var DEFAULT_AMOUNTS = {
    gate: 0.4, compressor: 0.45, wah: 0.55, overdrive: 0.45,
    distortion: 0.55, fuzz: 0.6, vibe: 0.45, eq: 0.8, harmonizer: 0.71,
    synth: 0.5, chorus: 0.45, delay: 0.45, reverb: 0.5, cab: 0.6
  };
  var DEFAULT_ICON = "overdrive";
  var STORAGE_KEY = "guitar-tuner-user-presets-v1";
  var EXPORT_APP = "guitar-tuner-presets";

  function clamp01(v, fallback) {
    v = Number(v);
    if (!isFinite(v)) return fallback;
    return v < 0 ? 0 : v > 1 ? 1 : v;
  }

  // Fill a partial preset out to the full canonical shape, clamping
  // every value. Unknown pedals/params are dropped, never trusted.
  function normalizePreset(input) {
    input = input || {};
    var src = input.pedals || {};
    var pedals = {};
    PEDAL_KEYS.forEach(function (key) {
      var p = src[key] || {};
      var out = {
        on: !!p.on,
        amount: clamp01(p.amount, DEFAULT_AMOUNTS[key])
      };
      var params = PEDAL_PARAMS[key];
      if (params) {
        out.params = {};
        Object.keys(params).forEach(function (name) {
          var v = p.params ? p.params[name] : p[name];
          out.params[name] = clamp01(v, params[name]);
        });
      }
      if (key === "cab") {
        out.type = CAB_TYPES.indexOf(p.type) >= 0 ? p.type : "greenback";
      }
      pedals[key] = out;
    });
    var icon = PEDAL_KEYS.indexOf(input.icon) >= 0 ? input.icon : null;
    if (!icon) { // legacy preset: first switched-on pedal, else default
      icon = PEDAL_KEYS.find(function (k) { return pedals[k].on && k !== "cab"; })
        || DEFAULT_ICON;
    }
    var RigRef = (typeof Rig !== "undefined") ? Rig : null;
    return {
      rig: RigRef ? RigRef.normalizeRig(input.rig) : (input.rig || null),
      tags: Array.isArray(input.tags) ? input.tags.filter(function(t){return typeof t==="string";}).slice(0,8) : [],
      favorite: !!input.favorite,
      scenes: RigRef ? RigRef.normalizeScenes(input.scenes) : [],
      icon: icon,
      id: typeof input.id === "string" && input.id ? input.id : null,
      name: (typeof input.name === "string" && input.name.trim())
        ? input.name.trim().slice(0, 60) : "Untitled preset",
      description: typeof input.description === "string"
        ? input.description.slice(0, 300) : "",
      factory: !!input.factory,
      master: clamp01(input.master, 0.8),
      pedals: pedals
    };
  }

  // Compact factory definition helper: only listed pedals are on.
  function factory(id, name, description, master, on, icon, rig, tags) {
    var pedals = {};
    Object.keys(on).forEach(function (key) {
      var spec = on[key];
      pedals[key] = { on: true, amount: spec.amount, params: spec.params, type: spec.type };
    });
    // Ready-to-stomp settings for pedals that stay off in the preset
    // (e.g. harmonizer parked at +12 for a Whammy-style octave solo).
    return normalizePreset({
      id: "factory-" + id, name: name, description: description,
      factory: true, master: master, pedals: pedals, icon: icon, rig: rig, tags: tags
    });
  }
  function ready(preset, key, amount, params) {
    preset.pedals[key].on = false;
    preset.pedals[key].amount = amount;
    if (params) preset.pedals[key].params = params;
    return preset;
  }

  var FACTORY_PRESETS = [
    factory("vintage-strat", "Vintage Strat",
      "Glassy single-coil clean with edge-of-breakup grit and springy room. Neck or neck+middle pickup; roll guitar volume down to clean up.",
      0.95, {
        compressor: { amount: 0.35 },
        overdrive: { amount: 0.28 },
        eq: { amount: 0.8, params: { bass: 0.48, mid: 0.55, treble: 0.62 } },
        reverb: { amount: 0.38 },
        cab: { amount: 0.62, type: "twin" }
      }),
    ready(factory("jimi-strat", "Jimi-Style Strat",
      "Fuzz into Uni-Vibe throb into a cranked Marshall stack, wah sweeping with your pick attack. Neck pickup, tune down a half step (Eb); guitar volume 7 = glassy clean, 10 = roar. Stomp Harmonizer (+12, ready) for Octavia-style octave solos.",
      0.5, {
        wah: { amount: 0.78, params: { park: 0.42 } },
        fuzz: { amount: 0.82 },
        vibe: { amount: 0.48 },
        eq: { amount: 0.85, params: { bass: 0.55, mid: 0.68, treble: 0.58 } },
        reverb: { amount: 0.3 },
        cab: { amount: 0.58, type: "greenback" }
      }), "harmonizer", 1.0),
    factory("classic-rock-les-paul", "Classic Rock Les Paul",
      "Humbucker crunch: warm overdrive, forward mids, Marshall 4x12 thump, a touch of echo. Bridge pickup; volume knob rides clean-to-crunch.",
      0.65, {
        compressor: { amount: 0.25 },
        overdrive: { amount: 0.55 },
        eq: { amount: 0.85, params: { bass: 0.56, mid: 0.66, treble: 0.55 } },
        delay: { amount: 0.22, params: { time: 0.5 } },
        reverb: { amount: 0.3 },
        cab: { amount: 0.55, type: "greenback" }
      }),
    factory("purple-rain", "Purple Rain",
      "The clean verse tone: wide slow chorus, short echo and hall wash over a clean Twin. Neck+middle pickup, open strings ringing. For the solo, load Purple Rain Solo.",
      0.95, {
        compressor: { amount: 0.4 },
        eq: { amount: 0.8, params: { bass: 0.47, mid: 0.58, treble: 0.52 } },
        chorus: { amount: 0.42 },
        delay: { amount: 0.38, params: { time: 0.58 } },
        reverb: { amount: 0.48 },
        cab: { amount: 0.6, type: "twin" }
      }),
    factory("purple-rain-solo", "Purple Rain Solo",
      "The solo tone: singing DS-1-style distortion, parked wah honk, flanger-ish swirl, echo into a big 4x12. Bridge pickup; start soft, open up for the final bends.",
      0.45, {
        compressor: { amount: 0.35 },
        wah: { amount: 0.15, params: { park: 0.5 } },
        distortion: { amount: 0.52 },
        vibe: { amount: 0.3 },
        eq: { amount: 0.85, params: { bass: 0.5, mid: 0.65, treble: 0.55 } },
        delay: { amount: 0.35, params: { time: 0.58 } },
        reverb: { amount: 0.42 },
        cab: { amount: 0.55, type: "slant" }
      }),
    factory("grunge", "Grunge",
      "DS-1-style distortion into deep Small Clone chorus, scooped mids, Marshall 4x12. Verse trick: stomp Distortion off and leave Chorus on for the watery clean, then slam it back for the chorus.",
      0.5, {
        distortion: { amount: 0.78 },
        eq: { amount: 0.85, params: { bass: 0.58, mid: 0.38, treble: 0.6 } },
        chorus: { amount: 0.55 },
        reverb: { amount: 0.18 },
        cab: { amount: 0.62, type: "greenback" }
      }),
    factory("acoustic", "Acoustic",
      "Full-range acoustic: gentle compression, presence EQ, room reverb and NO cabinet (cab off on purpose, so piezo/mic keeps its top end). Works on microphone input too.",
      1.0, {
        compressor: { amount: 0.5 },
        eq: { amount: 0.9, params: { bass: 0.44, mid: 0.52, treble: 0.66 } },
        chorus: { amount: 0.15 },
        reverb: { amount: 0.42 }
      }),
    factory("john-mayer", "John Mayer Style",
      "Big clean headroom, compressor glue, Tube Screamer-style low drive with mid push, subtle analog echo and springy reverb. Neck pickup; dynamics come from your picking hand.",
      0.95, {
        compressor: { amount: 0.45 },
        overdrive: { amount: 0.22 },
        eq: { amount: 0.85, params: { bass: 0.52, mid: 0.64, treble: 0.54 } },
        delay: { amount: 0.3, params: { time: 0.57 } },
        reverb: { amount: 0.36 },
        cab: { amount: 0.58, type: "twin" }
      }),
    ready(factory("rage", "Rage Against the Machine Style",
      "Tight, dry, mid-heavy JCM800 crunch — gain controlled, not maxed — with the wah parked half-cocked as a static filter. Drop D for the riffs; stomp Harmonizer (+12, ready) for Whammy-style octave-up solos. Kill-switch stutters come from your pickup toggle.",
      0.62, {
        gate: { amount: 0.45 },
        wah: { amount: 0.12, params: { park: 0.62 } },
        distortion: { amount: 0.62 },
        eq: { amount: 0.9, params: { bass: 0.4, mid: 0.7, treble: 0.56 } },
        delay: { amount: 0.18, params: { time: 0.42 } },
        cab: { amount: 0.55, type: "slant" }
      }), "harmonizer", 1.0),
    ready(factory("tool", "Tool Style",
      "Thick mid-heavy saturation (overdrive stacked into distortion, like the Diezel + Marshall blend), dark 4x12, slow flanger-ish swirl and 430 ms echo. Drop D, bridge humbucker; wah is ready to stomp for filter sweeps.",
      0.42, {
        gate: { amount: 0.4 },
        compressor: { amount: 0.2 },
        overdrive: { amount: 0.38 },
        distortion: { amount: 0.58 },
        vibe: { amount: 0.25 },
        eq: { amount: 0.7, params: { bass: 0.62, mid: 0.78, treble: 0.52 } },
        delay: { amount: 0.34, params: { time: 0.62 } },
        reverb: { amount: 0.22 },
        cab: { amount: 0.5, type: "slant" }
      }), "wah", 0.3, { park: 0.5 })
  ];

  // v0.16.0 amp-head factory presets (rig layer)
  function ampRig(type,gain,extra){ var r={amp:{on:true,type:type,gain:gain}}; if(extra)Object.keys(extra).forEach(function(k){r[k]=extra[k];}); return r; }
  FACTORY_PRESETS.push(
    factory("amp-clean","Amp: American Clean","Clean amp head into Twin cab, springy room.",0.9,
      {compressor:{amount:0.35},reverb:{amount:0.35},cab:{amount:0.6,type:"twin"}},"compressor",ampRig("clean",0.35),["amp","clean"]),
    factory("amp-tweed","Amp: Tweed Breakup","Tweed head pushed to breakup, volume-knob cleans.",0.8,
      {reverb:{amount:0.25},cab:{amount:0.55,type:"tweed410"}},"overdrive",ampRig("tweed",0.62),["amp","blues"]),
    factory("amp-chime","Amp: British Chime","Chime head + AC30 cab, jangle and edge.",0.85,
      {chorus:{amount:0.2},reverb:{amount:0.3},cab:{amount:0.62,type:"ac30"}},"chorus",ampRig("chime",0.5),["amp","clean"]),
    factory("amp-crunch","Amp: British Crunch","Crunch head into Greenback 4x12.",0.75,
      {delay:{amount:0.2,params:{time:0.5}},cab:{amount:0.55,type:"greenback"}},"overdrive",ampRig("crunch",0.58),["amp","rock"]),
    factory("amp-metal","Amp: Modern Metal","High-gain head, gate tight, Recto cab, transpose ready.",0.5,
      {gate:{amount:0.55},eq:{amount:0.85,params:{bass:0.58,mid:0.4,treble:0.6}},cab:{amount:0.55,type:"recto412"}},"distortion",ampRig("highgain",0.72),["amp","metal"]),
    factory("amp-orange","Amp: Orange Doom","Orange-style head, thick fuzz bark, slow riffing.",0.5,
      {fuzz:{amount:0.3},reverb:{amount:0.3},cab:{amount:0.5,type:"orange412"}},"fuzz",ampRig("orange",0.65),["amp","doom"]),
    factory("amp-smooth","Amp: Boutique Smooth","Smooth singing lead, delay wash.",0.8,
      {compressor:{amount:0.3},delay:{amount:0.32,params:{time:0.58}},reverb:{amount:0.35},cab:{amount:0.55,type:"bogner212"}},"overdrive",ampRig("dumble",0.55),["amp","lead"]),
    factory("bass-clean","Bass: Clean Funk","Bass amp + 8x10 cab, compressor snap. Bass guitar.",0.9,
      {gate:{amount:0.3},compressor:{amount:0.55},eq:{amount:0.85,params:{bass:0.62,mid:0.55,treble:0.58}},cab:{amount:0.6,type:"bass810"}},"compressor",ampRig("bass",0.4),["bass","clean"]),
    factory("bass-drive","Bass: Driven Rock","Driven bass, mid growl, 8x10 thump.",0.8,
      {gate:{amount:0.4},overdrive:{amount:0.45},eq:{amount:0.85,params:{bass:0.6,mid:0.68,treble:0.5}},cab:{amount:0.55,type:"bass810"}},"overdrive",ampRig("bass",0.62),["bass","rock"]),
    factory("drop-tune","Drop Tune (Transpose -2)","Transpose down a whole step without retuning, crunch amp.",0.8,
      {gate:{amount:0.45},cab:{amount:0.55,type:"slant"}},"distortion",ampRig("crunch",0.6,{transpose:-2}),["transpose","metal"]),
    factory("stereo-wide","Stereo Doubler Clean","Doubler stereo width over clean amp + chorus.",0.9,
      {compressor:{amount:0.4},chorus:{amount:0.35},reverb:{amount:0.4},cab:{amount:0.6,type:"twin"}},"chorus",ampRig("clean",0.35,{doubler:0.8}),["clean","stereo"])
  );
  var FACTORY_ICONS = {
    "factory-vintage-strat": "overdrive", "factory-jimi-strat": "fuzz",
    "factory-classic-rock-les-paul": "overdrive", "factory-purple-rain": "chorus",
    "factory-purple-rain-solo": "distortion", "factory-grunge": "distortion",
    "factory-acoustic": "compressor", "factory-john-mayer": "compressor",
    "factory-rage": "wah", "factory-tool": "distortion"
  };
  FACTORY_PRESETS.forEach(function (p) {
    if (FACTORY_ICONS[p.id]) p.icon = FACTORY_ICONS[p.id];
  });

  function isFactoryId(id) {
    return FACTORY_PRESETS.some(function (p) { return p.id === id; });
  }

  // --- User preset storage (storage = localStorage-like adapter) ---
  function loadUserPresets(storage) {
    try {
      var raw = storage.getItem(STORAGE_KEY);
      if (!raw) return [];
      var list = JSON.parse(raw);
      if (!Array.isArray(list)) return [];
      return list.map(normalizePreset).filter(function (p) {
        return p.id && !isFactoryId(p.id);
      }).map(function (p) { p.factory = false; return p; });
    } catch (e) { return []; }
  }

  function storeUserPresets(storage, list) {
    storage.setItem(STORAGE_KEY, JSON.stringify(list.map(normalizePreset)));
    return list;
  }

  var idCounter = 0;
  function newUserId() {
    idCounter++;
    return "user-" + Date.now().toString(36) + "-" + idCounter + "-" +
      Math.floor(Math.random() * 1e6).toString(36);
  }

  // Insert or replace by id. Factory presets can never be overwritten:
  // saving one always creates a user copy with a fresh id.
  function saveUserPreset(storage, preset) {
    var list = loadUserPresets(storage);
    var p = normalizePreset(preset);
    p.factory = false;
    if (!p.id || isFactoryId(p.id)) p.id = newUserId();
    var i = list.findIndex(function (x) { return x.id === p.id; });
    if (i >= 0) list[i] = p; else list.push(p);
    storeUserPresets(storage, list);
    return p;
  }

  function renameUserPreset(storage, id, name) {
    var list = loadUserPresets(storage);
    var p = list.find(function (x) { return x.id === id; });
    if (!p || !name || !name.trim()) return null;
    p.name = name.trim().slice(0, 60);
    storeUserPresets(storage, list);
    return p;
  }

  function deleteUserPreset(storage, id) {
    var list = loadUserPresets(storage);
    var next = list.filter(function (x) { return x.id !== id; });
    if (next.length === list.length) return false;
    storeUserPresets(storage, next);
    return true;
  }

  // --- Export / import JSON ---
  function exportPresets(presets) {
    return JSON.stringify({
      app: EXPORT_APP, version: 1,
      presets: presets.map(normalizePreset)
    }, null, 2);
  }

  // Accepts the export envelope, a bare array, or a single preset.
  // Returns normalized user presets; imported ids that clash with
  // factory or existing user ids are re-issued so nothing is clobbered.
  function importPresets(json, existingIds) {
    var data = JSON.parse(json);
    var list = Array.isArray(data) ? data
      : (data && Array.isArray(data.presets)) ? data.presets
      : (data && data.pedals) ? [data] : null;
    if (!list) throw new Error("No presets found in that JSON.");
    var taken = {};
    (existingIds || []).forEach(function (id) { taken[id] = true; });
    return list.map(function (raw) {
      var p = normalizePreset(raw);
      p.factory = false;
      if (!p.id || isFactoryId(p.id) || taken[p.id]) p.id = newUserId();
      taken[p.id] = true;
      return p;
    });
  }

  var api = {
    PEDAL_KEYS: PEDAL_KEYS, CAB_TYPES: CAB_TYPES,
    PEDAL_PARAMS: PEDAL_PARAMS, DEFAULT_AMOUNTS: DEFAULT_AMOUNTS,
    DEFAULT_ICON: DEFAULT_ICON, FACTORY_ICONS: FACTORY_ICONS,
    STORAGE_KEY: STORAGE_KEY, FACTORY_PRESETS: FACTORY_PRESETS,
    normalizePreset: normalizePreset, isFactoryId: isFactoryId,
    loadUserPresets: loadUserPresets, storeUserPresets: storeUserPresets,
    saveUserPreset: saveUserPreset, renameUserPreset: renameUserPreset,
    deleteUserPreset: deleteUserPreset,
    exportPresets: exportPresets, importPresets: importPresets
  };
  global.Presets = api;
  if (typeof module !== "undefined" && module.exports) module.exports = api;
})(typeof window !== "undefined" ? window : globalThis);
