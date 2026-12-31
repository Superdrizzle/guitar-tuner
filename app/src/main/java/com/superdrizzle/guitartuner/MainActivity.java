package com.superdrizzle.guitartuner;

import android.Manifest;
import android.app.Activity;
import android.content.ContentValues;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.os.Environment;
import android.provider.MediaStore;
import android.util.Base64;
import android.view.View;
import android.view.WindowManager;
import android.webkit.JavascriptInterface;
import android.webkit.PermissionRequest;
import android.webkit.WebChromeClient;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.app.DownloadManager;
import android.content.Context;

import java.io.File;
import java.io.FileOutputStream;
import java.io.OutputStream;
import java.util.ArrayList;
import java.util.List;

public class MainActivity extends Activity {
    private static final int REQ_PERMISSIONS = 1;
    private static final int REQ_SAVE_PICKER = 2;
    private final FileSaver fileSaver = new FileSaver();
    // Legacy (API 26-28) storage permission asked at save time only.
    private boolean storagePermissionWanted = false;
    private WebView webView;
    // WebView getUserMedia requests waiting on Android runtime
    // permissions. Queued (not a single slot): the page auto-starts
    // audio and may ask again for camera; overwriting the pending
    // request left the first one unanswered -> NotAllowedError in JS.
    private final List<PermissionRequest> pendingRequests = new ArrayList<>();
    // Only ONE system permission dialog at a time. Asking again while
    // a request is in flight makes Android auto-deny the new one,
    // which is how "couldn't open audio input (not allowed)" happened
    // even though the user never tapped Deny.
    private boolean permissionInFlight = false;

    private boolean hasPermission(String perm) {
        return checkSelfPermission(perm) == PackageManager.PERMISSION_GRANTED;
    }

    private boolean hasMicPermission() {
        return hasPermission(Manifest.permission.RECORD_AUDIO);
    }

    private boolean hasCameraPermission() {
        return hasPermission(Manifest.permission.CAMERA);
    }

    // Android permissions a WebView request still needs. Only audio
    // capture and video capture are ever granted; anything else the
    // page asks for is ignored/denied.
    private List<String> missingPermissions(PermissionRequest request) {
        List<String> missing = new ArrayList<>();
        for (String r : request.getResources()) {
            if (PermissionRequest.RESOURCE_AUDIO_CAPTURE.equals(r)
                    && !hasMicPermission()
                    && !missing.contains(Manifest.permission.RECORD_AUDIO)) {
                missing.add(Manifest.permission.RECORD_AUDIO);
            }
            if (PermissionRequest.RESOURCE_VIDEO_CAPTURE.equals(r)
                    && !hasCameraPermission()
                    && !missing.contains(Manifest.permission.CAMERA)) {
                missing.add(Manifest.permission.CAMERA);
            }
        }
        return missing;
    }

    // Single requestPermissions call site, one dialog at a time.
    // Camera is only requested when the page actually opens it
    // (video recorder), never up front.
    private void requestPermissionsOnce(List<String> perms) {
        if (permissionInFlight || perms.isEmpty()) return;
        permissionInFlight = true;
        requestPermissions(perms.toArray(new String[0]), REQ_PERMISSIONS);
    }

    private void requestMicPermissionOnce() {
        List<String> perms = new ArrayList<>();
        if (!hasMicPermission()) perms.add(Manifest.permission.RECORD_AUDIO);
        requestPermissionsOnce(perms);
    }

    // Grant the audio/video capture resources whose Android
    // permission is held; deny if none can be granted.
    private void grantCapture(PermissionRequest request) {
        List<String> grant = new ArrayList<>();
        for (String r : request.getResources()) {
            if (PermissionRequest.RESOURCE_AUDIO_CAPTURE.equals(r)
                    && hasMicPermission()) grant.add(r);
            if (PermissionRequest.RESOURCE_VIDEO_CAPTURE.equals(r)
                    && hasCameraPermission()) grant.add(r);
        }
        if (grant.isEmpty()) request.deny();
        else request.grant(grant.toArray(new String[0]));
    }

    // Resolve queued requests whose permissions are now decided, and
    // ask (once, sequentially) for anything still missing — e.g. a
    // camera request that arrived while the mic dialog was up.
    private void drainPendingRequests() {
        List<String> stillMissing = new ArrayList<>();
        List<PermissionRequest> ready = new ArrayList<>();
        for (PermissionRequest r : pendingRequests) {
            List<String> missing = missingPermissions(r);
            if (missing.isEmpty()) ready.add(r);
            else {
                for (String m : missing) {
                    if (!stillMissing.contains(m)) stillMissing.add(m);
                }
            }
        }
        pendingRequests.removeAll(ready);
        for (PermissionRequest r : ready) grantCapture(r);
        if (!stillMissing.isEmpty() && !permissionInFlight) {
            // Only re-ask if a dialog has not just been denied for
            // these; onRequestPermissionsResult clears the queue
            // entries it decided, so anything left here arrived
            // while that dialog was in flight.
            requestPermissionsOnce(stillMissing);
        }
    }

    @Override protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        webView = new WebView(this);
        setContentView(webView);
        // Lag pass: keep screen/CPU awake while playing (avoids WebView
        // timer/audio throttling), force hardware compositing.
        getWindow().addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
        webView.setLayerType(View.LAYER_TYPE_HARDWARE, null);
        WebSettings s = webView.getSettings();
        s.setJavaScriptEnabled(true);
        s.setCacheMode(WebSettings.LOAD_DEFAULT);
        s.setDomStorageEnabled(true);
        s.setMediaPlaybackRequiresUserGesture(false);
        s.setAllowFileAccess(true);
        s.setAllowContentAccess(true);
        // Video takes: JS streams MediaRecorder chunks here to save
        // into Movies/GuitarTuner (blob downloads don't work in
        // WebView) and to share the saved file.
        webView.addJavascriptInterface(fileSaver, "AndroidSaver");
        // Back-compat name used by the video recorder.
        webView.addJavascriptInterface(fileSaver, "AndroidVideoSaver");
        // Low-latency native AAudio engine (Monitor mode); JS falls
        // back to Web Audio if start() returns false.
        webView.addJavascriptInterface(new NativeEngine(this), "AndroidNative");
        webView.setWebViewClient(new WebViewClient());
        webView.setWebChromeClient(new WebChromeClient() {
            @Override public void onPermissionRequest(final PermissionRequest request) {
                runOnUiThread(() -> {
                    if (missingPermissions(request).isEmpty()) {
                        grantCapture(request);
                    } else {
                        pendingRequests.add(request);
                        drainPendingRequests();
                    }
                });
            }

            @Override public void onPermissionRequestCanceled(PermissionRequest request) {
                runOnUiThread(() -> pendingRequests.remove(request));
            }
        });
        // Ask for mic up front (once). The page also auto-starts and
        // calls getUserMedia; whichever path runs first owns the
        // single dialog, the other queues instead of double-asking.
        // Camera is NOT asked here — only when the user opens it.
        requestMicPermissionOnce();
        webView.setDownloadListener((url, userAgent, contentDisposition, mimeType, contentLength) -> {
            // NEVER let a download kill the app. DownloadManager only
            // accepts http/https; blob:/data: URLs (recording takes)
            // used to throw IllegalArgumentException here, uncaught,
            // shutting the app down. Takes save through the
            // AndroidSaver bridge instead (saver.js); anything
            // non-http reaching this listener is reported, not fatal.
            try {
                if (url == null || !(url.startsWith("http://")
                        || url.startsWith("https://"))) {
                    notifyJs("window.onNativeDownloadBlocked && " +
                            "onNativeDownloadBlocked()");
                    return;
                }
                boolean isApk = url.toLowerCase().endsWith(".apk");
                String fileName = Uri.parse(url).getLastPathSegment();
                if (fileName == null || fileName.isEmpty()
                        || fileName.contains("/") || fileName.contains("\\")) {
                    fileName = isApk ? "guitar-tuner-update.apk"
                            : "guitar-tuner-download";
                }
                DownloadManager.Request req =
                        new DownloadManager.Request(Uri.parse(url));
                req.setMimeType(isApk
                        ? "application/vnd.android.package-archive" : mimeType);
                req.setTitle(isApk ? "Guitar Tuner update" : "Guitar Tuner download");
                req.setDescription(isApk
                        ? "Downloading update\u2026 tap when finished to install."
                        : "Downloading\u2026");
                req.setNotificationVisibility(
                        DownloadManager.Request.VISIBILITY_VISIBLE_NOTIFY_COMPLETED);
                req.setDestinationInExternalPublicDir(
                        Environment.DIRECTORY_DOWNLOADS, fileName);
                DownloadManager dm = (DownloadManager)
                        getSystemService(Context.DOWNLOAD_SERVICE);
                if (dm == null) throw new IllegalStateException("no DownloadManager");
                dm.enqueue(req);
            } catch (Throwable t) {
                notifyJs("window.onNativeDownloadBlocked && " +
                        "onNativeDownloadBlocked()");
            }
        });
        webView.loadUrl("file:///android_asset/www/index.html");
    }

    private void notifyJs(String js) {
        try {
            if (webView != null) {
                runOnUiThread(() -> {
                    try { webView.evaluateJavascript(js, null); }
                    catch (Throwable ignored) {}
                });
            }
        } catch (Throwable ignored) {}
    }

    // API 26-28 only: WRITE_EXTERNAL_STORAGE, asked when a save
    // actually needs it (never up front, never on API 29+ where
    // MediaStore needs no permission). Reuses the single-dialog
    // permission flow so dialogs can never overlap/auto-deny.
    boolean requestStoragePermission() {
        try {
            if (Build.VERSION.SDK_INT >= 29
                    || hasPermission(Manifest.permission.WRITE_EXTERNAL_STORAGE)) {
                return true;
            }
            storagePermissionWanted = true;
            maybeAskStoragePermission();
            return false;
        } catch (Throwable t) {
            return false;
        }
    }

    private void maybeAskStoragePermission() {
        if (!storagePermissionWanted || permissionInFlight) return;
        if (Build.VERSION.SDK_INT >= 29
                || hasPermission(Manifest.permission.WRITE_EXTERNAL_STORAGE)) {
            storagePermissionWanted = false;
            notifyJs("window.onStoragePermissionResult && " +
                    "onStoragePermissionResult(true)");
            return;
        }
        storagePermissionWanted = false;
        List<String> perms = new ArrayList<>();
        perms.add(Manifest.permission.WRITE_EXTERNAL_STORAGE);
        requestPermissionsOnce(perms);
    }

    @Override public void onRequestPermissionsResult(int code, String[] perms, int[] results) {
        super.onRequestPermissionsResult(code, perms, results);
        if (code != REQ_PERMISSIONS) return;
        permissionInFlight = false;
        boolean micGranted = hasMicPermission();
        boolean cameraGranted = hasCameraPermission();
        boolean askedMic = false, askedCamera = false, askedStorage = false;
        for (String p : perms) {
            if (Manifest.permission.RECORD_AUDIO.equals(p)) askedMic = true;
            if (Manifest.permission.CAMERA.equals(p)) askedCamera = true;
            if (Manifest.permission.WRITE_EXTERNAL_STORAGE.equals(p)) askedStorage = true;
        }
        // Decide queued requests that were waiting on these dialogs:
        // grant what is now allowed (audio and/or video capture),
        // deny the rest. Requests needing a permission that was not
        // part of this dialog (arrived mid-flight) stay queued and
        // drainPendingRequests asks for it next, sequentially.
        List<PermissionRequest> decided = new ArrayList<>();
        for (PermissionRequest r : pendingRequests) {
            boolean needsMic = false, needsCamera = false;
            for (String res : r.getResources()) {
                if (PermissionRequest.RESOURCE_AUDIO_CAPTURE.equals(res)) needsMic = true;
                if (PermissionRequest.RESOURCE_VIDEO_CAPTURE.equals(res)) needsCamera = true;
            }
            boolean waitingOnOther = (needsMic && !askedMic && !micGranted)
                    || (needsCamera && !askedCamera && !cameraGranted);
            if (!waitingOnOther) decided.add(r);
        }
        pendingRequests.removeAll(decided);
        for (PermissionRequest r : decided) grantCapture(r);
        drainPendingRequests();
        // Tell the page: on mic grant it retries opening the input
        // once (its first attempt raced this dialog); on denial it
        // shows the exact Settings steps. Either input then works.
        if (webView != null && askedMic) {
            webView.evaluateJavascript(
                    "window.onMicPermissionResult && onMicPermissionResult(" + micGranted + ")",
                    null);
        }
        if (askedStorage) {
            notifyJs("window.onStoragePermissionResult && " +
                    "onStoragePermissionResult(" +
                    hasPermission(Manifest.permission.WRITE_EXTERNAL_STORAGE) + ")");
        }
        maybeAskStoragePermission();
        if (webView != null && askedCamera) {
            webView.evaluateJavascript(
                    "window.onCameraPermissionResult && onCameraPermissionResult(" + cameraGranted + ")",
                    null);
        }
    }

    @Override protected void onActivityResult(int requestCode, int resultCode,
                                              Intent data) {
        super.onActivityResult(requestCode, resultCode, data);
        if (requestCode == REQ_SAVE_PICKER) {
            Uri uri = (resultCode == RESULT_OK && data != null)
                    ? data.getData() : null;
            fileSaver.onPickerResult(uri);
        }
    }

    @Override protected void onDestroy() {
        try { fileSaver.abort(); } catch (Throwable ignored) {}
        try { new NativeEngine(this).stop(); } catch (Throwable ignored) {}
        super.onDestroy();
    }

    @Override public void onBackPressed() {
        if (webView != null && webView.canGoBack()) webView.goBack();
        else super.onBackPressed();
    }

    // Unified crash-proof saver for audio takes, looper WAV and
    // video takes, streamed from JS in base64 slices (saver.js).
    // API 29+: MediaStore Music/Movies/Downloads + "/GuitarTuner",
    // no storage permission needed (scoped storage). API 26-28:
    // public folder once WRITE_EXTERNAL_STORAGE is granted at save
    // time. SAF "Save as" picker is the fallback everywhere.
    // Every method catches Throwable: a failed save must report
    // back to JS, never shut the app down.
    public class FileSaver {
        private OutputStream out;
        private Uri lastUri;
        private Uri pendingUri; // MediaStore row to delete on abort
        private String lastMime = "application/octet-stream";
        private String lastName = "";
        private String lastKind = "download";
        private boolean pickerOpen = false;

        private String sanitizeName(String name, String kind) {
            String n = name == null ? "" : name
                    .replaceAll("[\\\\/:*?\"<>|\\u0000-\\u001f]", "-")
                    .replaceFirst("^\\.+", "").trim();
            if (n.length() > 120) n = n.substring(0, 120);
            if (n.isEmpty()) {
                n = "video".equals(kind) ? "guitar-video.mp4"
                        : "audio".equals(kind) ? "guitar-take.m4a"
                        : "guitar-tuner-download";
            }
            return n;
        }

        private String sanitizeMime(String mime, String kind) {
            String m = mime == null ? "" : mime.split(";")[0].trim().toLowerCase();
            if (!m.matches("[a-z0-9!#$&^_.+-]+/[a-z0-9!#$&^_.+-]+")) {
                m = "video".equals(kind) ? "video/mp4"
                        : "audio".equals(kind) ? "audio/mp4"
                        : "application/octet-stream";
            }
            return m;
        }

        private String publicDir(String kind) {
            return "video".equals(kind) ? Environment.DIRECTORY_MOVIES
                    : "audio".equals(kind) ? Environment.DIRECTORY_MUSIC
                    : Environment.DIRECTORY_DOWNLOADS;
        }

        private String displayPath() {
            String dir = "video".equals(lastKind) ? "Movies"
                    : "audio".equals(lastKind) ? "Music" : "Downloads";
            return dir + "/GuitarTuner/" + lastName;
        }

        // Back-compat: video recorder's original bridge call.
        @JavascriptInterface
        public synchronized boolean start(String name, String mime) {
            return "ok".equals(start2(name, mime, "video"));
        }

        // Returns "ok", "permission" (legacy storage not granted)
        // or "error" so JS can ask / fall back to the SAF picker.
        @JavascriptInterface
        public synchronized String start2(String name, String mime, String kind) {
            try {
                abortLocked();
                lastKind = "video".equals(kind) || "audio".equals(kind)
                        ? kind : "download";
                lastName = sanitizeName(name, lastKind);
                lastMime = sanitizeMime(mime, lastKind);
                if (Build.VERSION.SDK_INT >= 29) {
                    Uri collection = "video".equals(lastKind)
                            ? MediaStore.Video.Media.EXTERNAL_CONTENT_URI
                            : "audio".equals(lastKind)
                            ? MediaStore.Audio.Media.EXTERNAL_CONTENT_URI
                            : MediaStore.Downloads.EXTERNAL_CONTENT_URI;
                    ContentValues values = new ContentValues();
                    values.put(MediaStore.MediaColumns.DISPLAY_NAME, lastName);
                    values.put(MediaStore.MediaColumns.MIME_TYPE, lastMime);
                    values.put(MediaStore.MediaColumns.RELATIVE_PATH,
                            publicDir(lastKind) + "/GuitarTuner");
                    values.put(MediaStore.MediaColumns.IS_PENDING, 1);
                    lastUri = getContentResolver().insert(collection, values);
                    if (lastUri == null) return "error";
                    pendingUri = lastUri;
                    out = getContentResolver().openOutputStream(lastUri, "w");
                } else {
                    if (!hasPermission(
                            Manifest.permission.WRITE_EXTERNAL_STORAGE)) {
                        return "permission";
                    }
                    File dir = new File(
                            Environment.getExternalStoragePublicDirectory(
                                    publicDir(lastKind)), "GuitarTuner");
                    if (!dir.exists() && !dir.mkdirs()) return "error";
                    File file = uniqueFile(dir, lastName);
                    lastName = file.getName();
                    lastUri = Uri.fromFile(file);
                    out = new FileOutputStream(file);
                }
                if (out == null) { abortLocked(); return "error"; }
                return "ok";
            } catch (Throwable t) {
                abortLocked();
                return "error";
            }
        }

        private File uniqueFile(File dir, String name) {
            File file = new File(dir, name);
            if (!file.exists()) return file;
            int dot = name.lastIndexOf('.');
            String base = dot > 0 ? name.substring(0, dot) : name;
            String ext = dot > 0 ? name.substring(dot) : "";
            for (int i = 1; i < 1000; i++) {
                file = new File(dir, base + "-" + i + ext);
                if (!file.exists()) return file;
            }
            return new File(dir, base + "-" + System.currentTimeMillis() + ext);
        }

        // SAF fallback: user picks the destination. Result comes
        // back through onPickerResult -> JS onSavePickerResult(ok),
        // then JS streams the bytes with write()/finish() as usual.
        @JavascriptInterface
        public synchronized boolean startPicker(String name, String mime) {
            try {
                abortLocked();
                lastKind = mime != null && mime.startsWith("video/") ? "video"
                        : mime != null && mime.startsWith("audio/") ? "audio"
                        : "download";
                lastName = sanitizeName(name, lastKind);
                lastMime = sanitizeMime(mime, lastKind);
                if (pickerOpen) return false;
                pickerOpen = true;
                final String title = lastName;
                final String type = lastMime;
                runOnUiThread(() -> {
                    try {
                        Intent intent = new Intent(Intent.ACTION_CREATE_DOCUMENT);
                        intent.addCategory(Intent.CATEGORY_OPENABLE);
                        intent.setType(type);
                        intent.putExtra(Intent.EXTRA_TITLE, title);
                        startActivityForResult(intent, REQ_SAVE_PICKER);
                    } catch (Throwable t) {
                        synchronized (FileSaver.this) { pickerOpen = false; }
                        notifyJs("window.onSavePickerResult && " +
                                "onSavePickerResult(false)");
                    }
                });
                return true;
            } catch (Throwable t) {
                pickerOpen = false;
                return false;
            }
        }

        synchronized void onPickerResult(Uri uri) {
            pickerOpen = false;
            boolean ok = false;
            try {
                if (uri != null) {
                    lastUri = uri;
                    pendingUri = null; // user-owned document, keep it
                    out = getContentResolver().openOutputStream(uri, "w");
                    ok = out != null;
                }
            } catch (Throwable t) {
                ok = false;
            }
            if (!ok) abortLocked();
            notifyJs("window.onSavePickerResult && onSavePickerResult(" + ok + ")");
        }

        @JavascriptInterface
        public boolean requestStoragePermission() {
            return MainActivity.this.requestStoragePermission();
        }

        @JavascriptInterface
        public synchronized boolean write(String base64Chunk) {
            if (out == null || base64Chunk == null) return false;
            // JS sends 256 KB slices (~341 KB base64). Reject anything
            // wildly bigger instead of OOM-crashing on decode.
            if (base64Chunk.length() > 2000000) return false;
            try {
                out.write(Base64.decode(base64Chunk, Base64.DEFAULT));
                return true;
            } catch (Throwable t) {
                return false;
            }
        }

        @JavascriptInterface
        public synchronized String finish() {
            try {
                if (out != null) { out.flush(); out.close(); out = null; }
                if (lastUri == null) return "";
                if (pendingUri != null) {
                    ContentValues values = new ContentValues();
                    values.put(MediaStore.MediaColumns.IS_PENDING, 0);
                    getContentResolver().update(pendingUri, values, null, null);
                    pendingUri = null;
                    return displayPath();
                }
                if ("content".equals(lastUri.getScheme())) {
                    return lastName; // SAF document the user picked
                }
                return displayPath();
            } catch (Throwable t) {
                abortLocked();
                return "";
            }
        }

        @JavascriptInterface
        public synchronized boolean abort() {
            abortLocked();
            return true;
        }

        private void abortLocked() {
            try { if (out != null) out.close(); } catch (Throwable ignored) {}
            out = null;
            if (pendingUri != null) {
                try { getContentResolver().delete(pendingUri, null, null); }
                catch (Throwable ignored) {}
                pendingUri = null;
            }
        }

        @JavascriptInterface
        public synchronized boolean share() {
            try {
                if (lastUri == null) return false;
                Uri uri = lastUri;
                if ("file".equals(uri.getScheme())) {
                    // Legacy saved file: share via our provider with
                    // a read grant (file:// is rejected by receivers).
                    uri = FileShareProvider.uriFor(new File(uri.getPath()));
                }
                final Uri shareUri = uri;
                final String mime = lastMime;
                runOnUiThread(() -> {
                    try {
                        Intent send = new Intent(Intent.ACTION_SEND);
                        send.setType(mime);
                        send.putExtra(Intent.EXTRA_STREAM, shareUri);
                        send.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION);
                        startActivity(Intent.createChooser(send, "Share guitar take"));
                    } catch (Throwable ignored) {
                        // No share target etc.: report, never crash.
                        notifyJs("window.onNativeDownloadBlocked && " +
                                "onNativeDownloadBlocked()");
                    }
                });
                return true;
            } catch (Throwable t) {
                return false;
            }
        }
    }
}
