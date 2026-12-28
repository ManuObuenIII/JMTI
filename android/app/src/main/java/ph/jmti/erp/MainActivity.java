package ph.jmti.erp;

import android.Manifest;
import android.app.Activity;
import android.app.KeyguardManager;
import android.app.NotificationManager;
import android.content.ClipData;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.view.WindowManager;
import android.provider.MediaStore;
import android.webkit.CookieManager;
import android.webkit.GeolocationPermissions;
import android.webkit.JavascriptInterface;
import android.webkit.PermissionRequest;
import android.webkit.ValueCallback;
import android.webkit.WebChromeClient;
import android.webkit.WebResourceRequest;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;

import androidx.core.content.FileProvider;

import com.google.firebase.messaging.FirebaseMessaging;

import java.io.File;
import java.util.ArrayList;

/**
 * JMTI ERP: the JMTI Operations page (served from GitHub) in a full-screen window, with the phone's camera,
 * gallery, microphone (voice calls) and location.
 */
public class MainActivity extends Activity {

    static final String APP_URL = "https://manuobueniii.github.io/JMTI/";
    static final int REQ_FILE = 51, REQ_START = 61, REQ_GEO = 62, REQ_WEB = 63;

    /** True while the app is on screen: PushService then shows nothing, the page handles it. */
    static volatile boolean visible = false;

    private WebView web;
    private ValueCallback<Uri[]> fileCallback;
    private Uri cameraUri;
    private File cameraFile;
    private GeolocationPermissions.Callback geoCallback;
    private String geoOrigin;
    private PermissionRequest webRequest;

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        web = new WebView(this);
        setContentView(web);

        WebSettings s = web.getSettings();
        s.setJavaScriptEnabled(true);
        s.setDomStorageEnabled(true);
        s.setDatabaseEnabled(true);
        s.setGeolocationEnabled(true);
        s.setMediaPlaybackRequiresUserGesture(false);
        s.setSupportMultipleWindows(false);
        s.setAllowFileAccess(false);
        s.setTextZoom(100);
        // The page shows an "open in Chrome" screen inside other apps' built-in browsers ("; wv" in the name). This is its own app.
        s.setUserAgentString(s.getUserAgentString().replace("; wv", "") + " JMTIApp/" + appVersion());
        CookieManager.getInstance().setAcceptCookie(true);

        web.addJavascriptInterface(new Bridge(), "AndroidJMTI");
        web.setWebViewClient(new Client());
        web.setWebChromeClient(new Chrome());
        web.setDownloadListener((url, userAgent, contentDisposition, mimetype, contentLength) -> openOutside(Uri.parse(url)));

        if (savedInstanceState != null) web.restoreState(savedInstanceState);
        else web.loadUrl(APP_URL);

        askStartPermissions();
        PushService.channels(this);
        fetchPushToken();
        fromNotification(getIntent());
    }

    /** Asks Firebase for this phone's push address; the page sends it to the JMTI server after sign-in. */
    private void fetchPushToken() {
        try {
            FirebaseMessaging.getInstance().getToken().addOnCompleteListener(task -> {
                try { if (task.isSuccessful() && task.getResult() != null) PushService.prefs(this).edit().putString("token", task.getResult()).apply(); } catch (Exception ignored) { }
            });
        } catch (Throwable ignored) { }   // Firebase not set up in this build: the app works, without notifications
    }

    @Override
    protected void onNewIntent(Intent intent) {
        super.onNewIntent(intent);
        setIntent(intent);
        fromNotification(intent);
    }

    /** Opened from the ringing notification: show over the lock screen; Answer is passed to the page (takeAnswer). */
    private void fromNotification(Intent intent) {
        if (intent == null || intent.getAction() == null) return;
        String action = intent.getAction(), call = intent.getStringExtra("call");
        boolean ringing = "ph.jmti.erp.ANSWER".equals(action) || "ph.jmti.erp.RINGING".equals(action);
        if (!ringing) return;
        try { getSystemService(NotificationManager.class).cancel(PushService.CALL_NOTE); } catch (Exception ignored) { }
        if (Build.VERSION.SDK_INT >= 27) {
            setShowWhenLocked(true);
            setTurnScreenOn(true);
            if ("ph.jmti.erp.ANSWER".equals(action)) {
                try { KeyguardManager km = getSystemService(KeyguardManager.class); if (km != null) km.requestDismissKeyguard(this, null); } catch (Exception ignored) { }
            }
        } else {
            getWindow().addFlags(WindowManager.LayoutParams.FLAG_SHOW_WHEN_LOCKED | WindowManager.LayoutParams.FLAG_TURN_SCREEN_ON);
        }
        getWindow().addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
        if ("ph.jmti.erp.ANSWER".equals(action) && call != null) PushService.prefs(this).edit().putString("answer", call).putLong("answerAt", System.currentTimeMillis()).apply();
    }

    private String appVersion() {
        try { return getPackageManager().getPackageInfo(getPackageName(), 0).versionName; } catch (Exception e) { return "1"; }
    }

    private boolean has(String permission) {
        return checkSelfPermission(permission) == PackageManager.PERMISSION_GRANTED;
    }

    /** First open: camera, microphone (photos, scans, voice calls) and, on Android 13+, showing notifications. */
    private void askStartPermissions() {
        ArrayList<String> need = new ArrayList<>();
        if (!has(Manifest.permission.CAMERA)) need.add(Manifest.permission.CAMERA);
        if (!has(Manifest.permission.RECORD_AUDIO)) need.add(Manifest.permission.RECORD_AUDIO);
        if (Build.VERSION.SDK_INT >= 33 && !has(Manifest.permission.POST_NOTIFICATIONS)) need.add(Manifest.permission.POST_NOTIFICATIONS);
        if (!need.isEmpty()) requestPermissions(need.toArray(new String[0]), REQ_START);
    }

    private void openOutside(Uri uri) {
        try { startActivity(new Intent(Intent.ACTION_VIEW, uri).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)); } catch (Exception ignored) { }
    }

    /** Links: the app's own page stays inside; phone, SMS, maps and other sites open in their own apps. */
    private class Client extends WebViewClient {
        @Override
        public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest request) {
            Uri u = request.getUrl();
            String scheme = u.getScheme() == null ? "" : u.getScheme();
            String host = u.getHost() == null ? "" : u.getHost();
            if ((scheme.equals("https") || scheme.equals("http")) && host.equals("manuobueniii.github.io")) return false;
            if (!request.isForMainFrame() && (scheme.equals("https") || scheme.equals("http"))) return false;
            openOutside(u);
            return true;
        }
    }

    private class Chrome extends WebChromeClient {
        @Override
        public void onGeolocationPermissionsShowPrompt(String origin, GeolocationPermissions.Callback callback) {
            if (has(Manifest.permission.ACCESS_FINE_LOCATION)) { callback.invoke(origin, true, false); return; }
            geoOrigin = origin; geoCallback = callback;
            requestPermissions(new String[]{Manifest.permission.ACCESS_FINE_LOCATION}, REQ_GEO);
        }

        @Override
        public void onPermissionRequest(PermissionRequest request) {
            ArrayList<String> need = new ArrayList<>();
            for (String r : request.getResources()) {
                if (PermissionRequest.RESOURCE_AUDIO_CAPTURE.equals(r) && !has(Manifest.permission.RECORD_AUDIO)) need.add(Manifest.permission.RECORD_AUDIO);
                if (PermissionRequest.RESOURCE_VIDEO_CAPTURE.equals(r) && !has(Manifest.permission.CAMERA)) need.add(Manifest.permission.CAMERA);
            }
            if (need.isEmpty()) { request.grant(request.getResources()); return; }
            webRequest = request;
            requestPermissions(need.toArray(new String[0]), REQ_WEB);
        }

        @Override
        public boolean onShowFileChooser(WebView view, ValueCallback<Uri[]> callback, FileChooserParams params) {
            if (fileCallback != null) fileCallback.onReceiveValue(null);
            fileCallback = callback;
            boolean image = false, audio = false;
            String[] types = params.getAcceptTypes();
            if (types != null) for (String t : types) {
                if (t == null) continue;
                if (t.startsWith("image")) image = true;
                if (t.startsWith("audio")) audio = true;
            }
            Intent pick = new Intent(Intent.ACTION_GET_CONTENT);
            pick.addCategory(Intent.CATEGORY_OPENABLE);
            pick.setType(image ? "image/*" : audio ? "audio/*" : "*/*");
            if (params.getMode() == FileChooserParams.MODE_OPEN_MULTIPLE) pick.putExtra(Intent.EXTRA_ALLOW_MULTIPLE, true);

            ArrayList<Intent> extra = new ArrayList<>();
            cameraUri = null; cameraFile = null;
            if ((image || !audio) && has(Manifest.permission.CAMERA)) {
                try {
                    File dir = new File(getCacheDir(), "camera");
                    if (!dir.exists()) dir.mkdirs();
                    cameraFile = File.createTempFile("photo_", ".jpg", dir);
                    cameraUri = FileProvider.getUriForFile(MainActivity.this, getPackageName() + ".files", cameraFile);
                    Intent cam = new Intent(MediaStore.ACTION_IMAGE_CAPTURE);
                    cam.putExtra(MediaStore.EXTRA_OUTPUT, cameraUri);
                    cam.setClipData(ClipData.newRawUri("photo", cameraUri));
                    cam.addFlags(Intent.FLAG_GRANT_WRITE_URI_PERMISSION | Intent.FLAG_GRANT_READ_URI_PERMISSION);
                    extra.add(cam);
                } catch (Exception e) { cameraUri = null; cameraFile = null; }
            }
            if (audio) extra.add(new Intent(MediaStore.Audio.Media.RECORD_SOUND_ACTION));

            Intent chooser = Intent.createChooser(pick, image ? "Camera o Gallery" : "Pumili ng file");
            chooser.putExtra(Intent.EXTRA_INITIAL_INTENTS, extra.toArray(new Intent[0]));
            try {
                startActivityForResult(chooser, REQ_FILE);
            } catch (Exception e) {
                fileCallback = null;
                return false;
            }
            return true;
        }
    }

    @Override
    protected void onActivityResult(int requestCode, int resultCode, Intent data) {
        super.onActivityResult(requestCode, resultCode, data);
        if (requestCode != REQ_FILE || fileCallback == null) return;
        Uri[] result = null;
        if (resultCode == RESULT_OK) {
            if (data != null && data.getClipData() != null && data.getData() == null) {
                ClipData clip = data.getClipData();
                result = new Uri[clip.getItemCount()];
                for (int i = 0; i < clip.getItemCount(); i++) result[i] = clip.getItemAt(i).getUri();
            } else if (data != null && data.getData() != null) {
                result = new Uri[]{data.getData()};
            } else if (cameraUri != null && cameraFile != null && cameraFile.length() > 0) {
                result = new Uri[]{cameraUri};
            }
        }
        fileCallback.onReceiveValue(result);
        fileCallback = null;
    }

    @Override
    public void onRequestPermissionsResult(int requestCode, String[] permissions, int[] grantResults) {
        super.onRequestPermissionsResult(requestCode, permissions, grantResults);
        if (requestCode == REQ_GEO && geoCallback != null) {
            geoCallback.invoke(geoOrigin, has(Manifest.permission.ACCESS_FINE_LOCATION), false);
            geoCallback = null;
        }
        if (requestCode == REQ_WEB && webRequest != null) {
            boolean ok = true;
            for (int g : grantResults) if (g != PackageManager.PERMISSION_GRANTED) ok = false;
            if (ok) webRequest.grant(webRequest.getResources()); else webRequest.deny();
            webRequest = null;
        }
    }

    /** What the page can call: window.AndroidJMTI. */
    public class Bridge {
        @JavascriptInterface
        public boolean isApp() { return true; }

        /** A voice call starts (true) or ends (false): call sound mode, screen off at the ear. */
        @JavascriptInterface
        public void callAudio(final boolean on) { runOnUiThread(() -> setCallAudio(on)); }

        /** true = loudspeaker, false = the ear piece (or a connected headset). */
        @JavascriptInterface
        public void setSpeaker(final boolean on) { runOnUiThread(() -> routeSpeaker(on)); }

        /** This phone's push address ("" until Firebase has given one). */
        @JavascriptInterface
        public String pushToken() { return PushService.prefs(MainActivity.this).getString("token", ""); }

        /** The call id if Answer was pressed on its notification in the last minute (given once), else "". */
        @JavascriptInterface
        public String takeAnswer(String callId) {
            android.content.SharedPreferences p = PushService.prefs(MainActivity.this);
            String id = p.getString("answer", "");
            if (id.isEmpty() || callId == null || !id.equals(callId)) return "";
            boolean fresh = System.currentTimeMillis() - p.getLong("answerAt", 0) < 60000;
            p.edit().remove("answer").apply();
            return fresh ? id : "";
        }

        @JavascriptInterface
        public String version() { return appVersion(); }
    }

    // ---------- where a call is heard ----------
    private android.os.PowerManager.WakeLock earLock;
    private boolean inCall = false;

    private void setCallAudio(boolean on) {
        try {
            android.media.AudioManager am = (android.media.AudioManager) getSystemService(AUDIO_SERVICE);
            if (on) {
                inCall = true;
                am.setMode(android.media.AudioManager.MODE_IN_COMMUNICATION);
                setVolumeControlStream(android.media.AudioManager.STREAM_VOICE_CALL);
            } else {
                inCall = false;
                if (Build.VERSION.SDK_INT >= 31) am.clearCommunicationDevice(); else am.setSpeakerphoneOn(false);
                am.setMode(android.media.AudioManager.MODE_NORMAL);
                setVolumeControlStream(android.media.AudioManager.USE_DEFAULT_STREAM_TYPE);
                earScreen(false);
            }
        } catch (Exception ignored) { }
    }

    private void routeSpeaker(boolean speaker) {
        try {
            android.media.AudioManager am = (android.media.AudioManager) getSystemService(AUDIO_SERVICE);
            if (Build.VERSION.SDK_INT >= 31) {
                if (speaker) {
                    for (android.media.AudioDeviceInfo d : am.getAvailableCommunicationDevices()) {
                        if (d.getType() == android.media.AudioDeviceInfo.TYPE_BUILTIN_SPEAKER) { am.setCommunicationDevice(d); break; }
                    }
                } else {
                    // a headset or earbuds if one is connected, else the ear piece
                    android.media.AudioDeviceInfo pick = null;
                    for (android.media.AudioDeviceInfo d : am.getAvailableCommunicationDevices()) {
                        int t = d.getType();
                        if (t == android.media.AudioDeviceInfo.TYPE_BLUETOOTH_SCO || t == android.media.AudioDeviceInfo.TYPE_WIRED_HEADSET
                                || t == android.media.AudioDeviceInfo.TYPE_WIRED_HEADPHONES || t == android.media.AudioDeviceInfo.TYPE_USB_HEADSET || t == android.media.AudioDeviceInfo.TYPE_BLE_HEADSET) { pick = d; break; }
                        if (t == android.media.AudioDeviceInfo.TYPE_BUILTIN_EARPIECE && pick == null) pick = d;
                    }
                    if (pick != null) am.setCommunicationDevice(pick); else am.clearCommunicationDevice();
                }
            } else {
                am.setSpeakerphoneOn(speaker);
            }
            earScreen(inCall && !speaker);
        } catch (Exception ignored) { }
    }

    /** At the ear the screen goes dark (so the cheek presses nothing), like a phone call. */
    private void earScreen(boolean on) {
        try {
            if (on) {
                if (earLock == null) {
                    android.os.PowerManager pm = (android.os.PowerManager) getSystemService(POWER_SERVICE);
                    if (!pm.isWakeLockLevelSupported(android.os.PowerManager.PROXIMITY_SCREEN_OFF_WAKE_LOCK)) return;
                    earLock = pm.newWakeLock(android.os.PowerManager.PROXIMITY_SCREEN_OFF_WAKE_LOCK, "jmti:call");
                    earLock.setReferenceCounted(false);
                }
                if (!earLock.isHeld()) earLock.acquire(2 * 60 * 60 * 1000L);
            } else if (earLock != null && earLock.isHeld()) {
                earLock.release();
            }
        } catch (Exception ignored) { }
    }

    @Override
    public void onBackPressed() {
        if (web != null && web.canGoBack()) web.goBack(); else moveTaskToBack(true);
    }

    @Override
    protected void onSaveInstanceState(Bundle outState) {
        super.onSaveInstanceState(outState);
        if (web != null) web.saveState(outState);
    }

    @Override
    protected void onResume() { super.onResume(); visible = true; if (web != null) web.onResume(); }

    @Override
    protected void onPause() { visible = false; if (web != null && !inCall) web.onPause(); super.onPause(); }
}
