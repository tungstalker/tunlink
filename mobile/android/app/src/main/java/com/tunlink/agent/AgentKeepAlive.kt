package com.tunlink.agent

import android.app.AlarmManager
import android.app.PendingIntent
import android.app.job.JobInfo
import android.app.job.JobScheduler
import android.content.ComponentName
import android.content.Context
import android.content.Intent
import android.content.SharedPreferences
import android.net.Uri
import android.os.Build
import android.os.PowerManager
import android.os.Process
import android.provider.Settings
import org.json.JSONObject
import java.text.SimpleDateFormat
import java.util.Date
import java.util.Locale
import java.util.TimeZone
import kotlin.system.exitProcess

object AgentKeepAlive {

    private const val PREFS_NAME = "tunlink_keepalive_prefs"
    private const val KEY_AUTO_START_BOOT = "auto_start_boot"
    private const val KEY_ALWAYS_ON_BG = "always_on_bg"
    private const val KEY_AUTO_RESTART_CRASH = "auto_restart_crash"
    private const val KEY_WATCHDOG_ENABLED = "watchdog_enabled"
    private const val KEY_AUTO_INSTALL_UPDATES = "auto_install_updates"

    private const val KEY_RESTART_COUNT = "restart_count"
    private const val KEY_LAST_CRASH_AT = "last_crash_at"
    private const val KEY_LAST_CRASH_SUMMARY = "last_crash_summary"
    private const val KEY_CRASH_WINDOW_START = "crash_window_start"
    private const val KEY_CRASH_WINDOW_COUNT = "crash_window_count"

    private const val JOB_ID_WATCHDOG = 48789
    private const val REQ_WATCHDOG_RESTART = 48790
    private const val REQ_WATCHDOG_TICK = 48791
    private const val WATCHDOG_ALARM_INTERVAL_MS = 10L * 60L * 1000L
    private const val WATCHDOG_JOB_INTERVAL_MS = 15L * 60L * 1000L

    @Volatile
    private var installed = false

    private fun prefs(ctx: Context): SharedPreferences {
        return ctx.applicationContext.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
    }

    fun isAutoStartOnBoot(ctx: Context): Boolean {
        return try {
            prefs(ctx).getBoolean(KEY_AUTO_START_BOOT, true)
        } catch (_: Throwable) {
            true
        }
    }

    fun setAutoStartOnBoot(ctx: Context, enabled: Boolean) {
        try {
            prefs(ctx).edit().putBoolean(KEY_AUTO_START_BOOT, enabled).apply()
        } catch (_: Throwable) {}
    }

    fun isAlwaysOn(ctx: Context): Boolean {
        return try {
            prefs(ctx).getBoolean(KEY_ALWAYS_ON_BG, true)
        } catch (_: Throwable) {
            true
        }
    }

    fun setAlwaysOn(ctx: Context, enabled: Boolean) {
        try {
            prefs(ctx).edit().putBoolean(KEY_ALWAYS_ON_BG, enabled).apply()
        } catch (_: Throwable) {}
    }

    fun isAutoRestartOnCrash(ctx: Context): Boolean {
        return try {
            prefs(ctx).getBoolean(KEY_AUTO_RESTART_CRASH, true)
        } catch (_: Throwable) {
            true
        }
    }

    fun setAutoRestartOnCrash(ctx: Context, enabled: Boolean) {
        try {
            prefs(ctx).edit().putBoolean(KEY_AUTO_RESTART_CRASH, enabled).apply()
        } catch (_: Throwable) {}
    }

    fun isWatchdogEnabled(ctx: Context): Boolean {
        return try {
            prefs(ctx).getBoolean(KEY_WATCHDOG_ENABLED, true)
        } catch (_: Throwable) {
            true
        }
    }

    fun setWatchdogEnabled(ctx: Context, enabled: Boolean) {
        try {
            prefs(ctx).edit().putBoolean(KEY_WATCHDOG_ENABLED, enabled).apply()
        } catch (_: Throwable) {}
    }

    fun isAutoInstallUpdates(ctx: Context): Boolean {
        return try {
            prefs(ctx).getBoolean(KEY_AUTO_INSTALL_UPDATES, true)
        } catch (_: Throwable) {
            true
        }
    }

    fun setAutoInstallUpdates(ctx: Context, enabled: Boolean) {
        try {
            prefs(ctx).edit().putBoolean(KEY_AUTO_INSTALL_UPDATES, enabled).apply()
        } catch (_: Throwable) {}
    }

    fun recordRestart(ctx: Context, reason: String) {
        try {
            val p = prefs(ctx)
            val next = p.getInt(KEY_RESTART_COUNT, 0) + 1
            p.edit().putInt(KEY_RESTART_COUNT, next).apply()
            android.util.Log.i("TunLinkKeepAlive", "Recorded service restart #$next (reason=$reason)")
        } catch (_: Throwable) {}
    }

    fun toJson(ctx: Context): JSONObject {
        val appCtx = ctx.applicationContext
        val pm = appCtx.getSystemService(Context.POWER_SERVICE) as? PowerManager
        val batteryUnrestricted = try {
            pm?.isIgnoringBatteryOptimizations(appCtx.packageName) ?: false
        } catch (_: Throwable) {
            false
        }
        val p = try { prefs(appCtx) } catch (_: Throwable) { null }
        return JSONObject().apply {
            put("autoStartOnBoot", isAutoStartOnBoot(appCtx))
            put("alwaysOnBackground", isAlwaysOn(appCtx))
            put("autoRestartOnCrash", isAutoRestartOnCrash(appCtx))
            put("watchdogEnabled", isWatchdogEnabled(appCtx))
            put("autoInstallUpdates", isAutoInstallUpdates(appCtx))
            put("serviceRunning", AgentForegroundService.isRunning)
            put("batteryUnrestricted", batteryUnrestricted)
            put("restartCount", p?.getInt(KEY_RESTART_COUNT, 0) ?: 0)
            put("lastCrashAt", p?.getString(KEY_LAST_CRASH_AT, "") ?: "")
            put("lastCrashSummary", p?.getString(KEY_LAST_CRASH_SUMMARY, "") ?: "")
        }
    }

    fun applySettingsFromJson(ctx: Context, payload: JSONObject) {
        val appCtx = ctx.applicationContext
        if (payload.has("autoStartOnBoot")) {
            setAutoStartOnBoot(appCtx, payload.optBoolean("autoStartOnBoot", true))
        }
        if (payload.has("alwaysOnBackground")) {
            val alwaysOn = payload.optBoolean("alwaysOnBackground", true)
            setAlwaysOn(appCtx, alwaysOn)
            if (alwaysOn) {
                AgentForegroundService.startSafe(appCtx)
            } else {
                AgentForegroundService.stopExplicitly(appCtx)
            }
        }
        if (payload.has("autoRestartOnCrash")) {
            setAutoRestartOnCrash(appCtx, payload.optBoolean("autoRestartOnCrash", true))
        }
        if (payload.has("watchdogEnabled")) {
            setWatchdogEnabled(appCtx, payload.optBoolean("watchdogEnabled", true))
        }
        if (payload.has("autoInstallUpdates")) {
            setAutoInstallUpdates(appCtx, payload.optBoolean("autoInstallUpdates", true))
        }
        ensureWatchdogScheduled(appCtx)
    }

    fun installCrashHandler(ctx: Context) {
        if (installed) return
        synchronized(this) {
            if (installed) return
            val appCtx = ctx.applicationContext
            val prevHandler = Thread.getDefaultUncaughtExceptionHandler()
            Thread.setDefaultUncaughtExceptionHandler { thread, throwable ->
                try {
                    if (isAutoRestartOnCrash(appCtx)) {
                        val p = prefs(appCtx)
                        val now = System.currentTimeMillis()
                        var winStart = p.getLong(KEY_CRASH_WINDOW_START, 0L)
                        var winCount = p.getInt(KEY_CRASH_WINDOW_COUNT, 0)
                        if (now - winStart > 60_000L) {
                            winStart = now
                            winCount = 0
                        }
                        val canRestart = winCount < 5
                        val sdf = SimpleDateFormat("yyyy-MM-dd'T'HH:mm:ss'Z'", Locale.US).apply {
                            timeZone = TimeZone.getTimeZone("UTC")
                        }
                        val iso = sdf.format(Date(now))
                        val summary = (throwable.toString()).take(160)
                        p.edit()
                            .putLong(KEY_CRASH_WINDOW_START, winStart)
                            .putInt(KEY_CRASH_WINDOW_COUNT, winCount + 1)
                            .putString(KEY_LAST_CRASH_AT, iso)
                            .putString(KEY_LAST_CRASH_SUMMARY, summary)
                            .commit()
                        if (canRestart) {
                            scheduleImmediateRestart(appCtx, delayMs = 3000L, reason = "crash")
                        }
                    }
                } catch (_: Throwable) {}

                if (prevHandler != null) {
                    prevHandler.uncaughtException(thread, throwable)
                } else {
                    Process.killProcess(Process.myPid())
                    exitProcess(2)
                }
            }
            installed = true
        }
    }

    fun scheduleImmediateRestart(ctx: Context, delayMs: Long = 2500L, reason: String = "watchdog") {
        try {
            val appCtx = ctx.applicationContext
            val am = appCtx.getSystemService(Context.ALARM_SERVICE) as? AlarmManager ?: return
            val intent = Intent(appCtx, WatchdogReceiver::class.java).apply {
                action = WatchdogReceiver.ACTION_WATCHDOG_RESTART
                putExtra("reason", reason)
            }
            val pi = PendingIntent.getBroadcast(
                appCtx,
                REQ_WATCHDOG_RESTART,
                intent,
                PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
            )
            val triggerAt = System.currentTimeMillis() + delayMs.coerceAtLeast(500L)
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) {
                am.setAndAllowWhileIdle(AlarmManager.RTC_WAKEUP, triggerAt, pi)
            } else {
                am.set(AlarmManager.RTC_WAKEUP, triggerAt, pi)
            }
        } catch (_: Throwable) {}
    }

    fun ensureWatchdogScheduled(ctx: Context) {
        try {
            val appCtx = ctx.applicationContext
            val js = appCtx.getSystemService(Context.JOB_SCHEDULER_SERVICE) as? JobScheduler
            val am = appCtx.getSystemService(Context.ALARM_SERVICE) as? AlarmManager
            val tickIntent = Intent(appCtx, WatchdogReceiver::class.java).apply {
                action = WatchdogReceiver.ACTION_WATCHDOG_TICK
                putExtra("reason", "alarm_tick")
            }
            val tickPi = PendingIntent.getBroadcast(
                appCtx,
                REQ_WATCHDOG_TICK,
                tickIntent,
                PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
            )

            if (isWatchdogEnabled(appCtx)) {
                if (js != null && js.getPendingJob(JOB_ID_WATCHDOG) == null) {
                    val job = JobInfo.Builder(
                        JOB_ID_WATCHDOG,
                        ComponentName(appCtx, WatchdogJobService::class.java)
                    )
                        .setPeriodic(WATCHDOG_JOB_INTERVAL_MS)
                        .setPersisted(true)
                        .build()
                    js.schedule(job)
                }
                if (am != null) {
                    val triggerAt = System.currentTimeMillis() + WATCHDOG_ALARM_INTERVAL_MS
                    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) {
                        am.setAndAllowWhileIdle(AlarmManager.RTC_WAKEUP, triggerAt, tickPi)
                    } else {
                        am.set(AlarmManager.RTC_WAKEUP, triggerAt, tickPi)
                    }
                }
            } else {
                js?.cancel(JOB_ID_WATCHDOG)
                am?.cancel(tickPi)
            }
        } catch (_: Throwable) {}
    }

    fun openOemAutoStartSettings(ctx: Context) {
        val candidates = listOf(
            // Direct Samsung / Android app details (allows Battery -> Unrestricted / Never Sleeping Apps)
            Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS, Uri.parse("package:${ctx.packageName}")),
            Intent(Settings.ACTION_REQUEST_IGNORE_BATTERY_OPTIMIZATIONS, Uri.parse("package:${ctx.packageName}")),
            Intent(Settings.ACTION_IGNORE_BATTERY_OPTIMIZATION_SETTINGS)
        )
        for (intent in candidates) {
            try {
                intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
                ctx.startActivity(intent)
                return
            } catch (_: Throwable) {}
        }
    }
}
