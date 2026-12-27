package ph.jmti.erp;

import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.media.AudioAttributes;
import android.media.RingtoneManager;
import android.net.Uri;
import android.os.Build;

import androidx.core.app.NotificationCompat;

import com.google.firebase.messaging.FirebaseMessagingService;
import com.google.firebase.messaging.RemoteMessage;

import java.util.Map;

/**
 * Messages from the JMTI server (Firebase Cloud Messaging), also while the app is closed or the phone is locked:
 *   call      an incoming voice call: rings with Answer / Decline, full screen on a locked phone
 *   call_end  that call stopped ringing (answered elsewhere, cancelled, declined, missed)
 *   chat      a new chat message
 *   alert     a JMTI ALERTS line
 * Nothing is shown while the app is open on screen: the page already shows and rings there.
 */
public class PushService extends FirebaseMessagingService {

    static final String PREFS = "push";
    static final String CH_CALLS = "calls_v1", CH_CHAT = "chat_v1", CH_ALERTS = "alerts_v1", CH_MISSED = "missed_v1";
    static final int CALL_NOTE = 7001;
    static final long RING_MS = 45000;

    static SharedPreferences prefs(Context c) { return c.getSharedPreferences(PREFS, Context.MODE_PRIVATE); }

    @Override
    public void onNewToken(String token) {
        prefs(this).edit().putString("token", token).apply();
    }

    @Override
    public void onMessageReceived(RemoteMessage message) {
        Map<String, String> d = message.getData();
        if (d == null) return;
        String type = val(d, "type");
        channels(this);
        if ("call".equals(type)) incomingCall(d);
        else if ("call_end".equals(type)) callEnded(d);
        else if ("chat".equals(type) || "alert".equals(type)) chat(d, "alert".equals(type));
    }

    private static String val(Map<String, String> d, String k) { String v = d.get(k); return v == null ? "" : v; }

    static void channels(Context c) {
        if (Build.VERSION.SDK_INT < 26) return;
        NotificationManager nm = c.getSystemService(NotificationManager.class);
        if (nm.getNotificationChannel(CH_CALLS) == null) {
            NotificationChannel ch = new NotificationChannel(CH_CALLS, "Incoming calls", NotificationManager.IMPORTANCE_HIGH);
            ch.setDescription("Rings when someone calls you in JMTI");
            Uri ring = RingtoneManager.getDefaultUri(RingtoneManager.TYPE_RINGTONE);
            ch.setSound(ring, new AudioAttributes.Builder().setUsage(AudioAttributes.USAGE_NOTIFICATION_RINGTONE).setContentType(AudioAttributes.CONTENT_TYPE_SONIFICATION).build());
            ch.enableVibration(true);
            ch.setVibrationPattern(new long[]{0, 800, 600, 800, 600, 800});
            ch.setLockscreenVisibility(Notification.VISIBILITY_PUBLIC);
            ch.setBypassDnd(false);
            nm.createNotificationChannel(ch);
        }
        if (nm.getNotificationChannel(CH_CHAT) == null) {
            NotificationChannel ch = new NotificationChannel(CH_CHAT, "Messages", NotificationManager.IMPORTANCE_HIGH);
            ch.setDescription("New chat messages");
            nm.createNotificationChannel(ch);
        }
        if (nm.getNotificationChannel(CH_ALERTS) == null) {
            NotificationChannel ch = new NotificationChannel(CH_ALERTS, "JMTI alerts", NotificationManager.IMPORTANCE_HIGH);
            ch.setDescription("Alerts from JMTI ALERTS");
            nm.createNotificationChannel(ch);
        }
        if (nm.getNotificationChannel(CH_MISSED) == null) {
            NotificationChannel ch = new NotificationChannel(CH_MISSED, "Missed calls", NotificationManager.IMPORTANCE_DEFAULT);
            nm.createNotificationChannel(ch);
        }
    }

    private PendingIntent open(int code, String action, String callId) {
        Intent i = new Intent(this, MainActivity.class).setAction(action)
                .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_ACTIVITY_SINGLE_TOP | Intent.FLAG_ACTIVITY_CLEAR_TOP);
        if (callId != null) i.putExtra("call", callId);
        return PendingIntent.getActivity(this, code, i, PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE);
    }

    private void incomingCall(Map<String, String> d) {
        String id = val(d, "id"), name = val(d, "title");
        if (id.isEmpty()) return;
        prefs(this).edit().putString("ringing", id).putString("ringingName", name).putString("api", val(d, "api")).putLong("ringingAt", System.currentTimeMillis()).apply();
        if (MainActivity.visible) return;      // the page is on screen and rings by itself

        Intent dec = new Intent(this, DeclineReceiver.class).setAction("ph.jmti.erp.DECLINE").putExtra("call", id).putExtra("api", val(d, "api"));
        PendingIntent decline = PendingIntent.getBroadcast(this, 2, dec, PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE);
        PendingIntent answer = open(1, "ph.jmti.erp.ANSWER", id);
        PendingIntent show = open(3, "ph.jmti.erp.RINGING", id);

        NotificationCompat.Builder b = new NotificationCompat.Builder(this, CH_CALLS)
                .setSmallIcon(android.R.drawable.sym_call_incoming)
                .setContentTitle(name.isEmpty() ? "JMTI" : name)
                .setContentText("Incoming voice call")
                .setCategory(NotificationCompat.CATEGORY_CALL)
                .setPriority(NotificationCompat.PRIORITY_MAX)
                .setVisibility(NotificationCompat.VISIBILITY_PUBLIC)
                .setOngoing(true)
                .setAutoCancel(false)
                .setTimeoutAfter(RING_MS)
                .setContentIntent(show)
                .setFullScreenIntent(show, true)
                .addAction(android.R.drawable.ic_menu_close_clear_cancel, "Decline", decline)
                .addAction(android.R.drawable.sym_action_call, "Answer", answer);
        if (Build.VERSION.SDK_INT < 26) {
            b.setSound(RingtoneManager.getDefaultUri(RingtoneManager.TYPE_RINGTONE)).setVibrate(new long[]{0, 800, 600, 800, 600, 800});
        }
        Notification n = b.build();
        n.flags |= Notification.FLAG_INSISTENT;       // keep ringing until answered, declined or timed out
        try { getSystemService(NotificationManager.class).notify(CALL_NOTE, n); } catch (Exception ignored) { }
    }

    private void callEnded(Map<String, String> d) {
        String id = val(d, "id"), why = val(d, "why"), name = val(d, "title");
        SharedPreferences p = prefs(this);
        if (!id.equals(p.getString("ringing", ""))) return;
        p.edit().remove("ringing").remove("answer").apply();
        NotificationManager nm = getSystemService(NotificationManager.class);
        nm.cancel(CALL_NOTE);
        if (("missed".equals(why) || "lost".equals(why)) && !MainActivity.visible) {
            Notification n = new NotificationCompat.Builder(this, CH_MISSED)
                    .setSmallIcon(android.R.drawable.sym_call_missed)
                    .setContentTitle("Missed call")
                    .setContentText(name.isEmpty() ? "JMTI voice call" : name)
                    .setAutoCancel(true)
                    .setContentIntent(open(4, "ph.jmti.erp.OPEN", null))
                    .build();
            try { nm.notify(("missed-" + id).hashCode(), n); } catch (Exception ignored) { }
        }
    }

    private void chat(Map<String, String> d, boolean alert) {
        if (MainActivity.visible) return;
        String title = val(d, "title"), body = val(d, "body"), conv = val(d, "conv"), group = val(d, "group");
        NotificationCompat.Builder b = new NotificationCompat.Builder(this, alert ? CH_ALERTS : CH_CHAT)
                .setSmallIcon(alert ? android.R.drawable.stat_notify_error : android.R.drawable.stat_notify_chat)
                .setContentTitle(title.isEmpty() ? "JMTI" : title)
                .setContentText(body)
                .setStyle(new NotificationCompat.BigTextStyle().bigText(body))
                .setCategory(NotificationCompat.CATEGORY_MESSAGE)
                .setPriority(NotificationCompat.PRIORITY_HIGH)
                .setAutoCancel(true)
                .setContentIntent(open(5, "ph.jmti.erp.OPEN", null));
        if (!group.isEmpty()) b.setSubText(group.replace("#", "").toUpperCase());
        // one notification per conversation: a newer message replaces the older one from the same person or group
        int nid = ((alert ? "alert" : "chat") + ":" + (conv.isEmpty() ? "team" : conv)).hashCode();
        try { getSystemService(NotificationManager.class).notify(nid, b.build()); } catch (Exception ignored) { }
    }
}
