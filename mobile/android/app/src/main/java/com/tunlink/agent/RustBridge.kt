package com.tunlink.agent

import android.app.KeyguardManager
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.ClipData
import android.content.ClipboardManager
import android.content.ComponentName
import android.content.Context
import android.content.Intent
import android.content.IntentFilter
import android.content.pm.ApplicationInfo
import android.content.pm.PackageManager
import android.media.AudioManager
import android.net.Uri
import android.os.BatteryManager
import android.os.Build
import android.os.Handler
import android.os.Looper
import android.os.PowerManager
import android.provider.Settings
import android.widget.Toast
import androidx.core.app.NotificationCompat
import androidx.core.content.FileProvider
import org.json.JSONArray
import org.json.JSONObject
import java.io.BufferedReader
import java.io.File
import java.io.FileInputStream
import java.io.FileOutputStream
import java.io.InputStreamReader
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
    @Volatile
    private var keepAwakeLock: PowerManager.WakeLock? = null
    @Volatile
    private var screenWakeLock: PowerManager.WakeLock? = null

    external fun nativeInitAndStart(bridge: RustBridge, dataDir: String, defaultNodeName: String): String
    external fun nativeJoinInvite(uri: String): String
    external fun nativeJoinByPin(hubUrl: String, pin: String): String
    external fun nativeGetStatusJson(): String
    external fun nativeUnpairHub(hubId: String): String
    external fun nativeWakeTarget(targetNodeId: String): String
    external fun nativeWakeMac(macAddress: String, broadcastIp: String): String
    external fun nativeNotifyNetworkChanged()
    external fun nativeRefreshHubControl(hubNodeId: String): String
    external fun nativeUnlockHubControl(hubNodeId: String, pin: String): String
    external fun nativeRelinquishHubControl(hubNodeId: String): String
    external fun nativeControlHubPc(hubNodeId: String, action: String): String
    external fun nativeGetHubProxyInfo(): String
    external fun nativeSetActiveHub(hubId: String): String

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
                "apps" -> listLaunchableApps(ctx, payload)
                "notifications" -> NotificationBridgeService.getRecentJson()
                "logcat" -> readLogcat(payload)
                "install_apk" -> installApkFromPath(ctx, payload.optString("path", ""), payload.optBoolean("autoConfirm", true))
                "uninstall_app" -> uninstallAppByPackage(ctx, payload)
                "control" -> handleControl(ctx, payload)
                "machine_settings_get" -> getMachineSettings(ctx)
                "machine_settings_set" -> applyMachineSetting(ctx, payload)
                "ai_report_notify" -> showAiReportNotification(ctx, payload)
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
            put("cpuPercent", -1)
            put("cpuCores", Runtime.getRuntime().availableProcessors())
            put("battery", readBatteryJson(ctx))
            put("accessibilityEnabled", TunLinkAccessibilityService.isRunning())
            put("mediaProjectionActive", ScreenCaptureManager.isMediaProjectionActive)
        }
    }

    fun wakeDeviceScreen(ctx: Context) = wakeScreen(ctx)

    fun tryRootCommand(cmd: String): Boolean = tryPrivilegedPowerCommand(cmd)

    fun autoConfirmPackageInstaller(maxWaitMs: Long = 18000L) {
        if (!TunLinkAccessibilityService.isRunning()) return
        startSystemDialogAutoConfirm(
            labels = listOf(
                "vẫn cài đặt", "install anyway",
                "chi tiết khác", "more details",
                "cập nhật", "cài đặt", "update", "install",
                "tiếp tục", "continue",
                "cho phép", "allow",
                "xong", "done"
            ),
            maxWaitMs = maxWaitMs,
            packageHints = listOf("packageinstaller", "vending", "permissioncontroller"),
            tapOnce = false
        )
    }

    private fun wakeScreen(ctx: Context) {
        try {
            val pm = ctx.getSystemService(Context.POWER_SERVICE) as PowerManager
            try {
                if (screenWakeLock?.isHeld == true) {
                    screenWakeLock?.release()
                }
            } catch (_: Throwable) {}
            @Suppress("DEPRECATION")
            val wl = pm.newWakeLock(
                PowerManager.SCREEN_BRIGHT_WAKE_LOCK or PowerManager.ACQUIRE_CAUSES_WAKEUP or PowerManager.ON_AFTER_RELEASE,
                "TunLink:WakeScreen"
            )
            wl.acquire(6000L)
            screenWakeLock = wl
            if (!pm.isInteractive) {
                try {
                    val actIntent = Intent(ctx, WakeScreenActivity::class.java).apply {
                        addFlags(
                            Intent.FLAG_ACTIVITY_NEW_TASK or
                                Intent.FLAG_ACTIVITY_NO_ANIMATION or
                                Intent.FLAG_ACTIVITY_EXCLUDE_FROM_RECENTS
                        )
                    }
                    ctx.startActivity(actIntent)
                } catch (_: Throwable) {}
            }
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
        val returnState = payload.optBoolean("returnState", false)
        val stopOnError = payload.optBoolean("stopOnError", false)
        val batch = payload.optJSONArray("actions")
        val out = if (batch != null) {
            val results = JSONArray()
            var allOk = true
            for (i in 0 until batch.length()) {
                val item = batch.optJSONObject(i) ?: continue
                val stepRes = executeSingleMobileAct(ctx, item)
                results.put(stepRes)
                if (!stepRes.optBoolean("ok", false)) {
                    allOk = false
                    if (stopOnError) break
                }
                Thread.sleep(250)
            }
            JSONObject().put("ok", allOk).put("results", results)
        } else {
            executeSingleMobileAct(ctx, payload)
        }
        if (returnState) {
            Thread.sleep(250)
            val acc = TunLinkAccessibilityService.instance
            if (acc != null) {
                out.put("state", acc.dumpCompactUiTree())
            }
        }
        return out
    }

    private fun executeSingleMobileAct(ctx: Context, payload: JSONObject): JSONObject {
        val act = payload.optString("action", "").lowercase()
        when (act) {
            "wake" -> {
                wakeScreen(ctx)
                return JSONObject().put("ok", true)
            }
            "wait" -> {
                val ms = payload.optLong("ms", 800L).coerceIn(100L, 15000L)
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
                val query = payload.optString(
                    "packageName",
                    payload.optString("package", payload.optString("query", ""))
                ).trim()
                return launchAppByQuery(ctx, query)
            }
            "open_intent" -> {
                return launchCustomIntent(ctx, payload)
            }
            "clipboard_set" -> {
                val txt = payload.optString("text", "")
                setClipboardSync(ctx, txt)
                return JSONObject().put("ok", true)
            }
            "get_clipboard" -> {
                return JSONObject().put("ok", true).put("text", getClipboardSync(ctx))
            }
            "install_apk" -> {
                return installApkFromPath(ctx, payload.optString("path", ""))
            }
        }

        val acc = TunLinkAccessibilityService.instance
            ?: return JSONObject().put("ok", false).put("error", "Chưa bật quyền Trợ năng (AccessibilityService).")

        wakeScreen(ctx)
        when (act) {
            "wait_for", "assert_ui" -> {
                val defaultTimeout = if (act == "assert_ui") 1000L else 5000L
                val timeoutMs = payload.optLong("timeoutMs", defaultTimeout).coerceIn(200L, 15000L)
                val absent = payload.optBoolean("absent", false)
                val qText = payload.optString("text", "").takeIf { it.isNotBlank() }
                val qDesc = payload.optString("desc", "").takeIf { it.isNotBlank() }
                val qRes = payload.optString("res", "").takeIf { it.isNotBlank() }
                val qPkg = payload.optString("packageName", payload.optString("package", "")).takeIf { it.isNotBlank() }
                val t0 = System.currentTimeMillis()
                var lastMatch: JSONObject? = null
                while (true) {
                    lastMatch = acc.findNodeMatch(qText, qDesc, qRes, qPkg)
                    val satisfied = if (absent) lastMatch == null else lastMatch != null
                    if (satisfied) {
                        val elapsed = System.currentTimeMillis() - t0
                        return JSONObject().apply {
                            put("ok", true)
                            put("action", act)
                            put("matched", lastMatch != null)
                            put("absent", absent)
                            put("elapsedMs", elapsed)
                            if (lastMatch != null) {
                                put("packageName", lastMatch.optString("packageName", ""))
                                put("node", lastMatch.optJSONObject("node") ?: JSONObject())
                            }
                        }
                    }
                    if (System.currentTimeMillis() - t0 >= timeoutMs) {
                        val elapsed = System.currentTimeMillis() - t0
                        return JSONObject().apply {
                            put("ok", false)
                            put("action", act)
                            put("matched", lastMatch != null)
                            put("absent", absent)
                            put("elapsedMs", elapsed)
                            put("error", if (absent) "Phần tử vẫn còn hiển thị sau ${elapsed}ms" else "Không tìm thấy UI khớp sau ${elapsed}ms")
                        }
                    }
                    Thread.sleep(250)
                }
            }
            "scroll_to_text" -> {
                val qText = payload.optString("text", "").takeIf { it.isNotBlank() }
                val qDesc = payload.optString("desc", "").takeIf { it.isNotBlank() }
                val qRes = payload.optString("res", "").takeIf { it.isNotBlank() }
                val maxSwipes = payload.optInt("maxSwipes", 5).coerceIn(1, 12)
                val dir = payload.optString("direction", "up").lowercase()
                val initial = acc.findNodeMatch(qText, qDesc, qRes, null)
                if (initial != null) {
                    return JSONObject()
                        .put("ok", true)
                        .put("action", act)
                        .put("found", true)
                        .put("swipes", 0)
                        .put("node", initial.optJSONObject("node") ?: JSONObject())
                }
                for (i in 1..maxSwipes) {
                    if (dir == "down") {
                        acc.swipeNormalized(0.5, 0.25, 0.5, 0.78, 360L)
                    } else {
                        acc.swipeNormalized(0.5, 0.78, 0.5, 0.25, 360L)
                    }
                    Thread.sleep(450)
                    val found = acc.findNodeMatch(qText, qDesc, qRes, null)
                    if (found != null) {
                        return JSONObject()
                            .put("ok", true)
                            .put("action", act)
                            .put("found", true)
                            .put("swipes", i)
                            .put("node", found.optJSONObject("node") ?: JSONObject())
                    }
                }
                return JSONObject()
                    .put("ok", false)
                    .put("action", act)
                    .put("found", false)
                    .put("swipes", maxSwipes)
                    .put("error", "Không tìm thấy phần tử sau $maxSwipes lần cuộn")
            }
        }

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
            "clear_text" -> {
                val id = if (payload.has("id")) payload.optInt("id", -1).takeIf { it > 0 } else null
                acc.clearText(id)
            }
            "press_key" -> acc.performKey(payload.optString("key", "home"))
            else -> false
        }
        return JSONObject().put("ok", ok).put("action", act)
    }

    private fun launchCustomIntent(ctx: Context, payload: JSONObject): JSONObject {
        val actionStr = payload.optString("intentAction", payload.optString("actionName", Intent.ACTION_VIEW)).trim()
        val uriStr = payload.optString("uri", payload.optString("data", "")).trim()
        val pkgStr = payload.optString("packageName", payload.optString("package", "")).trim()
        val compStr = payload.optString("component", "").trim()

        val intent = Intent(if (actionStr.isNotEmpty()) actionStr else Intent.ACTION_VIEW).apply {
            addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
            if (uriStr.isNotEmpty()) data = Uri.parse(uriStr)
            if (pkgStr.isNotEmpty()) setPackage(pkgStr)
            if (compStr.isNotEmpty()) {
                val cn = ComponentName.unflattenFromString(compStr)
                if (cn != null) component = cn
            }
            val extras = payload.optJSONObject("extras")
            if (extras != null) {
                val keys = extras.keys()
                while (keys.hasNext()) {
                    val k = keys.next()
                    when (val v = extras.opt(k)) {
                        is String -> putExtra(k, v)
                        is Boolean -> putExtra(k, v)
                        is Int -> putExtra(k, v)
                        is Long -> putExtra(k, v)
                        is Double -> putExtra(k, v)
                    }
                }
            }
        }
        return try {
            ctx.startActivity(intent)
            JSONObject().put("ok", true).put("action", "open_intent").put("intentAction", intent.action ?: "")
        } catch (t: Throwable) {
            JSONObject().put("ok", false).put("action", "open_intent").put("error", t.message ?: t.toString())
        }
    }

    private fun readLogcat(payload: JSONObject): JSONObject {
        val lines = payload.optInt("lines", 80).coerceIn(10, 300)
        val filter = payload.optString("filter", "").trim().lowercase()
        return try {
            val proc = Runtime.getRuntime().exec(arrayOf("/system/bin/logcat", "-d", "-t", lines.toString()))
            val outLines = ArrayList<String>()
            BufferedReader(InputStreamReader(proc.inputStream)).use { br ->
                var line: String?
                while (br.readLine().also { line = it } != null) {
                    val l = line ?: continue
                    if (filter.isEmpty() || l.lowercase().contains(filter)) {
                        outLines.add(l)
                    }
                }
            }
            proc.waitFor()
            JSONObject().apply {
                put("ok", true)
                put("count", outLines.size)
                put("text", outLines.joinToString("\n"))
            }
        } catch (t: Throwable) {
            JSONObject().put("ok", false).put("error", t.message ?: t.toString())
        }
    }

    private fun startSystemDialogAutoConfirm(
        labels: List<String>,
        maxWaitMs: Long,
        packageHints: List<String>,
        tapOnce: Boolean = false
    ) {
        Thread {
            val deadline = System.currentTimeMillis() + maxWaitMs
            while (System.currentTimeMillis() < deadline) {
                try {
                    val acc = TunLinkAccessibilityService.instance ?: break
                    val pkg = acc.rootInActiveWindow?.packageName?.toString()?.lowercase()
                        ?: TunLinkAccessibilityService.currentPackage.lowercase()
                    if (packageHints.isEmpty() || packageHints.any { pkg.contains(it) }) {
                        if (acc.findAndTapByLabels(labels) && tapOnce) {
                            break
                        }
                    }
                    Thread.sleep(550)
                } catch (_: Throwable) {
                    break
                }
            }
        }.apply {
            isDaemon = true
            start()
        }
    }

    private fun installApkFromPath(ctx: Context, rawPath: String, autoConfirm: Boolean = true): JSONObject {
        val cleanPath = rawPath.trim()
        if (cleanPath.isEmpty()) {
            return JSONObject().put("ok", false).put("error", "Thiếu đường dẫn file APK.")
        }
        val srcFile = File(cleanPath)
        if (!srcFile.exists() || !srcFile.isFile || srcFile.length() < 1024L) {
            return JSONObject().put("ok", false).put("error", "Không tìm thấy file APK hợp lệ tại: $cleanPath")
        }
        try {
            FileInputStream(srcFile).use { fis ->
                val hdr = ByteArray(2)
                if (fis.read(hdr) != 2 || hdr[0] != 0x50.toByte() || hdr[1] != 0x4B.toByte()) {
                    return JSONObject().put("ok", false).put("error", "File không đúng định dạng APK (ZIP header PK không hợp lệ).")
                }
            }
        } catch (t: Throwable) {
            return JSONObject().put("ok", false).put("error", "Lỗi đọc file APK: ${t.message}")
        }

        val updatesDir = File(ctx.cacheDir, "updates").apply { mkdirs() }
        val targetFile = if (srcFile.parentFile?.absolutePath == updatesDir.absolutePath) {
            srcFile
        } else {
            val dest = File(updatesDir, "test-install.apk")
            FileInputStream(srcFile).use { input ->
                FileOutputStream(dest).use { output ->
                    input.copyTo(output)
                }
            }
            dest
        }

        @Suppress("DEPRECATION")
        val pkgInfo = ctx.packageManager.getPackageArchiveInfo(targetFile.absolutePath, PackageManager.GET_META_DATA)
        val pkgName = pkgInfo?.packageName ?: ""
        val verName = pkgInfo?.versionName ?: ""

        // Root fast-path: silent install without any popup
        if (tryPrivilegedPowerCommand("pm install -r '${targetFile.absolutePath}'")) {
            return JSONObject().apply {
                put("ok", true)
                put("packageName", pkgName)
                put("versionName", verName)
                put("path", targetFile.absolutePath)
                put("message", "✅ Đã cài đặt ngầm thành công $pkgName (root)!")
            }
        }

        if (!AppUpdater.canInstallPackages(ctx)) {
            wakeScreen(ctx)
            AppUpdater.openInstallPermissionSettings(ctx)
            if (autoConfirm && TunLinkAccessibilityService.isRunning()) {
                startSystemDialogAutoConfirm(
                    labels = listOf("cho phép từ nguồn này", "allow from this source"),
                    maxWaitMs = 5000L,
                    packageHints = listOf("settings", "permissioncontroller"),
                    tapOnce = true
                )
            }
            return JSONObject().put("ok", false).put("error", "Đang mở cài đặt 'Cho phép cài đặt ứng dụng không xác định' trên điện thoại — hãy bật xong rồi bấm cài lại!")
        }

        wakeScreen(ctx)
        val contentUri = FileProvider.getUriForFile(ctx, "${ctx.packageName}.fileprovider", targetFile)
        val installIntent = Intent(Intent.ACTION_VIEW).apply {
            setDataAndType(contentUri, "application/vnd.android.package-archive")
            addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_GRANT_READ_URI_PERMISSION)
        }
        ctx.startActivity(installIntent)

        if (autoConfirm) {
            autoConfirmPackageInstaller(18000L)
        }

        return JSONObject().apply {
            put("ok", true)
            put("packageName", pkgName)
            put("versionName", verName)
            put("path", targetFile.absolutePath)
            put("message", "📦 Đã mở trình cài đặt APK & tự động xác nhận trên Android!")
        }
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

    private fun listLaunchableApps(ctx: Context, payload: JSONObject = JSONObject()): JSONObject {
        val includeSystem = payload.optBoolean("includeSystem", false)
        val pm = ctx.packageManager
        val mainIntent = Intent(Intent.ACTION_MAIN, null).apply { addCategory(Intent.CATEGORY_LAUNCHER) }
        val launchableSet = pm.queryIntentActivities(mainIntent, 0)
            .map { it.activityInfo.packageName }
            .toHashSet()
        val installed = pm.getInstalledPackages(0)
        val list = ArrayList<JSONObject>()
        for (pi in installed) {
            val pkg = pi.packageName ?: continue
            val appInfo = pi.applicationInfo ?: continue
            val isSys = (appInfo.flags and ApplicationInfo.FLAG_SYSTEM) != 0
            val isLaunch = launchableSet.contains(pkg)
            if (isSys && !includeSystem) continue
            if (!isLaunch && isSys && !includeSystem) continue
            val label = try {
                appInfo.loadLabel(pm).toString().ifBlank { pkg }
            } catch (_: Throwable) {
                pkg
            }
            @Suppress("DEPRECATION")
            val vCode = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) pi.longVersionCode else pi.versionCode.toLong()
            list.add(JSONObject().apply {
                put("packageName", pkg)
                put("label", label)
                put("name", label)
                put("versionName", pi.versionName ?: "")
                put("versionCode", vCode)
                put("isSystem", isSys)
                put("isSelf", pkg == ctx.packageName)
                put("launchable", isLaunch)
            })
        }
        list.sortWith(
            compareBy<JSONObject> { it.optBoolean("isSystem", false) }
                .thenBy { it.optString("label", "").lowercase() }
        )
        val arr = JSONArray()
        for (item in list) arr.put(item)
        return JSONObject().put("ok", true).put("count", arr.length()).put("apps", arr)
    }

    private fun uninstallAppByPackage(ctx: Context, payload: JSONObject): JSONObject {
        val pkg = payload.optString("packageName", payload.optString("pkg", "")).trim()
        if (pkg.isEmpty()) {
            return JSONObject().put("ok", false).put("error", "Thiếu packageName cần gỡ cài đặt.")
        }
        val allowSelf = payload.optBoolean("allowSelf", false)
        if (pkg == ctx.packageName && !allowSelf) {
            return JSONObject().put("ok", false).put("error", "Không thể tự gỡ chính TunLink Agent từ xa vì sẽ mất kết nối.")
        }
        val autoConfirm = payload.optBoolean("autoConfirm", true)
        if (tryPrivilegedPowerCommand("pm uninstall $pkg")) {
            return JSONObject().put("ok", true).put("packageName", pkg).put("message", "🗑️ Đã gỡ $pkg thành công (root)!")
        }
        wakeScreen(ctx)
        val intent = Intent(Intent.ACTION_DELETE, Uri.parse("package:$pkg")).apply {
            addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
        }
        ctx.startActivity(intent)
        if (autoConfirm && TunLinkAccessibilityService.isRunning()) {
            startSystemDialogAutoConfirm(
                labels = listOf("ok", "gỡ cài đặt", "uninstall", "xóa", "xác nhận"),
                maxWaitMs = 9000L,
                packageHints = listOf("packageinstaller", "settings"),
                tapOnce = true
            )
        }
        return JSONObject().put("ok", true).put("packageName", pkg).put("message", "🗑️ Đã mở hộp thoại gỡ $pkg & tự động xác nhận trên Android!")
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

    private fun handleUnlockDevice(ctx: Context, pinOrPass: String, lockType: String = "pin"): JSONObject {
        wakeScreen(ctx)
        Thread.sleep(450)
        val km = ctx.getSystemService(Context.KEYGUARD_SERVICE) as KeyguardManager
        if (!km.isKeyguardLocked) {
            return JSONObject().put("ok", true).put("unlocked", true).put("message", "Màn hình Android đã được bật & mở khóa!")
        }
        val acc = TunLinkAccessibilityService.instance
            ?: return JSONObject().put("ok", false).put("error", "Cần bật quyền Trợ năng (TunLink AI Remote Control) để vuốt & nhập PIN/Pattern mở khóa Android.")

        acc.swipeNormalized(0.5, 0.82, 0.5, 0.22, 320L)
        Thread.sleep(600)
        if (!km.isKeyguardLocked) {
            return JSONObject().put("ok", true).put("unlocked", true).put("message", "Đã vuốt mở khóa màn hình Android!")
        }
        val secret = pinOrPass.trim()
        if (secret.isEmpty()) {
            return JSONObject()
                .put("ok", false)
                .put("needsPin", true)
                .put("error", "Điện thoại có khóa PIN/Pattern. Hãy lưu mã PIN hoặc hình vẽ Pattern trong mục '🔑 Tự đăng nhập' trên PC để mở khóa tự động!")
        }
        if (lockType.equals("pattern", ignoreCase = true)) {
            acc.drawLockPattern(secret)
        } else {
            acc.enterPinOrPassword(secret)
        }
        Thread.sleep(750)
        val unlockedNow = !km.isKeyguardLocked
        return if (unlockedNow) {
            JSONObject().put("ok", true).put("unlocked", true).put("message", "🔓 Đã mở khóa & đăng nhập Android thành công!")
        } else {
            JSONObject().put("ok", true).put("unlocked", false).put("message", "Đã gửi PIN/Pattern mở khóa — hãy kiểm tra màn hình Remote nếu máy yêu cầu thử lại.")
        }
    }

    private fun tryPrivilegedPowerCommand(cmd: String): Boolean {
        return try {
            val proc = Runtime.getRuntime().exec(arrayOf("su", "-c", cmd))
            val exited = proc.waitFor(1500, TimeUnit.MILLISECONDS)
            exited && proc.exitValue() == 0
        } catch (_: Throwable) {
            false
        }
    }

    private fun handlePowerAction(ctx: Context, mode: String): JSONObject {
        val isRestart = mode == "restart"
        val shellCmd = if (isRestart) "reboot" else "reboot -p"
        if (tryPrivilegedPowerCommand(shellCmd)) {
            return JSONObject().put("ok", true).put(
                "message",
                if (isRestart) "Đang khởi động lại Android (root)..." else "Đang tắt nguồn Android (root)..."
            )
        }
        val acc = TunLinkAccessibilityService.instance
            ?: return JSONObject().put("ok", false).put("error", "Cần bật quyền Trợ năng (TunLink AI Remote Control) để mở menu nguồn Android.")

        wakeScreen(ctx)
        Thread.sleep(300)
        if (!acc.performKey("power")) {
            return JSONObject().put("ok", false).put("error", "Không mở được menu nguồn trên thiết bị Android này.")
        }
        Thread.sleep(800)
        val labels = if (isRestart) {
            listOf("khởi động lại", "restart", "reboot")
        } else {
            listOf("tắt nguồn", "power off", "shut down", "shutdown")
        }
        val tappedFirst = acc.findAndTapByLabels(labels)
        if (!tappedFirst) {
            return JSONObject().put("ok", true).put(
                "dialogOpened",
                true
            ).put("message", "Đã mở menu nguồn trên Android — chạm nút nguồn trên màn hình Remote để xác nhận.")
        }
        Thread.sleep(650)
        // Samsung One UI & several OEMs require a second confirmation tap on the power button/dialog
        acc.findAndTapByLabels(labels + listOf("ok", "xác nhận", "confirm", "chạm lại để khởi động lại", "chạm lại để tắt nguồn"))
        return JSONObject().put("ok", true).put(
            "message",
            if (isRestart) "🔄 Đã kích hoạt khởi động lại điện thoại Android!" else "⏻ Đã kích hoạt tắt nguồn điện thoại Android!"
        )
    }

    private fun setKeepAwake(ctx: Context, enable: Boolean) {
        try {
            if (enable) {
                if (keepAwakeLock?.isHeld != true) {
                    val pm = ctx.getSystemService(Context.POWER_SERVICE) as PowerManager
                    @Suppress("DEPRECATION")
                    val wl = pm.newWakeLock(
                        PowerManager.SCREEN_DIM_WAKE_LOCK or PowerManager.ACQUIRE_CAUSES_WAKEUP,
                        "TunLink:KeepAwake"
                    )
                    wl.acquire(12 * 60 * 60 * 1000L)
                    keepAwakeLock = wl
                }
            } else {
                if (keepAwakeLock?.isHeld == true) {
                    keepAwakeLock?.release()
                }
                keepAwakeLock = null
            }
        } catch (_: Throwable) {}
    }

    private fun getMachineSettings(ctx: Context): JSONObject {
        val canWrite = Settings.System.canWrite(ctx)
        val rawBright = try {
            Settings.System.getInt(ctx.contentResolver, Settings.System.SCREEN_BRIGHTNESS, 128)
        } catch (_: Throwable) {
            128
        }
        val pct = ((rawBright.coerceIn(0, 255) * 100.0) / 255.0).toInt().coerceIn(0, 100)
        val am = ctx.getSystemService(Context.AUDIO_SERVICE) as AudioManager
        val maxVol = am.getStreamMaxVolume(AudioManager.STREAM_MUSIC).coerceAtLeast(1)
        val curVol = am.getStreamVolume(AudioManager.STREAM_MUSIC).coerceIn(0, maxVol)
        val volPct = ((curVol * 100.0) / maxVol).toInt()
        val keepAwake = keepAwakeLock?.isHeld == true

        return JSONObject().apply {
            put("ok", true)
            put("platform", "android")
            put("canWriteSettings", canWrite)
            put("brightness", JSONObject().put("supported", true).put("percent", pct).put("needsPermission", !canWrite))
            put("volume", JSONObject().put("percent", volPct).put("max", maxVol))
            put("keepAwake", keepAwake)
            put("autoSleep", JSONObject().put("supported", true).put("disabled", keepAwake))
            put("autoScreenOff", JSONObject().put("supported", true).put("disabled", keepAwake))
            put("autoShutdown", JSONObject().put("supported", false).put("disabled", true))
            put("lidAction", JSONObject().put("supported", false).put("ignoreOnLidClose", false))
            put("powerPlan", JSONObject().put("supported", false).put("current", "android"))
            put("keepAlive", AgentKeepAlive.toJson(ctx))
        }
    }

    private fun applyMachineSetting(ctx: Context, payload: JSONObject): JSONObject {
        val act = payload.optString("action", "").lowercase().trim()
        when (act) {
            "screen_on" -> {
                wakeScreen(ctx)
                return JSONObject().put("ok", true).put("message", "Đã bật / đánh thức màn hình Android.")
            }
            "screen_off", "lock" -> {
                val ok = TunLinkAccessibilityService.instance?.performKey("lock") ?: false
                return JSONObject().put("ok", ok).put("message", if (ok) "Đã tắt & khóa màn hình Android." else "Cần bật Trợ năng để khóa màn hình.")
            }
            "disable_auto_sleep", "disable_screen_off" -> {
                setKeepAwake(ctx, true)
                return JSONObject().put("ok", true).put("settings", getMachineSettings(ctx)).put("message", "Đã bật chế độ giữ sáng màn hình Android (chống tự ngủ).")
            }
            "enable_auto_sleep", "enable_screen_off" -> {
                setKeepAwake(ctx, false)
                return JSONObject().put("ok", true).put("settings", getMachineSettings(ctx)).put("message", "Đã tắt giữ sáng — Android sẽ tự ngủ theo cài đặt máy.")
            }
            "always_on_mode" -> {
                setKeepAwake(ctx, true)
                AgentKeepAlive.setAutoStartOnBoot(ctx, true)
                AgentKeepAlive.setAlwaysOn(ctx, true)
                AgentKeepAlive.setAutoRestartOnCrash(ctx, true)
                AgentKeepAlive.setWatchdogEnabled(ctx, true)
                AgentKeepAlive.setAutoInstallUpdates(ctx, true)
                AgentForegroundService.startSafe(ctx)
                AgentKeepAlive.ensureWatchdogScheduled(ctx)
                return JSONObject().put("ok", true).put("settings", getMachineSettings(ctx))
                    .put("message", "⚡ Đã bật chế độ 24/7: tự chạy khi mở máy, luôn chạy nền, Watchdog & giữ sáng màn hình!")
            }
            "disable_always_on_mode" -> {
                setKeepAwake(ctx, false)
                return JSONObject().put("ok", true).put("settings", getMachineSettings(ctx))
                    .put("message", "Đã tắt giữ sáng màn hình 24/7 (dịch vụ chạy nền vẫn được giữ).")
            }
            "set_auto_start" -> {
                val enabled = payload.optBoolean("value", true)
                AgentKeepAlive.setAutoStartOnBoot(ctx, enabled)
                return JSONObject().put("ok", true).put("settings", getMachineSettings(ctx))
                    .put("message", if (enabled) "🚀 Đã bật Tự chạy khi khởi động máy." else "Đã tắt Tự chạy khi khởi động máy.")
            }
            "set_always_on" -> {
                val enabled = payload.optBoolean("value", true)
                AgentKeepAlive.setAlwaysOn(ctx, enabled)
                if (enabled) AgentForegroundService.startSafe(ctx) else AgentForegroundService.stopExplicitly(ctx)
                AgentKeepAlive.ensureWatchdogScheduled(ctx)
                return JSONObject().put("ok", true).put("settings", getMachineSettings(ctx))
                    .put("message", if (enabled) "♾️ Đã bật Luôn chạy nền 24/7." else "Đã tắt Luôn chạy nền 24/7.")
            }
            "set_crash_restart" -> {
                val enabled = payload.optBoolean("value", true)
                AgentKeepAlive.setAutoRestartOnCrash(ctx, enabled)
                return JSONObject().put("ok", true).put("settings", getMachineSettings(ctx))
                    .put("message", if (enabled) "🛡️ Đã bật Tự khởi động lại khi Crash." else "Đã tắt Tự khởi động lại khi Crash.")
            }
            "set_watchdog" -> {
                val enabled = payload.optBoolean("value", true)
                AgentKeepAlive.setWatchdogEnabled(ctx, enabled)
                AgentKeepAlive.ensureWatchdogScheduled(ctx)
                return JSONObject().put("ok", true).put("settings", getMachineSettings(ctx))
                    .put("message", if (enabled) "🐕 Đã bật Watchdog tự hồi sinh (10 phút)." else "Đã tắt Watchdog định kỳ.")
            }
            "set_auto_install" -> {
                val enabled = payload.optBoolean("value", true)
                AgentKeepAlive.setAutoInstallUpdates(ctx, enabled)
                return JSONObject().put("ok", true).put("settings", getMachineSettings(ctx))
                    .put("message", if (enabled) "⬆️ Đã bật Tự động tải & cài bản cập nhật mới." else "Đã tắt Tự động cài bản cập nhật.")
            }
            "restart_agent" -> {
                AgentKeepAlive.scheduleImmediateRestart(ctx, 1200L, "remote_restart")
                return JSONObject().put("ok", true)
                    .put("message", "🔄 Đã lên lịch khởi động lại dịch vụ TunLink Agent sau 1 giây.")
            }
            "brightness_up", "brightness_down", "brightness_max", "brightness_min", "brightness_set" -> {
                if (!Settings.System.canWrite(ctx)) {
                    try {
                        val intent = Intent(Settings.ACTION_MANAGE_WRITE_SETTINGS, Uri.parse("package:${ctx.packageName}")).apply {
                            addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
                        }
                        ctx.startActivity(intent)
                    } catch (_: Throwable) {}
                    return JSONObject()
                        .put("ok", false)
                        .put("error", "Cần cấp quyền 'Thay đổi cài đặt hệ thống (Write Settings)' trên điện thoại — đã mở màn hình cấp quyền!")
                }
                val curRaw = Settings.System.getInt(ctx.contentResolver, Settings.System.SCREEN_BRIGHTNESS, 128)
                val curPct = ((curRaw.coerceIn(0, 255) * 100.0) / 255.0).toInt()
                val targetPct = when (act) {
                    "brightness_up" -> (curPct + 15).coerceIn(5, 100)
                    "brightness_down" -> (curPct - 15).coerceIn(5, 100)
                    "brightness_max" -> 100
                    "brightness_min" -> 10
                    else -> payload.optInt("value", 50).coerceIn(1, 100)
                }
                val rawVal = ((targetPct * 255.0) / 100.0).toInt().coerceIn(2, 255)
                try {
                    Settings.System.putInt(
                        ctx.contentResolver,
                        Settings.System.SCREEN_BRIGHTNESS_MODE,
                        Settings.System.SCREEN_BRIGHTNESS_MODE_MANUAL
                    )
                } catch (_: Throwable) {}
                Settings.System.putInt(ctx.contentResolver, Settings.System.SCREEN_BRIGHTNESS, rawVal)
                return JSONObject()
                    .put("ok", true)
                    .put("brightnessPercent", targetPct)
                    .put("message", "☀️ Đã chỉnh độ sáng Android thành $targetPct%.")
            }
            else -> return JSONObject().put("ok", false).put("error", "Android chưa hỗ trợ cài đặt: $act")
        }
    }

    private fun handleControl(ctx: Context, payload: JSONObject): JSONObject {
        val act = payload.optString("action", "").lowercase()
        return when (act) {
            "wake", "screen_on" -> {
                wakeScreen(ctx)
                JSONObject().put("ok", true).put("message", "Đã đánh thức màn hình Android.")
            }
            "lock", "sleep", "screen_off" -> {
                val ok = TunLinkAccessibilityService.instance?.performKey("lock") ?: false
                JSONObject().put("ok", ok).put("message", if (ok) "Đã khóa & cho ngủ màn hình Android." else "Cần bật Trợ năng (Android 9+).")
            }
            "unlock", "login" -> {
                val pin = payload.optString("pin", payload.optString("password", ""))
                val lockType = payload.optString("lockType", "pin")
                handleUnlockDevice(ctx, pin, lockType)
            }
            "wake_and_unlock" -> {
                val pin = payload.optString("pin", payload.optString("password", ""))
                val lockType = payload.optString("lockType", "pin")
                wakeScreen(ctx)
                handleUnlockDevice(ctx, pin, lockType)
            }
            "restart", "reboot" -> handlePowerAction(ctx, "restart")
            "shutdown", "poweroff" -> handlePowerAction(ctx, "shutdown")
            "cancel_shutdown" -> {
                TunLinkAccessibilityService.instance?.performKey("back")
                JSONObject().put("ok", true).put("message", "Đã đóng hộp thoại nguồn trên Android.")
            }
            "power_dialog" -> {
                val ok = TunLinkAccessibilityService.instance?.performKey("power") ?: false
                JSONObject().put("ok", ok).put("message", if (ok) "Đã mở hộp thoại nguồn Android." else "Cần bật Trợ năng.")
            }
            "home", "back", "recents", "notifications", "quick_settings" -> {
                val ok = TunLinkAccessibilityService.instance?.performKey(act) ?: false
                JSONObject().put("ok", ok).put("message", if (ok) "Đã gửi phím $act trên Android." else "Cần bật Trợ năng.")
            }
            "kill_process", "force_stop" -> {
                val pkg = payload.optString("packageName", payload.optString("pid", "")).trim()
                if (pkg.contains(".")) {
                    val ok = tryPrivilegedPowerCommand("am force-stop $pkg")
                    JSONObject().put("ok", ok).put("message", if (ok) "Đã dừng $pkg." else "Android không cho dừng ứng dụng khác nếu chưa root.")
                } else {
                    JSONObject().put("ok", false).put("error", "Android chỉ hỗ trợ dừng app khi có packageName và quyền root.")
                }
            }
            "volume_up" -> JSONObject().put("ok", adjustVolume(ctx, AudioManager.ADJUST_RAISE)).put("message", "🔊 Đã tăng âm lượng Android.")
            "volume_down" -> JSONObject().put("ok", adjustVolume(ctx, AudioManager.ADJUST_LOWER)).put("message", "🔉 Đã giảm âm lượng Android.")
            "volume_mute" -> JSONObject().put("ok", adjustVolume(ctx, AudioManager.ADJUST_TOGGLE_MUTE)).put("message", "🔇 Đã bật/tắt tiếng Android.")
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
                val autoInst = AgentKeepAlive.isAutoInstallUpdates(ctx)
                AppUpdater.checkAndDownloadAsync(ctx, autoDownload = true, notifyIfReady = true, autoInstall = autoInst)
                AppUpdater.toJson(ctx).put("message", "Đang kiểm tra & tự động cập nhật từ GitHub & Hub...")
            }
            "update_status" -> AppUpdater.toJson(ctx)
            else -> JSONObject().put("ok", false).put("error", "Android chưa hỗ trợ lệnh: $act")
        }
    }

    private fun showAiReportNotification(ctx: Context, payload: JSONObject): JSONObject {
        val channelId = "tunlink_ai_reports"
        val nm = ctx.getSystemService(Context.NOTIFICATION_SERVICE) as? NotificationManager
            ?: return JSONObject().put("ok", false).put("error", "NotificationManager unavailable")

        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            val ch = NotificationChannel(
                channelId,
                "Báo cáo AI TunLink",
                NotificationManager.IMPORTANCE_HIGH
            ).apply {
                description = "Thông báo trực tiếp báo cáo Daily Task, tiến hóa AI và cảnh báo từ PC Swarm"
                enableVibration(true)
            }
            nm.createNotificationChannel(ch)
        }

        val report = payload.optJSONObject("report") ?: payload
        val hubName = payload.optString("hubName", "").ifBlank { "TunLink PC" }
        val reportId = report.optString("id", System.currentTimeMillis().toString())
        val title = report.optString("title", "Báo cáo AI TunLink").ifBlank { "Báo cáo AI TunLink" }
        val summary = report.optString("summary", "").ifBlank {
            report.optString("body", "Có báo cáo AI mới từ $hubName")
        }
        val body = report.optString("body", summary).ifBlank { summary }

        val openIntent = Intent(ctx, MainActivity::class.java).apply {
            flags = Intent.FLAG_ACTIVITY_SINGLE_TOP or Intent.FLAG_ACTIVITY_CLEAR_TOP or Intent.FLAG_ACTIVITY_NEW_TASK
            putExtra(MainActivity.EXTRA_AI_REPORT_ID, reportId)
            putExtra(MainActivity.EXTRA_AI_REPORT_TITLE, title)
            putExtra(MainActivity.EXTRA_AI_REPORT_BODY, body)
        }
        val reqCode = (reportId.hashCode() and 0x7fffffff)
        val pi = PendingIntent.getActivity(
            ctx,
            reqCode,
            openIntent,
            PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
        )

        val notif = NotificationCompat.Builder(ctx, channelId)
            .setSmallIcon(R.drawable.ic_launcher)
            .setContentTitle(title)
            .setContentText(summary)
            .setSubText(hubName)
            .setStyle(NotificationCompat.BigTextStyle().bigText(body).setSummaryText(hubName))
            .setPriority(NotificationCompat.PRIORITY_HIGH)
            .setAutoCancel(true)
            .setContentIntent(pi)
            .build()

        val notifId = 40000 + (reqCode % 10000)
        nm.notify(notifId, notif)
        return JSONObject().put("ok", true).put("id", reportId).put("notifId", notifId)
    }
}
