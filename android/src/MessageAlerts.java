package io.github.brickkkkkk.deepchat;

import android.app.NotificationManager;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.net.ConnectivityManager;
import android.net.Network;
import android.os.Handler;
import android.os.Looper;
import android.os.SystemClock;

/**
 * Own one listener across activity and foreground service lifetimes.
 * Only the handler thread mutates state. No WebView runs inside the service.
 */
final class MessageAlerts {
    private static MessageAlerts instance;
    static MessageAlerts get(Context context) {
        if (instance == null) instance = new MessageAlerts(context.getApplicationContext());
        return instance;
    }

    private final Context app;
    private final Handler main = new Handler(Looper.getMainLooper());
    private final SharedPreferences prefs;
    private MainActivity screen;
    private String endpoint = "", previous = "";
    private boolean background, service, connected, pending, denied;
    private SignalStream stream;
    private int attempt;
    private long lastAlert;
    private final Runnable retry = this::start;
    private ConnectivityManager.NetworkCallback network;

    private MessageAlerts(Context app) {
        this.app = app;
        prefs = app.getSharedPreferences("change-events", Context.MODE_PRIVATE);
        String saved = prefs.getString("endpoint", "");
        if (SignalStream.valid(saved)) {
            endpoint = saved;
            previous = prefs.getString("previous", "");
            pending = prefs.getBoolean("pending", false);
            background = true;
        }
    }

    private void save() {
        // Only the optional background service needs the last event after a
        // process restart. Disabling or changing account removes this binding.
        SharedPreferences.Editor edit = prefs.edit().clear();
        if (background) edit.putString("endpoint", endpoint).putString("previous", previous)
                .putBoolean("pending", pending);
        edit.apply();
    }

    private void post(String event) {
        if (screen != null) screen.post(event);
    }

    void state() {
        post("state:" + (endpoint.isEmpty() ? "off" : connected ? "live" : "waiting")
                + ":" + (background ? "on" : "off"));
    }

    void attach(MainActivity current) {
        screen = current;
        if (background && !canRun()) disable();
        if (background && !service) launch();
        denied = false;
        start();
        state();
        if (MessageService.allowed(app)) post("allowed");
        if (pending) post("open");
        else post("resume");
    }

    void detach(MainActivity current) {
        if (screen != current) return;
        screen = null;
        if (!service || !background) stop();
    }

    boolean canRun() {
        return background && !endpoint.isEmpty() && MessageService.allowed(app);
    }

    void service(boolean active) {
        service = active;
        if (!active && screen == null) stop();
        else start();
    }

    void bind(String value) {
        String next = SignalStream.valid(value) ? value : "";
        if (!endpoint.equals(next)) {
            stop();
            disable();
            previous = "";
            lastAlert = 0;
            endpoint = next;
            denied = false;
        }
        start();
        state();
        if (pending && !endpoint.isEmpty()) post("open");
    }

    String endpoint() { return endpoint; }

    void enable() {
        if (screen == null || endpoint.isEmpty() || !MessageService.allowed(app)) {
            post("blocked");
            return;
        }
        background = true;
        denied = false;
        save();
        launch();
        start();
        state();
    }

    private void launch() {
        try {
            app.startForegroundService(new Intent(app, MessageService.class));
        } catch (RuntimeException declined) {
            disable();
            post("blocked");
        }
    }

    void disable() {
        background = false;
        pending = false;
        save();
        app.getSystemService(NotificationManager.class).cancel(MessageService.ALERT_ID);
        if (service) app.stopService(new Intent(app, MessageService.class));
        if (screen == null) stop();
        state();
    }

    void fetched() {
        if (!pending || screen == null) return;
        pending = false;
        save();
        app.getSystemService(NotificationManager.class).cancel(MessageService.ALERT_ID);
    }

    private boolean active() {
        return !endpoint.isEmpty() && !denied && (screen != null || (service && background));
    }

    private void stop() {
        main.removeCallbacks(retry);
        if (network != null) {
            try { app.getSystemService(ConnectivityManager.class).unregisterNetworkCallback(network); }
            catch (RuntimeException ignored) {}
            network = null;
        }
        if (stream != null) stream.stop();
        stream = null;
        connected = false;
        attempt = 0;
    }

    private void start() {
        if (!active() || stream != null) return;
        main.removeCallbacks(retry);
        if (network == null) {
            network = new ConnectivityManager.NetworkCallback() {
                private Network current;
                @Override public void onLost(Network networkLost) {
                    if (this != network || !networkLost.equals(current)) return;
                    main.removeCallbacks(retry);
                    if (stream != null) stream.stop();
                    stream = null;
                    connected = false;
                    state();
                }
                @Override public void onAvailable(Network next) {
                    if (this != network || !active()) return;
                    boolean first = current == null;
                    current = next;
                    if (first && stream != null) return;
                    if (stream != null) stream.stop();
                    stream = null;
                    connected = false;
                    attempt = 0;
                    start();
                    state();
                }
            };
            try { app.getSystemService(ConnectivityManager.class).registerDefaultNetworkCallback(network, main); }
            catch (RuntimeException unavailable) { network = null; }
        }
        long started = SystemClock.elapsedRealtime();
        SignalStream source = new SignalStream();
        stream = source;
        source.start(endpoint, new SignalStream.Sink() {
            public void put(String marker) {
                main.post(() -> { if (stream == source) changed(marker); });
            }
            public void closed(boolean revoked) {
                main.post(() -> {
                    if (stream != source) return;
                    stream = null;
                    connected = false;
                    denied = revoked;
                    if (revoked) {
                        post("refresh");
                        stop();
                        disable();
                    } else if (active()) {
                        if (SystemClock.elapsedRealtime() - started > 30000) attempt = 0;
                        long delay = Math.min(60000L, 1000L << Math.min(attempt++, 6));
                        main.postDelayed(retry, delay);
                    }
                    state();
                });
            }
        });
    }

    private void changed(String marker) {
        if (!active()) return;
        boolean initial = !connected;
        boolean first = previous.isEmpty();
        boolean alert = SignalStream.shouldAlert(previous, marker);
        boolean changed = !marker.equals(previous);
        if (initial) {
            connected = true;
            state();
        }
        if (changed) {
            previous = marker;
            if (background) save();
        }
        // A snapshot establishes a baseline. Null is a valid initial value and
        // may also mean that the service removed the enrollment.
        if (SignalStream.EMPTY.equals(marker) && changed && !first) {
            post("refresh");
            disable();
            return;
        }
        if (screen != null) {
            if (initial || changed) post("wake");
        } else if (alert) {
            if (!canRun()) {
                disable();
                return;
            }
            pending = true;
            save();
            long now = SystemClock.elapsedRealtime();
            try { MessageService.alert(app, lastAlert > 0 && now - lastAlert < 5000); }
            catch (RuntimeException denied) { disable(); }
            finally { lastAlert = now; }
        }
    }
}
