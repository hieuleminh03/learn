package com.hieule.learn;

import android.content.Context;
import android.content.SharedPreferences;
import android.net.Uri;
import android.os.Build;
import android.os.SystemClock;
import android.webkit.CookieManager;

import org.json.JSONObject;

import java.io.BufferedReader;
import java.io.InputStream;
import java.io.InputStreamReader;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.Collections;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.concurrent.Callable;
import java.util.concurrent.ExecutorCompletionService;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.Future;
import java.util.concurrent.TimeUnit;

/**
 * Smart Endpoint Auto-Discovery, Instant Failover, Private-Network Cleartext Guard,
 * and Cross-Origin Device Session Synchronization for Samsung Galaxy A14 5G.
 */
public final class EndpointManager {

    public static final String DEFAULT_LAN_URL = "https://lib.hieuleminh.com";
    public static final String DEFAULT_TAILSCALE_HTTPS_URL = "http://192.168.100.78:4321";
    public static final String DEFAULT_TAILSCALE_IP_URL = "https://hieule.tail12764f.ts.net";

    public static final int PROBE_TIMEOUT_MS = 2200;
    private static final long LAN_GRACE_WINDOW_MS = 350L;

    public static final String HEALTH_PATH = "/api/sync/health";
    public static final String CLAIM_PATH = "/api/sync/claim";
    private static final String DEVICE_COOKIE_NAME = "learn_device";

    private static final String PREFS_NAME = "learn_companion_prefs";
    private static final String KEY_LAN_URL = "ep_lan";
    private static final String KEY_TS_HTTPS_URL = "ep_ts_https";
    private static final String KEY_TS_IP_URL = "ep_ts_ip";
    private static final String KEY_LAST_ACTIVE = "last_active_origin";
    private static final String KEY_EVER_CONNECTED = "ever_connected";
    private static final String KEY_DEVICE_TOKEN = "device_session_token";
    private static final String KEY_THEME_DARK = "theme_is_dark";
    private static final String KEY_THEME_BG = "theme_bg_hex";

    public static final class EndpointSlot {
        public final String key;
        public final String label;
        public final String url;
        public final int priority;

        public EndpointSlot(String key, String label, String url, int priority) {
            this.key = key;
            this.label = label;
            this.url = url;
            this.priority = priority;
        }
    }

    public static final class ProbeResult {
        public final EndpointSlot slot;
        public final boolean reachable;
        public final long latencyMs;
        public final int httpCode;
        public final String detail;

        public ProbeResult(EndpointSlot slot, boolean reachable, long latencyMs, int httpCode, String detail) {
            this.slot = slot;
            this.reachable = reachable;
            this.latencyMs = latencyMs;
            this.httpCode = httpCode;
            this.detail = detail;
        }
    }

    public static final class DiscoveryOutcome {
        public final ProbeResult winner;
        public final List<ProbeResult> results;
        public final String fallbackOrigin;
        public final boolean offlineFallback;

        public DiscoveryOutcome(ProbeResult winner, List<ProbeResult> results, String fallbackOrigin) {
            this.winner = winner;
            this.results = results != null ? results : Collections.emptyList();
            this.fallbackOrigin = fallbackOrigin;
            this.offlineFallback = (winner == null);
        }

        public String targetOrigin() {
            return winner != null ? winner.slot.url : fallbackOrigin;
        }
    }

    public static final class ClaimResult {
        public final boolean ok;
        public final String endpointUrl;
        public final String deviceToken;
        public final String message;
        public final String fallbackPairWebUrl;

        public ClaimResult(boolean ok, String endpointUrl, String deviceToken, String message, String fallbackPairWebUrl) {
            this.ok = ok;
            this.endpointUrl = endpointUrl;
            this.deviceToken = deviceToken;
            this.message = message;
            this.fallbackPairWebUrl = fallbackPairWebUrl;
        }
    }

    private final SharedPreferences prefs;
    private final ExecutorService executor;

    public EndpointManager(Context context) {
        this.prefs = context.getApplicationContext().getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE);
        this.executor = Executors.newCachedThreadPool(r -> {
            Thread t = new Thread(r, "learn-endpoint-probe");
            t.setDaemon(true);
            return t;
        });
    }

    public ExecutorService getExecutor() {
        return executor;
    }

    // ---------- Endpoint configuration ----------

    public String getLanUrl() {
        return prefs.getString(KEY_LAN_URL, DEFAULT_LAN_URL);
    }

    public String getTailscaleHttpsUrl() {
        return prefs.getString(KEY_TS_HTTPS_URL, DEFAULT_TAILSCALE_HTTPS_URL);
    }

    public String getTailscaleIpUrl() {
        return prefs.getString(KEY_TS_IP_URL, DEFAULT_TAILSCALE_IP_URL);
    }

    public void saveEndpoints(String lan, String tsHttps, String tsIp) {
        String nLan = normalizeOrigin(lan);
        String nTsHttps = normalizeOrigin(tsHttps);
        String nTsIp = normalizeOrigin(tsIp);
        prefs.edit()
                .putString(KEY_LAN_URL, nLan)
                .putString(KEY_TS_HTTPS_URL, nTsHttps)
                .putString(KEY_TS_IP_URL, nTsIp)
                .apply();
        applyStoredSessionToAllEndpoints();
    }

    public void resetDefaults() {
        prefs.edit()
                .putString(KEY_LAN_URL, DEFAULT_LAN_URL)
                .putString(KEY_TS_HTTPS_URL, DEFAULT_TAILSCALE_HTTPS_URL)
                .putString(KEY_TS_IP_URL, DEFAULT_TAILSCALE_IP_URL)
                .apply();
        applyStoredSessionToAllEndpoints();
    }

    public List<EndpointSlot> getConfiguredSlots() {
        List<EndpointSlot> list = new ArrayList<>(3);
        addSlotIfValid(list, "lan", "Cloud (lib.hieuleminh.com)", getLanUrl(), 0);
        addSlotIfValid(list, "ts_https", "Wi-Fi LAN (PC)", getTailscaleHttpsUrl(), 1);
        addSlotIfValid(list, "ts_ip", "Tailscale HTTPS (PC)", getTailscaleIpUrl(), 2);
        return list;
    }

    private void addSlotIfValid(List<EndpointSlot> list, String key, String label, String raw, int priority) {
        String clean = normalizeOrigin(raw);
        if (!clean.isEmpty() && isAllowedEndpointUrl(clean)) {
            for (EndpointSlot existing : list) {
                if (existing.url.equalsIgnoreCase(clean)) return;
            }
            list.add(new EndpointSlot(key, label, clean, priority));
        }
    }

    public String getLastActiveOrigin() {
        String last = normalizeOrigin(prefs.getString(KEY_LAST_ACTIVE, ""));
        if (!last.isEmpty() && isAllowedEndpointUrl(last)) {
            return last;
        }
        List<EndpointSlot> slots = getConfiguredSlots();
        return slots.isEmpty() ? DEFAULT_LAN_URL : slots.get(0).url;
    }

    public void recordActiveOrigin(String origin) {
        String clean = normalizeOrigin(origin);
        if (!clean.isEmpty() && isAllowedEndpointUrl(clean)) {
            prefs.edit()
                    .putString(KEY_LAST_ACTIVE, clean)
                    .putBoolean(KEY_EVER_CONNECTED, true)
                    .apply();
        }
    }

    public boolean hasEverConnected() {
        return prefs.getBoolean(KEY_EVER_CONNECTED, false);
    }

    // ---------- Persisted zero-flash theme ----------

    public boolean getLastThemeIsDark() {
        return prefs.getBoolean(KEY_THEME_DARK, true);
    }

    public String getLastThemeBgHex() {
        return prefs.getString(KEY_THEME_BG, "#0D0E10");
    }

    public void saveThemeState(boolean isDark, String bgHex) {
        prefs.edit()
                .putBoolean(KEY_THEME_DARK, isDark)
                .putString(KEY_THEME_BG, bgHex)
                .apply();
    }

    // ---------- URL normalization & RFC1918 / Tailscale cleartext guard ----------

    public static String normalizeOrigin(String raw) {
        if (raw == null) return "";
        String trimmed = raw.trim();
        if (trimmed.isEmpty()) return "";
        if (!trimmed.startsWith("http://") && !trimmed.startsWith("https://")) {
            // Default to https for *.ts.net without port, http for private IP/port
            if (trimmed.contains(".ts.net") && !trimmed.contains(":")) {
                trimmed = "https://" + trimmed;
            } else {
                trimmed = "http://" + trimmed;
            }
        }
        try {
            Uri uri = Uri.parse(trimmed);
            String scheme = uri.getScheme();
            String host = uri.getHost();
            int port = uri.getPort();
            if (scheme == null || host == null || host.isEmpty()) return "";
            scheme = scheme.toLowerCase(Locale.US);
            host = host.toLowerCase(Locale.US);
            StringBuilder sb = new StringBuilder();
            sb.append(scheme).append("://").append(host);
            if (port > 0 && !((scheme.equals("http") && port == 80) || (scheme.equals("https") && port == 443))) {
                sb.append(':').append(port);
            }
            return sb.toString();
        } catch (Exception e) {
            return "";
        }
    }

    /**
     * Enforces HTTPS everywhere except strictly private LAN (192.168.x.x, 10.x.x.x, 172.16-31.x.x),
     * Tailscale CGNAT (100.64-127.x.x) / *.ts.net, and loopback.
     */
    public static boolean isAllowedEndpointUrl(String rawUrl) {
        String clean = normalizeOrigin(rawUrl);
        if (clean.isEmpty()) return false;
        try {
            Uri uri = Uri.parse(clean);
            String scheme = uri.getScheme();
            String host = uri.getHost();
            if (scheme == null || host == null || host.isEmpty()) return false;
            if ("https".equalsIgnoreCase(scheme)) {
                return true;
            }
            if ("http".equalsIgnoreCase(scheme)) {
                return isPrivateOrTailscaleHost(host.toLowerCase(Locale.US));
            }
            return false;
        } catch (Exception e) {
            return false;
        }
    }

    public static boolean isPrivateOrTailscaleHost(String host) {
        if ("localhost".equals(host) || "127.0.0.1".equals(host) || "::1".equals(host) || "[::1]".equals(host)) {
            return true;
        }
        if (host.endsWith(".ts.net") || host.endsWith(".local") || host.endsWith(".lan")
                || host.endsWith(".home.arpa") || host.endsWith(".internal")) {
            return true;
        }
        String[] parts = host.split("\\.");
        if (parts.length == 4) {
            try {
                int a = Integer.parseInt(parts[0]);
                int b = Integer.parseInt(parts[1]);
                int c = Integer.parseInt(parts[2]);
                int d = Integer.parseInt(parts[3]);
                if (a < 0 || a > 255 || b < 0 || b > 255 || c < 0 || c > 255 || d < 0 || d > 255) {
                    return false;
                }
                if (a == 127) return true;                          // Loopback 127.0.0.0/8
                if (a == 10) return true;                           // Private 10.0.0.0/8
                if (a == 192 && b == 168) return true;              // Private 192.168.0.0/16
                if (a == 172 && b >= 16 && b <= 31) return true;    // Private 172.16.0.0/12
                if (a == 100 && b >= 64 && b <= 127) return true;   // Tailscale CGNAT 100.64.0.0/10
            } catch (NumberFormatException ignored) {
                return false;
            }
        }
        return false;
    }

    public boolean isConfiguredOrigin(Uri uri) {
        if (uri == null || uri.getScheme() == null || uri.getHost() == null) return false;
        String candidate = normalizeOrigin(uri.toString());
        if (candidate.isEmpty()) return false;
        for (EndpointSlot slot : getConfiguredSlots()) {
            if (slot.url.equalsIgnoreCase(candidate)) return true;
        }
        return candidate.equalsIgnoreCase(getLastActiveOrigin());
    }

    public void adoptServerOriginIfTrusted(String serverOrigin) {
        String clean = normalizeOrigin(serverOrigin);
        if (clean.isEmpty() || !isAllowedEndpointUrl(clean)) return;
        for (EndpointSlot slot : getConfiguredSlots()) {
            if (slot.url.equalsIgnoreCase(clean)) return;
        }
        Uri uri = Uri.parse(clean);
        String host = uri.getHost() != null ? uri.getHost().toLowerCase(Locale.US) : "";
        if ("https".equalsIgnoreCase(uri.getScheme()) || host.endsWith(".ts.net")) {
            saveEndpoints(getLanUrl(), clean, getTailscaleIpUrl());
        } else if (host.startsWith("100.")) {
            saveEndpoints(getLanUrl(), getTailscaleHttpsUrl(), clean);
        } else {
            saveEndpoints(clean, getTailscaleHttpsUrl(), getTailscaleIpUrl());
        }
    }

    // ---------- Parallel probing & instant failover ----------

    public ProbeResult probeSingle(EndpointSlot slot) {
        if (slot == null || slot.url.isEmpty() || !isAllowedEndpointUrl(slot.url)) {
            return new ProbeResult(slot, false, 0L, 0, "Invalid or disallowed URL");
        }
        long start = SystemClock.elapsedRealtime();
        HttpURLConnection conn = null;
        try {
            URL url = new URL(slot.url + HEALTH_PATH);
            conn = (HttpURLConnection) url.openConnection();
            conn.setRequestMethod("GET");
            conn.setConnectTimeout(PROBE_TIMEOUT_MS);
            conn.setReadTimeout(PROBE_TIMEOUT_MS);
            conn.setInstanceFollowRedirects(false);
            conn.setUseCaches(false);
            conn.setRequestProperty("Accept", "application/json");
            conn.setRequestProperty("Cache-Control", "no-cache");
            conn.setRequestProperty("User-Agent", "LearnAndroid/1.0");

            int code = conn.getResponseCode();
            long elapsed = Math.max(1L, SystemClock.elapsedRealtime() - start);

            if (code == 200) {
                String body = readStreamBounded(conn.getInputStream(), 2048);
                if (body.contains("learn") || body.contains("\"ok\"")) {
                    return new ProbeResult(slot, true, elapsed, code, "OK · " + elapsed + " ms");
                }
                return new ProbeResult(slot, true, elapsed, code, "HTTP 200 · " + elapsed + " ms");
            }
            // If /api/sync/health isn't mounted yet or redirects to /pair, check root reachability
            if (code == 401 || code == 302 || code == 303 || code == 307) {
                return new ProbeResult(slot, true, elapsed, code, "Auth ready · " + elapsed + " ms");
            }
            if (code == 404) {
                conn.disconnect();
                conn = (HttpURLConnection) new URL(slot.url + "/").openConnection();
                conn.setRequestMethod("GET");
                conn.setConnectTimeout(Math.max(300, (int) (PROBE_TIMEOUT_MS - elapsed)));
                conn.setReadTimeout(Math.max(300, (int) (PROBE_TIMEOUT_MS - elapsed)));
                conn.setInstanceFollowRedirects(false);
                int rootCode = conn.getResponseCode();
                long totalElapsed = Math.max(1L, SystemClock.elapsedRealtime() - start);
                if (rootCode >= 200 && rootCode < 400) {
                    return new ProbeResult(slot, true, totalElapsed, rootCode, "OK · " + totalElapsed + " ms");
                }
            }
            return new ProbeResult(slot, false, elapsed, code, "HTTP " + code);
        } catch (Exception e) {
            long elapsed = SystemClock.elapsedRealtime() - start;
            String msg = e.getClass().getSimpleName();
            if (msg.contains("SocketTimeout")) msg = "Timeout (" + PROBE_TIMEOUT_MS + " ms)";
            else if (msg.contains("ConnectException") || msg.contains("NoRoute")) msg = "Unreachable";
            else if (msg.contains("UnknownHost")) msg = "DNS unresolved";
            else if (msg.contains("SSL")) msg = "TLS error";
            return new ProbeResult(slot, false, elapsed, 0, msg);
        } finally {
            if (conn != null) conn.disconnect();
        }
    }

    /**
     * Probes all configured endpoints in parallel and returns as soon as the fastest live
     * endpoint responds (giving LAN Wi-Fi a tiny 45ms grace window if Tailscale responds first).
     */
    public DiscoveryOutcome discoverFastest() {
        List<EndpointSlot> slots = getConfiguredSlots();
        if (slots.isEmpty()) {
            return new DiscoveryOutcome(null, Collections.emptyList(), DEFAULT_LAN_URL);
        }

        ExecutorCompletionService<ProbeResult> ecs = new ExecutorCompletionService<>(executor);
        List<Future<ProbeResult>> futures = new ArrayList<>(slots.size());
        for (EndpointSlot slot : slots) {
            Callable<ProbeResult> task = () -> probeSingle(slot);
            futures.add(ecs.submit(task));
        }

        List<ProbeResult> collected = new ArrayList<>(slots.size());
        ProbeResult bestWinner = null;
        boolean lanFinished = !slots.get(0).key.equals("lan");
        long deadline = SystemClock.elapsedRealtime() + PROBE_TIMEOUT_MS + 150L;

        try {
            int remaining = slots.size();
            while (remaining > 0) {
                long now = SystemClock.elapsedRealtime();
                long waitMs = deadline - now;
                if (bestWinner != null) {
                    if (bestWinner.slot.priority == 0 || lanFinished) {
                        break;
                    }
                    waitMs = Math.min(waitMs, LAN_GRACE_WINDOW_MS);
                }
                if (waitMs <= 0) break;

                Future<ProbeResult> done = ecs.poll(waitMs, TimeUnit.MILLISECONDS);
                if (done == null) {
                    break;
                }
                remaining--;
                ProbeResult res = done.get();
                collected.add(res);
                if ("lan".equals(res.slot.key)) {
                    lanFinished = true;
                }
                if (res.reachable) {
                    if (bestWinner == null
                            || res.slot.priority == 0
                            || (bestWinner.slot.priority != 0 && res.latencyMs < bestWinner.latencyMs)) {
                        bestWinner = res;
                    }
                }
            }
        } catch (Exception ignored) {
        } finally {
            for (Future<ProbeResult> f : futures) {
                if (!f.isDone()) f.cancel(true);
            }
        }

        if (bestWinner != null) {
            recordActiveOrigin(bestWinner.slot.url);
            applyStoredSessionToAllEndpoints();
            return new DiscoveryOutcome(bestWinner, collected, bestWinner.slot.url);
        }
        return new DiscoveryOutcome(null, collected, getLastActiveOrigin());
    }

    /**
     * Probes all 3 configured slots in parallel and waits for every slot to finish (<= 1.2s)
     * so the Native Connection Sheet can display millisecond latencies for all endpoints.
     */
    public List<ProbeResult> probeAllForDiagnostics() {
        List<EndpointSlot> slots = new ArrayList<>(3);
        slots.add(new EndpointSlot("lan", "Cloud HTTPS", normalizeOrigin(getLanUrl()), 0));
        slots.add(new EndpointSlot("ts_https", "Wi-Fi LAN", normalizeOrigin(getTailscaleHttpsUrl()), 1));
        slots.add(new EndpointSlot("ts_ip", "Tailscale HTTPS", normalizeOrigin(getTailscaleIpUrl()), 2));

        List<Future<ProbeResult>> futures = new ArrayList<>(slots.size());
        for (EndpointSlot slot : slots) {
            futures.add(executor.submit(() -> probeSingle(slot)));
        }
        List<ProbeResult> out = new ArrayList<>(slots.size());
        for (int i = 0; i < futures.size(); i++) {
            try {
                out.add(futures.get(i).get(PROBE_TIMEOUT_MS + 250L, TimeUnit.MILLISECONDS));
            } catch (Exception e) {
                out.add(new ProbeResult(slots.get(i), false, PROBE_TIMEOUT_MS, 0, "Timeout"));
            }
        }
        return out;
    }

    // ---------- Cross-origin device cookie & native pairing ----------

    public String getBearerToken() {
        return prefs.getString(KEY_DEVICE_TOKEN, "");
    }

    public void saveDeviceToken(String token) {
        if (token == null || token.trim().isEmpty()) return;
        prefs.edit().putString(KEY_DEVICE_TOKEN, token.trim()).apply();
        applyStoredSessionToAllEndpoints();
    }

    /**
     * Reads `learn_device` cookie from an authenticated WebView origin (e.g. after `/pair`)
     * and mirrors it across all configured LAN & Tailscale origins so switching Wi-Fi <-> 5G
     * never requires re-pairing.
     */
    public void mirrorSessionCookieFrom(String pageUrl) {
        if (pageUrl == null || pageUrl.isEmpty()) return;
        try {
            CookieManager cm = CookieManager.getInstance();
            String cookieHeader = cm.getCookie(pageUrl);
            String extracted = extractCookieValue(cookieHeader, DEVICE_COOKIE_NAME);
            if (extracted != null && !extracted.isEmpty()) {
                String current = getBearerToken();
                if (!extracted.equals(current)) {
                    prefs.edit().putString(KEY_DEVICE_TOKEN, extracted).apply();
                }
                applyTokenCookieToEndpoints(cm, extracted);
            }
        } catch (Exception ignored) {
        }
    }

    public void applyStoredSessionToAllEndpoints() {
        String token = getBearerToken();
        if (token == null || token.isEmpty()) return;
        try {
            CookieManager cm = CookieManager.getInstance();
            applyTokenCookieToEndpoints(cm, token);
        } catch (Exception ignored) {
        }
    }

    private void applyTokenCookieToEndpoints(CookieManager cm, String token) {
        cm.setAcceptCookie(true);
        for (EndpointSlot slot : getConfiguredSlots()) {
            StringBuilder cookie = new StringBuilder();
            cookie.append(DEVICE_COOKIE_NAME).append('=').append(token)
                    .append("; Path=/; Max-Age=31536000; SameSite=Lax; HttpOnly");
            if (slot.url.startsWith("https://")) {
                cookie.append("; Secure");
            }
            cm.setCookie(slot.url, cookie.toString());
        }
        cm.flush();
    }

    /**
     * Claims a 6-character pairing code, raw token, or `/pair?token=...` / `learn://pair?...` URL.
     */
    public ClaimResult claimPairing(String rawInput, String preferredOrigin) {
        if (rawInput == null || rawInput.trim().isEmpty()) {
            return new ClaimResult(false, "", "", "Enter a 6-character code or pairing URL.", null);
        }
        String trimmed = rawInput.trim();
        String token = null;
        String code = null;
        String hintOrigin = normalizeOrigin(preferredOrigin);

        if (trimmed.startsWith("lib://") || trimmed.startsWith("kern://") || trimmed.startsWith("learn://")
                || trimmed.startsWith("http://") || trimmed.startsWith("https://")) {
            try {
                Uri uri = Uri.parse(trimmed);
                String qToken = uri.getQueryParameter("token");
                String qCode = uri.getQueryParameter("code");
                String qServer = uri.getQueryParameter("server");
                if (qServer == null) qServer = uri.getQueryParameter("url");
                if (qToken != null && !qToken.isEmpty()) token = qToken.trim();
                if (qCode != null && !qCode.isEmpty()) code = qCode.trim().toUpperCase(Locale.US);
                if (qServer != null && !qServer.isEmpty()) {
                    hintOrigin = normalizeOrigin(qServer);
                } else if ("http".equalsIgnoreCase(uri.getScheme()) || "https".equalsIgnoreCase(uri.getScheme())) {
                    hintOrigin = normalizeOrigin(trimmed);
                }
            } catch (Exception ignored) {
            }
        } else {
            String compact = trimmed.replace(" ", "").replace("-", "");
            if (compact.length() <= 10) {
                code = compact.toUpperCase(Locale.US);
            } else {
                token = trimmed;
            }
        }

        if (!hintOrigin.isEmpty() && isAllowedEndpointUrl(hintOrigin)) {
            adoptServerOriginIfTrusted(hintOrigin);
        }

        // Pick fastest live endpoint (preferring hintOrigin if reachable)
        String targetOrigin = "";
        if (!hintOrigin.isEmpty() && isAllowedEndpointUrl(hintOrigin)) {
            ProbeResult direct = probeSingle(new EndpointSlot("hint", "Pairing Server", hintOrigin, 0));
            if (direct.reachable) {
                targetOrigin = hintOrigin;
                recordActiveOrigin(targetOrigin);
            }
        }
        if (targetOrigin.isEmpty()) {
            DiscoveryOutcome outcome = discoverFastest();
            if (outcome.winner == null) {
                return new ClaimResult(false, outcome.fallbackOrigin, "",
                        "PC server unreachable. Check Wi-Fi or Tailscale.", null);
            }
            targetOrigin = outcome.winner.slot.url;
        }

        String fallbackWebPairUrl = buildWebPairUrl(targetOrigin, token, code);
        HttpURLConnection conn = null;
        try {
            JSONObject body = new JSONObject();
            String deviceLabel = buildDeviceLabel();
            body.put("name", deviceLabel);
            body.put("deviceName", deviceLabel);
            if (token != null) body.put("token", token);
            if (code != null) body.put("code", code);

            byte[] payload = body.toString().getBytes(StandardCharsets.UTF_8);
            conn = (HttpURLConnection) new URL(targetOrigin + CLAIM_PATH).openConnection();
            conn.setRequestMethod("POST");
            conn.setConnectTimeout(3000);
            conn.setReadTimeout(3000);
            conn.setDoOutput(true);
            conn.setInstanceFollowRedirects(false);
            conn.setRequestProperty("Content-Type", "application/json; charset=utf-8");
            conn.setRequestProperty("Accept", "application/json");
            conn.setRequestProperty("User-Agent", "LearnAndroid/1.0");

            try (OutputStream os = conn.getOutputStream()) {
                os.write(payload);
            }

            int status = conn.getResponseCode();
            String respText = readStreamBounded(
                    status >= 400 ? conn.getErrorStream() : conn.getInputStream(), 4096);

            String claimedToken = extractSetCookieToken(conn.getHeaderFields());
            if ((claimedToken == null || claimedToken.isEmpty()) && !respText.isEmpty()) {
                try {
                    JSONObject json = new JSONObject(respText);
                    if (json.has("token")) claimedToken = json.optString("token", "");
                    else if (json.has("bearerToken")) claimedToken = json.optString("bearerToken", "");
                    else if (json.has("deviceToken")) claimedToken = json.optString("deviceToken", "");
                } catch (Exception ignored) {
                }
            }

            if (status >= 200 && status < 300) {
                if (claimedToken != null && !claimedToken.isEmpty()) {
                    saveDeviceToken(claimedToken);
                    return new ClaimResult(true, targetOrigin, claimedToken,
                            "Paired with PC (" + targetOrigin + ")", null);
                }
                // Server accepted claim; let WebView finish / verify session on /pair if needed
                return new ClaimResult(true, targetOrigin, "",
                        "Paired with PC", fallbackWebPairUrl);
            }

            if (status == 404 || status == 405) {
                return new ClaimResult(false, targetOrigin, "",
                        "Opening web pairing screen...", fallbackWebPairUrl);
            }

            String errMsg = "Pairing rejected (HTTP " + status + ")";
            try {
                JSONObject errJson = new JSONObject(respText);
                String serverErr = errJson.optString("error", "");
                if (!serverErr.isEmpty()) errMsg = serverErr;
            } catch (Exception ignored) {
            }
            return new ClaimResult(false, targetOrigin, "", errMsg, null);
        } catch (Exception e) {
            return new ClaimResult(false, targetOrigin, "",
                    "Network error during pairing: " + e.getClass().getSimpleName(), fallbackWebPairUrl);
        } finally {
            if (conn != null) conn.disconnect();
        }
    }

    private static String buildWebPairUrl(String origin, String token, String code) {
        Uri.Builder b = Uri.parse(origin + "/pair").buildUpon();
        if (token != null && !token.isEmpty()) b.appendQueryParameter("token", token);
        if (code != null && !code.isEmpty()) b.appendQueryParameter("code", code);
        return b.build().toString();
    }

    private static String buildDeviceLabel() {
        String manufacturer = Build.MANUFACTURER != null ? Build.MANUFACTURER.trim() : "";
        String model = Build.MODEL != null ? Build.MODEL.trim() : "Android Phone";
        if (model.toLowerCase(Locale.US).startsWith(manufacturer.toLowerCase(Locale.US))) {
            return model;
        }
        return (manufacturer + " " + model).trim();
    }

    private static String extractSetCookieToken(Map<String, List<String>> headers) {
        if (headers == null) return "";
        for (Map.Entry<String, List<String>> entry : headers.entrySet()) {
            if (entry.getKey() != null && "set-cookie".equalsIgnoreCase(entry.getKey()) && entry.getValue() != null) {
                for (String headerVal : entry.getValue()) {
                    String semi = headerVal.split(";")[0];
                    String val = extractCookieValue(semi, DEVICE_COOKIE_NAME);
                    if (val != null && !val.isEmpty()) return val;
                }
            }
        }
        return "";
    }

    private static String extractCookieValue(String cookieString, String targetName) {
        if (cookieString == null || cookieString.isEmpty()) return "";
        String[] parts = cookieString.split(";");
        for (String part : parts) {
            String trimmed = part.trim();
            int eq = trimmed.indexOf('=');
            if (eq > 0) {
                String name = trimmed.substring(0, eq).trim();
                if (targetName.equals(name)) {
                    return trimmed.substring(eq + 1).trim();
                }
            }
        }
        return "";
    }

    private static String readStreamBounded(InputStream is, int maxBytes) {
        if (is == null) return "";
        try (BufferedReader reader = new BufferedReader(new InputStreamReader(is, StandardCharsets.UTF_8))) {
            StringBuilder sb = new StringBuilder();
            char[] buf = new char[512];
            int n;
            while ((n = reader.read(buf)) != -1 && sb.length() < maxBytes) {
                sb.append(buf, 0, n);
            }
            return sb.toString();
        } catch (Exception e) {
            return "";
        }
    }
}
