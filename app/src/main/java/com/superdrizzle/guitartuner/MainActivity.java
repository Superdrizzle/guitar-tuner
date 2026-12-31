package com.superdrizzle.guitartuner;

import android.Manifest;
import android.app.Activity;
import android.content.pm.PackageManager;
import android.os.Bundle;
import android.view.View;
import android.view.WindowManager;
import android.webkit.PermissionRequest;
import android.webkit.WebChromeClient;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.app.DownloadManager;
import android.content.Context;
import android.net.Uri;
import android.os.Environment;

import java.util.ArrayList;
import java.util.List;

public class MainActivity extends Activity {
    private static final int REQ_RECORD_AUDIO = 1;
    private WebView webView;
    // WebView getUserMedia requests waiting on the Android runtime
    // permission. Queued (not a single slot): the page auto-starts and
    // may ask more than once; overwriting the pending request left
    // the first one unanswered -> NotAllowedError in JS.
    private final List<PermissionRequest> pendingRequests = new ArrayList<>();
    // Only ONE system permission dialog at a time. Asking again while
    // a request is in flight makes Android auto-deny the new one,
    // which is how "couldn't open audio input (not allowed)" happened
    // even though the user never tapped Deny.
    private boolean permissionInFlight = false;

    private boolean hasMicPermission() {
        return checkSelfPermission(Manifest.permission.RECORD_AUDIO)
                == PackageManager.PERMISSION_GRANTED;
    }

    private void requestMicPermissionOnce() {
        if (permissionInFlight || hasMicPermission()) return;
        permissionInFlight = true;
        requestPermissions(new String[]{Manifest.permission.RECORD_AUDIO},
                REQ_RECORD_AUDIO);
    }

    // Grant only audio capture (never video/other resources the page
    // did not need), and only when Android permission is held.
    private void grantAudio(PermissionRequest request) {
        List<String> grant = new ArrayList<>();
        for (String r : request.getResources()) {
            if (PermissionRequest.RESOURCE_AUDIO_CAPTURE.equals(r)) grant.add(r);
        }
        if (grant.isEmpty()) request.deny();
        else request.grant(grant.toArray(new String[0]));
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
        webView.setWebViewClient(new WebViewClient());
        webView.setWebChromeClient(new WebChromeClient() {
            @Override public void onPermissionRequest(final PermissionRequest request) {
                runOnUiThread(() -> {
                    if (hasMicPermission()) {
                        grantAudio(request);
                    } else {
                        pendingRequests.add(request);
                        requestMicPermissionOnce();
                    }
                });
            }

            @Override public void onPermissionRequestCanceled(PermissionRequest request) {
                runOnUiThread(() -> pendingRequests.remove(request));
            }
        });
        // Ask up front (once). The page also auto-starts and calls
        // getUserMedia; whichever path runs first owns the single
        // dialog, the other queues/retries instead of double-asking.
        requestMicPermissionOnce();
        webView.setDownloadListener((url, userAgent, contentDisposition, mimeType, contentLength) -> {
            DownloadManager.Request req = new DownloadManager.Request(Uri.parse(url));
            req.setMimeType("application/vnd.android.package-archive");
            req.setTitle("Guitar Tuner update");
            req.setDescription("Downloading update… tap when finished to install.");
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
        if (code != REQ_RECORD_AUDIO) return;
        permissionInFlight = false;
        boolean granted = results.length > 0
                && results[0] == PackageManager.PERMISSION_GRANTED;
        for (PermissionRequest r : pendingRequests) {
            if (granted) grantAudio(r); else r.deny();
        }
        pendingRequests.clear();
        // Tell the page: on grant it retries opening the input once
        // (its first attempt raced this dialog); on denial it shows
        // the exact Settings steps. Either input then works.
        if (webView != null) {
            webView.evaluateJavascript(
                    "window.onMicPermissionResult && onMicPermissionResult(" + granted + ")",
                    null);
        }
    }

    @Override public void onBackPressed() {
        if (webView != null && webView.canGoBack()) webView.goBack();
        else super.onBackPressed();
    }
}
