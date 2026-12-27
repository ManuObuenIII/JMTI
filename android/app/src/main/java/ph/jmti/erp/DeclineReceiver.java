package ph.jmti.erp;

import android.app.NotificationManager;
import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;

import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.URL;

/** Decline on the ringing notification: stops the ring here and tells the JMTI server, so the caller sees it at once. */
public class DeclineReceiver extends BroadcastReceiver {
    @Override
    public void onReceive(Context context, Intent intent) {
        final String id = intent.getStringExtra("call"), api = intent.getStringExtra("api");
        final SharedPreferences p = PushService.prefs(context);
        final String token = p.getString("token", "");
        p.edit().remove("ringing").remove("answer").apply();
        context.getSystemService(NotificationManager.class).cancel(PushService.CALL_NOTE);
        if (id == null || api == null || !api.startsWith("https://") || token.isEmpty()) return;
        final PendingResult pending = goAsync();
        new Thread(() -> {
            try {
                HttpURLConnection c = (HttpURLConnection) new URL(api + "/push/decline").openConnection();
                c.setRequestMethod("POST");
                c.setConnectTimeout(8000);
                c.setReadTimeout(8000);
                c.setDoOutput(true);
                c.setRequestProperty("Content-Type", "text/plain;charset=utf-8");
                String body = "{\"token\":\"" + token.replace("\\", "").replace("\"", "") + "\",\"id\":\"" + id.replace("\\", "").replace("\"", "") + "\"}";
                try (OutputStream o = c.getOutputStream()) { o.write(body.getBytes("UTF-8")); }
                c.getResponseCode();
                c.disconnect();
            } catch (Exception ignored) {
            } finally {
                pending.finish();
            }
        }).start();
    }
}
