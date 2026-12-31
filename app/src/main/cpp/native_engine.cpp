// AAudio low-latency engine (v0.15.1). Output stream data callback
// pulls from the input stream (Oboe-style duplex), runs gt::Engine
// DSP, writes mono->stereo. LOW_LATENCY performance mode, exclusive
// sharing first with shared fallback, buffer = burst * (2/4/8).
// Input device: Java picks Audio input 1 (USB/wired first) and
// passes its AudioDeviceInfo id; 0 = system default. If opening
// with that id fails, retries default — input 1 must keep working.
#include <aaudio/AAudio.h>
#include <android/api-level.h>
#include <android/log.h>
#include <dlfcn.h>
#include <jni.h>
#include <atomic>
#include <cstdio>
#include <cstring>
#include <mutex>
#include <vector>
#include "dsp.h"

#define LOGI(...) __android_log_print(ANDROID_LOG_INFO, "GuitarNative", __VA_ARGS__)

namespace {
gt::Engine gEngine;
AAudioStream* gIn = nullptr;
AAudioStream* gOut = nullptr;
std::mutex gLock;
std::atomic<bool> gRunning{false};
std::atomic<int> gSampleRate{48000};
std::atomic<int> gBurst{128};
std::atomic<int> gBufferFrames{0};
std::atomic<int> gXruns{0};
std::vector<float> gInBuf;
char gStatus[256] = "native engine stopped";

aaudio_data_callback_result_t dataCb(AAudioStream*, void*, void* audioData, int32_t numFrames) {
  float* out = static_cast<float*>(audioData);
  if ((int)gInBuf.size() < numFrames) gInBuf.assign(numFrames, 0);
  int32_t read = 0;
  if (gIn) {
    read = AAudioStream_read(gIn, gInBuf.data(), numFrames, 0);
    if (read < 0) read = 0;
  }
  for (int32_t i = read; i < numFrames; i++) gInBuf[i] = 0;
  // Process in place into a scratch via engine (in != out channels).
  static thread_local std::vector<float> mono, right;
  if ((int)mono.size() < numFrames) { mono.assign(numFrames, 0); right.assign(numFrames, 0); }
  gEngine.processStereo(gInBuf.data(), mono.data(), right.data(), numFrames);
  int32_t channels = AAudioStream_getChannelCount(gOut);
  for (int32_t i = 0; i < numFrames; i++) {
    out[i * channels] = mono[i];
    if (channels > 1) out[i * channels + 1] = right[i];
    for (int32_t c = 2; c < channels; c++) out[i * channels + c] = mono[i];
  }
  return AAUDIO_CALLBACK_RESULT_CONTINUE;
}

void errorCb(AAudioStream*, void*, aaudio_result_t error) {
  LOGI("stream error %d", error);
  if (error == AAUDIO_ERROR_DISCONNECTED) gRunning.store(false);
}

// AAudioStreamBuilder_setInputPreset/setUsage/setContentType were
// added in API 28, but minSdk is 26, so they cannot be called (or
// even declared) at compile time. Resolve them at runtime instead:
// on API 28+ devices they still apply; on API 26/27 the builder
// defaults are used. Enum values are the stable AAudio constants
// (AAUDIO_INPUT_PRESET_UNPROCESSED=9, AAUDIO_USAGE_GAME=14,
// AAUDIO_CONTENT_TYPE_MUSIC=2), passed as int32_t (the enum ABI).
typedef void (*BuilderSetIntFn)(AAudioStreamBuilder*, int32_t);

BuilderSetIntFn resolveBuilderSetter(const char* name) {
  if (android_get_device_api_level() < 28) return nullptr;
  static void* lib = dlopen("libaaudio.so", RTLD_NOW);
  if (!lib) return nullptr;
  return reinterpret_cast<BuilderSetIntFn>(dlsym(lib, name));
}

void setInputPresetUnprocessed(AAudioStreamBuilder* b) {
  static BuilderSetIntFn fn =
      resolveBuilderSetter("AAudioStreamBuilder_setInputPreset");
  if (fn) fn(b, 9);  // AAUDIO_INPUT_PRESET_UNPROCESSED
}

void setUsageGame(AAudioStreamBuilder* b) {
  static BuilderSetIntFn fn =
      resolveBuilderSetter("AAudioStreamBuilder_setUsage");
  if (fn) fn(b, 14);  // AAUDIO_USAGE_GAME
}

void setContentTypeMusic(AAudioStreamBuilder* b) {
  static BuilderSetIntFn fn =
      resolveBuilderSetter("AAudioStreamBuilder_setContentType");
  if (fn) fn(b, 2);  // AAUDIO_CONTENT_TYPE_MUSIC
}

AAudioStream* openStream(bool input, int deviceId, int sampleRate,
                         int bufferMult, bool exclusive) {
  AAudioStreamBuilder* b = nullptr;
  if (AAudio_createStreamBuilder(&b) != AAUDIO_OK) return nullptr;
  AAudioStreamBuilder_setDirection(b, input ? AAUDIO_DIRECTION_INPUT : AAUDIO_DIRECTION_OUTPUT);
  AAudioStreamBuilder_setPerformanceMode(b, AAUDIO_PERFORMANCE_MODE_LOW_LATENCY);
  AAudioStreamBuilder_setSharingMode(b, exclusive ? AAUDIO_SHARING_MODE_EXCLUSIVE
                                                  : AAUDIO_SHARING_MODE_SHARED);
  AAudioStreamBuilder_setFormat(b, AAUDIO_FORMAT_PCM_FLOAT);
  AAudioStreamBuilder_setChannelCount(b, input ? 1 : 2);
  if (sampleRate > 0) AAudioStreamBuilder_setSampleRate(b, sampleRate);
  if (deviceId > 0) AAudioStreamBuilder_setDeviceId(b, deviceId);
  if (input) {
    setInputPresetUnprocessed(b);
  } else {
    setUsageGame(b);
    setContentTypeMusic(b);
    AAudioStreamBuilder_setDataCallback(b, dataCb, nullptr);
    AAudioStreamBuilder_setErrorCallback(b, errorCb, nullptr);
  }
  AAudioStream* s = nullptr;
  aaudio_result_t r = AAudioStreamBuilder_openStream(b, &s);
  AAudioStreamBuilder_delete(b);
  if (r != AAUDIO_OK || !s) return nullptr;
  int32_t burst = AAudioStream_getFramesPerBurst(s);
  if (burst > 0) {
    AAudioStream_setBufferSizeInFrames(s, burst * bufferMult);
    if (!input) { gBurst.store(burst); gBufferFrames.store(burst * bufferMult); }
  }
  return s;
}

void closeStreams() {
  if (gOut) { AAudioStream_requestStop(gOut); AAudioStream_close(gOut); gOut = nullptr; }
  if (gIn) { AAudioStream_requestStop(gIn); AAudioStream_close(gIn); gIn = nullptr; }
  gRunning.store(false);
}
}  // namespace

extern "C" {

// bufferMode 0=Lowest(2 bursts) 1=Balanced(4) 2=Stable(8)
// Returns 0 ok, negative on failure (status string explains).
JNIEXPORT jint JNICALL
Java_com_superdrizzle_guitartuner_NativeEngine_nativeStart(
    JNIEnv*, jobject, jint inputDeviceId, jint sampleRate, jint bufferMode) {
  std::lock_guard<std::mutex> lock(gLock);
  closeStreams();
  int mult = bufferMode == 0 ? 2 : bufferMode == 1 ? 4 : 8;
  // Try: exclusive+device, shared+device, shared+default. Input 1
  // (USB) sometimes refuses exclusive or a stale id — never give up
  // while a default path exists.
  struct Attempt { int dev; bool excl; };
  Attempt attempts[] = {{inputDeviceId, true}, {inputDeviceId, false}, {0, false}};
  for (auto a : attempts) {
    gIn = openStream(true, a.dev, sampleRate, mult, a.excl);
    if (!gIn) continue;
    int sr = AAudioStream_getSampleRate(gIn);
    gOut = openStream(false, 0, sr, mult, a.excl);
    if (!gOut) { closeStreams(); continue; }
    gSampleRate.store(sr);
    gEngine.init((float)sr);
    if (AAudioStream_requestStart(gIn) != AAUDIO_OK) { closeStreams(); continue; }
    if (AAudioStream_requestStart(gOut) != AAUDIO_OK) { closeStreams(); continue; }
    gRunning.store(true);
    snprintf(gStatus, sizeof(gStatus),
             "native AAudio %s, %d Hz, burst %d, buffer %d frames (~%.1f ms out)",
             a.excl ? "exclusive" : "shared", sr, gBurst.load(),
             gBufferFrames.load(), 1000.0 * gBufferFrames.load() / sr);
    LOGI("%s", gStatus);
    return 0;
  }
  snprintf(gStatus, sizeof(gStatus), "native engine could not open audio");
  return -1;
}

JNIEXPORT void JNICALL
Java_com_superdrizzle_guitartuner_NativeEngine_nativeStop(JNIEnv*, jobject) {
  std::lock_guard<std::mutex> lock(gLock);
  closeStreams();
  snprintf(gStatus, sizeof(gStatus), "native engine stopped");
}

JNIEXPORT jboolean JNICALL
Java_com_superdrizzle_guitartuner_NativeEngine_nativeIsRunning(JNIEnv*, jobject) {
  return gRunning.load() ? JNI_TRUE : JNI_FALSE;
}

JNIEXPORT void JNICALL
Java_com_superdrizzle_guitartuner_NativeEngine_nativeSetPedal(
    JNIEnv*, jobject, jint idx, jboolean on, jfloat amount,
    jfloat p1, jfloat p2, jfloat p3) {
  gEngine.setPedal(idx, on == JNI_TRUE, amount, p1, p2, p3);
}

JNIEXPORT void JNICALL
Java_com_superdrizzle_guitartuner_NativeEngine_nativeSetCab(
    JNIEnv*, jobject, jint cabIndex) {
  gEngine.cabType.store(cabIndex);
}

JNIEXPORT void JNICALL
Java_com_superdrizzle_guitartuner_NativeEngine_nativeSetMaster(
    JNIEnv*, jobject, jfloat v) {
  gEngine.master.store(v);
}

// Estimated round-trip ms: input buffer + output buffer + burst.
// (Device ADC/DAC + USB transport add a few ms on top; docs/LATENCY.md.)
JNIEXPORT void JNICALL
Java_com_superdrizzle_guitartuner_NativeEngine_nativeSetRig(
    JNIEnv* env, jobject, jboolean ampOn, jint ampType, jfloat gain,
    jfloat bass, jfloat mid, jfloat treble, jfloat presence, jfloat ampMaster,
    jfloat transpose, jfloat doubler, jint micType, jfloat micDist,
    jfloat micPos, jfloat micBlend, jfloat irMix, jfloatArray irTaps,
    jint o0, jint o1, jint o2, jfloat parallel, jfloatArray eq9,
    jfloat hp, jfloat lp) {
  gEngine.ampOn.store(ampOn == JNI_TRUE); gEngine.ampType.store(ampType);
  gEngine.ampGain.store(gain); gEngine.ampBass.store(bass);
  gEngine.ampMid.store(mid); gEngine.ampTreble.store(treble);
  gEngine.ampPresence.store(presence); gEngine.ampMaster.store(ampMaster);
  gEngine.transpose.store(transpose); gEngine.doubler.store(doubler);
  gEngine.micType.store(micType); gEngine.micDist.store(micDist);
  gEngine.micPos.store(micPos); gEngine.micBlend.store(micBlend);
  gEngine.irMix.store(irMix); gEngine.parallel.store(parallel);
  gEngine.eqHp.store(hp); gEngine.eqLp.store(lp);
  gEngine.postOrder[0].store(o0); gEngine.postOrder[1].store(o1);
  gEngine.postOrder[2].store(o2);
  if (irTaps) {
    jsize n = env->GetArrayLength(irTaps);
    std::vector<float> taps(n);
    if (n) env->GetFloatArrayRegion(irTaps, 0, n, taps.data());
    gEngine.setIR(taps);
  }
  if (eq9) {
    jsize n = env->GetArrayLength(eq9);
    float vals[9] = {0.5f,0.5f,0.5f,0.5f,0.5f,0.5f,0.5f,0.5f,0.5f};
    if (n) env->GetFloatArrayRegion(eq9, 0, n < 9 ? n : 9, vals);
    for (int i = 0; i < 9; i++) gEngine.eq9[i].store(vals[i]);
  }
  gEngine.markRigDirty();
}

JNIEXPORT jfloat JNICALL
Java_com_superdrizzle_guitartuner_NativeEngine_nativeLatencyMs(JNIEnv*, jobject) {
  if (!gRunning.load()) return -1;
  double sr = gSampleRate.load();
  double frames = gBufferFrames.load() * 2 + gBurst.load();
  return (float)(1000.0 * frames / sr);
}

JNIEXPORT jstring JNICALL
Java_com_superdrizzle_guitartuner_NativeEngine_nativeStatus(JNIEnv* env, jobject) {
  return env->NewStringUTF(gStatus);
}

}  // extern "C"
