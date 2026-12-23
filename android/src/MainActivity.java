package io.github.brickkkkkk.deepchat;

import android.app.Activity;
import android.content.res.AssetManager;
import android.graphics.Insets;
import android.net.Uri;
import android.net.http.SslError;
import android.os.Build;
import android.os.Bundle;
import android.view.WindowInsets;
import android.webkit.ConsoleMessage;
import android.webkit.CookieManager;
import android.webkit.PermissionRequest;
import android.webkit.SslErrorHandler;
import android.webkit.WebChromeClient;
import android.webkit.WebResourceRequest;
import android.webkit.WebResourceResponse;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.FrameLayout;
import android.window.OnBackInvokedDispatcher;

import java.io.ByteArrayInputStream;
import java.io.IOException;
import java.util.HashMap;
import java.util.Map;

public final class MainActivity extends Activity {
    private static final String HOST = "appassets.androidplatform.net";
    private static final String HOME = "https://" + HOST + "/";
    private WebView page;

    // Each Android application already has its own sandbox. Keep this WebView's
    // origin store separate from any future default browser profile in this app.
    static {
        WebView.setDataDirectorySuffix("deepchat_mobile");
        WebView.setWebContentsDebuggingEnabled(false);
    }

    @Override
    protected void onCreate(Bundle state) {
        super.onCreate(state);
        FrameLayout frame = new FrameLayout(this);
        if (Build.VERSION.SDK_INT >= 30) {
            getWindow().setDecorFitsSystemWindows(false);
            frame.setOnApplyWindowInsetsListener((v, insets) -> {
                Insets edges = insets.getInsets(WindowInsets.Type.systemBars()
                        | WindowInsets.Type.displayCutout() | WindowInsets.Type.ime());
                v.setPadding(edges.left, edges.top, edges.right, edges.bottom);
                return WindowInsets.CONSUMED;
            });
        }
        setContentView(frame);
        page = new WebView(this);
        frame.addView(page, FrameLayout.LayoutParams.MATCH_PARENT, FrameLayout.LayoutParams.MATCH_PARENT);
        WebSettings settings = page.getSettings();
        settings.setAllowFileAccess(false);
        settings.setAllowContentAccess(false);
        settings.setAllowFileAccessFromFileURLs(false);
        settings.setAllowUniversalAccessFromFileURLs(false);
        settings.setMixedContentMode(WebSettings.MIXED_CONTENT_NEVER_ALLOW);
        settings.setJavaScriptCanOpenWindowsAutomatically(false);
        settings.setSupportMultipleWindows(true);
        settings.setGeolocationEnabled(false);
        settings.setCacheMode(WebSettings.LOAD_NO_CACHE);
        settings.setDomStorageEnabled(true);
        settings.setJavaScriptEnabled(true);
        CookieManager.getInstance().setAcceptCookie(false);
        CookieManager.getInstance().setAcceptThirdPartyCookies(page, false);
        page.setSaveEnabled(false);
        page.setWebViewClient(new LocalClient(getAssets()));
        page.setWebChromeClient(new WebChromeClient() {
            @Override public void onPermissionRequest(PermissionRequest request) { request.deny(); }
            @Override public boolean onConsoleMessage(ConsoleMessage message) { return true; }
        });
        if (Build.VERSION.SDK_INT >= 33) {
            getOnBackInvokedDispatcher().registerOnBackInvokedCallback(
                    OnBackInvokedDispatcher.PRIORITY_DEFAULT, this::back);
        }
        // Ignore all Intent extras and URIs. Only the bundled code can run.
        page.loadUrl(HOME);
    }

    private void back() {
        if (page.canGoBack()) page.goBack();
        else finish();
    }

    @Override public void onBackPressed() { back(); }
    @Override protected void onPause() { page.onPause(); super.onPause(); }
    @Override protected void onResume() { super.onResume(); page.onResume(); }

    @Override
    protected void onDestroy() {
        ((FrameLayout) page.getParent()).removeView(page);
        page.destroy();
        super.onDestroy();
    }

    private static final class LocalClient extends WebViewClient {
        private static final String CSP = "default-src 'none'; script-src 'self'; style-src 'self'; "
                + "connect-src https:; img-src 'self' data:; manifest-src 'self'; "
                + "frame-ancestors 'none'; base-uri 'none'; form-action 'none'";
        private final AssetManager assets;

        LocalClient(AssetManager assets) { this.assets = assets; }

        @Override
        public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest request) {
            return !HOME.equals(request.getUrl().toString());
        }

        @Override
        public void onReceivedSslError(WebView view, SslErrorHandler handler, SslError error) {
            handler.cancel();
        }

        private static WebResourceResponse blocked() {
            return new WebResourceResponse("text/plain", "UTF-8", 403, "Forbidden",
                    null, new ByteArrayInputStream(new byte[0]));
        }

        @Override
        public WebResourceResponse shouldInterceptRequest(WebView view, WebResourceRequest request) {
            Uri url = request.getUrl();
            String method = request.getMethod();
            // Only the inline captcha PNG may use a data URL, never a navigation.
            if (!request.isForMainFrame() && "GET".equals(method) && "data".equals(url.getScheme())
                    && url.toString().length() <= 65558
                    && url.toString().startsWith("data:image/png;base64,iVBORw0KGgo")) return null;
            String path = url.getEncodedPath();
            if (!"https".equals(url.getScheme()) || url.getEncodedUserInfo() != null
                    || url.getEncodedQuery() != null || path == null) return blocked();
            if (!HOST.equals(url.getEncodedAuthority())) {
                // Let WebView handle normal HTTPS requests including CORS,
                // certificate verification and the API's redirect policy.
                boolean mailbox = url.getEncodedAuthority() != null
                        && url.getEncodedAuthority().matches("[a-z0-9-]+(?:[.][a-z0-9-]+)*[.]run[.]app")
                        && path.matches("/v1/(?:email_captcha|email_start|email_login|directory|profile|revoke|request|accept|decline|cancel|remove|key|send|poll|ack|leave|inbox|inbox_ack|group_create|group_keys|group_send|group_leave)");
                if (!request.isForMainFrame() && ("/api/mobile".equals(path) || mailbox)
                        && ("POST".equals(method) || "OPTIONS".equals(method))) return null;
                return blocked();
            }
            if (!"GET".equals(method) || (request.isForMainFrame() && !"/".equals(path))) {
                return blocked();
            }
            String type;
            switch (path) {
                case "/": path = "/index.html"; type = "text/html"; break;
                case "/friends.js":
                case "/app.js":
                case "/api.js": type = "text/javascript"; break;
                case "/friends.css":
                case "/style.css": type = "text/css"; break;
                case "/manifest.webmanifest": type = "application/manifest+json"; break;
                case "/icon-192.png":
                case "/icon-512.png":
                case "/logo.png": type = "image/png"; break;
                default: return blocked();
            }
            Map<String, String> headers = new HashMap<>();
            headers.put("Content-Security-Policy", CSP);
            headers.put("Cache-Control", "no-store");
            headers.put("X-Content-Type-Options", "nosniff");
            headers.put("Referrer-Policy", "no-referrer");
            try {
                return new WebResourceResponse(type, type.equals("image/png") ? null : "UTF-8",
                        200, "OK", headers, assets.open(path.substring(1)));
            } catch (IOException e) {
                return blocked();
            }
        }
    }
}
