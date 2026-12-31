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
        webView.addJavascriptInterface(new VideoSaver(), "AndroidVideoSaver");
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
            // APK updates keep the install flow; anything else (e.g.
            // a take) downloads with its real type/name.
            boolean isApk = url != null && url.toLowerCase().endsWith(".apk");
            DownloadManager.Request req = new DownloadManager.Request(Uri.parse(url));
            req.setMimeType(isApk
                    ? "application/vnd.android.package-archive" : mimeType);
            req.setTitle(isApk ? "Guitar Tuner update" : "Guitar Tuner download");
            req.setDescription(isApk
                    ? "Downloading update… tap when finished to install."
                    : "Downloading…");
            req.setNotificationVisibility(DownloadManager.Request.VISIBILITY_VISIBLE_NOTIFY_COMPLETED);
            req.setDestinationInExternalPublicDir(Environment.DIRECTORY_DOWNLOADS,
                    Uri.parse(url).getLastPathSegment());
            DownloadManager dm = (DownloadManager) getSystemService(Context.DOWNLOAD_SERVICE);
            if (dm != null) dm.enqueue(req);
        });
        webView.loadUrl("file:///android_asset/www/index.html");
    }

    @Override public void onRequestPermissionsResult(int code, String[] perms, int[] results) {
        super.onRequestPermissionsResult(code, perms, results);
        if (code != REQ_PERMISSIONS) return;
        permissionInFlight = false;
        boolean micGranted = hasMicPermission();
        boolean cameraGranted = hasCameraPermission();
        boolean askedMic = false, askedCamera = false;
        for (String p : perms) {
            if (Manifest.permission.RECORD_AUDIO.equals(p)) askedMic = true;
            if (Manifest.permission.CAMERA.equals(p)) askedCamera = true;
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
        if (webView != null && askedCamera) {
            webView.evaluateJavascript(
                    "window.onCameraPermissionResult && onCameraPermissionResult(" + cameraGranted + ")",
                    null);
        }
    }

    @Override protected void onDestroy() {
        try { new NativeEngine(this).stop(); } catch (Throwable ignored) {}
        super.onDestroy();
    }

    @Override public void onBackPressed() {
        if (webView != null && webView.canGoBack()) webView.goBack();
        else super.onBackPressed();
    }

    // Saves video takes streamed from JS (base64 MediaRecorder
    // chunks, in order) to Movies/GuitarTuner via MediaStore
    // (API 29+), or the app Movies folder on older Android.
    // share() opens the Android share sheet for the last take.
    public class VideoSaver {
        private OutputStream out;
        private Uri lastUri;
        private String lastMime = "video/mp4";
        private String lastName = "";

        @JavascriptInterface
        public synchronized boolean start(String name, String mime) {
            try {
                closeQuietly();
                lastName = name == null || name.isEmpty()
                        ? "guitar-video.mp4" : name;
                lastMime = mime == null || mime.isEmpty()
                        ? "video/mp4" : mime.split(";")[0];
                if (Build.VERSION.SDK_INT >= 29) {
                    ContentValues values = new ContentValues();
                    values.put(MediaStore.Video.Media.DISPLAY_NAME, lastName);
                    values.put(MediaStore.Video.Media.MIME_TYPE, lastMime);
                    values.put(MediaStore.Video.Media.RELATIVE_PATH,
                            Environment.DIRECTORY_MOVIES + "/GuitarTuner");
                    values.put(MediaStore.Video.Media.IS_PENDING, 1);
                    lastUri = getContentResolver().insert(
                            MediaStore.Video.Media.EXTERNAL_CONTENT_URI, values);
                    if (lastUri == null) return false;
                    out = getContentResolver().openOutputStream(lastUri);
                } else {
                    File dir = getExternalFilesDir(Environment.DIRECTORY_MOVIES);
                    if (dir == null) return false;
                    if (!dir.exists() && !dir.mkdirs()) return false;
                    File file = new File(dir, lastName);
                    lastUri = Uri.fromFile(file);
                    out = new FileOutputStream(file);
                }
                return out != null;
            } catch (Exception e) {
                closeQuietly();
                return false;
            }
        }

        @JavascriptInterface
        public synchronized boolean write(String base64Chunk) {
            if (out == null || base64Chunk == null) return false;
            try {
                out.write(Base64.decode(base64Chunk, Base64.DEFAULT));
                return true;
            } catch (Exception e) {
                return false;
            }
        }

        @JavascriptInterface
        public synchronized String finish() {
            try {
                if (out != null) { out.flush(); out.close(); out = null; }
                if (lastUri != null && Build.VERSION.SDK_INT >= 29
                        && "content".equals(lastUri.getScheme())) {
                    ContentValues values = new ContentValues();
                    values.put(MediaStore.Video.Media.IS_PENDING, 0);
                    getContentResolver().update(lastUri, values, null, null);
                    return "Movies/GuitarTuner/" + lastName;
                }
                return lastUri != null ? lastUri.getPath() : "";
            } catch (Exception e) {
                closeQuietly();
                return "";
            }
        }

        @JavascriptInterface
        public synchronized boolean share() {
            if (lastUri == null) return false;
            // File:// URIs can't be shared on modern Android; the
            // MediaStore content URI (API 29+) shares cleanly.
            if (!"content".equals(lastUri.getScheme())) return false;
            final Uri uri = lastUri;
            final String mime = lastMime;
            runOnUiThread(() -> {
                Intent send = new Intent(Intent.ACTION_SEND);
                send.setType(mime);
                send.putExtra(Intent.EXTRA_STREAM, uri);
                send.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION);
                startActivity(Intent.createChooser(send, "Share guitar video"));
            });
            return true;
        }

        private void closeQuietly() {
            try { if (out != null) out.close(); } catch (Exception ignored) {}
            out = null;
        }
    }
}
