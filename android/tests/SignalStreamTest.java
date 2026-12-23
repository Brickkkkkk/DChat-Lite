package io.github.brickkkkkk.deepchat;

import java.io.IOException;
import java.io.StringReader;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.List;

// Offline JVM checks. java -ea is deliberately required for this standalone test.
public final class SignalStreamTest {
    static final String MARKER = "abcdef0123456789abcdef0123456789";
    static final String PATH = "/signals/" + MARKER + MARKER + ".json";

    static class Sink implements SignalStream.Sink {
        final List<String> seen = new ArrayList<>();
        public void put(String marker) { seen.add(marker); }
        public void closed(boolean denied) { throw new AssertionError(); }
    }

    static void rejected(String data) throws IOException {
        Sink sink = new Sink();
        try {
            SignalStream.events(new StringReader("event: put\ndata: " + data + "\n\n"), sink);
            throw new AssertionError("malformed event accepted");
        } catch (IOException expected) {
            assert sink.seen.isEmpty();
        }
    }

    public static void main(String[] args) throws IOException {
        if (!SignalStreamTest.class.desiredAssertionStatus()) throw new AssertionError("Run with -ea");
        String base = "https://deepchat-default-rtdb.asia-southeast1.firebasedatabase.app";
        String original = base + PATH;
        assert SignalStream.valid(original);
        assert SignalStream.valid("https://deepchat.firebaseio.com" + PATH);
        for (String url : new String[]{ original + "?ns=other", original + "#abc",
                original.replace("https", "http"), original.replace("https://", "https://a@"),
                base + ":443" + PATH, original.replace("app/", "app.invalid/"), base + "/signals.json",
                original.replace("signals", "a/../signals"), original.replace("abcdef", "ABCDEF") })
            assert !SignalStream.valid(url);
        String shard = original.replace("deepchat-default-rtdb", "s-abc");
        assert SignalStream.redirect(original, shard + "?ns=deepchat-default-rtdb");
        for (String target : new String[]{shard + "?ns=other", shard + "?ns=deepchat-default-rtdb&foo",
                shard + "#abc", shard.replace("abcdef", "123456"),
                shard.replace("asia-southeast1", "other"), "https://example.com" + PATH})
            assert !SignalStream.redirect(original, target);
        String stream = "event: put\r\ndata: {\"path\":\"/\",\"data\":null}\r\n\r\n"
                + ": comment\n\nevent: keep-alive\ndata: null\n\n"
                + "event: put\ndata: {\"data\":\"" + MARKER + "\",\"path\":\"/\"}\n\n"
                + "event: cancel\ndata: null\n\n";
        Sink sink = new Sink();
        assert SignalStream.events(new StringReader(stream), sink);
        assert sink.seen.equals(Arrays.asList(SignalStream.EMPTY, MARKER));
        assert SignalStream.events(new StringReader("event: auth_revoked\ndata: null\n\n"), sink);
        rejected("{\"path\":\"/other\",\"data\":\"" + MARKER + "\"}");
        rejected("{\"path\":\"/\",\"data\":\"unexpected\"}");
        rejected(new String(new char[2048]).replace((char)0, 'x'));
        assert !SignalStream.shouldAlert("", MARKER);
        assert !SignalStream.shouldAlert(MARKER, MARKER);
        assert !SignalStream.shouldAlert(MARKER, SignalStream.EMPTY);
        assert SignalStream.shouldAlert(SignalStream.EMPTY, MARKER);
        assert SignalStream.shouldAlert(MARKER, "ffffffffffffffffffffffffffffffff");
        System.out.println("Android SSE allowlist, redirection, parser, first snapshot and replay checks passed");
    }
}
