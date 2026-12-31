// Native engine (v0.15.0): static wiring + host DSP compile/run.
const test = require("node:test");
const assert = require("node:assert");
const fs = require("node:fs");
const { execFileSync } = require("node:child_process");

test("native engine wiring: gradle cmake, bridge, UI selectors", () => {
  const gradle = fs.readFileSync("app/build.gradle", "utf8");
  assert.ok(gradle.includes("externalNativeBuild"));
  assert.ok(gradle.includes('versionName "0.15.0"'));
  const cmake = fs.readFileSync("app/src/main/cpp/CMakeLists.txt", "utf8");
  assert.ok(cmake.includes("aaudio"));
  const cpp = fs.readFileSync("app/src/main/cpp/native_engine.cpp", "utf8");
  assert.ok(cpp.includes("AAUDIO_PERFORMANCE_MODE_LOW_LATENCY"));
  assert.ok(cpp.includes("AAUDIO_INPUT_PRESET_UNPROCESSED"));
  assert.ok(cpp.includes("AAUDIO_SHARING_MODE_EXCLUSIVE"));
  const java = fs.readFileSync(
    "app/src/main/java/com/superdrizzle/guitartuner/NativeEngine.java", "utf8");
  assert.ok(java.includes("TYPE_USB_DEVICE")); // input 1 first
  assert.ok(java.includes("PROPERTY_OUTPUT_SAMPLE_RATE"));
  const main = fs.readFileSync(
    "app/src/main/java/com/superdrizzle/guitartuner/MainActivity.java", "utf8");
  assert.ok(main.includes('"AndroidNative"'));
  const html = fs.readFileSync("app/src/main/assets/www/index.html", "utf8");
  assert.ok(html.includes('id="engineSelect"'));
  assert.ok(html.includes('id="bufferSelect"'));
  assert.ok(html.includes('id="latencyLabel"'));
  const app = fs.readFileSync("app/src/main/assets/www/app.js", "utf8");
  assert.ok(app.includes("startNativeMonitor"));
  assert.ok(app.includes("Native engine unavailable")); // web fallback
  assert.ok(app.includes("APP_VERSION='0.15.0'") || app.includes('APP_VERSION="0.15.0"') || app.includes("0.15.0"));
});

test("native DSP compiles and passes host checks", (t) => {
  let gxx;
  try { gxx = execFileSync("which", ["g++"], { encoding: "utf8" }).trim(); }
  catch { t.skip("no g++ on this runner"); return; }
  execFileSync(gxx, ["-O2", "-std=c++17", "tests/native/test_dsp.cpp",
    "-o", "/tmp/gt_test_dsp"], { stdio: "pipe" });
  const out = execFileSync("/tmp/gt_test_dsp", { encoding: "utf8" });
  assert.ok(out.includes("finite 1"), out);
  assert.ok(out.includes("cab 10k"), out);
});
