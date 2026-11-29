package com.hieule.learn;

import android.app.Activity;
import android.app.ActivityOptions;
import android.app.PendingIntent;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.content.pm.PackageInfo;
import android.content.pm.PackageInstaller;
import android.content.pm.PackageManager;
import android.os.Build;
import android.os.Bundle;

import org.json.JSONObject;

import java.io.BufferedReader;
import java.io.File;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.io.InputStream;
import java.io.InputStreamReader;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.util.Locale;

/**
 * Pure-SDK native Android auto-updater backed by Cloudflare Worker + R2 (`/api/releases/*`).
 * Verifies SHA-256 checksums and installs in-place via Android's built-in `PackageInstaller` Session API
 * (zero FileProvider / zero AndroidX dependencies, Android 8–16 compatible).
 */
public final class AppUpdater {

    public static final String ACTION_INSTALL_STATUS = "com.hieule.learn.ACTION_INSTALL_STATUS";
    public static final String ACTION_POST_UPDATE_RELAUNCH = "com.hieule.learn.ACTION_POST_UPDATE_RELAUNCH";
    public static final String EXTRA_RELAUNCH_PATH = "relaunch_path";
    private static final String PREFS_NAME = "learn_companion_prefs";
    private static final String KEY_DISMISSED_CODE = "updater_dismissed_code";
    private static final String KEY_SELF_UPDATE_TS = "updater_self_update_ts";
    private static final String KEY_SELF_UPDATE_PATH = "updater_self_update_path";
    private static final String KEY_POST_UPDATE_TOAST = "updater_post_update_toast";
    private static final long SELF_UPDATE_WINDOW_MS = 5 * 60_000L;
    private static final String UPDATE_CACHE_FILE = "lib-update.apk";

    public static final class UpdateInfo {
        public final String version;
        public final long versionCode;
        public final String asset;
        public final long size;
        public final String sha256;
        public final String downloadUrl;
        public final String notes;

        public UpdateInfo(String version, long versionCode, String asset, long size,
                          String sha256, String downloadUrl, String notes) {
            this.version = version;
            this.versionCode = versionCode;
            this.asset = asset;
            this.size = size;
            this.sha256 = sha256;
            this.downloadUrl = downloadUrl;
            this.notes = notes;
        }
    }

    public static final class CheckResult {
        public final boolean ok;
        public final boolean unauthenticated;
        public final boolean updateAvailable;
        public final long installedCode;
        public final String installedName;
        public final UpdateInfo latest;
        public final String error;

        private CheckResult(boolean ok, boolean unauthenticated, boolean updateAvailable,
                            long installedCode, String installedName, UpdateInfo latest, String error) {
            this.ok = ok;
            this.unauthenticated = unauthenticated;
            this.updateAvailable = updateAvailable;
            this.installedCode = installedCode;
            this.installedName = installedName;
            this.latest = latest;
            this.error = error;
        }

        static CheckResult unauth(long code, String name) {
            return new CheckResult(false, true, false, code, name, null, "Sign in first");
        }

        static CheckResult upToDate(long code, String name, UpdateInfo latest) {
            return new CheckResult(true, false, false, code, name, latest, null);
        }

        static CheckResult available(long code, String name, UpdateInfo latest) {
            return new CheckResult(true, false, true, code, name, latest, null);
        }

        static CheckResult fail(long code, String name, String err) {
            return new CheckResult(false, false, false, code, name, null, err);
        }
    }

    public interface ProgressListener {
        void onProgress(int percent);
    }

    private AppUpdater() {}

    public static long getInstalledVersionCode(Context ctx) {
        try {
            PackageInfo pi = ctx.getPackageManager().getPackageInfo(ctx.getPackageName(), 0);
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) {
                return pi.getLongVersionCode();
            }
            @SuppressWarnings("deprecation")
            long legacy = pi.versionCode;
            return legacy;
        } catch (PackageManager.NameNotFoundException e) {
            return 1L;
        }
    }

    public static String getInstalledVersionName(Context ctx) {
        try {
            PackageInfo pi = ctx.getPackageManager().getPackageInfo(ctx.getPackageName(), 0);
            return pi.versionName != null ? pi.versionName : "1.0.0";
        } catch (PackageManager.NameNotFoundException e) {
            return "1.0.0";
        }
    }

    public static long getDismissedVersionCode(Context ctx) {
        SharedPreferences prefs = ctx.getApplicationContext().getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE);
        return prefs.getLong(KEY_DISMISSED_CODE, 0L);
    }

    public static void setDismissedVersionCode(Context ctx, long code) {
        SharedPreferences prefs = ctx.getApplicationContext().getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE);
        prefs.edit().putLong(KEY_DISMISSED_CODE, code).apply();
    }

    public static void cleanupCachedApk(Context ctx) {
        try {
            File f = new File(ctx.getCacheDir(), UPDATE_CACHE_FILE);
            if (f.exists()) {
                //noinspection ResultOfMethodCallIgnored
                f.delete();
            }
        } catch (Exception ignored) {
        }
    }

    public static void markSelfUpdateInFlight(Context ctx, String relaunchPath) {
        String safePath = (relaunchPath != null && relaunchPath.startsWith("/")) ? relaunchPath : "/sync";
        SharedPreferences prefs = ctx.getApplicationContext().getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE);
        // Synchronous commit() is mandatory because Android SIGKILLs the app process during APK swap.
        prefs.edit()
                .putLong(KEY_SELF_UPDATE_TS, System.currentTimeMillis())
                .putString(KEY_SELF_UPDATE_PATH, safePath)
                .putBoolean(KEY_POST_UPDATE_TOAST, false)
                .commit();
    }

    public static void clearSelfUpdateInFlight(Context ctx) {
        SharedPreferences prefs = ctx.getApplicationContext().getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE);
        prefs.edit()
                .putLong(KEY_SELF_UPDATE_TS, 0L)
                .putBoolean(KEY_POST_UPDATE_TOAST, false)
                .commit();
    }

    public static String consumeSelfUpdateRelaunchPath(Context ctx) {
        SharedPreferences prefs = ctx.getApplicationContext().getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE);
        long ts = prefs.getLong(KEY_SELF_UPDATE_TS, 0L);
        if (ts <= 0L) return null;
        long age = System.currentTimeMillis() - ts;
        String path = prefs.getString(KEY_SELF_UPDATE_PATH, "/sync");
        prefs.edit()
                .putLong(KEY_SELF_UPDATE_TS, 0L)
                .putBoolean(KEY_POST_UPDATE_TOAST, age >= 0L && age <= SELF_UPDATE_WINDOW_MS)
                .commit();
        if (age < 0L || age > SELF_UPDATE_WINDOW_MS) {
            return null;
        }
        return (path != null && path.startsWith("/")) ? path : "/sync";
    }

    public static boolean consumePostUpdateToast(Context ctx) {
        SharedPreferences prefs = ctx.getApplicationContext().getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE);
        boolean pending = prefs.getBoolean(KEY_POST_UPDATE_TOAST, false);
        if (pending) {
            prefs.edit().putBoolean(KEY_POST_UPDATE_TOAST, false).apply();
        }
        return pending;
    }

    public static CheckResult checkForUpdate(Context ctx, String cloudOrigin, String cookie, String bearer) {
        long installedCode = getInstalledVersionCode(ctx);
        String installedName = getInstalledVersionName(ctx);
        String base = cloudOrigin.endsWith("/") ? cloudOrigin.substring(0, cloudOrigin.length() - 1) : cloudOrigin;

        HttpURLConnection conn = null;
        try {
            URL url = new URL(base + "/api/releases/latest");
            conn = (HttpURLConnection) url.openConnection();
            conn.setRequestMethod("GET");
            conn.setConnectTimeout(8000);
            conn.setReadTimeout(10000);
            conn.setInstanceFollowRedirects(false);
            conn.setUseCaches(false);
            conn.setRequestProperty("Accept", "application/json");
            if (cookie != null && !cookie.isEmpty()) {
                conn.setRequestProperty("Cookie", cookie);
            }
            if (bearer != null && !bearer.isEmpty()) {
                conn.setRequestProperty("Authorization", "Bearer " + bearer);
            }

            int status = conn.getResponseCode();
            if (status == 401 || status == 403) {
                return CheckResult.unauth(installedCode, installedName);
            }
            if (status < 200 || status >= 300) {
                return CheckResult.fail(installedCode, installedName, "HTTP " + status);
            }

            StringBuilder sb = new StringBuilder();
            try (BufferedReader br = new BufferedReader(
                    new InputStreamReader(conn.getInputStream(), StandardCharsets.UTF_8))) {
                String line;
                while ((line = br.readLine()) != null) {
                    sb.append(line);
                }
            }

            JSONObject root = new JSONObject(sb.toString());
            if (!root.optBoolean("available", false)) {
                return CheckResult.upToDate(installedCode, installedName, null);
            }
            JSONObject android = root.optJSONObject("android");
            if (android == null) {
                return CheckResult.upToDate(installedCode, installedName, null);
            }

            String version = android.optString("version", "").trim();
            long remoteCode = android.optLong("versionCode", 0L);
            String asset = android.optString("asset", "").trim();
            long size = android.optLong("size", 0L);
            String sha256 = android.optString("sha256", "").trim().toLowerCase(Locale.US);
            String downloadUrl = android.optString("downloadUrl", "").trim();
            String notes = root.optString("notes", "").trim();

            if (version.isEmpty() || remoteCode <= 0L || sha256.length() != 64
                    || !downloadUrl.startsWith("/api/releases/download/")) {
                return CheckResult.upToDate(installedCode, installedName, null);
            }

            UpdateInfo info = new UpdateInfo(version, remoteCode, asset, size, sha256, downloadUrl, notes);
            if (remoteCode > installedCode) {
                return CheckResult.available(installedCode, installedName, info);
            }
            return CheckResult.upToDate(installedCode, installedName, info);
        } catch (Exception e) {
            return CheckResult.fail(installedCode, installedName, e.getMessage() != null ? e.getMessage() : e.getClass().getSimpleName());
        } finally {
            if (conn != null) conn.disconnect();
        }
    }

    public static File downloadAndVerifyApk(Context ctx, String cloudOrigin, UpdateInfo info,
                                            String cookie, String bearer, ProgressListener listener) throws Exception {
        String base = cloudOrigin.endsWith("/") ? cloudOrigin.substring(0, cloudOrigin.length() - 1) : cloudOrigin;
        File target = new File(ctx.getCacheDir(), UPDATE_CACHE_FILE);
        if (target.exists()) {
            //noinspection ResultOfMethodCallIgnored
            target.delete();
        }

        HttpURLConnection conn = null;
        try {
            URL url = new URL(base + info.downloadUrl);
            conn = (HttpURLConnection) url.openConnection();
            conn.setRequestMethod("GET");
            conn.setConnectTimeout(10000);
            conn.setReadTimeout(30000);
            conn.setInstanceFollowRedirects(false);
            conn.setUseCaches(false);
            if (cookie != null && !cookie.isEmpty()) {
                conn.setRequestProperty("Cookie", cookie);
            }
            if (bearer != null && !bearer.isEmpty()) {
                conn.setRequestProperty("Authorization", "Bearer " + bearer);
            }

            int status = conn.getResponseCode();
            if (status < 200 || status >= 300) {
                throw new IllegalStateException("Download HTTP " + status);
            }

            long total = conn.getContentLengthLong();
            if (total <= 0) total = info.size;

            MessageDigest md = MessageDigest.getInstance("SHA-256");
            long received = 0;
            int lastPct = -1;

            try (InputStream in = conn.getInputStream();
                 OutputStream out = new FileOutputStream(target)) {
                byte[] buf = new byte[16384];
                int n;
                while ((n = in.read(buf)) != -1) {
                    out.write(buf, 0, n);
                    md.update(buf, 0, n);
                    received += n;
                    if (listener != null && total > 0) {
                        int pct = (int) Math.min(100L, (received * 100L) / total);
                        if (pct != lastPct) {
                            lastPct = pct;
                            listener.onProgress(pct);
                        }
                    }
                }
                out.flush();
            }

            String actualSha = toHex(md.digest());
            if (!actualSha.equalsIgnoreCase(info.sha256)) {
                //noinspection ResultOfMethodCallIgnored
                target.delete();
                throw new SecurityException("Checksum mismatch");
            }
            return target;
        } catch (Exception e) {
            if (target.exists()) {
                //noinspection ResultOfMethodCallIgnored
                target.delete();
            }
            throw e;
        } finally {
            if (conn != null) conn.disconnect();
        }
    }

    @SuppressWarnings("deprecation")
    public static void commitPackageInstall(Activity activity, File verifiedApk, String relaunchPath) throws Exception {
        String safePath = (relaunchPath != null && relaunchPath.startsWith("/")) ? relaunchPath : "/sync";
        markSelfUpdateInFlight(activity, safePath);

        PackageInstaller pi = activity.getPackageManager().getPackageInstaller();
        PackageInstaller.SessionParams params = new PackageInstaller.SessionParams(
                PackageInstaller.SessionParams.MODE_FULL_INSTALL);
        params.setAppPackageName(activity.getPackageName());
        params.setSize(verifiedApk.length());
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
            params.setRequireUserAction(PackageInstaller.SessionParams.USER_ACTION_NOT_REQUIRED);
        }

        int sessionId = pi.createSession(params);
        PackageInstaller.Session session = null;
        try {
            session = pi.openSession(sessionId);
            try (InputStream in = new FileInputStream(verifiedApk);
                 OutputStream out = session.openWrite("lib-update.apk", 0, verifiedApk.length())) {
                byte[] buf = new byte[16384];
                int n;
                while ((n = in.read(buf)) != -1) {
                    out.write(buf, 0, n);
                }
                session.fsync(out);
            }

            // Explicit Intent targeting MainActivity + creator BAL opt-in so Android 14–16 allows
            // system_server to relaunch MainActivity after replacing the running APK process.
            Intent callbackIntent = new Intent(activity, MainActivity.class);
            callbackIntent.setAction(ACTION_INSTALL_STATUS);
            callbackIntent.putExtra(EXTRA_RELAUNCH_PATH, safePath);
            callbackIntent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK
                    | Intent.FLAG_ACTIVITY_CLEAR_TOP
                    | Intent.FLAG_ACTIVITY_SINGLE_TOP);

            int flags = PendingIntent.FLAG_UPDATE_CURRENT;
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
                flags |= PendingIntent.FLAG_MUTABLE;
            }

            Bundle options = null;
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.BAKLAVA) {
                options = ActivityOptions.makeBasic()
                        .setPendingIntentCreatorBackgroundActivityStartMode(
                                ActivityOptions.MODE_BACKGROUND_ACTIVITY_START_ALLOW_ALWAYS)
                        .toBundle();
            } else if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.UPSIDE_DOWN_CAKE) {
                options = ActivityOptions.makeBasic()
                        .setPendingIntentCreatorBackgroundActivityStartMode(
                                ActivityOptions.MODE_BACKGROUND_ACTIVITY_START_ALLOWED)
                        .toBundle();
            }

            PendingIntent pendingIntent = options != null
                    ? PendingIntent.getActivity(activity, sessionId, callbackIntent, flags, options)
                    : PendingIntent.getActivity(activity, sessionId, callbackIntent, flags);
            session.commit(pendingIntent.getIntentSender());
        } catch (Exception e) {
            clearSelfUpdateInFlight(activity);
            if (session != null) {
                try {
                    session.abandon();
                } catch (Exception ignored) {
                }
            }
            throw e;
        } finally {
            if (session != null) {
                try {
                    session.close();
                } catch (Exception ignored) {
                }
            }
        }
    }

    private static String toHex(byte[] bytes) {
        char[] hex = "0123456789abcdef".toCharArray();
        char[] out = new char[bytes.length * 2];
        for (int i = 0; i < bytes.length; i++) {
            int v = bytes[i] & 0xFF;
            out[i * 2] = hex[v >>> 4];
            out[i * 2 + 1] = hex[v & 0x0F];
        }
        return new String(out);
    }
}
