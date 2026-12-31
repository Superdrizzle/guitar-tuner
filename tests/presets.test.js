// Preset system tests: factory integrity, save/load, export/import.
const test = require("node:test");
const assert = require("node:assert");
const Presets = require("../app/src/main/assets/www/presets.js");

function fakeStorage() {
  const map = {};
  return {
    getItem: k => (k in map ? map[k] : null),
    setItem: (k, v) => { map[k] = String(v); }
  };
}

const REQUIRED = ["Vintage Strat", "Jimi-Style Strat", "Classic Rock Les Paul",
  "Purple Rain", "Grunge", "Acoustic", "John Mayer Style",
  "Rage Against the Machine Style", "Tool Style"];

test("factory presets: all requested tones present, complete + sane", () => {
  const names = Presets.FACTORY_PRESETS.map(p => p.name);
  for (const name of REQUIRED) assert.ok(names.includes(name), name);
  const ids = new Set();
  for (const p of Presets.FACTORY_PRESETS) {
    assert.ok(p.factory && p.id && !ids.has(p.id), p.name + " unique factory id");
    ids.add(p.id);
    assert.ok(p.description.length > 20, p.name + " has playing notes");
    assert.ok(p.master > 0 && p.master <= 1);
    assert.deepStrictEqual(Object.keys(p.pedals).sort(),
      [...Presets.PEDAL_KEYS].sort(), p.name + " covers every pedal");
    for (const key of Presets.PEDAL_KEYS) {
      const pedal = p.pedals[key];
      assert.strictEqual(typeof pedal.on, "boolean");
      assert.ok(pedal.amount >= 0 && pedal.amount <= 1, p.name + "/" + key);
    }
    assert.ok(Presets.CAB_TYPES.includes(p.pedals.cab.type), p.name + " cab");
    // every preset must actually switch something on
    assert.ok(Presets.PEDAL_KEYS.some(k => p.pedals[k].on), p.name + " not empty");
  }
});

test("factory recipes: signature chains are in place", () => {
  const byName = Object.fromEntries(Presets.FACTORY_PRESETS.map(p => [p.name, p]));
  const jimi = byName["Jimi-Style Strat"].pedals;
  assert.ok(jimi.fuzz.on && jimi.vibe.on && jimi.wah.on, "jimi fuzz+vibe+wah");
  assert.strictEqual(jimi.cab.type, "greenback");
  assert.strictEqual(jimi.harmonizer.amount, 1, "octave ready");
  const pr = byName["Purple Rain"].pedals;
  assert.ok(pr.chorus.on && pr.delay.on && pr.reverb.on && !pr.distortion.on);
  const grunge = byName["Grunge"].pedals;
  assert.ok(grunge.distortion.on && grunge.chorus.on, "dist into chorus");
  assert.ok(grunge.eq.params.mid < 0.5, "scooped mids");
  const acoustic = byName["Acoustic"].pedals;
  assert.ok(!acoustic.cab.on, "acoustic cab off (full range)");
  assert.ok(acoustic.compressor.on && acoustic.eq.on && acoustic.reverb.on);
  const mayer = byName["John Mayer Style"].pedals;
  assert.ok(mayer.compressor.on && mayer.overdrive.amount < 0.35, "low drive");
  assert.ok(mayer.eq.params.mid > 0.5, "mid push");
  const rage = byName["Rage Against the Machine Style"].pedals;
  assert.ok(rage.wah.on && rage.wah.amount < 0.25, "parked wah");
  assert.ok(rage.gate.on && rage.distortion.on && !rage.reverb.on, "tight+dry");
  assert.strictEqual(rage.harmonizer.amount, 1, "whammy octave ready");
  const tool = byName["Tool Style"].pedals;
  assert.ok(tool.overdrive.on && tool.distortion.on, "stacked gain blend");
  assert.ok(tool.eq.params.mid > 0.7 && tool.delay.on, "mid-heavy + echo");
  const lp = byName["Classic Rock Les Paul"].pedals;
  assert.ok(lp.overdrive.on && lp.cab.type === "greenback");
  const vs = byName["Vintage Strat"].pedals;
  assert.ok(vs.cab.type === "twin" && vs.overdrive.amount < 0.4, "edge of breakup");
});

test("normalize clamps garbage and drops unknown pedals", () => {
  const p = Presets.normalizePreset({
    name: "  X  ", master: 7,
    pedals: { fuzz: { on: 1, amount: -3 }, bogus: { on: true, amount: 1 },
      cab: { on: true, amount: 0.5, type: "nope" },
      eq: { on: true, amount: 2, params: { bass: 9, mid: "x" } } }
  });
  assert.strictEqual(p.name, "X");
  assert.strictEqual(p.master, 1);
  assert.strictEqual(p.pedals.fuzz.amount, 0);
  assert.strictEqual(p.pedals.bogus, undefined);
  assert.strictEqual(p.pedals.cab.type, "greenback");
  assert.strictEqual(p.pedals.eq.params.bass, 1);
  assert.strictEqual(p.pedals.eq.params.mid, 0.5);
  assert.strictEqual(p.pedals.wah.params.park, 0.5);
  assert.strictEqual(p.pedals.delay.params.time, 0.55);
});

test("save/load round-trip preserves every pedal, cab and master", () => {
  const storage = fakeStorage();
  const original = Presets.FACTORY_PRESETS[1]; // Jimi
  const saved = Presets.saveUserPreset(storage,
    { ...original, id: null, name: "My Jimi" });
  assert.ok(saved.id.startsWith("user-") && !saved.factory);
  const loaded = Presets.loadUserPresets(storage);
  assert.strictEqual(loaded.length, 1);
  assert.deepStrictEqual(loaded[0].pedals, saved.pedals);
  assert.strictEqual(loaded[0].master, saved.master);
  assert.strictEqual(loaded[0].pedals.cab.type, "greenback");
  assert.strictEqual(loaded[0].pedals.wah.params.park,
    original.pedals.wah.params.park);
});

test("factory presets cannot be overwritten; save makes a copy", () => {
  const storage = fakeStorage();
  const factory = Presets.FACTORY_PRESETS[0];
  const copy = Presets.saveUserPreset(storage,
    { ...factory, name: factory.name + " copy" });
  assert.notStrictEqual(copy.id, factory.id);
  assert.strictEqual(Presets.loadUserPresets(storage).length, 1);
  // factory data untouched
  assert.strictEqual(Presets.FACTORY_PRESETS[0].name, factory.name);
});

test("overwrite, rename and delete user presets", () => {
  const storage = fakeStorage();
  const a = Presets.saveUserPreset(storage, { name: "A", pedals: {} });
  const b = Presets.saveUserPreset(storage, { name: "B", pedals: {} });
  const a2 = Presets.saveUserPreset(storage,
    { id: a.id, name: "A2", master: 0.5, pedals: { fuzz: { on: true, amount: 0.9 } } });
  assert.strictEqual(a2.id, a.id);
  let list = Presets.loadUserPresets(storage);
  assert.strictEqual(list.length, 2);
  assert.strictEqual(list.find(p => p.id === a.id).pedals.fuzz.amount, 0.9);
  assert.strictEqual(Presets.renameUserPreset(storage, b.id, "  Bee ").name, "Bee");
  assert.strictEqual(Presets.renameUserPreset(storage, "factory-x", "No"), null);
  assert.strictEqual(Presets.deleteUserPreset(storage, a.id), true);
  assert.strictEqual(Presets.deleteUserPreset(storage, a.id), false);
  list = Presets.loadUserPresets(storage);
  assert.deepStrictEqual(list.map(p => p.name), ["Bee"]);
});

test("export/import JSON round-trip, id clashes re-issued", () => {
  const storage = fakeStorage();
  const saved = Presets.saveUserPreset(storage,
    { name: "Export me", pedals: { vibe: { on: true, amount: 0.33 } } });
  const json = Presets.exportPresets([saved]);
  const imported = Presets.importPresets(json, [saved.id]);
  assert.strictEqual(imported.length, 1);
  assert.notStrictEqual(imported[0].id, saved.id, "clash gets fresh id");
  assert.strictEqual(imported[0].pedals.vibe.amount, 0.33);
  assert.strictEqual(imported[0].factory, false);
  // bare array + single preset forms, factory id in import is re-issued
  const single = Presets.importPresets(
    JSON.stringify({ id: "factory-jimi-strat", name: "Sneaky", pedals: {} }), []);
  assert.ok(!Presets.isFactoryId(single[0].id));
  assert.throws(() => Presets.importPresets('{"nope":1}', []), /No presets/);
  assert.throws(() => Presets.importPresets("not json", []));
});

test("corrupt storage loads as empty, never throws", () => {
  const storage = fakeStorage();
  storage.setItem(Presets.STORAGE_KEY, "{broken");
  assert.deepStrictEqual(Presets.loadUserPresets(storage), []);
  storage.setItem(Presets.STORAGE_KEY, '{"not":"array"}');
  assert.deepStrictEqual(Presets.loadUserPresets(storage), []);
});

test("preset icons: factory assigned, roundtrip, legacy derived", () => {
  for (const p of Presets.FACTORY_PRESETS)
    assert.ok(Presets.PEDAL_KEYS.includes(p.icon), p.name + " icon " + p.icon);
  const byName = Object.fromEntries(Presets.FACTORY_PRESETS.map(p => [p.name, p]));
  assert.strictEqual(byName["Jimi-Style Strat"].icon, "fuzz");
  assert.strictEqual(byName["Purple Rain"].icon, "chorus");
  assert.strictEqual(byName["Rage Against the Machine Style"].icon, "wah");
  const storage = fakeStorage();
  const saved = Presets.saveUserPreset(storage,
    { name: "Icon test", icon: "delay", pedals: { delay: { on: true, amount: 0.5 } } });
  assert.strictEqual(saved.icon, "delay");
  assert.strictEqual(Presets.loadUserPresets(storage)[0].icon, "delay");
  const exported = Presets.exportPresets([saved]);
  assert.strictEqual(Presets.importPresets(exported, [])[0].icon, "delay");
  // legacy preset with no icon: first on-pedal wins; bogus icon rejected
  assert.strictEqual(Presets.normalizePreset(
    { name: "Old", pedals: { chorus: { on: true, amount: 0.4 } } }).icon, "chorus");
  assert.strictEqual(Presets.normalizePreset(
    { name: "Bad", icon: "rocket", pedals: {} }).icon, Presets.DEFAULT_ICON);
});
