package com.superdrizzle.guitartuner;

import android.content.Context;
import android.media.AudioDeviceInfo;
import android.media.AudioManager;
import android.webkit.JavascriptInterface;

import org.json.JSONArray;
import org.json.JSONObject;

// Low-latency native AAudio engine bridge (v0.15.0). JS calls
// start(bufferMode) when Monitor turns on with the Native engine
// selected; pedal/preset state is pushed as JSON and forwarded to
// the C++ DSP. If anything fails, start() returns false and JS
// falls back to the Web Audio path — input 1 keeps working.
public class NativeEngine {
    private static boolean libLoaded = false;
    private final Context context;
    private String lastStateJson = "";

    static {
        try {
            System.loadLibrary("guitarnative");
            libLoaded = true;
        } catch (Throwable ignored) {
            libLoaded = false;
        }
    }

    public NativeEngine(Context context) {
        this.context = context;
    }

    private native int nativeStart(int inputDeviceId, int sampleRate, int bufferMode);
    private native void nativeStop();
    private native boolean nativeIsRunning();
    private native void nativeSetPedal(int idx, boolean on, float amount,
                                       float p1, float p2, float p3);
    private native void nativeSetCab(int cabIndex);
    private native void nativeSetMaster(float v);
    private native void nativeSetRig(boolean ampOn, int ampType, float gain,
        float bass, float mid, float treble, float presence, float ampMaster,
        float transpose, float doubler, int micType, float micDist,
        float micPos, float micBlend, float irMix, float[] irTaps,
        int o0, int o1, int o2, float parallel, float[] eq9, float hp, float lp);
    private native float nativeLatencyMs();
    private native String nativeStatus();

    // Audio input 1 = first real input, USB/wired before built-in
    // (same rule as the JS input picker). 0 = system default.
    private int pickInputDeviceId() {
        try {
            AudioManager am = (AudioManager) context.getSystemService(Context.AUDIO_SERVICE);
            if (am == null) return 0;
            AudioDeviceInfo[] devices = am.getDevices(AudioManager.GET_DEVICES_INPUTS);
            int[] preferred = {
                AudioDeviceInfo.TYPE_USB_DEVICE,
                AudioDeviceInfo.TYPE_USB_HEADSET,
                AudioDeviceInfo.TYPE_WIRED_HEADSET,
                AudioDeviceInfo.TYPE_LINE_ANALOG,
                AudioDeviceInfo.TYPE_LINE_DIGITAL,
            };
            for (int type : preferred) {
                for (AudioDeviceInfo d : devices) {
                    if (d.getType() == type) return d.getId();
                }
            }
        } catch (Throwable ignored) {}
        return 0;
    }

    private int nativeSampleRate() {
        try {
            AudioManager am = (AudioManager) context.getSystemService(Context.AUDIO_SERVICE);
            if (am != null) {
                String v = am.getProperty(AudioManager.PROPERTY_OUTPUT_SAMPLE_RATE);
                if (v != null) return Integer.parseInt(v);
            }
        } catch (Throwable ignored) {}
        return 48000;
    }

    @JavascriptInterface
    public boolean available() {
        return libLoaded;
    }

    // bufferMode: 0 Lowest, 1 Balanced, 2 Stable.
    @JavascriptInterface
    public boolean start(int bufferMode) {
        if (!libLoaded) return false;
        try {
            boolean ok = nativeStart(pickInputDeviceId(), nativeSampleRate(), bufferMode) == 0;
            if (ok && !lastStateJson.isEmpty()) {
                String json = lastStateJson;
                lastStateJson = "";
                setState(json);
            }
            return ok;
        } catch (Throwable t) {
            return false;
        }
    }

    @JavascriptInterface
    public void stop() {
        if (!libLoaded) return;
        try { nativeStop(); } catch (Throwable ignored) {}
    }

    @JavascriptInterface
    public boolean isRunning() {
        if (!libLoaded) return false;
        try { return nativeIsRunning(); } catch (Throwable t) { return false; }
    }

    @JavascriptInterface
    public float latencyMs() {
        if (!libLoaded) return -1;
        try { return nativeLatencyMs(); } catch (Throwable t) { return -1; }
    }

    @JavascriptInterface
    public String status() {
        if (!libLoaded) return "native engine unavailable";
        try { return nativeStatus(); } catch (Throwable t) { return "native engine error"; }
    }

    // State JSON from JS: {"master":0.8,"cab":2,"pedals":[[on,amt,p1,p2,p3],...]}
    // Pedal order = PEDAL_DEFS order in app.js.
    @JavascriptInterface
    public void setState(String json) {
        if (!libLoaded || json == null || json.equals(lastStateJson)) return;
        lastStateJson = json;
        try {
            JSONObject o = new JSONObject(json);
            nativeSetMaster((float) o.optDouble("master", 0.8));
            nativeSetCab(o.optInt("cab", 2));
            JSONObject rig = o.optJSONObject("rig");
            if (rig != null) {
                JSONObject amp = rig.optJSONObject("amp");
                JSONObject mic = rig.optJSONObject("mic");
                JSONObject ir = rig.optJSONObject("ir");
                String[] ampIds = {"clean","tweed","chime","crunch","highgain",
                    "orange","dumble","plexi","bass"};
                int ampType = 3;
                if (amp != null) for (int i = 0; i < ampIds.length; i++)
                    if (ampIds[i].equals(amp.optString("type"))) ampType = i;
                String[] micIds = {"dynamic","ribbon","condenser"};
                int micType = 0;
                if (mic != null) for (int i = 0; i < micIds.length; i++)
                    if (micIds[i].equals(mic.optString("type"))) micType = i;
                float[] taps = new float[0];
                if (ir != null && ir.optJSONArray("taps") != null) {
                    JSONArray t = ir.optJSONArray("taps");
                    taps = new float[Math.min(t.length(), 512)];
                    for (int i = 0; i < taps.length; i++)
                        taps[i] = (float) t.optDouble(i, 0);
                }
                float[] eq9 = new float[9];
                java.util.Arrays.fill(eq9, 0.5f);
                JSONArray e9 = rig.optJSONArray("eq9");
                if (e9 != null) for (int i = 0; i < Math.min(9, e9.length()); i++)
                    eq9[i] = (float) e9.optDouble(i, 0.5);
                int[] order = {10, 11, 12};
                JSONArray ord = rig.optJSONArray("order");
                if (ord != null) for (int i = 0; i < Math.min(3, ord.length()); i++) {
                    String n = ord.optString(i);
                    order[i] = "chorus".equals(n) ? 10 : "delay".equals(n) ? 11 : 12;
                }
                nativeSetRig(
                    amp != null && amp.optBoolean("on"), ampType,
                    amp == null ? 0.45f : (float) amp.optDouble("gain", 0.45),
                    amp == null ? 0.55f : (float) amp.optDouble("bass", 0.55),
                    amp == null ? 0.65f : (float) amp.optDouble("mid", 0.65),
                    amp == null ? 0.58f : (float) amp.optDouble("treble", 0.58),
                    amp == null ? 0.6f : (float) amp.optDouble("presence", 0.6),
                    amp == null ? 0.7f : (float) amp.optDouble("master", 0.7),
                    (float) rig.optDouble("transpose", 0),
                    (float) rig.optDouble("doubler", 0), micType,
                    mic == null ? 0.3f : (float) mic.optDouble("distance", 0.3),
                    mic == null ? 0.3f : (float) mic.optDouble("position", 0.3),
                    mic == null ? 0.5f : (float) mic.optDouble("blend", 0.5),
                    ir == null ? 0f : (float) ir.optDouble("mix", 0), taps,
                    order[0], order[1], order[2],
                    (float) rig.optDouble("parallel", 0), eq9,
                    (float) rig.optDouble("hp", 0),
                    (float) rig.optDouble("lp", 1));
            }
            JSONArray pedals = o.optJSONArray("pedals");
            if (pedals == null) return;
            for (int i = 0; i < pedals.length() && i < 14; i++) {
                JSONArray p = pedals.optJSONArray(i);
                if (p == null || p.length() < 5) continue;
                nativeSetPedal(i, p.optBoolean(0), (float) p.optDouble(1),
                        (float) p.optDouble(2), (float) p.optDouble(3),
                        (float) p.optDouble(4));
            }
        } catch (Throwable ignored) {}
    }
}
