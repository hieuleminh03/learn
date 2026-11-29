package com.hieule.learn;

import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;

/**
 * Relaunches {@link MainActivity} automatically when an in-app self-update finishes replacing
 * {@code com.hieule.learn} (Android kills the old process during APK swap, and Samsung One UI may
 * swallow the session callback instead of starting the target Activity directly).
 */
public final class PackageReplacedReceiver extends BroadcastReceiver {

    @Override
    public void onReceive(Context context, Intent intent) {
        if (context == null || intent == null) return;
        if (!Intent.ACTION_MY_PACKAGE_REPLACED.equals(intent.getAction())) return;

        AppUpdater.cleanupCachedApk(context);
        String relaunchPath = AppUpdater.consumeSelfUpdateRelaunchPath(context);
        if (relaunchPath == null) {
            // Package was updated externally (e.g. ADB), not via an active in-app self-update.
            return;
        }

        try {
            Intent launch = new Intent(context, MainActivity.class);
            launch.setAction(AppUpdater.ACTION_POST_UPDATE_RELAUNCH);
            launch.putExtra(AppUpdater.EXTRA_RELAUNCH_PATH, relaunchPath);
            launch.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK
                    | Intent.FLAG_ACTIVITY_CLEAR_TOP
                    | Intent.FLAG_ACTIVITY_SINGLE_TOP);
            context.startActivity(launch);
        } catch (Exception ignored) {
        }
    }
}
