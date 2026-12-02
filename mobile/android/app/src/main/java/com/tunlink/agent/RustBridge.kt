package com.tunlink.agent

import android.content.ClipData
import android.content.ClipboardManager
import android.content.Context
import android.content.Intent
import android.content.IntentFilter
import android.media.AudioManager
import android.net.Uri
import android.os.BatteryManager
import android.os.Build
import android.os.Handler
import android.os.Looper
import android.os.PowerManager
import android.widget.Toast
import org.json.JSONArray
import org.json.JSONObject
import java.net.Inet4Address
import java.net.NetworkInterface
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicReference

object RustBridge {

    init {
        System.loadLibrary("tunlink_mobile")
    }

    @Volatile
    private var appContext: Context? = null

    @Volatile
    var onLogListener: ((String, String) -> Unit)? = null

    private val mainHandler = Handler(Looper.getMainLooper())

    external fun nativeInitAndStart(bridge: RustBridge, dataDir: String, defaultNodeName: String): String
    external fun nativeJoinInvite(uri: String): String
    external fun nativeGetStatusJson(): String
    external fun nativeUnpairHub(hubId: String): String
    external fun nativeWakeTarget(targetNodeId: String): String
    external fun nativeNotifyNetworkChanged()

    fun ensureStarted(context: Context): String {
        val ctx = context.applicationContext
        appContext = ctx
        val dataDir = ctx.filesDir.absolutePath
        val brand = Build.MANUFACTURER.replaceFirstChar { it.uppercase() }
        val model = Build.MODEL
        val defaultName = if (model.startsWith(brand, ignoreCase = true)) model else "$brand $model"
        return nativeInitAndStart(this, dataDir, defaultName)
    }

    // Called from Rust JNI
    fun onRustLog(level: String, message: String) {
        onLogListener?.invoke(level, message)
    }

    // Called from Rust JNI
    fun captureScreenJpeg(quality: Int, maxWidth: Int): ByteArray? {
        return ScreenCaptureManager.capturePackedJpeg(quality, maxWidth)
    }

    // Called from Rust JNI
    fun platformCall(action: String, payloadJson: String): String {
        val ctx = appContext ?: return JSONObject().put("ok", false).put("error", "No context").toString()
        val payload = try { JSONObject(payloadJson) } catch (_: Throwable) { JSONObject() }

        return try {
            val result: JSONObject = when (action) {
                "device_info" -> buildDeviceInfo(ctx)
                "telemetry" -> buildTelemetry(ctx)
                "ui_tree" -> {
                    val acc = TunLinkAccessibilityService.instance
                    if (acc == null) {
                        JSONObject().put("ok", false).put("error", "Chưa bật quyền Trợ năng (TunLink AI Remote Control) trên điện thoại.")
                    } else {
                        acc.dumpCompactUiTree()
                    }
                }
                "input" -> handleRemoteInput(ctx, payload)
                "mobile_act" -> handleMobileAct(ctx, payload)
                "apps" -> listLaunchableApps(ctx)
                "notifications" -> NotificationBridgeService.getRecentJson()
                "control" -> handleControl(ctx, payload)
                else -> JSONObject().put("ok", false).put("error", "Unknown platform action: $action")
            }
            result.toString()
        } catch (t: Throwable) {
            JSONObject().put("ok", false).put("error", t.message ?: t.toString()).toString()
        }
    }

    fun getPrimaryLanIp(): String {
        try {
            val ifaces = NetworkInterface.getNetworkInterfaces() ?: return "0.0.0.0"
            var fallback = "0.0.0.0"
            for (ni in ifaces) {
                if (!ni.isUp || ni.isLoopback) continue
                val name = ni.name.lowercase()
                for (addr in ni.inetAddresses) {
                    if (addr is Inet4Address && !addr.isLoopbackAddress) {
                        val ip = addr.hostAddress ?: continue
                        if (name.startsWith("wlan") || name.startsWith("eth") || name.startsWith("rndis")) {
                            return ip
                        }
                        if (fallback == "0.0.0.0") fallback = ip
                    }
                }
            }
            return fallback
        } catch (_: Throwable) {
            return "0.0.0.0"
        }
    }

    private fun readBatteryJson(ctx: Context): JSONObject {
        val intent = ctx.registerReceiver(null, IntentFilter(Intent.ACTION_BATTERY_CHANGED))
        val level = intent?.getIntExtra(BatteryManager.EXTRA_LEVEL, -1) ?: -1
        val scale = intent?.getIntExtra(BatteryManager.EXTRA_SCALE, 100) ?: 100
        val pct = if (level >= 0 && scale > 0) (level * 100) / scale else 0
        val status = intent?.getIntExtra(BatteryManager.EXTRA_STATUS, -1) ?: -1
        val charging = status == BatteryManager.BATTERY_STATUS_CHARGING || status == BatteryManager.BATTERY_STATUS_FULL
        val tempTenths = intent?.getIntExtra(BatteryManager.EXTRA_TEMPERATURE, 0) ?: 0
        val tempC = Math.round(tempTenths.toDouble()) / 10.0
        return JSONObject().apply {
            put("percent", pct)
            put("charging", charging)
            put("status", if (charging) "Charging" else "Battery")
            put("tempC", tempC)
        }
    }

    private fun buildDeviceInfo(ctx: Context): JSONObject {
        val isTablet = ctx.resources.configuration.smallestScreenWidthDp >= 600
        return JSONObject().apply {
            put("ok", true)
            put("manufacturer", Build.MANUFACTURER)
            put("model", Build.MODEL)
            put("androidVersion", Build.VERSION.RELEASE ?: "")
            put("sdkInt", Build.VERSION.SDK_INT)
            put("cpuCores", Runtime.getRuntime().availableProcessors())
            put("deviceType", if (isTablet) "tablet" else "mobile")
            put("lanIp", getPrimaryLanIp())
            put("accessibilityEnabled", TunLinkAccessibilityService.isRunning())
            put("mediaProjectionActive", ScreenCaptureManager.isMediaProjectionActive)
            put("notificationListenerEnabled", NotificationBridgeService.isConnected)
            put("battery", readBatteryJson(ctx))
        }
    }

    private fun buildTelemetry(ctx: Context): JSONObject {
        return JSONObject().apply {
            put("ok", true)
            put("cpuPercent", 10)
            put("cpuCores", Runtime.getRuntime().availableProcessors())
            put("battery", readBatteryJson(ctx))
            put("accessibilityEnabled", TunLinkAccessibilityService.isRunning())
            put("mediaProjectionActive", ScreenCaptureManager.isMediaProjectionActive)
        }
    }

    private fun wakeScreen(ctx: Context) {
        try {
            val pm = ctx.getSystemService(Context.POWER_SERVICE) as PowerManager
            @Suppress("DEPRECATION")
            val wl = pm.newWakeLock(
                PowerManager.SCREEN_BRIGHT_WAKE_LOCK or PowerManager.ACQUIRE_CAUSES_WAKEUP or PowerManager.ON_AFTER_RELEASE,
                "TunLink:WakeScreen"
            )
            wl.acquire(4000L)
            wl.release()
        } catch (_: Throwable) {}
    }

    private fun handleRemoteInput(ctx: Context, payload: JSONObject): JSONObject {
        val cmd = payload.optString("cmd", "").lowercase()
        if (cmd == "key" && payload.optString("key", "").lowercase() == "wake") {
            wakeScreen(ctx)
            return JSONObject().put("ok", true)
        }

        val acc = TunLinkAccessibilityService.instance
            ?: return JSONObject().put("ok", false).put("error", "Hãy bật quyền Trợ năng (TunLink AI Remote Control) trên điện thoại để điều khiển cảm ứng.")

        wakeScreen(ctx)
        val ok = when (cmd) {
            "click" -> {
                val nx = payload.optDouble("nx", 0.5)
                val ny = payload.optDouble("ny", 0.5)
                val btn = payload.optString("button", "left")
                if (btn == "right") {
                    acc.performKey("back")
                } else {
                    acc.tapNormalized(nx, ny, 65L)
                }
            }
            "dblclick" -> {
                val nx = payload.optDouble("nx", 0.5)
                val ny = payload.optDouble("ny", 0.5)
                acc.tapNormalized(nx, ny, 550L) // Long-press on Android!
            }
            "swipe" -> {
                acc.swipeNormalized(
                    payload.optDouble("nx1", 0.5),
                    payload.optDouble("ny1", 0.7),
                    payload.optDouble("nx2", 0.5),
                    payload.optDouble("ny2", 0.3),
                    payload.optLong("durationMs", 320L)
                )
            }
            "wheel" -> {
                val delta = payload.optDouble("delta", 0.0)
                if (delta > 0) {
                    acc.swipeNormalized(0.5, 0.35, 0.5, 0.72, 260L)
                } else {
                    acc.swipeNormalized(0.5, 0.72, 0.5, 0.35, 260L)
                }
            }
            "type" -> {
                val text = payload.optString("text", "")
                acc.inputText(text, null)
            }
            "key" -> {
                val key = payload.optString("key", "")
                when (key.lowercase()) {
                    "volume_up" -> adjustVolume(ctx, AudioManager.ADJUST_RAISE)
                    "volume_down" -> adjustVolume(ctx, AudioManager.ADJUST_LOWER)
                    "volume_mute" -> adjustVolume(ctx, AudioManager.ADJUST_TOGGLE_MUTE)
                    else -> acc.performKey(key)
                }
            }
            else -> false
        }
        return JSONObject().put("ok", ok)
    }

    private fun handleMobileAct(ctx: Context, payload: JSONObject): JSONObject {
        val batch = payload.optJSONArray("actions")
        if (batch != null) {
            val results = JSONArray()
            for (i in 0 until batch.length()) {
                val item = batch.optJSONObject(i) ?: continue
                results.put(executeSingleMobileAct(ctx, item))
                Thread.sleep(250)
            }
            return JSONObject().put("ok", true).put("results", results)
        }
        return executeSingleMobileAct(ctx, payload)
    }

    private fun executeSingleMobileAct(ctx: Context, payload: JSONObject): JSONObject {
        val act = payload.optString("action", "").lowercase()
        when (act) {
            "wake" -> {
                wakeScreen(ctx)
                return JSONObject().put("ok", true)
            }
            "wait" -> {
                val ms = payload.optLong("ms", 800L).coerceIn(100L, 10000L)
                Thread.sleep(ms)
                return JSONObject().put("ok", true).put("waitedMs", ms)
            }
            "toast" -> {
                val msg = payload.optString("text", "TunLink Agent")
                mainHandler.post { Toast.makeText(ctx, msg, Toast.LENGTH_SHORT).show() }
                return JSONObject().put("ok", true)
            }
            "open_url" -> {
                val url = payload.optString("url", "")
                if (url.startsWith("http://") || url.startsWith("https://")) {
                    val intent = Intent(Intent.ACTION_VIEW, Uri.parse(url)).apply {
                        addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
                    }
                    ctx.startActivity(intent)
                    return JSONObject().put("ok", true).put("url", url)
                }
                return JSONObject().put("ok", false).put("error", "Invalid URL")
            }
            "open_app" -> {
                val query = payload.optString("package", payload.optString("query", "")).trim()
                return launchAppByQuery(ctx, query)
            }
            "clipboard_set" -> {
                val txt = payload.optString("text", "")
                setClipboardSync(ctx, txt)
                return JSONObject().put("ok", true)
            }
        }

        val acc = TunLinkAccessibilityService.instance
            ?: return JSONObject().put("ok", false).put("error", "Chưa bật quyền Trợ năng (AccessibilityService).")

        wakeScreen(ctx)
        val ok = when (act) {
            "tap_id" -> acc.tapNodeId(payload.optInt("id", -1))
            "tap_xy" -> acc.tapNormalized(payload.optDouble("nx", 0.5), payload.optDouble("ny", 0.5), 65L)
            "long_press" -> acc.tapNormalized(payload.optDouble("nx", 0.5), payload.optDouble("ny", 0.5), 650L)
            "swipe" -> acc.swipeNormalized(
                payload.optDouble("nx1", 0.5),
                payload.optDouble("ny1", 0.75),
                payload.optDouble("nx2", 0.5),
                payload.optDouble("ny2", 0.25),
                payload.optLong("durationMs", 350L)
            )
            "input_text" -> {
                val id = if (payload.has("id")) payload.optInt("id", -1).takeIf { it > 0 } else null
                acc.inputText(payload.optString("text", ""), id)
            }
            "press_key" -> acc.performKey(payload.optString("key", "home"))
            else -> false
        }
        return JSONObject().put("ok", ok).put("action", act)
    }

    private fun launchAppByQuery(ctx: Context, query: String): JSONObject {
        if (query.isEmpty()) return JSONObject().put("ok", false).put("error", "Thiếu tên app/package.")
        val pm = ctx.packageManager
        // Direct package match first
        val direct = pm.getLaunchIntentForPackage(query)
        if (direct != null) {
            direct.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
            ctx.startActivity(direct)
            return JSONObject().put("ok", true).put("packageName", query)
        }
        // Fuzzy search by app label or package substring
        val mainIntent = Intent(Intent.ACTION_MAIN, null).apply { addCategory(Intent.CATEGORY_LAUNCHER) }
        val resolved = pm.queryIntentActivities(mainIntent, 0)
        val low = query.lowercase()
        val match = resolved.firstOrNull {
            val label = it.loadLabel(pm).toString().lowercase()
            val pkg = it.activityInfo.packageName.lowercase()
            label == low || label.contains(low) || pkg.contains(low)
        }
        if (match != null) {
            val pkg = match.activityInfo.packageName
            val launch = pm.getLaunchIntentForPackage(pkg)
            if (launch != null) {
                launch.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
                ctx.startActivity(launch)
                return JSONObject().put("ok", true).put("packageName", pkg).put("label", match.loadLabel(pm).toString())
            }
        }
        return JSONObject().put("ok", false).put("error", "Không tìm thấy ứng dụng: $query")
    }

    private fun listLaunchableApps(ctx: Context): JSONObject {
        val pm = ctx.packageManager
        val mainIntent = Intent(Intent.ACTION_MAIN, null).apply { addCategory(Intent.CATEGORY_LAUNCHER) }
        val resolved = pm.queryIntentActivities(mainIntent, 0)
        val arr = JSONArray()
        val seen = HashSet<String>()
        for (ri in resolved) {
            val pkg = ri.activityInfo.packageName
            if (seen.add(pkg)) {
                arr.put(JSONObject().apply {
                    put("packageName", pkg)
                    put("label", ri.loadLabel(pm).toString())
                })
            }
        }
        return JSONObject().put("ok", true).put("count", arr.length()).put("apps", arr)
    }

    private fun adjustVolume(ctx: Context, dir: Int): Boolean {
        return try {
            val am = ctx.getSystemService(Context.AUDIO_SERVICE) as AudioManager
            am.adjustStreamVolume(AudioManager.STREAM_MUSIC, dir, AudioManager.FLAG_SHOW_UI)
            true
        } catch (_: Throwable) {
            false
        }
    }

    private fun setClipboardSync(ctx: Context, text: String) {
        val latch = CountDownLatch(1)
        mainHandler.post {
            try {
                val cm = ctx.getSystemService(Context.CLIPBOARD_SERVICE) as ClipboardManager
                cm.setPrimaryClip(ClipData.newPlainText("TunLink", text))
            } catch (_: Throwable) {}
            latch.countDown()
        }
        latch.await(1500, TimeUnit.MILLISECONDS)
    }

    private fun getClipboardSync(ctx: Context): String {
        val latch = CountDownLatch(1)
        val ref = AtomicReference("")
        mainHandler.post {
            try {
                val cm = ctx.getSystemService(Context.CLIPBOARD_SERVICE) as ClipboardManager
                val clip = cm.primaryClip
                if (clip != null && clip.itemCount > 0) {
                    ref.set(clip.getItemAt(0).coerceToText(ctx)?.toString() ?: "")
                }
            } catch (_: Throwable) {}
            latch.countDown()
        }
        latch.await(1500, TimeUnit.MILLISECONDS)
        return ref.get()
    }

    private fun handleControl(ctx: Context, payload: JSONObject): JSONObject {
        val act = payload.optString("action", "").lowercase()
        return when (act) {
            "wake" -> {
                wakeScreen(ctx)
                JSONObject().put("ok", true).put("message", "Đã đánh thức màn hình Android.")
            }
            "lock" -> {
                val ok = TunLinkAccessibilityService.instance?.performKey("lock") ?: false
                JSONObject().put("ok", ok).put("message", if (ok) "Đã khóa màn hình." else "Cần bật Trợ năng (Android 9+).")
            }
            "volume_up" -> JSONObject().put("ok", adjustVolume(ctx, AudioManager.ADJUST_RAISE))
            "volume_down" -> JSONObject().put("ok", adjustVolume(ctx, AudioManager.ADJUST_LOWER))
            "volume_mute" -> JSONObject().put("ok", adjustVolume(ctx, AudioManager.ADJUST_TOGGLE_MUTE))
            "clipboard_get" -> JSONObject().put("ok", true).put("text", getClipboardSync(ctx))
            "clipboard_set" -> {
                val txt = payload.optString("value", payload.optString("text", ""))
                setClipboardSync(ctx, txt)
                JSONObject().put("ok", true).put("length", txt.length)
            }
            "open_url" -> executeSingleMobileAct(
                ctx,
                JSONObject().put("action", "open_url").put("url", payload.optString("value", payload.optString("url", "")))
            )
            "toast" -> executeSingleMobileAct(ctx, JSONObject().put("action", "toast").put("text", payload.optString("text", "")))
            "check_update" -> {
                AppUpdater.checkAndDownloadAsync(ctx, autoDownload = true, notifyIfReady = true)
                AppUpdater.toJson(ctx).put("message", "Đang kiểm tra bản cập nhật mới từ GitHub & Hub...")
            }
            "update_status" -> AppUpdater.toJson(ctx)
            else -> JSONObject().put("ok", false).put("error", "Android không hỗ trợ lệnh nguồn: $act")
        }
    }
}
