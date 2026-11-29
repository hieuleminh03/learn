package com.hieule.learn;

import android.annotation.SuppressLint;
import android.app.Activity;
import android.app.Dialog;
import android.content.ClipData;
import android.content.ClipboardManager;
import android.content.Context;
import android.content.Intent;
import android.content.pm.PackageInstaller;
import android.graphics.Canvas;
import android.graphics.Color;
import android.graphics.ColorFilter;
import android.graphics.Paint;
import android.graphics.PixelFormat;
import android.graphics.Typeface;
import android.graphics.drawable.Drawable;
import android.graphics.drawable.GradientDrawable;
import android.media.AudioManager;
import android.net.ConnectivityManager;
import android.net.Network;
import android.net.NetworkCapabilities;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.os.Handler;
import android.os.Looper;
import android.os.Message;
import android.os.SystemClock;
import android.provider.Settings;
import android.text.InputType;
import android.util.Base64;
import android.util.TypedValue;
import android.view.ActionMode;
import android.view.Display;
import android.view.Gravity;
import android.view.HapticFeedbackConstants;
import android.view.Menu;
import android.view.MenuInflater;
import android.view.View;
import android.view.ViewGroup;
import android.view.Window;
import android.view.WindowInsets;
import android.view.WindowInsetsController;
import android.view.WindowManager;
import android.webkit.CookieManager;
import android.webkit.DownloadListener;
import android.webkit.JavascriptInterface;
import android.webkit.ServiceWorkerController;
import android.webkit.ServiceWorkerWebSettings;
import android.webkit.URLUtil;
import android.webkit.ValueCallback;
import android.webkit.WebChromeClient;
import android.webkit.WebResourceError;
import android.webkit.WebResourceRequest;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.EditText;
import android.widget.FrameLayout;
import android.widget.ImageButton;
import android.widget.LinearLayout;
import android.widget.PopupMenu;
import android.widget.ScrollView;
import android.widget.TextView;
import android.widget.Toast;
import android.window.OnBackInvokedCallback;
import android.window.OnBackInvokedDispatcher;

import org.json.JSONObject;

import java.io.ByteArrayOutputStream;
import java.io.File;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import java.text.SimpleDateFormat;
import java.util.Date;
import java.util.List;
import java.util.Locale;

/**
 * Ultra-Smooth Native WebView Companion Shell for Samsung Galaxy A14 5G (1080x2408 90Hz).
 * Zero external dependencies — pure Android platform SDK (`android.jar`).
 */
public final class MainActivity extends Activity {

    private static final int REQ_FILE_UPLOAD = 1001;
    private static final int REQ_CREATE_EXPORT = 1002;
    private static final int REQ_UNKNOWN_SOURCES = 1003;
    private static final long DOUBLE_BACK_EXIT_MS = 2000L;

    private EndpointManager endpointManager;
    private final Handler mainHandler = new Handler(Looper.getMainLooper());

    private FrameLayout rootContainer;
    private WebView webView;
    private View topProgressLine;
    private ImageButton floatingGearBtn;
    private Dialog connectionSheet;
    private Dialog updateDialog;

    private ValueCallback<Uri[]> fileUploadCallback;
    private byte[] pendingExportBytes;
    private volatile boolean updateBusy = false;
    private boolean hasAutoCheckedUpdate = false;
    private AppUpdater.UpdateInfo pendingInstallAfterPermission;

    private volatile String activeEndpoint = EndpointManager.DEFAULT_LAN_URL;
    private volatile boolean offlineMode = false;
    private volatile boolean editableFieldFocused = false;
    private boolean retriedWithCache = false;
    private boolean isDarkTheme = true;
    private int currentBgColor = 0xFF0D0E10;
    private long lastBackPressMs = 0L;
    private long lastTickHapticMs = 0L;
    private OnBackInvokedCallback backInvokedCallback;

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        setVolumeControlStream(AudioManager.STREAM_MUSIC);

        endpointManager = new EndpointManager(this);
        activeEndpoint = endpointManager.getLastActiveOrigin();
        isDarkTheme = endpointManager.getLastThemeIsDark();
        currentBgColor = parseHexColor(endpointManager.getLastThemeBgHex(), isDarkTheme ? 0xFF0D0E10 : 0xFFFBFBFC);

        configureWindow90HzAndEdgeToEdge();
        buildViewHierarchy();
        applySystemBarsTheme(isDarkTheme, currentBgColor);
        configureWebView();
        registerBackNavigation();

        if (handlePostUpdateStartup(getIntent())) {
            return;
        }
        if (!handleIncomingIntent(getIntent())) {
            connectToBestEndpoint("/", false);
        }
    }

    @Override
    protected void onNewIntent(Intent intent) {
        super.onNewIntent(intent);
        setIntent(intent);
        if (intent != null && AppUpdater.ACTION_INSTALL_STATUS.equals(intent.getAction())) {
            handleInstallSessionResult(intent, false);
            return;
        }
        if (intent != null && AppUpdater.ACTION_POST_UPDATE_RELAUNCH.equals(intent.getAction())) {
            if (AppUpdater.consumePostUpdateToast(this)) {
                triggerHaptic("confirm");
                Toast.makeText(this, "Lib v" + AppUpdater.getInstalledVersionName(this), Toast.LENGTH_SHORT).show();
            }
            String path = intent.getStringExtra(AppUpdater.EXTRA_RELAUNCH_PATH);
            if (path != null && !path.isEmpty()) {
                connectToBestEndpoint(path, false);
            }
            return;
        }
        handleIncomingIntent(intent);
    }

    private boolean handlePostUpdateStartup(Intent intent) {
        if (intent != null && AppUpdater.ACTION_INSTALL_STATUS.equals(intent.getAction())) {
            return handleInstallSessionResult(intent, true);
        }
        if (intent != null && AppUpdater.ACTION_POST_UPDATE_RELAUNCH.equals(intent.getAction())) {
            AppUpdater.cleanupCachedApk(this);
            AppUpdater.consumePostUpdateToast(this);
            triggerHaptic("confirm");
            Toast.makeText(this, "Lib v" + AppUpdater.getInstalledVersionName(this), Toast.LENGTH_SHORT).show();
            String path = intent.getStringExtra(AppUpdater.EXTRA_RELAUNCH_PATH);
            connectToBestEndpoint((path != null && !path.isEmpty()) ? path : "/sync", false);
            return true;
        }
        String pendingRelaunch = AppUpdater.consumeSelfUpdateRelaunchPath(this);
        if (pendingRelaunch != null) {
            AppUpdater.cleanupCachedApk(this);
            AppUpdater.consumePostUpdateToast(this);
            triggerHaptic("confirm");
            Toast.makeText(this, "Lib v" + AppUpdater.getInstalledVersionName(this), Toast.LENGTH_SHORT).show();
            connectToBestEndpoint(pendingRelaunch, false);
            return true;
        }
        if (AppUpdater.consumePostUpdateToast(this)) {
            AppUpdater.cleanupCachedApk(this);
            triggerHaptic("confirm");
            Toast.makeText(this, "Lib v" + AppUpdater.getInstalledVersionName(this), Toast.LENGTH_SHORT).show();
        }
        return false;
    }

    // ---------- Window, 90Hz Display & Android 14/15/16 Edge-to-Edge Insets ----------

    private void configureWindow90HzAndEdgeToEdge() {
        Window window = getWindow();
        window.addFlags(WindowManager.LayoutParams.FLAG_HARDWARE_ACCELERATED);
        window.addFlags(WindowManager.LayoutParams.FLAG_DRAWS_SYSTEM_BAR_BACKGROUNDS);

        // Request highest supported native-resolution refresh rate (90Hz on Samsung Galaxy A14 5G)
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
            try {
                Display display = getDisplay();
                if (display != null) {
                    Display.Mode current = display.getMode();
                    Display.Mode best = current;
                    for (Display.Mode m : display.getSupportedModes()) {
                        if (m.getPhysicalWidth() == current.getPhysicalWidth()
                                && m.getPhysicalHeight() == current.getPhysicalHeight()
                                && m.getRefreshRate() > best.getRefreshRate()) {
                            best = m;
                        }
                    }
                    if (best.getModeId() != current.getModeId()) {
                        WindowManager.LayoutParams lp = window.getAttributes();
                        lp.preferredDisplayModeId = best.getModeId();
                        window.setAttributes(lp);
                    }
                }
            } catch (Exception ignored) {
            }
        }
    }

    private void buildViewHierarchy() {
        rootContainer = new FrameLayout(this);
        rootContainer.setBackgroundColor(currentBgColor);

        // Respect status bar, Samsung A14 5G Infinity-V camera cutout, nav bar, and IME keyboard
        rootContainer.setOnApplyWindowInsetsListener((v, insets) -> {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
                android.graphics.Insets sys = insets.getInsets(
                        WindowInsets.Type.systemBars() | WindowInsets.Type.displayCutout());
                android.graphics.Insets ime = insets.getInsets(WindowInsets.Type.ime());
                v.setPadding(sys.left, sys.top, sys.right, Math.max(sys.bottom, ime.bottom));
                return WindowInsets.CONSUMED;
            } else {
                @SuppressWarnings("deprecation")
                int left = insets.getSystemWindowInsetLeft();
                @SuppressWarnings("deprecation")
                int top = insets.getSystemWindowInsetTop();
                @SuppressWarnings("deprecation")
                int right = insets.getSystemWindowInsetRight();
                @SuppressWarnings("deprecation")
                int bottom = insets.getSystemWindowInsetBottom();
                v.setPadding(left, top, right, bottom);
                return insets.consumeSystemWindowInsets();
            }
        });

        webView = new LibWebView(this);
        webView.setBackgroundColor(currentBgColor);
        webView.setHapticFeedbackEnabled(true);
        webView.setOverScrollMode(View.OVER_SCROLL_NEVER);
        webView.setVerticalScrollBarEnabled(false);
        webView.setHorizontalScrollBarEnabled(false);
        rootContainer.addView(webView, new FrameLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT,
                ViewGroup.LayoutParams.MATCH_PARENT));

        // Keep legacy view hidden (navigation uses WebView cross-document View Transitions + SW warm prefetch)
        topProgressLine = new View(this);
        topProgressLine.setVisibility(View.GONE);

        // Subtle floating gear button (shown strictly when server is unreachable / in offline mode)
        floatingGearBtn = new ImageButton(this);
        floatingGearBtn.setContentDescription("Server & pairing settings");
        floatingGearBtn.setImageDrawable(new GearIconDrawable());
        floatingGearBtn.setBackground(makeRoundedBorder(0xE617181A, 0xFF2A2B2E, dp(8), dp(1)));
        floatingGearBtn.setVisibility(View.GONE);
        floatingGearBtn.setOnClickListener(v -> {
            triggerHaptic("tick");
            showConnectionSheet();
        });
        FrameLayout.LayoutParams gearLp = new FrameLayout.LayoutParams(
                dp(38), dp(38), Gravity.BOTTOM | Gravity.END);
        gearLp.setMargins(dp(14), dp(14), dp(14), dp(68)); // sits cleanly above 56dp mobile bottom nav
        rootContainer.addView(floatingGearBtn, gearLp);

        setContentView(rootContainer);
    }

    @SuppressWarnings("deprecation")
    private void applySystemBarsTheme(boolean isDark, int bgColor) {
        this.isDarkTheme = isDark;
        this.currentBgColor = bgColor;

        if (rootContainer != null) rootContainer.setBackgroundColor(bgColor);
        if (webView != null) webView.setBackgroundColor(bgColor);
        if (floatingGearBtn != null) {
            int pillBg = isDark ? 0xEB17181A : 0xEBFFFFFF;
            int pillBorder = isDark ? 0xFF2A2B2E : 0xFFE4E4E7;
            floatingGearBtn.setBackground(makeRoundedBorder(pillBg, pillBorder, dp(8), dp(1)));
            floatingGearBtn.invalidate();
        }

        Window window = getWindow();
        if (Build.VERSION.SDK_INT < 35) {
            window.setStatusBarColor(bgColor);
            window.setNavigationBarColor(bgColor);
        }

        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
            WindowInsetsController ic = window.getInsetsController();
            if (ic != null) {
                int mask = WindowInsetsController.APPEARANCE_LIGHT_STATUS_BARS
                        | WindowInsetsController.APPEARANCE_LIGHT_NAVIGATION_BARS;
                ic.setSystemBarsAppearance(isDark ? 0 : mask, mask);
            }
        } else {
            View decor = window.getDecorView();
            int flags = decor.getSystemUiVisibility();
            if (isDark) {
                flags &= ~View.SYSTEM_UI_FLAG_LIGHT_STATUS_BAR;
                flags &= ~View.SYSTEM_UI_FLAG_LIGHT_NAVIGATION_BAR;
            } else {
                flags |= View.SYSTEM_UI_FLAG_LIGHT_STATUS_BAR;
                flags |= View.SYSTEM_UI_FLAG_LIGHT_NAVIGATION_BAR;
            }
            decor.setSystemUiVisibility(flags);
        }
    }

    // ---------- WebView Configuration, ServiceWorker, File Upload & JSON Export ----------

    @SuppressLint("SetJavaScriptEnabled")
    private void configureWebView() {
        WebSettings ws = webView.getSettings();
        ws.setJavaScriptEnabled(true);
        ws.setDomStorageEnabled(true);
        ws.setDatabaseEnabled(true);
        ws.setCacheMode(WebSettings.LOAD_DEFAULT);
        ws.setAllowFileAccess(false);
        ws.setAllowContentAccess(true);
        ws.setMixedContentMode(WebSettings.MIXED_CONTENT_NEVER_ALLOW);
        ws.setSupportZoom(true);
        ws.setBuiltInZoomControls(true);
        ws.setDisplayZoomControls(false);
        ws.setTextZoom(100);
        ws.setLoadWithOverviewMode(true);
        ws.setUseWideViewPort(true);
        ws.setMediaPlaybackRequiresUserGesture(false);
        ws.setSupportMultipleWindows(true);
        ws.setJavaScriptCanOpenWindowsAutomatically(true);
        ws.setUserAgentString(ws.getUserAgentString() + " LearnAndroid/1.0 LibAndroid/1.0");

        CookieManager cm = CookieManager.getInstance();
        cm.setAcceptCookie(true);
        cm.setAcceptThirdPartyCookies(webView, false);

        try {
            ServiceWorkerController swc = ServiceWorkerController.getInstance();
            ServiceWorkerWebSettings sws = swc.getServiceWorkerWebSettings();
            sws.setAllowContentAccess(true);
            sws.setAllowFileAccess(false);
            sws.setCacheMode(WebSettings.LOAD_DEFAULT);
        } catch (Exception ignored) {
        }

        webView.addJavascriptInterface(new LearnAndroidBridge(), "learnAndroid");

        webView.setWebViewClient(new WebViewClient() {
            @Override
            public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest request) {
                Uri uri = request.getUrl();
                if (uri == null) return false;
                String scheme = uri.getScheme();
                if ("about".equalsIgnoreCase(scheme)) {
                    // Allow about:blank & about:srcdoc for nested /canvas-sandbox & /excalidraw/ iframes
                    return false;
                }
                if ("blob".equalsIgnoreCase(scheme)) {
                    return false;
                }
                if ("lib".equalsIgnoreCase(scheme) || "kern".equalsIgnoreCase(scheme) || "learn".equalsIgnoreCase(scheme)) {
                    handleDeepLinkUri(uri);
                    return true;
                }
                if ("http".equalsIgnoreCase(scheme) || "https".equalsIgnoreCase(scheme)) {
                    if (endpointManager.isConfiguredOrigin(uri)) {
                        return false;
                    }
                    // Open external links (e.g. Daily Bugle stories, citations) in an in-app Custom Tab
                    // with close/back bar so the user is never trapped inside the app WebView.
                    if (request.isForMainFrame() || request.hasGesture()) {
                        openExternalUrl(uri);
                    }
                    return true;
                }
                return true;
            }

            @Override
            public void onPageFinished(WebView view, String url) {
                super.onPageFinished(view, url);
                topProgressLine.setVisibility(View.GONE);
                if (url != null && (url.startsWith("http://") || url.startsWith("https://"))) {
                    endpointManager.mirrorSessionCookieFrom(url);
                    if (!hasAutoCheckedUpdate && url.startsWith("https://") && !url.contains("/pair")) {
                        hasAutoCheckedUpdate = true;
                        mainHandler.postDelayed(() -> checkForAppUpdate(true), 3500L);
                    }
                }
            }

            @Override
            public void onReceivedError(WebView view, WebResourceRequest request, WebResourceError error) {
                super.onReceivedError(view, request, error);
                if (request == null || !request.isForMainFrame()) return;

                Uri failedUri = request.getUrl();
                String failedUrl = failedUri != null ? failedUri.toString() : "";
                setOfflineState(true);

                // First failure on live mode -> retry immediately from WebView/SW disk cache
                if (!retriedWithCache && failedUrl.startsWith("http")) {
                    retriedWithCache = true;
                    setWebCacheMode(WebSettings.LOAD_CACHE_ELSE_NETWORK);
                    view.loadUrl(failedUrl);
                    return;
                }

                // Nothing cached for this route -> render minimal native-styled offline state
                renderUncachedOfflineScreen(failedUrl);
                if (!endpointManager.hasEverConnected()) {
                    showConnectionSheet();
                }
            }
        });

        webView.setWebChromeClient(new WebChromeClient() {
            @Override
            public void onProgressChanged(WebView view, int newProgress) {
                // Intentionally silent: navigation uses cross-document View Transitions & SW prefetch instead of a 2G top bar.
            }

            @Override
            public boolean onCreateWindow(WebView view, boolean isDialog, boolean isUserGesture, Message resultMsg) {
                if (!isUserGesture || resultMsg == null) return false;

                // Fast path for <a target="_blank" href="https://..."> (e.g. Daily Bugle articles)
                WebView.HitTestResult hit = view != null ? view.getHitTestResult() : null;
                if (hit != null && hit.getExtra() != null) {
                    String extra = hit.getExtra().trim();
                    if (extra.startsWith("http://") || extra.startsWith("https://")) {
                        routePopupUri(Uri.parse(extra));
                        return false;
                    }
                }

                // Fallback for JS window.open(...) or target="_blank" inside nested iframes (/excalidraw/, /canvas-sandbox)
                if (!(resultMsg.obj instanceof WebView.WebViewTransport)) return false;
                final WebView tempWebView = new WebView(MainActivity.this);
                tempWebView.setWebViewClient(new WebViewClient() {
                    private boolean handled = false;

                    @Override
                    public boolean shouldOverrideUrlLoading(WebView sub, WebResourceRequest req) {
                        if (!handled && req != null && req.getUrl() != null) {
                            handled = true;
                            routePopupUri(req.getUrl());
                        }
                        sub.destroy();
                        return true;
                    }
                });
                WebView.WebViewTransport transport = (WebView.WebViewTransport) resultMsg.obj;
                transport.setWebView(tempWebView);
                resultMsg.sendToTarget();
                return true;
            }

            @Override
            public boolean onShowFileChooser(WebView webView, ValueCallback<Uri[]> filePathCallback,
                                             FileChooserParams fileChooserParams) {
                if (fileUploadCallback != null) {
                    fileUploadCallback.onReceiveValue(null);
                }
                fileUploadCallback = filePathCallback;

                Intent intent = new Intent(Intent.ACTION_OPEN_DOCUMENT);
                intent.addCategory(Intent.CATEGORY_OPENABLE);
                intent.setType("*/*");
                if (fileChooserParams != null
                        && fileChooserParams.getMode() == FileChooserParams.MODE_OPEN_MULTIPLE) {
                    intent.putExtra(Intent.EXTRA_ALLOW_MULTIPLE, true);
                }
                String[] accepts = fileChooserParams != null ? fileChooserParams.getAcceptTypes() : null;
                if (accepts != null && accepts.length == 1 && accepts[0] != null && accepts[0].contains("/")) {
                    intent.setType(accepts[0]);
                }
                try {
                    startActivityForResult(Intent.createChooser(intent, "Select file"), REQ_FILE_UPLOAD);
                    return true;
                } catch (Exception e) {
                    fileUploadCallback = null;
                    return false;
                }
            }
        });

        // Native DownloadListener supporting authenticated HTTP(S), data:, and blob: JSON exports
        webView.setDownloadListener(new DownloadListener() {
            @Override
            public void onDownloadStart(String url, String userAgent, String contentDisposition,
                                        String mimetype, long contentLength) {
                handleDownloadExport(url, contentDisposition, mimetype);
            }
        });
    }

    private void routePopupUri(Uri uri) {
        if (uri == null) return;
        String scheme = uri.getScheme();
        if ("lib".equalsIgnoreCase(scheme) || "kern".equalsIgnoreCase(scheme) || "learn".equalsIgnoreCase(scheme)) {
            handleDeepLinkUri(uri);
            return;
        }
        if ("http".equalsIgnoreCase(scheme) || "https".equalsIgnoreCase(scheme)) {
            if (endpointManager.isConfiguredOrigin(uri)) {
                webView.loadUrl(uri.toString());
            } else {
                openExternalUrl(uri);
            }
        }
    }

    /**
     * Opens external HTTP(S) URLs (e.g. Daily Bugle articles, arXiv/GitHub references) inside an
     * in-app Chrome / Samsung Internet Custom Tab with matching dark/light toolbar and close button,
     * falling back gracefully to standard ACTION_VIEW if no Custom Tabs provider is present.
     */
    private void openExternalUrl(Uri uri) {
        if (uri == null) return;
        String scheme = uri.getScheme();
        if (!"http".equalsIgnoreCase(scheme) && !"https".equalsIgnoreCase(scheme)) return;
        try {
            Intent intent = new Intent(Intent.ACTION_VIEW, uri);
            Bundle extras = new Bundle();
            extras.putBinder("android.support.customtabs.extra.SESSION", null);
            extras.putInt("android.support.customtabs.extra.TOOLBAR_COLOR", currentBgColor);
            extras.putInt("androidx.browser.customtabs.extra.COLOR_SCHEME", isDarkTheme ? 2 : 1);
            extras.putBoolean("android.support.customtabs.extra.SHARE_MENU_ITEM", true);
            intent.putExtras(extras);
            startActivity(intent);
        } catch (Exception ignored) {
            try {
                startActivity(new Intent(Intent.ACTION_VIEW, uri));
            } catch (Exception ignored2) {
            }
        }
    }

    private void setWebCacheMode(int mode) {
        webView.getSettings().setCacheMode(mode);
        try {
            ServiceWorkerController.getInstance().getServiceWorkerWebSettings().setCacheMode(mode);
        } catch (Exception ignored) {
        }
    }

    private void setOfflineState(boolean offline) {
        this.offlineMode = offline;
        mainHandler.post(() -> {
            if (floatingGearBtn != null) {
                floatingGearBtn.setVisibility(offline ? View.VISIBLE : View.GONE);
            }
        });
    }

    // ---------- Smart Discovery, Deep Links & Offline Fallback ----------

    private boolean handleIncomingIntent(Intent intent) {
        if (intent == null || !Intent.ACTION_VIEW.equals(intent.getAction())) {
            return false;
        }
        Uri data = intent.getData();
        if (data == null) return false;
        handleDeepLinkUri(data);
        return true;
    }

    private void handleDeepLinkUri(Uri uri) {
        String scheme = uri.getScheme() != null ? uri.getScheme().toLowerCase(Locale.US) : "";
        String host = uri.getHost() != null ? uri.getHost().toLowerCase(Locale.US) : "";
        String path = uri.getPath() != null ? uri.getPath() : "";

        boolean isCustomScheme = "lib".equals(scheme) || "kern".equals(scheme) || "learn".equals(scheme);
        boolean isPairAction = (isCustomScheme && ("pair".equals(host) || path.startsWith("/pair")))
                || path.startsWith("/pair");

        if (isPairAction) {
            String qToken = uri.getQueryParameter("token");
            String qCode = uri.getQueryParameter("code");
            boolean hasTokenOrCode = (qToken != null && !qToken.trim().isEmpty())
                    || (qCode != null && !qCode.trim().isEmpty());
            String hintOrigin = ("http".equals(scheme) || "https".equals(scheme))
                    ? EndpointManager.normalizeOrigin(uri.toString())
                    : uri.getQueryParameter("server");

            if (!hasTokenOrCode) {
                if (hintOrigin != null && !hintOrigin.isEmpty() && EndpointManager.isAllowedEndpointUrl(hintOrigin)) {
                    endpointManager.adoptServerOriginIfTrusted(hintOrigin);
                }
                connectToBestEndpoint("/pair", false);
                showConnectionSheet();
                return;
            }

            String rawUri = uri.toString();

            endpointManager.getExecutor().execute(() -> {
                EndpointManager.ClaimResult res = endpointManager.claimPairing(rawUri, hintOrigin);
                mainHandler.post(() -> {
                    if (res.ok) {
                        activeEndpoint = res.endpointUrl;
                        setOfflineState(false);
                        retriedWithCache = false;
                        setWebCacheMode(WebSettings.LOAD_DEFAULT);
                        triggerHaptic("confirm");
                        Toast.makeText(this, "Paired with PC", Toast.LENGTH_SHORT).show();
                        String target = res.fallbackPairWebUrl != null
                                ? res.fallbackPairWebUrl
                                : (res.endpointUrl + "/");
                        webView.loadUrl(target);
                    } else if (res.fallbackPairWebUrl != null) {
                        activeEndpoint = res.endpointUrl;
                        setOfflineState(false);
                        setWebCacheMode(WebSettings.LOAD_DEFAULT);
                        webView.loadUrl(res.fallbackPairWebUrl);
                    } else {
                        Toast.makeText(this, res.message, Toast.LENGTH_LONG).show();
                        showConnectionSheet();
                    }
                });
            });
            return;
        }

        // General deep link into route (e.g. lib://review or learn://read/...)
        String route = "/";
        if ("lib".equals(scheme) || "kern".equals(scheme) || "learn".equals(scheme)) {
            StringBuilder rb = new StringBuilder("/");
            if (!host.isEmpty()) rb.append(host);
            if (!path.isEmpty()) rb.append(path);
            if (uri.getEncodedQuery() != null) rb.append('?').append(uri.getEncodedQuery());
            route = rb.toString();
        } else if (!path.isEmpty()) {
            route = path + (uri.getEncodedQuery() != null ? "?" + uri.getEncodedQuery() : "");
        }
        connectToBestEndpoint(route, false);
    }

    private void connectToBestEndpoint(final String targetPath, final boolean notifyResult) {
        final String cleanPath = (targetPath == null || targetPath.isEmpty()) ? "/"
                : (targetPath.startsWith("/") ? targetPath : "/" + targetPath);

        endpointManager.getExecutor().execute(() -> {
            EndpointManager.DiscoveryOutcome outcome = endpointManager.discoverFastest();
            mainHandler.post(() -> {
                if (outcome.winner != null) {
                    activeEndpoint = outcome.winner.slot.url;
                    retriedWithCache = false;
                    setOfflineState(false);
                    setWebCacheMode(WebSettings.LOAD_DEFAULT);
                    endpointManager.applyStoredSessionToAllEndpoints();
                    webView.loadUrl(activeEndpoint + cleanPath);
                    if (notifyResult) {
                        triggerHaptic("confirm");
                        Toast.makeText(this,
                                outcome.winner.slot.label + " · " + outcome.winner.latencyMs + " ms",
                                Toast.LENGTH_SHORT).show();
                    }
                } else {
                    // All endpoints unreachable -> seamless offline cache mode on last active origin
                    activeEndpoint = outcome.fallbackOrigin;
                    retriedWithCache = true;
                    setOfflineState(true);
                    setWebCacheMode(WebSettings.LOAD_CACHE_ELSE_NETWORK);
                    if (endpointManager.hasEverConnected()) {
                        webView.loadUrl(activeEndpoint + cleanPath);
                        if (notifyResult) {
                            Toast.makeText(this, "PC unreachable · Offline cache active", Toast.LENGTH_SHORT).show();
                        }
                    } else {
                        renderUncachedOfflineScreen(activeEndpoint + cleanPath);
                        showConnectionSheet();
                    }
                }
            });
        });
    }

    private void enterExplicitOfflineMode() {
        activeEndpoint = endpointManager.getLastActiveOrigin();
        retriedWithCache = true;
        setOfflineState(true);
        setWebCacheMode(WebSettings.LOAD_CACHE_ELSE_NETWORK);
        webView.loadUrl(activeEndpoint + "/");
        Toast.makeText(this, "Offline cache mode", Toast.LENGTH_SHORT).show();
    }

    private void renderUncachedOfflineScreen(String attemptedUrl) {
        topProgressLine.setVisibility(View.GONE);
        String bg = isDarkTheme ? "#0d0e10" : "#fbfbfc";
        String surface = isDarkTheme ? "#17181a" : "#ffffff";
        String border = isDarkTheme ? "#2a2b2e" : "#e4e4e7";
        String fg = isDarkTheme ? "#f2f4f7" : "#18181b";
        String fg2 = isDarkTheme ? "#a9b0ba" : "#52525b";
        String accent = isDarkTheme ? "#6ea1ff" : "#1062fe";
        String safeOrigin = escapeHtml(activeEndpoint);

        String html = "<!doctype html><html><head><meta charset='utf-8'>"
                + "<meta name='viewport' content='width=device-width,initial-scale=1'>"
                + "<style>"
                + "*{box-sizing:border-box;margin:0;padding:0}"
                + "body{background:" + bg + ";color:" + fg + ";font-family:system-ui,-apple-system,sans-serif;"
                + "min-height:100vh;display:flex;align-items:center;justify-content:center;padding:24px}"
                + ".panel{width:100%;max-width:364px;background:" + surface + ";border:1px solid " + border + ";"
                + "border-radius:10px;padding:20px}"
                + ".mark{display:block;width:28px;height:28px;margin-bottom:14px}"
                + "h1{font-size:18px;font-weight:600;letter-spacing:-.02em;margin-bottom:8px}"
                + "p{font-size:14px;line-height:1.55;color:" + fg2 + ";margin-bottom:16px}"
                + "code{font-family:ui-monospace,monospace;font-size:12px;color:" + fg + "}"
                + ".actions{display:flex;flex-direction:column;gap:8px}"
                + "button{height:42px;border-radius:6px;font-size:14px;font-weight:500;cursor:pointer;"
                + "border:1px solid " + border + ";background:transparent;color:" + fg + "}"
                + "button.primary{background:" + fg + ";color:" + bg + ";border-color:" + fg + "}"
                + "</style></head><body><div class='panel'>"
                + "<svg class='mark' viewBox='0 0 32 32' width='28' height='28' fill='none' aria-hidden='true'>"
                + "<rect x='0.5' y='0.5' width='31' height='31' rx='7.5' fill='#0d0e10' stroke='#262930'/>"
                + "<rect x='6.5' y='7' width='3.8' height='18' rx='1.1' fill='#f2f4f7'/>"
                + "<rect x='12.1' y='8.5' width='3.8' height='16.5' rx='1.1' fill='#f2f4f7'/>"
                + "<rect x='17.8' y='8.5' width='3.8' height='16.5' rx='1.1' fill='#6ea1ff' transform='rotate(12 17.8 25)'/>"
                + "</svg>"
                + "<h1>Offline</h1>"
                + "<p>Could not reach <code>" + safeOrigin + "</code>, and this page is not saved in offline cache yet.</p>"
                + "<div class='actions'>"
                + "<button class='primary' id='btnRetry'>Retry connection</button>"
                + "<button id='btnDesk'>Open cached Desk (/)</button>"
                + "<button id='btnSettings'>Server &amp; pairing settings</button>"
                + "</div></div>"
                + "<script>"
                + "document.getElementById('btnRetry').addEventListener('click',function(){window.learnAndroid.reconnect();});"
                + "document.getElementById('btnDesk').addEventListener('click',function(){window.learnAndroid.openCachedDesk();});"
                + "document.getElementById('btnSettings').addEventListener('click',function(){window.learnAndroid.openServerSettings();});"
                + "</script></body></html>";

        webView.loadDataWithBaseURL(activeEndpoint + "/", html, "text/html", "utf-8", null);
    }

    // ---------- JavaScript Bridge (`window.learnAndroid`) ----------

    public final class LearnAndroidBridge {

        @JavascriptInterface
        public boolean isAndroidApp() {
            return true;
        }

        @JavascriptInterface
        public void setStatusBar(final boolean isDark, final String bgHex) {
            final int fallback = isDark ? 0xFF0D0E10 : 0xFFFBFBFC;
            final int parsed = parseHexColor(bgHex, fallback);
            final String cleanHex = String.format(Locale.US, "#%06X", (0xFFFFFF & parsed));
            endpointManager.saveThemeState(isDark, cleanHex);
            mainHandler.post(() -> applySystemBarsTheme(isDark, parsed));
        }

        @JavascriptInterface
        public void setEditableFocus(final boolean editable) {
            editableFieldFocused = editable;
        }

        @JavascriptInterface
        public void haptic() {
            haptic("tick");
        }

        @JavascriptInterface
        public void haptic(final String kind) {
            mainHandler.post(() -> triggerHaptic(kind));
        }

        @JavascriptInterface
        public void openServerSettings() {
            mainHandler.post(() -> {
                triggerHaptic("tick");
                showConnectionSheet();
            });
        }

        @JavascriptInterface
        public String getActiveEndpoint() {
            return activeEndpoint != null ? activeEndpoint : endpointManager.getLastActiveOrigin();
        }

        @JavascriptInterface
        public boolean isOfflineMode() {
            return offlineMode;
        }

        @JavascriptInterface
        public String getBearerToken() {
            return endpointManager.getBearerToken();
        }

        @JavascriptInterface
        public String getAppVersion() {
            return AppUpdater.getInstalledVersionName(MainActivity.this);
        }

        @JavascriptInterface
        public void checkForUpdates() {
            mainHandler.post(() -> {
                triggerHaptic("tick");
                checkForAppUpdate(false);
            });
        }

        @JavascriptInterface
        public String getDeviceInfo() {
            try {
                JSONObject obj = new JSONObject();
                obj.put("manufacturer", Build.MANUFACTURER);
                obj.put("model", Build.MODEL);
                obj.put("sdk", Build.VERSION.SDK_INT);
                obj.put("version", AppUpdater.getInstalledVersionName(MainActivity.this));
                obj.put("versionCode", AppUpdater.getInstalledVersionCode(MainActivity.this));
                obj.put("endpoint", getActiveEndpoint());
                obj.put("offline", offlineMode);
                return obj.toString();
            } catch (Exception e) {
                return "{}";
            }
        }

        @JavascriptInterface
        public void reconnect() {
            mainHandler.post(() -> connectToBestEndpoint("/", true));
        }

        @JavascriptInterface
        public void openCachedDesk() {
            mainHandler.post(() -> enterExplicitOfflineMode());
        }

        @JavascriptInterface
        public void saveExportBlob(final String filename, final String content) {
            if (content == null) return;
            pendingExportBytes = content.getBytes(StandardCharsets.UTF_8);
            mainHandler.post(() -> promptCreateExportDocument(
                    (filename == null || filename.isEmpty()) ? defaultExportFilename() : filename));
        }
    }

    private void triggerHaptic(String kind) {
        if (webView == null) return;
        String k = kind != null ? kind.toLowerCase(Locale.US).trim() : "tick";
        int constant;
        int fallbackConstant = HapticFeedbackConstants.VIRTUAL_KEY;
        if ("confirm".equals(k) || "success".equals(k) || "done".equals(k)) {
            constant = Build.VERSION.SDK_INT >= Build.VERSION_CODES.R
                    ? HapticFeedbackConstants.CONFIRM
                    : HapticFeedbackConstants.VIRTUAL_KEY;
        } else if ("reject".equals(k) || "error".equals(k) || "warning".equals(k)) {
            constant = Build.VERSION.SDK_INT >= Build.VERSION_CODES.R
                    ? HapticFeedbackConstants.REJECT
                    : HapticFeedbackConstants.LONG_PRESS;
            fallbackConstant = HapticFeedbackConstants.LONG_PRESS;
        } else if ("heavy".equals(k) || "long".equals(k)) {
            constant = HapticFeedbackConstants.LONG_PRESS;
            fallbackConstant = HapticFeedbackConstants.LONG_PRESS;
        } else if ("medium".equals(k) || "impact".equals(k) || "click".equals(k)) {
            constant = HapticFeedbackConstants.CONTEXT_CLICK;
            fallbackConstant = HapticFeedbackConstants.KEYBOARD_TAP;
        } else {
            // Throttle ultra-rapid 60fps combo ticks (<22ms) and use KEYBOARD_TAP so Samsung A14 5G's
            // ERM motor fires a crisp short pulse (CLOCK_TICK can be a silent no-op on A-series HALs).
            long now = SystemClock.elapsedRealtime();
            if (now - lastTickHapticMs < 22L) return;
            lastTickHapticMs = now;
            constant = HapticFeedbackConstants.KEYBOARD_TAP;
        }
        if (!webView.performHapticFeedback(constant)) {
            webView.performHapticFeedback(fallbackConstant);
        }
    }

    // ---------- Built-in Minimal Native Connection & Pairing Bottom Sheet ----------

    private void showConnectionSheet() {
        if (isFinishing()) return;
        if (connectionSheet != null && connectionSheet.isShowing()) {
            connectionSheet.dismiss();
        }
        if (updateDialog != null && updateDialog.isShowing()) {
            updateDialog.dismiss();
        }

        final boolean dark = isDarkTheme;
        final int cSurface = dark ? 0xFF131417 : 0xFFFFFFFF;
        final int cSurface2 = dark ? 0xFF1B1C20 : 0xFFF3F4F6;
        final int cBorder = dark ? 0xFF2A2B2E : 0xFFE4E4E7;
        final int cFg = dark ? 0xFFF2F4F7 : 0xFF18181B;
        final int cFg2 = dark ? 0xFFA9B0BA : 0xFF52525B;
        final int cFg3 = dark ? 0xFF7A838F : 0xFF85858E;
        final int cAccent = dark ? 0xFF6EA1FF : 0xFF1062FE;
        final int cOk = dark ? 0xFF4ADE80 : 0xFF15803D;
        final int cWarn = dark ? 0xFFFBBF24 : 0xFFB45309;
        final int cDanger = dark ? 0xFFF87171 : 0xFFDC2626;

        Dialog dialog = new Dialog(this);
        dialog.requestWindowFeature(Window.FEATURE_NO_TITLE);

        ScrollView scroll = new ScrollView(this);
        scroll.setFillViewport(true);
        GradientDrawable sheetBg = new GradientDrawable();
        sheetBg.setColor(cSurface);
        sheetBg.setStroke(dp(1), cBorder);
        float rTop = dp(14);
        sheetBg.setCornerRadii(new float[]{rTop, rTop, rTop, rTop, 0f, 0f, 0f, 0f});
        scroll.setBackground(sheetBg);

        LinearLayout col = new LinearLayout(this);
        col.setOrientation(LinearLayout.VERTICAL);
        col.setPadding(dp(18), dp(14), dp(18), dp(22));
        scroll.addView(col, new FrameLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT));

        // Subtle drag handle hairline
        View handle = new View(this);
        handle.setBackground(makeRoundedBorder(cBorder, cBorder, dp(2), 0));
        LinearLayout.LayoutParams handleLp = new LinearLayout.LayoutParams(dp(36), dp(4));
        handleLp.gravity = Gravity.CENTER_HORIZONTAL;
        handleLp.bottomMargin = dp(14);
        col.addView(handle, handleLp);

        // Header row: Title + Status Badge + Close button
        LinearLayout headerRow = new LinearLayout(this);
        headerRow.setOrientation(LinearLayout.HORIZONTAL);
        headerRow.setGravity(Gravity.CENTER_VERTICAL);

        LinearLayout titleCol = new LinearLayout(this);
        titleCol.setOrientation(LinearLayout.VERTICAL);
        TextView titleTv = new TextView(this);
        titleTv.setText("Server & Pairing");
        titleTv.setTextColor(cFg);
        titleTv.setTextSize(TypedValue.COMPLEX_UNIT_SP, 16);
        titleTv.setTypeface(Typeface.DEFAULT_BOLD);
        titleCol.addView(titleTv);

        final TextView statusTv = new TextView(this);
        statusTv.setTextSize(TypedValue.COMPLEX_UNIT_SP, 12);
        statusTv.setTypeface(Typeface.MONOSPACE);
        statusTv.setText(offlineMode
                ? ("OFFLINE CACHE · " + activeEndpoint)
                : ("CONNECTED · " + activeEndpoint));
        statusTv.setTextColor(offlineMode ? cWarn : cOk);
        titleCol.addView(statusTv);

        headerRow.addView(titleCol, new LinearLayout.LayoutParams(
                0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f));

        TextView closeBtn = makeActionChip("Close", cSurface2, cBorder, cFg2);
        closeBtn.setOnClickListener(v -> dialog.dismiss());
        headerRow.addView(closeBtn);
        col.addView(headerRow);

        addDivider(col, cBorder, dp(12), dp(12));

        // Endpoint rows with live latency badges
        final TextView lanBadge = new TextView(this);
        final EditText lanInput = addEndpointField(col, "1 · CLOUD HTTPS (24/7 ANYWHERE)",
                endpointManager.getLanUrl(), "https://lib.hieuleminh.com", lanBadge,
                cSurface2, cBorder, cFg, cFg3);

        final TextView tsHttpsBadge = new TextView(this);
        final EditText tsHttpsInput = addEndpointField(col, "2 · WI-FI LAN (PC LOCAL)",
                endpointManager.getTailscaleHttpsUrl(), "http://192.168.100.78:4321", tsHttpsBadge,
                cSurface2, cBorder, cFg, cFg3);

        final TextView tsIpBadge = new TextView(this);
        final EditText tsIpInput = addEndpointField(col, "3 · TAILSCALE HTTPS (PC)",
                endpointManager.getTailscaleIpUrl(), "https://hieule.tail12764f.ts.net", tsIpBadge,
                cSurface2, cBorder, cFg, cFg3);

        // Test connection button (also triggered automatically on sheet open)
        final TextView testBtn = makeButton("Test all endpoints (latency ms)", cSurface2, cBorder, cFg, false);
        LinearLayout.LayoutParams testLp = new LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT, dp(38));
        testLp.topMargin = dp(4);
        col.addView(testBtn, testLp);

        final Runnable runDiagnostics = () -> {
            String lanVal = lanInput.getText().toString().trim();
            String tsHttpsVal = tsHttpsInput.getText().toString().trim();
            String tsIpVal = tsIpInput.getText().toString().trim();

            if (!validateInputsOrToast(lanVal, tsHttpsVal, tsIpVal)) return;
            endpointManager.saveEndpoints(lanVal, tsHttpsVal, tsIpVal);

            lanBadge.setText("probing...");
            lanBadge.setTextColor(cFg3);
            tsHttpsBadge.setText("probing...");
            tsHttpsBadge.setTextColor(cFg3);
            tsIpBadge.setText("probing...");
            tsIpBadge.setTextColor(cFg3);

            endpointManager.getExecutor().execute(() -> {
                List<EndpointManager.ProbeResult> results = endpointManager.probeAllForDiagnostics();
                mainHandler.post(() -> {
                    TextView[] badges = new TextView[]{lanBadge, tsHttpsBadge, tsIpBadge};
                    for (int i = 0; i < results.size() && i < badges.length; i++) {
                        EndpointManager.ProbeResult r = results.get(i);
                        badges[i].setText(r.detail);
                        badges[i].setTextColor(r.reachable ? cOk : cDanger);
                    }
                });
            });
        };
        testBtn.setOnClickListener(v -> {
            triggerHaptic("tick");
            runDiagnostics.run();
        });

        addDivider(col, cBorder, dp(14), dp(12));

        // Pairing section: 6-char code or /pair URL
        TextView pairLabel = new TextView(this);
        pairLabel.setText("PAIR DEVICE (6-CHAR CODE OR PAIRING URL)");
        pairLabel.setTextSize(TypedValue.COMPLEX_UNIT_SP, 11);
        pairLabel.setTypeface(Typeface.MONOSPACE);
        pairLabel.setTextColor(cFg3);
        col.addView(pairLabel);

        LinearLayout pairRow = new LinearLayout(this);
        pairRow.setOrientation(LinearLayout.HORIZONTAL);
        pairRow.setGravity(Gravity.CENTER_VERTICAL);
        LinearLayout.LayoutParams pairRowLp = new LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT);
        pairRowLp.topMargin = dp(6);

        final EditText pairInput = new EditText(this);
        pairInput.setHint("e.g. K7M9P2 or /pair?token=...");
        pairInput.setHintTextColor(cFg3);
        pairInput.setTextColor(cFg);
        pairInput.setTextSize(TypedValue.COMPLEX_UNIT_SP, 13);
        pairInput.setTypeface(Typeface.MONOSPACE);
        pairInput.setSingleLine(true);
        pairInput.setInputType(InputType.TYPE_CLASS_TEXT | InputType.TYPE_TEXT_FLAG_NO_SUGGESTIONS);
        pairInput.setPadding(dp(10), dp(9), dp(10), dp(9));
        pairInput.setBackground(makeRoundedBorder(cSurface2, cBorder, dp(6), dp(1)));
        LinearLayout.LayoutParams pairInputLp = new LinearLayout.LayoutParams(
                0, dp(40), 1f);
        pairInputLp.rightMargin = dp(6);
        pairRow.addView(pairInput, pairInputLp);

        TextView pasteBtn = makeActionChip("Paste", cSurface2, cBorder, cFg2);
        pasteBtn.setOnClickListener(v -> {
            triggerHaptic("tick");
            ClipboardManager cb = (ClipboardManager) getSystemService(Context.CLIPBOARD_SERVICE);
            if (cb != null && cb.hasPrimaryClip()) {
                ClipData clip = cb.getPrimaryClip();
                if (clip != null && clip.getItemCount() > 0 && clip.getItemAt(0).getText() != null) {
                    pairInput.setText(clip.getItemAt(0).getText().toString().trim());
                    pairInput.setSelection(pairInput.getText().length());
                }
            }
        });
        LinearLayout.LayoutParams pasteLp = new LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.WRAP_CONTENT, dp(40));
        pasteLp.rightMargin = dp(6);
        pairRow.addView(pasteBtn, pasteLp);

        TextView claimBtn = makeActionChip("Pair", cAccent, cAccent, 0xFFFFFFFF);
        claimBtn.setOnClickListener(v -> {
            String lanVal = lanInput.getText().toString().trim();
            String tsHttpsVal = tsHttpsInput.getText().toString().trim();
            String tsIpVal = tsIpInput.getText().toString().trim();
            if (!validateInputsOrToast(lanVal, tsHttpsVal, tsIpVal)) return;
            endpointManager.saveEndpoints(lanVal, tsHttpsVal, tsIpVal);

            String rawCode = pairInput.getText().toString().trim();
            if (rawCode.isEmpty()) {
                Toast.makeText(this, "Enter the 6-char code from /sync on PC", Toast.LENGTH_SHORT).show();
                return;
            }
            claimBtn.setEnabled(false);
            claimBtn.setText("...");
            endpointManager.getExecutor().execute(() -> {
                EndpointManager.ClaimResult res = endpointManager.claimPairing(rawCode, null);
                mainHandler.post(() -> {
                    claimBtn.setEnabled(true);
                    claimBtn.setText("Pair");
                    if (res.ok) {
                        triggerHaptic("confirm");
                        activeEndpoint = res.endpointUrl;
                        setOfflineState(false);
                        retriedWithCache = false;
                        setWebCacheMode(WebSettings.LOAD_DEFAULT);
                        Toast.makeText(this, res.message, Toast.LENGTH_SHORT).show();
                        dialog.dismiss();
                        webView.loadUrl(res.fallbackPairWebUrl != null
                                ? res.fallbackPairWebUrl : (res.endpointUrl + "/"));
                    } else if (res.fallbackPairWebUrl != null) {
                        activeEndpoint = res.endpointUrl;
                        setOfflineState(false);
                        setWebCacheMode(WebSettings.LOAD_DEFAULT);
                        dialog.dismiss();
                        webView.loadUrl(res.fallbackPairWebUrl);
                    } else {
                        triggerHaptic("reject");
                        Toast.makeText(this, res.message, Toast.LENGTH_LONG).show();
                    }
                });
            });
        });
        pairRow.addView(claimBtn, new LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.WRAP_CONTENT, dp(40)));
        col.addView(pairRow, pairRowLp);

        addDivider(col, cBorder, dp(14), dp(12));

        // Bottom primary / secondary actions
        TextView saveConnectBtn = makeButton("Save & connect fastest", cFg, cFg, cSurface, true);
        saveConnectBtn.setOnClickListener(v -> {
            String lanVal = lanInput.getText().toString().trim();
            String tsHttpsVal = tsHttpsInput.getText().toString().trim();
            String tsIpVal = tsIpInput.getText().toString().trim();
            if (!validateInputsOrToast(lanVal, tsHttpsVal, tsIpVal)) return;
            endpointManager.saveEndpoints(lanVal, tsHttpsVal, tsIpVal);
            dialog.dismiss();
            connectToBestEndpoint("/", true);
        });
        col.addView(saveConnectBtn, new LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT, dp(42)));

        LinearLayout secondaryRow = new LinearLayout(this);
        secondaryRow.setOrientation(LinearLayout.HORIZONTAL);
        LinearLayout.LayoutParams secRowLp = new LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT);
        secRowLp.topMargin = dp(8);

        TextView offlineBtn = makeButton("Offline mode", cSurface2, cBorder, cFg, false);
        offlineBtn.setOnClickListener(v -> {
            triggerHaptic("tick");
            dialog.dismiss();
            enterExplicitOfflineMode();
        });
        LinearLayout.LayoutParams offLp = new LinearLayout.LayoutParams(0, dp(38), 1f);
        offLp.rightMargin = dp(8);
        secondaryRow.addView(offlineBtn, offLp);

        TextView resetBtn = makeButton("Reset defaults", cSurface2, cBorder, cFg2, false);
        resetBtn.setOnClickListener(v -> {
            triggerHaptic("tick");
            endpointManager.resetDefaults();
            lanInput.setText(EndpointManager.DEFAULT_LAN_URL);
            tsHttpsInput.setText(EndpointManager.DEFAULT_TAILSCALE_HTTPS_URL);
            tsIpInput.setText(EndpointManager.DEFAULT_TAILSCALE_IP_URL);
            runDiagnostics.run();
        });
        secondaryRow.addView(resetBtn, new LinearLayout.LayoutParams(0, dp(38), 1f));
        col.addView(secondaryRow, secRowLp);

        TextView checkUpdateBtn = makeButton(
                "Check updates (v" + AppUpdater.getInstalledVersionName(this) + ")",
                cSurface2, cBorder, cFg2, false);
        checkUpdateBtn.setOnClickListener(v -> {
            triggerHaptic("tick");
            dialog.dismiss();
            checkForAppUpdate(false);
        });
        LinearLayout.LayoutParams updLp = new LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT, dp(38));
        updLp.topMargin = dp(8);
        col.addView(checkUpdateBtn, updLp);

        dialog.setContentView(scroll);
        Window dw = dialog.getWindow();
        if (dw != null) {
            dw.setBackgroundDrawableResource(android.R.color.transparent);
            dw.setLayout(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT);
            dw.setGravity(Gravity.BOTTOM);
            dw.setSoftInputMode(WindowManager.LayoutParams.SOFT_INPUT_ADJUST_RESIZE);
        }

        connectionSheet = dialog;
        dialog.show();
        runDiagnostics.run();
    }

    private boolean validateInputsOrToast(String lan, String tsHttps, String tsIp) {
        String[] vals = new String[]{lan, tsHttps, tsIp};
        String[] names = new String[]{"Cloud HTTPS", "Wi-Fi LAN", "Tailscale HTTPS"};
        for (int i = 0; i < vals.length; i++) {
            if (!vals[i].isEmpty() && !EndpointManager.isAllowedEndpointUrl(vals[i])) {
                Toast.makeText(this,
                        names[i] + ": HTTP is only allowed for private LAN / Tailscale. Use HTTPS for public hosts.",
                        Toast.LENGTH_LONG).show();
                return false;
            }
        }
        return true;
    }

    private EditText addEndpointField(LinearLayout parent, String kicker, String value, String hint,
                                      TextView badgeOut, int cBg, int cBorder, int cFg, int cMuted) {
        LinearLayout labelRow = new LinearLayout(this);
        labelRow.setOrientation(LinearLayout.HORIZONTAL);
        labelRow.setGravity(Gravity.CENTER_VERTICAL);
        LinearLayout.LayoutParams lrLp = new LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT);
        lrLp.bottomMargin = dp(4);

        TextView label = new TextView(this);
        label.setText(kicker);
        label.setTextSize(TypedValue.COMPLEX_UNIT_SP, 11);
        label.setTypeface(Typeface.MONOSPACE);
        label.setTextColor(cMuted);
        labelRow.addView(label, new LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f));

        badgeOut.setText("-- ms");
        badgeOut.setTextSize(TypedValue.COMPLEX_UNIT_SP, 11);
        badgeOut.setTypeface(Typeface.MONOSPACE);
        badgeOut.setTextColor(cMuted);
        labelRow.addView(badgeOut);
        parent.addView(labelRow, lrLp);

        EditText input = new EditText(this);
        input.setText(value);
        input.setHint(hint);
        input.setHintTextColor(cMuted);
        input.setTextColor(cFg);
        input.setTextSize(TypedValue.COMPLEX_UNIT_SP, 13);
        input.setTypeface(Typeface.MONOSPACE);
        input.setSingleLine(true);
        input.setInputType(InputType.TYPE_CLASS_TEXT | InputType.TYPE_TEXT_VARIATION_URI);
        input.setPadding(dp(10), dp(8), dp(10), dp(8));
        input.setBackground(makeRoundedBorder(cBg, cBorder, dp(6), dp(1)));
        LinearLayout.LayoutParams inLp = new LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT, dp(38));
        inLp.bottomMargin = dp(10);
        parent.addView(input, inLp);
        return input;
    }

    private TextView makeButton(String text, int bg, int border, int fg, boolean bold) {
        TextView tv = new TextView(this);
        tv.setText(text);
        tv.setGravity(Gravity.CENTER);
        tv.setTextColor(fg);
        tv.setTextSize(TypedValue.COMPLEX_UNIT_SP, 13);
        tv.setTypeface(bold ? Typeface.DEFAULT_BOLD : Typeface.DEFAULT);
        tv.setBackground(makeRoundedBorder(bg, border, dp(6), dp(1)));
        return tv;
    }

    private TextView makeActionChip(String text, int bg, int border, int fg) {
        TextView tv = makeButton(text, bg, border, fg, false);
        tv.setPadding(dp(12), dp(6), dp(12), dp(6));
        return tv;
    }

    private void addDivider(LinearLayout parent, int color, int topMargin, int bottomMargin) {
        View v = new View(this);
        v.setBackgroundColor(color);
        LinearLayout.LayoutParams lp = new LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT, dp(1));
        lp.topMargin = topMargin;
        lp.bottomMargin = bottomMargin;
        parent.addView(v, lp);
    }

    // ---------- JSON Backup Export & File Upload Activity Results ----------

    private void handleDownloadExport(String url, String contentDisposition, String mimeType) {
        if (url == null || url.isEmpty()) return;
        final String suggestedName = resolveExportFilename(url, contentDisposition, mimeType);

        if (url.startsWith("data:")) {
            try {
                int comma = url.indexOf(',');
                if (comma > 0) {
                    String meta = url.substring(5, comma);
                    String dataPart = url.substring(comma + 1);
                    pendingExportBytes = meta.contains(";base64")
                            ? Base64.decode(dataPart, Base64.DEFAULT)
                            : Uri.decode(dataPart).getBytes(StandardCharsets.UTF_8);
                    promptCreateExportDocument(suggestedName);
                }
            } catch (Exception e) {
                Toast.makeText(this, "Export failed", Toast.LENGTH_SHORT).show();
            }
            return;
        }

        if (url.startsWith("blob:")) {
            // Read same-origin blob via XHR and forward to native SAF saver using strict JSON quoting
            String quotedName = JSONObject.quote(suggestedName);
            String quotedBlob = JSONObject.quote(url);
            String js = "(function(){var x=new XMLHttpRequest();x.open('GET'," + quotedBlob + ",true);"
                    + "x.responseType='text';x.onload=function(){if(x.status===200||x.status===0){"
                    + "window.learnAndroid.saveExportBlob(" + quotedName + ",x.responseText);}};x.send();})();";
            webView.evaluateJavascript(js, null);
            return;
        }

        if (url.startsWith("http://") || url.startsWith("https://")) {
            Uri dlUri = Uri.parse(url);
            // Strictly restrict authenticated in-app downloads to configured Learn origins
            if (!endpointManager.isConfiguredOrigin(dlUri)) {
                openExternalUrl(dlUri);
                return;
            }
            if (url.contains("/api/releases/download/") && url.toLowerCase(Locale.US).endsWith(".apk")) {
                checkForAppUpdate(false);
                return;
            }

            Toast.makeText(this, "Preparing backup export...", Toast.LENGTH_SHORT).show();
            final String cookie = CookieManager.getInstance().getCookie(url);
            final String bearer = endpointManager.getBearerToken();
            endpointManager.getExecutor().execute(() -> {
                HttpURLConnection conn = null;
                try {
                    conn = (HttpURLConnection) new URL(url).openConnection();
                    conn.setConnectTimeout(8000);
                    conn.setReadTimeout(15000);
                    conn.setInstanceFollowRedirects(false);
                    if (cookie != null && !cookie.isEmpty()) {
                        conn.setRequestProperty("Cookie", cookie);
                    }
                    if (bearer != null && !bearer.isEmpty()) {
                        conn.setRequestProperty("Authorization", "Bearer " + bearer);
                    }
                    int status = conn.getResponseCode();
                    if (status >= 200 && status < 300) {
                        ByteArrayOutputStream bos = new ByteArrayOutputStream();
                        try (InputStream is = conn.getInputStream()) {
                            byte[] buf = new byte[8192];
                            int n;
                            while ((n = is.read(buf)) != -1) {
                                bos.write(buf, 0, n);
                            }
                        }
                        pendingExportBytes = bos.toByteArray();
                        mainHandler.post(() -> promptCreateExportDocument(suggestedName));
                    } else {
                        mainHandler.post(() -> Toast.makeText(
                                MainActivity.this, "Export HTTP " + status, Toast.LENGTH_SHORT).show());
                    }
                } catch (Exception e) {
                    mainHandler.post(() -> Toast.makeText(
                            MainActivity.this, "Export failed: " + e.getClass().getSimpleName(),
                            Toast.LENGTH_SHORT).show());
                } finally {
                    if (conn != null) conn.disconnect();
                }
            });
        }
    }

    private void promptCreateExportDocument(String filename) {
        try {
            Intent intent = new Intent(Intent.ACTION_CREATE_DOCUMENT);
            intent.addCategory(Intent.CATEGORY_OPENABLE);
            intent.setType(filename.endsWith(".json") ? "application/json" : "application/octet-stream");
            intent.putExtra(Intent.EXTRA_TITLE, filename);
            startActivityForResult(intent, REQ_CREATE_EXPORT);
        } catch (Exception e) {
            Toast.makeText(this, "Unable to open file saver", Toast.LENGTH_SHORT).show();
        }
    }

    @Override
    protected void onActivityResult(int requestCode, int resultCode, Intent data) {
        super.onActivityResult(requestCode, resultCode, data);
        if (requestCode == REQ_FILE_UPLOAD) {
            if (fileUploadCallback == null) return;
            Uri[] results = null;
            if (resultCode == Activity.RESULT_OK && data != null) {
                ClipData clipData = data.getClipData();
                if (clipData != null && clipData.getItemCount() > 0) {
                    int count = clipData.getItemCount();
                    results = new Uri[count];
                    for (int i = 0; i < count; i++) {
                        results[i] = clipData.getItemAt(i).getUri();
                    }
                } else if (data.getData() != null) {
                    results = new Uri[]{data.getData()};
                } else {
                    results = WebChromeClient.FileChooserParams.parseResult(resultCode, data);
                }
            }
            fileUploadCallback.onReceiveValue(results);
            fileUploadCallback = null;
        } else if (requestCode == REQ_CREATE_EXPORT) {
            byte[] payload = pendingExportBytes;
            pendingExportBytes = null;
            if (resultCode == Activity.RESULT_OK && data != null && data.getData() != null && payload != null) {
                final Uri destUri = data.getData();
                endpointManager.getExecutor().execute(() -> {
                    try (OutputStream os = getContentResolver().openOutputStream(destUri)) {
                        if (os != null) {
                            os.write(payload);
                            os.flush();
                            mainHandler.post(() -> {
                                triggerHaptic("confirm");
                                Toast.makeText(this, "Backup saved", Toast.LENGTH_SHORT).show();
                            });
                        }
                    } catch (Exception e) {
                        mainHandler.post(() -> Toast.makeText(
                                this, "Failed to write file", Toast.LENGTH_SHORT).show());
                    }
                });
            }
        } else if (requestCode == REQ_UNKNOWN_SOURCES) {
            AppUpdater.UpdateInfo pending = pendingInstallAfterPermission;
            pendingInstallAfterPermission = null;
            if (pending != null) {
                if (getPackageManager().canRequestPackageInstalls()) {
                    showUpdateDialog(pending, true);
                } else {
                    Toast.makeText(this, "Install permission not granted", Toast.LENGTH_SHORT).show();
                }
            }
        }
    }

    // ---------- Native Self-Updater (Cloudflare R2 + PackageInstaller) ----------

    private String resolveUpdateOrigin() {
        String cur = activeEndpoint;
        if (cur != null && cur.startsWith("https://")) return cur;
        return EndpointManager.DEFAULT_LAN_URL;
    }

    private void checkForAppUpdate(final boolean silent) {
        if (updateBusy || isFinishing()) return;
        if (!silent) {
            Toast.makeText(this, "Checking for updates…", Toast.LENGTH_SHORT).show();
        }
        final String origin = resolveUpdateOrigin();
        final String cookie = CookieManager.getInstance().getCookie(origin);
        final String bearer = endpointManager.getBearerToken();

        endpointManager.getExecutor().execute(() -> {
            final AppUpdater.CheckResult res = AppUpdater.checkForUpdate(MainActivity.this, origin, cookie, bearer);
            mainHandler.post(() -> {
                if (isFinishing()) return;
                if (res.unauthenticated) {
                    if (!silent) Toast.makeText(this, "Sign in first", Toast.LENGTH_SHORT).show();
                    return;
                }
                if (!res.ok) {
                    if (!silent) Toast.makeText(this, "Update check failed: " + res.error, Toast.LENGTH_SHORT).show();
                    return;
                }
                if (!res.updateAvailable || res.latest == null) {
                    if (!silent) {
                        Toast.makeText(this, "Up to date (v" + res.installedName + ")", Toast.LENGTH_SHORT).show();
                    }
                    return;
                }
                if (silent && AppUpdater.getDismissedVersionCode(this) == res.latest.versionCode) {
                    return;
                }
                showUpdateDialog(res.latest, false);
            });
        });
    }

    private void showUpdateDialog(final AppUpdater.UpdateInfo info, final boolean autoStart) {
        if (isFinishing() || info == null) return;
        if (updateDialog != null && updateDialog.isShowing()) {
            updateDialog.dismiss();
        }

        final boolean dark = isDarkTheme;
        final int cSurface = dark ? 0xFF131417 : 0xFFFFFFFF;
        final int cSurface2 = dark ? 0xFF1B1C20 : 0xFFF3F4F6;
        final int cBorder = dark ? 0xFF2A2B2E : 0xFFE4E4E7;
        final int cFg = dark ? 0xFFF2F4F7 : 0xFF18181B;
        final int cFg2 = dark ? 0xFFA9B0BA : 0xFF52525B;

        final Dialog dialog = new Dialog(this);
        dialog.requestWindowFeature(Window.FEATURE_NO_TITLE);

        LinearLayout col = new LinearLayout(this);
        col.setOrientation(LinearLayout.VERTICAL);
        col.setPadding(dp(20), dp(18), dp(20), dp(22));
        GradientDrawable bg = new GradientDrawable();
        bg.setColor(cSurface);
        bg.setStroke(dp(1), cBorder);
        float rTop = dp(14);
        bg.setCornerRadii(new float[]{rTop, rTop, rTop, rTop, 0f, 0f, 0f, 0f});
        col.setBackground(bg);

        TextView title = new TextView(this);
        title.setText("Update available · v" + info.version);
        title.setTextColor(cFg);
        title.setTextSize(TypedValue.COMPLEX_UNIT_SP, 16);
        title.setTypeface(Typeface.DEFAULT_BOLD);
        col.addView(title);

        String kbStr = info.size > 0 ? String.format(Locale.US, " · %.0f KB", info.size / 1024.0) : "";
        final TextView meta = new TextView(this);
        meta.setText("Installed v" + AppUpdater.getInstalledVersionName(this) + " → v" + info.version + kbStr);
        meta.setTextColor(cFg2);
        meta.setTextSize(TypedValue.COMPLEX_UNIT_SP, 13);
        LinearLayout.LayoutParams metaLp = new LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT);
        metaLp.topMargin = dp(6);
        col.addView(meta, metaLp);

        if (info.notes != null && !info.notes.isEmpty()) {
            TextView notesTv = new TextView(this);
            notesTv.setText(info.notes);
            notesTv.setTextColor(cFg2);
            notesTv.setTextSize(TypedValue.COMPLEX_UNIT_SP, 13);
            LinearLayout.LayoutParams notesLp = new LinearLayout.LayoutParams(
                    ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT);
            notesLp.topMargin = dp(8);
            col.addView(notesTv, notesLp);
        }

        final TextView updateBtn = makeButton("Update now", cFg, cFg, cSurface, true);
        LinearLayout.LayoutParams updBtnLp = new LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT, dp(42));
        updBtnLp.topMargin = dp(16);
        col.addView(updateBtn, updBtnLp);

        final TextView laterBtn = makeButton("Later", cSurface2, cBorder, cFg2, false);
        LinearLayout.LayoutParams laterLp = new LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT, dp(38));
        laterLp.topMargin = dp(8);
        col.addView(laterBtn, laterLp);

        final Runnable runInstall = () -> {
            if (updateBusy) return;
            if (!getPackageManager().canRequestPackageInstalls()) {
                pendingInstallAfterPermission = info;
                dialog.dismiss();
                Toast.makeText(this, "Allow 'Install unknown apps' for Lib", Toast.LENGTH_LONG).show();
                try {
                    Intent permIntent = new Intent(Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES,
                            Uri.parse("package:" + getPackageName()));
                    startActivityForResult(permIntent, REQ_UNKNOWN_SOURCES);
                } catch (Exception e) {
                    pendingInstallAfterPermission = null;
                    Toast.makeText(this, "Cannot open install settings", Toast.LENGTH_SHORT).show();
                }
                return;
            }

            updateBusy = true;
            updateBtn.setEnabled(false);
            laterBtn.setEnabled(false);
            updateBtn.setText("Downloading…");
            dialog.setCancelable(false);

            final String origin = resolveUpdateOrigin();
            final String cookie = CookieManager.getInstance().getCookie(origin);
            final String bearer = endpointManager.getBearerToken();
            final String relaunchPath = resolveCurrentRoutePath();

            endpointManager.getExecutor().execute(() -> {
                try {
                    File apkFile = AppUpdater.downloadAndVerifyApk(
                            MainActivity.this, origin, info, cookie, bearer,
                            pct -> mainHandler.post(() -> updateBtn.setText("Downloading " + pct + "%…")));
                    mainHandler.post(() -> updateBtn.setText("Installing…"));
                    AppUpdater.commitPackageInstall(MainActivity.this, apkFile, relaunchPath);
                    mainHandler.post(() -> {
                        updateBusy = false;
                        AppUpdater.setDismissedVersionCode(MainActivity.this, 0L);
                        safeDismissDialog(dialog);
                    });
                } catch (Exception e) {
                    AppUpdater.clearSelfUpdateInFlight(MainActivity.this);
                    final String msg = e.getMessage() != null ? e.getMessage() : e.getClass().getSimpleName();
                    mainHandler.post(() -> {
                        updateBusy = false;
                        if (isFinishing() || isDestroyed()) return;
                        updateBtn.setEnabled(true);
                        laterBtn.setEnabled(true);
                        updateBtn.setText("Retry update");
                        dialog.setCancelable(true);
                        meta.setText("Failed: " + msg);
                        Toast.makeText(MainActivity.this, "Update failed: " + msg, Toast.LENGTH_LONG).show();
                    });
                }
            });
        };

        updateBtn.setOnClickListener(v -> {
            triggerHaptic("confirm");
            runInstall.run();
        });
        laterBtn.setOnClickListener(v -> {
            triggerHaptic("tick");
            AppUpdater.setDismissedVersionCode(this, info.versionCode);
            safeDismissDialog(dialog);
        });

        dialog.setContentView(col);
        Window dw = dialog.getWindow();
        if (dw != null) {
            dw.setBackgroundDrawableResource(android.R.color.transparent);
            dw.setLayout(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT);
            dw.setGravity(Gravity.BOTTOM);
        }
        updateDialog = dialog;
        dialog.show();
        if (autoStart) {
            runInstall.run();
        }
    }

    private String resolveCurrentRoutePath() {
        try {
            if (webView != null) {
                String currentUrl = webView.getUrl();
                if (currentUrl != null && (currentUrl.startsWith("http://") || currentUrl.startsWith("https://"))) {
                    Uri u = Uri.parse(currentUrl);
                    String p = u.getEncodedPath();
                    if (p != null && !p.isEmpty()) {
                        String q = u.getEncodedQuery();
                        return q != null && !q.isEmpty() ? (p + "?" + q) : p;
                    }
                }
            }
        } catch (Exception ignored) {
        }
        return "/sync";
    }

    private void safeDismissDialog(Dialog d) {
        if (d == null) return;
        try {
            if (!isFinishing() && !isDestroyed() && d.isShowing()) {
                d.dismiss();
            }
        } catch (Exception ignored) {
        }
    }

    @SuppressWarnings("deprecation")
    private boolean handleInstallSessionResult(Intent intent, boolean fromColdStart) {
        int status = intent.getIntExtra(PackageInstaller.EXTRA_STATUS, PackageInstaller.STATUS_FAILURE);
        String relaunchPath = intent.getStringExtra(AppUpdater.EXTRA_RELAUNCH_PATH);
        if (relaunchPath == null || relaunchPath.isEmpty()) {
            relaunchPath = "/sync";
        }
        if (status == PackageInstaller.STATUS_PENDING_USER_ACTION) {
            if (fromColdStart) {
                connectToBestEndpoint(relaunchPath, false);
            }
            Intent confirm = Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU
                    ? intent.getParcelableExtra(Intent.EXTRA_INTENT, Intent.class)
                    : intent.getParcelableExtra(Intent.EXTRA_INTENT);
            if (confirm != null) {
                try {
                    confirm.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
                    startActivity(confirm);
                } catch (Exception e) {
                    AppUpdater.clearSelfUpdateInFlight(this);
                    Toast.makeText(this, "Could not launch installer", Toast.LENGTH_SHORT).show();
                }
            }
            return fromColdStart;
        }
        AppUpdater.cleanupCachedApk(this);
        if (status == PackageInstaller.STATUS_SUCCESS) {
            String storedPath = AppUpdater.consumeSelfUpdateRelaunchPath(this);
            AppUpdater.consumePostUpdateToast(this);
            triggerHaptic("confirm");
            Toast.makeText(this, "Lib v" + AppUpdater.getInstalledVersionName(this), Toast.LENGTH_SHORT).show();
            if (fromColdStart) {
                connectToBestEndpoint(storedPath != null ? storedPath : relaunchPath, false);
            }
            return fromColdStart;
        }
        AppUpdater.clearSelfUpdateInFlight(this);
        if (status != PackageInstaller.STATUS_FAILURE_ABORTED) {
            String msg = intent.getStringExtra(PackageInstaller.EXTRA_STATUS_MESSAGE);
            Toast.makeText(this, "Install failed" + (msg != null ? ": " + msg : ""), Toast.LENGTH_LONG).show();
        }
        if (fromColdStart) {
            connectToBestEndpoint(relaunchPath, false);
        }
        return fromColdStart;
    }

    // ---------- Hardware Back Button & Android 14/15/16 Predictive Back ----------

    private void registerBackNavigation() {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
            backInvokedCallback = this::handleBackNavigation;
            getOnBackInvokedDispatcher().registerOnBackInvokedCallback(
                    OnBackInvokedDispatcher.PRIORITY_DEFAULT, backInvokedCallback);
        }
    }

    @Override
    @SuppressWarnings("deprecation")
    public void onBackPressed() {
        handleBackNavigation();
    }

    private void handleBackNavigation() {
        if (webView != null && webView.canGoBack()) {
            webView.goBack();
            return;
        }
        long now = SystemClock.elapsedRealtime();
        if (now - lastBackPressMs < DOUBLE_BACK_EXIT_MS) {
            finish();
        } else {
            lastBackPressMs = now;
            triggerHaptic("tick");
            Toast.makeText(this, "Press back again to exit", Toast.LENGTH_SHORT).show();
        }
    }

    // ---------- Lifecycle ----------

    @Override
    protected void onResume() {
        super.onResume();
        if (webView != null) webView.onResume();
        // Silent background recovery if phone regained Wi-Fi / 5G while previously in offline mode
        if (offlineMode && hasActiveNetwork()) {
            endpointManager.getExecutor().execute(() -> {
                EndpointManager.DiscoveryOutcome outcome = endpointManager.discoverFastest();
                if (outcome.winner != null) {
                    activeEndpoint = outcome.winner.slot.url;
                    mainHandler.post(() -> {
                        setOfflineState(false);
                        retriedWithCache = false;
                        setWebCacheMode(WebSettings.LOAD_DEFAULT);
                    });
                }
            });
        }
    }

    @Override
    protected void onPause() {
        CookieManager.getInstance().flush();
        if (webView != null) webView.onPause();
        super.onPause();
    }

    @Override
    protected void onDestroy() {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU && backInvokedCallback != null) {
            try {
                getOnBackInvokedDispatcher().unregisterOnBackInvokedCallback(backInvokedCallback);
            } catch (Exception ignored) {
            }
        }
        if (connectionSheet != null && connectionSheet.isShowing()) {
            connectionSheet.dismiss();
        }
        if (updateDialog != null && updateDialog.isShowing()) {
            updateDialog.dismiss();
        }
        if (webView != null) {
            rootContainer.removeView(webView);
            webView.destroy();
            webView = null;
        }
        super.onDestroy();
    }

    // ---------- Helpers & Crisp Vector Gear Drawable ----------

    private boolean hasActiveNetwork() {
        try {
            ConnectivityManager cm = (ConnectivityManager) getSystemService(Context.CONNECTIVITY_SERVICE);
            if (cm == null) return false;
            Network net = cm.getActiveNetwork();
            if (net == null) return false;
            NetworkCapabilities caps = cm.getNetworkCapabilities(net);
            return caps != null && caps.hasCapability(NetworkCapabilities.NET_CAPABILITY_INTERNET);
        } catch (Exception e) {
            return false;
        }
    }

    private int dp(float val) {
        return Math.round(TypedValue.applyDimension(
                TypedValue.COMPLEX_UNIT_DIP, val, getResources().getDisplayMetrics()));
    }

    private static GradientDrawable makeRoundedBorder(int fill, int stroke, int radiusPx, int strokePx) {
        GradientDrawable gd = new GradientDrawable();
        gd.setColor(fill);
        gd.setCornerRadius(radiusPx);
        if (strokePx > 0) gd.setStroke(strokePx, stroke);
        return gd;
    }

    private static int parseHexColor(String hex, int fallback) {
        if (hex == null) return fallback;
        String clean = hex.trim();
        if (clean.isEmpty()) return fallback;
        if (!clean.startsWith("#")) clean = "#" + clean;
        try {
            return Color.parseColor(clean);
        } catch (Exception e) {
            return fallback;
        }
    }

    private static String defaultExportFilename() {
        String date = new SimpleDateFormat("yyyy-MM-dd", Locale.US).format(new Date());
        return "lib-backup-" + date + ".json";
    }

    private static String resolveExportFilename(String url, String contentDisposition, String mimeType) {
        try {
            String guessed = URLUtil.guessFileName(url, contentDisposition,
                    (mimeType == null || mimeType.isEmpty()) ? "application/json" : mimeType);
            if (guessed != null && !guessed.isEmpty() && !guessed.endsWith(".bin")) {
                return guessed;
            }
        } catch (Exception ignored) {
        }
        return defaultExportFilename();
    }

    private static String escapeHtml(String s) {
        if (s == null) return "";
        return s.replace("&", "&amp;")
                .replace("<", "&lt;")
                .replace(">", "&gt;")
                .replace("\"", "&quot;");
    }

    /**
     * Crisp 1.5dp geometric sliders/gear drawable for the floating offline settings button.
     */
    private final class GearIconDrawable extends Drawable {
        private final Paint paint = new Paint(Paint.ANTI_ALIAS_FLAG);

        GearIconDrawable() {
            paint.setStyle(Paint.Style.STROKE);
            paint.setStrokeCap(Paint.Cap.ROUND);
        }

        @Override
        public void draw(Canvas canvas) {
            int w = getBounds().width();
            int h = getBounds().height();
            float cx = w / 2f;
            float cy = h / 2f;
            paint.setColor(isDarkTheme ? 0xFFF2F4F7 : 0xFF18181B);
            paint.setStrokeWidth(dp(1.5f));

            float rOuter = dp(6.5f);
            float rInner = dp(2.6f);
            canvas.drawCircle(cx, cy, rInner, paint);
            for (int i = 0; i < 8; i++) {
                double rad = Math.toRadians(i * 45.0);
                float x1 = cx + (float) Math.cos(rad) * dp(4.8f);
                float y1 = cy + (float) Math.sin(rad) * dp(4.8f);
                float x2 = cx + (float) Math.cos(rad) * (rOuter + dp(1.4f));
                float y2 = cy + (float) Math.sin(rad) * (rOuter + dp(1.4f));
                canvas.drawLine(x1, y1, x2, y2, paint);
            }
            canvas.drawCircle(cx, cy, rOuter, paint);
        }

        @Override
        public void setAlpha(int alpha) {
            paint.setAlpha(alpha);
        }

        @Override
        public void setColorFilter(ColorFilter colorFilter) {
            paint.setColorFilter(colorFilter);
        }

        @Override
        @SuppressWarnings("deprecation")
        public int getOpacity() {
            return PixelFormat.TRANSLUCENT;
        }
    }

    /**
     * Custom WebView that suppresses Samsung/Android's default floating text-selection toolbar
     * (`Copy | Share | Web search`) on prose while keeping native draggable selection handles
     * and preserving native `Cut | Copy | Paste` inside editable inputs/editors.
     */
    private final class LibWebView extends WebView {

        LibWebView(Context context) {
            super(context);
        }

        private boolean isEditableContext() {
            if (editableFieldFocused) return true;
            try {
                HitTestResult hit = getHitTestResult();
                if (hit != null && hit.getType() == HitTestResult.EDIT_TEXT_TYPE) {
                    return true;
                }
            } catch (Exception ignored) {
            }
            return false;
        }

        @Override
        public ActionMode startActionMode(ActionMode.Callback callback) {
            if (callback == null || isEditableContext()) {
                return super.startActionMode(callback);
            }
            return startSilentActionMode(callback, ActionMode.TYPE_PRIMARY);
        }

        @Override
        public ActionMode startActionMode(ActionMode.Callback callback, int type) {
            if (callback == null || isEditableContext()) {
                return super.startActionMode(callback, type);
            }
            return startSilentActionMode(callback, type);
        }

        private ActionMode startSilentActionMode(ActionMode.Callback callback, int type) {
            SilentSelectionActionMode mode = new SilentSelectionActionMode(MainActivity.this, this, callback, type);
            if (!mode.start()) {
                return super.startActionMode(callback, type);
            }
            notifyJsSelectionChanged(false);
            return mode;
        }
    }

    private void notifyJsSelectionChanged(boolean ended) {
        final WebView wv = webView;
        if (wv == null || isFinishing()) return;
        final String ev = ended ? "learn:android-selection-end" : "learn:android-selection";
        mainHandler.post(() -> {
            if (webView != null && !isFinishing() && !isDestroyed()) {
                webView.evaluateJavascript("window.dispatchEvent(new CustomEvent('" + ev + "'));", null);
            }
        });
    }

    private final class SilentSelectionActionMode extends ActionMode {
        private final ActionMode.Callback callback;
        private final Menu menu;
        private final MenuInflater inflater;
        private CharSequence title;
        private CharSequence subtitle;
        private View customView;
        private boolean finished = false;

        SilentSelectionActionMode(Context context, View anchor, ActionMode.Callback callback, int type) {
            this.callback = callback;
            this.menu = new PopupMenu(context, anchor).getMenu();
            this.inflater = new MenuInflater(context);
            setType(type);
        }

        boolean start() {
            try {
                if (!callback.onCreateActionMode(this, menu)) {
                    return false;
                }
                callback.onPrepareActionMode(this, menu);
                return true;
            } catch (Exception e) {
                return false;
            }
        }

        @Override
        public void setTitle(CharSequence title) {
            this.title = title;
        }

        @Override
        public void setTitle(int resId) {
            this.title = getResources().getString(resId);
        }

        @Override
        public void setSubtitle(CharSequence subtitle) {
            this.subtitle = subtitle;
        }

        @Override
        public void setSubtitle(int resId) {
            this.subtitle = getResources().getString(resId);
        }

        @Override
        public void invalidate() {
            if (finished) return;
            try {
                menu.clear();
                callback.onPrepareActionMode(this, menu);
            } catch (Exception ignored) {
            }
            notifyJsSelectionChanged(false);
        }

        @Override
        public void invalidateContentRect() {
            if (finished) return;
            notifyJsSelectionChanged(false);
        }

        @Override
        public void finish() {
            if (finished) return;
            finished = true;
            try {
                callback.onDestroyActionMode(this);
            } catch (Exception ignored) {
            }
            notifyJsSelectionChanged(true);
        }

        @Override
        public Menu getMenu() {
            return menu;
        }

        @Override
        public CharSequence getTitle() {
            return title;
        }

        @Override
        public CharSequence getSubtitle() {
            return subtitle;
        }

        @Override
        public View getCustomView() {
            return customView;
        }

        @Override
        public void setCustomView(View view) {
            this.customView = view;
        }

        @Override
        public MenuInflater getMenuInflater() {
            return inflater;
        }
    }
}
