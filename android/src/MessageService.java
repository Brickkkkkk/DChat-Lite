package io.github.brickkkkkk.deepchat;

import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.app.Service;
import android.content.Context;
import android.content.Intent;
import android.os.IBinder;
import android.content.pm.ServiceInfo;
import android.os.Build;

/** User-started background alerts. The service has no access to the WebView keys. */
public final class MessageService extends Service {
    private static final String WATCH = "deepchat-connection";
    private static final String ALERT = "deepchat-messages";
    private static final String STOP = "stop";
    private static final int STATUS_ID = 80;
    static final int ALERT_ID = 81;

    static boolean allowed(Context context) {
        NotificationManager manager = context.getSystemService(NotificationManager.class);
        if (!manager.areNotificationsEnabled()) return false;
        for (String id : new String[] {WATCH, ALERT}) {
            NotificationChannel channel = manager.getNotificationChannel(id);
            if (channel != null && channel.getImportance() == NotificationManager.IMPORTANCE_NONE) return false;
        }
        return true;
    }

    private static Notification.Builder base(Context context, String id) {
        Intent open = new Intent(context, MainActivity.class)
                .addFlags(Intent.FLAG_ACTIVITY_CLEAR_TOP | Intent.FLAG_ACTIVITY_SINGLE_TOP);
        PendingIntent tap = PendingIntent.getActivity(context, 0, open, PendingIntent.FLAG_IMMUTABLE);
        return new Notification.Builder(context, id)
                .setSmallIcon(R.drawable.notify_message)
                .setVisibility(Notification.VISIBILITY_PRIVATE)
                .setContentTitle("DeepChat").setContentIntent(tap);
    }

    static void alert(Context context, boolean quiet) {
        NotificationManager manager = context.getSystemService(NotificationManager.class);
        Notification message = base(context, ALERT)
                .setCategory(Notification.CATEGORY_MESSAGE)
                .setContentText("你有新消息").setOnlyAlertOnce(quiet).setAutoCancel(true).build();
        manager.notify(ALERT_ID, message);
    }

    private Notification indicator() {
        NotificationManager manager = getSystemService(NotificationManager.class);
        manager.createNotificationChannel(new NotificationChannel(WATCH, "后台连接", NotificationManager.IMPORTANCE_LOW));
        manager.createNotificationChannel(new NotificationChannel(ALERT, "新消息", NotificationManager.IMPORTANCE_HIGH));
        Intent intent = new Intent(this, MessageService.class).setAction(STOP);
        PendingIntent stop = PendingIntent.getService(this, 1, intent, PendingIntent.FLAG_IMMUTABLE);
        Notification.Action action = new Notification.Action.Builder(null, "关闭后台提醒", stop).build();
        Notification.Builder status = base(this, WATCH).setOngoing(true).setOnlyAlertOnce(true)
                .setCategory(Notification.CATEGORY_SERVICE).setShowWhen(false)
                .setContentText("后台提醒已开启").addAction(action);
        if (Build.VERSION.SDK_INT >= 31)
            status.setForegroundServiceBehavior(Notification.FOREGROUND_SERVICE_IMMEDIATE);
        return status.build();
    }

    @Override public int onStartCommand(Intent intent, int flags, int id) {
        MessageAlerts alerts = MessageAlerts.get(this);
        if ((intent != null && STOP.equals(intent.getAction())) || !alerts.canRun()) {
            alerts.disable();
            stopSelf();
            return START_NOT_STICKY;
        }
        try {
            Notification notification = indicator();
            if (Build.VERSION.SDK_INT >= 34)
                startForeground(STATUS_ID, notification, ServiceInfo.FOREGROUND_SERVICE_TYPE_REMOTE_MESSAGING);
            else startForeground(STATUS_ID, notification);
        } catch (RuntimeException denied) {
            alerts.disable();
            stopSelf();
            return START_NOT_STICKY;
        }
        alerts.service(true);
        return START_STICKY;
    }

    @Override public void onDestroy() {
        MessageAlerts.get(this).service(false);
        stopForeground(STOP_FOREGROUND_REMOVE);
        super.onDestroy();
    }

    @Override public IBinder onBind(Intent ignored) { return null; }
}
