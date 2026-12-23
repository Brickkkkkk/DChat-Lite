package io.github.brickkkkkk.deepchat;

import java.io.BufferedReader;
import java.io.IOException;
import java.io.InputStreamReader;
import java.io.Reader;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

import javax.net.ssl.HttpsURLConnection;

// A single read-only RTDB listener. Its input is an opaque change marker,
// never a mailbox credential, message, device identifier or deep link.
final class SignalStream {
    interface Sink {
        void put(String marker);
        void closed(boolean denied);
    }

    static final String EMPTY = "00000000000000000000000000000000";
    private static final String LABEL = "[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?";
    private static final Pattern ENDPOINT = Pattern.compile(
            "https://(" + LABEL + ")(\\.firebaseio\\.com|\\." + LABEL + "\\.firebasedatabase\\.app)"
            + "(/signals/[0-9a-f]{64}\\.json)");
    private static final Pattern DATA = Pattern.compile(
            "\\{\\s*\"path\"\\s*:\\s*\"/\"\\s*,\\s*\"data\"\\s*:\\s*(?:null|\"([0-9a-f]{32})\")\\s*\\}");
    private static final Pattern REVERSED = Pattern.compile(
            "\\{\\s*\"data\"\\s*:\\s*(?:null|\"([0-9a-f]{32})\")\\s*,\\s*\"path\"\\s*:\\s*\"/\"\\s*\\}");

    static boolean shouldAlert(String previous, String marker) {
        return !previous.isEmpty() && !previous.equals(marker) && !EMPTY.equals(marker);
    }

    static boolean valid(String url) {
        return url != null && url.length() <= 300 && ENDPOINT.matcher(url).matches();
    }

    static boolean redirect(String endpoint, String location) {
        if (!valid(endpoint) || location == null || location.length() > 400) return false;
        Matcher source = ENDPOINT.matcher(endpoint);
        if (!source.matches()) return false;
        String root = location.split("\\?", 2)[0];
        Matcher dest = ENDPOINT.matcher(root);
        if (!dest.matches() || !source.group(2).equals(dest.group(2))
                || !source.group(3).equals(dest.group(3))) return false;
        return location.equals(root + "?ns=" + source.group(1)) || location.equals(root);
    }

    // Bound both input lines and each event. A malformed server must not be
    // able to hold the app's memory or trigger a fetch loop with arbitrary data.
    private static String line(Reader input) throws IOException {
        StringBuilder out = new StringBuilder();
        for (;;) {
            int c = input.read();
            if (c == -1) throw new IOException();
            if (c == '\n') return out.toString();
            if (out.length() >= 1024) throw new IOException();
            if (c != '\r') out.append((char)c);
        }
    }

    static boolean events(Reader input, Sink sink) throws IOException {
        String type = "", data = "";
        for (;;) {
            String text = line(input);
            if (!text.isEmpty()) {
                if (text.startsWith("event:")) type = text.substring(6).trim();
                if (text.startsWith("data:")) {
                    if (data.length() + text.length() > 1024) throw new IOException();
                    data += text.substring(5).trim();
                }
                continue;
            }
            if ("cancel".equals(type) || "auth_revoked".equals(type)) return true;
            if ("put".equals(type) || "patch".equals(type)) {
                Matcher m = DATA.matcher(data);
                if (!m.matches()) m = REVERSED.matcher(data);
                if (!m.matches()) throw new IOException();
                sink.put(m.group(1) == null ? EMPTY : m.group(1));
            }
            data = type = "";
        }
    }

    private volatile HttpsURLConnection active;
    private volatile boolean stopped;

    void stop() {
        stopped = true;
        HttpsURLConnection old = active;
        // Some Android versions close the underlying TLS stream synchronously.
        if (old != null) new Thread(old::disconnect, "DeepChat-close").start();
    }

    void start(String endpoint, Sink sink) {
        if (!valid(endpoint)) throw new IllegalArgumentException();
        new Thread(() -> {
            boolean denied = false;
            try {
                String url = endpoint;
                for (int hop = 0; !stopped && hop <= 3; hop++) {
                    HttpsURLConnection connection = (HttpsURLConnection) new URL(url).openConnection();
                    active = connection;
                    try {
                        if (stopped) return;
                        connection.setUseCaches(false);
                        connection.setInstanceFollowRedirects(false);
                        connection.setConnectTimeout(12000);
                        connection.setReadTimeout(65000);
                        connection.setRequestProperty("Accept", "text/event-stream");
                        connection.setRequestProperty("Accept-Encoding", "identity");
                        connection.setRequestProperty("Cache-Control", "no-cache");
                        int code = connection.getResponseCode();
                        if (code == 307) {
                            url = connection.getHeaderField("Location");
                            if (!redirect(endpoint, url)) throw new IOException();
                            continue;
                        }
                        if (code == 401 || code == 403 || code == 410) {
                            denied = true;
                            break;
                        }
                        String mime = connection.getContentType();
                        if (code != 200 || mime == null ||
                                !"text/event-stream".equalsIgnoreCase(mime.split(";", 2)[0].trim()))
                            throw new IOException();
                        try (Reader in = new BufferedReader(new InputStreamReader(
                                connection.getInputStream(), StandardCharsets.UTF_8))) {
                            denied = events(in, sink);
                            break;
                        }
                    } finally {
                        active = null;
                        connection.disconnect();
                    }
                }
            } catch (IOException | RuntimeException ignored) {
                // Do not log network exception text, which can contain the URL.
            } finally {
                if (!stopped) sink.closed(denied);
            }
        }, "DeepChat-signals").start();
    }
}
