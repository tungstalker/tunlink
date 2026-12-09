package com.tunlink.agent

import android.app.KeyguardManager
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.SharedPreferences
import android.content.pm.PackageInstaller
import android.content.pm.PackageManager
import android.net.Uri
import android.os.Build
import android.provider.Settings
import androidx.core.app.NotificationCompat
import androidx.core.content.FileProvider
import org.json.JSONArray
import org.json.JSONObject
import java.io.BufferedInputStream
import java.io.File
import java.io.FileInputStream
import java.io.FileOutputStream
import java.net.HttpURLConnection
import java.net.URL
import java.security.MessageDigest
import java.util.concurrent.Executors
import java.util.concurrent.atomic.AtomicBoolean

data class UpdateCandidate(
    val versionCode: Int,
    val versionName: String,
    val downloadUrl: String,
    val sha256: String,
    val source: String,
    val releaseNotes: String = ""
)

data class UpdateStatus(
    val state: String, // idle | checking | up-to-date | downloading | ready | error
    val currentVersionCode: Int,
    val currentVersionName: String,
    val latestVersionCode: Int = 0,
    val latestVersionName: String = "",
    val source: String = "",
    val message: String = "",
    val downloadedApkPath: String = "",
    val lastCheckedMs: Long = 0L
)

object AppUpdater {
    const val GITHUB_REPO = "tungstalker/tunlink"
    const val UPDATE_CHANNEL_ID = "tunlink_update_channel"
    const val UPDATE_NOTIF_ID = 48789
    const val EXTRA_TRIGGER_INSTALL = "com.tunlink.agent.EXTRA_TRIGGER_INSTALL"
    const val ACTION_INSTALL_COMMIT = "com.tunlink.agent.ACTION_INSTALL_COMMIT"
    const val EXTRA_AUTO_CONFIRM = "com.tunlink.agent.EXTRA_AUTO_CONFIRM"
    private const val PREFS_NAME = "tunlink_updater_prefs"
    private const val KEY_LAST_AUTO_INSTALL_CODE = "last_auto_install_code"
    private const val KEY_LAST_AUTO_INSTALL_TS = "last_auto_install_ts"
    private const val AUTO_INSTALL_COOLDOWN_MS = 30L * 60L * 1000L

    private val executor = Executors.newSingleThreadExecutor()
    private val busy = AtomicBoolean(false)

    private fun updaterPrefs(ctx: Context): SharedPreferences {
        return ctx.applicationContext.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
    }

    private fun canAttemptAutoInstall(ctx: Context, versionCode: Int): Boolean {
        if (versionCode <= 0) return false
        return try {
            val p = updaterPrefs(ctx)
            val lastCode = p.getInt(KEY_LAST_AUTO_INSTALL_CODE, 0)
            val lastTs = p.getLong(KEY_LAST_AUTO_INSTALL_TS, 0L)
            lastCode != versionCode || (System.currentTimeMillis() - lastTs) >= AUTO_INSTALL_COOLDOWN_MS
        } catch (_: Throwable) {
            true
        }
    }

    private fun markAutoInstallAttempted(ctx: Context, versionCode: Int) {
        try {
            updaterPrefs(ctx).edit()
                .putInt(KEY_LAST_AUTO_INSTALL_CODE, versionCode)
                .putLong(KEY_LAST_AUTO_INSTALL_TS, System.currentTimeMillis())
                .apply()
        } catch (_: Throwable) {}
    }

    fun hasPendingAutoInstall(ctx: Context): Boolean {
        val st = currentStatus
        if (st.state != "ready" || st.downloadedApkPath.isBlank()) return false
        val apkFile = File(st.downloadedApkPath)
        return apkFile.exists() && canAttemptAutoInstall(ctx, st.latestVersionCode)
    }

    fun triggerAutoInstallAsync(ctx: Context) {
        val appCtx = ctx.applicationContext
        executor.execute {
            try {
                tryAutoInstallIfReady(appCtx, interactive = false)
            } catch (_: Throwable) {}
        }
    }

    @Volatile
    var currentStatus: UpdateStatus = UpdateStatus(
        state = "idle",
        currentVersionCode = 1,
        currentVersionName = "0.2.0-rust",
        message = "Tự động kiểm tra bản mới từ GitHub & TunLink Hub"
    )
        private set

    @Volatile
    var onStatusChanged: ((UpdateStatus) -> Unit)? = null

    private var cachedInstalledSha256: String? = null

    fun getInstalledVersion(ctx: Context): Pair<Int, String> {
        return try {
            val pi = ctx.packageManager.getPackageInfo(ctx.packageName, 0)
            @Suppress("DEPRECATION")
            val code = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) {
                pi.longVersionCode.toInt()
            } else {
                pi.versionCode
            }
            val name = pi.versionName ?: "0.2.0-rust"
            Pair(code, name)
        } catch (_: Throwable) {
            Pair(1, "0.2.0-rust")
        }
    }

    fun getInstalledApkSha256(ctx: Context): String {
        cachedInstalledSha256?.let { return it }
        val sha = try {
            val src = ctx.applicationInfo.sourceDir
            if (!src.isNullOrBlank()) sha256File(File(src)) else ""
        } catch (_: Throwable) {
            ""
        }
        cachedInstalledSha256 = sha
        return sha
    }

    fun canInstallPackages(ctx: Context): Boolean {
        return if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            ctx.packageManager.canRequestPackageInstalls()
        } else {
            true
        }
    }

    fun openInstallPermissionSettings(ctx: Context) {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            val intent = Intent(
                Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES,
                Uri.parse("package:${ctx.packageName}")
            ).apply {
                addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
            }
            ctx.startActivity(intent)
        }
    }

    fun checkAndDownloadAsync(
        ctx: Context,
        autoDownload: Boolean = true,
        notifyIfReady: Boolean = true,
        autoInstall: Boolean = AgentKeepAlive.isAutoInstallUpdates(ctx),
        onDone: ((UpdateStatus) -> Unit)? = null
    ) {
        val appCtx = ctx.applicationContext
        if (!busy.compareAndSet(false, true)) {
            onDone?.invoke(currentStatus)
            return
        }
        executor.execute {
            try {
                val st = checkAndDownloadBlocking(appCtx, autoDownload, notifyIfReady, autoInstall)
                onDone?.invoke(st)
            } catch (t: Throwable) {
                val (code, name) = getInstalledVersion(appCtx)
                val errSt = UpdateStatus(
                    state = "error",
                    currentVersionCode = code,
                    currentVersionName = name,
                    message = "Lỗi kiểm tra cập nhật: ${t.message ?: t.javaClass.simpleName}",
                    lastCheckedMs = System.currentTimeMillis()
                )
                updateStatus(errSt)
                onDone?.invoke(errSt)
            } finally {
                busy.set(false)
            }
        }
    }

    private fun updateStatus(st: UpdateStatus) {
        currentStatus = st
        onStatusChanged?.invoke(st)
    }

    private fun checkAndDownloadBlocking(
        ctx: Context,
        autoDownload: Boolean,
        notifyIfReady: Boolean,
        autoInstall: Boolean
    ): UpdateStatus {
        val (curCode, curName) = getInstalledVersion(ctx)
        val curSha = getInstalledApkSha256(ctx)
        updateStatus(
            UpdateStatus(
                state = "checking",
                currentVersionCode = curCode,
                currentVersionName = curName,
                message = "Đang kiểm tra bản mới từ GitHub & TunLink Hub...",
                lastCheckedMs = System.currentTimeMillis()
            )
        )

        val candidates = mutableListOf<UpdateCandidate>()

        // 1. Check GitHub Releases (works anywhere over Wi-Fi / 4G even when PC is offline!)
        fetchGitHubCandidate()?.let { candidates.add(it) }

        // 2. Check paired TunLink Hub(s) (/api/mobile/version over fast LAN / Tailscale / Cloudflare)
        for (hubBase in getPairedHubBaseUrls()) {
            fetchHubCandidate(hubBase)?.let { candidates.add(it) }
        }

        if (candidates.isEmpty()) {
            val st = UpdateStatus(
                state = "up-to-date",
                currentVersionCode = curCode,
                currentVersionName = curName,
                message = "Chưa có bản phát hành APK mới hơn trên GitHub/Hub (hiện tại v$curName).",
                lastCheckedMs = System.currentTimeMillis()
            )
            updateStatus(st)
            return st
        }

        // Sort candidates by highest versionCode (preferring Hub on tie because LAN download is faster)
        val sortedCandidates = candidates.sortedWith(
            compareByDescending<UpdateCandidate> { it.versionCode }
                .thenByDescending { if (it.source.startsWith("Hub")) 1 else 0 }
        )
        val topCand = sortedCandidates.first()
        val newerCandidates = sortedCandidates.filter { cand ->
            cand.versionCode > curCode || (
                cand.versionCode == curCode &&
                    cand.sha256.isNotBlank() &&
                    curSha.isNotBlank() &&
                    !cand.sha256.equals(curSha, ignoreCase = true)
                )
        }

        if (newerCandidates.isEmpty()) {
            val st = UpdateStatus(
                state = "up-to-date",
                currentVersionCode = curCode,
                currentVersionName = curName,
                latestVersionCode = topCand.versionCode,
                latestVersionName = topCand.versionName,
                source = topCand.source,
                message = "Đã ở bản mới nhất (v$curName • build #$curCode).",
                lastCheckedMs = System.currentTimeMillis()
            )
            updateStatus(st)
            return st
        }

        val updatesDir = File(ctx.cacheDir, "updates").apply { mkdirs() }
        val targetApk = File(updatesDir, "tunlink-agent-update.apk")

        if (!autoDownload) {
            val best = newerCandidates.first()
            val st = UpdateStatus(
                state = "available",
                currentVersionCode = curCode,
                currentVersionName = curName,
                latestVersionCode = best.versionCode,
                latestVersionName = best.versionName,
                source = best.source,
                message = "Có bản mới v${best.versionName} (build #${best.versionCode}) từ ${best.source}",
                lastCheckedMs = System.currentTimeMillis()
            )
            updateStatus(st)
            return st
        }

        var chosen: UpdateCandidate? = null
        var mismatchSource: String? = null
        var lastError: Throwable? = null

        for (cand in newerCandidates) {
            // Reuse already downloaded APK if SHA-256 & signing certificate match
            val alreadyDownloaded = targetApk.exists() && targetApk.length() > 100_000L &&
                (cand.sha256.isBlank() || sha256File(targetApk).equals(cand.sha256, ignoreCase = true)) &&
                verifyApkValid(ctx, targetApk) &&
                hasMatchingSignature(ctx, targetApk)

            if (alreadyDownloaded) {
                chosen = cand
                break
            }

            updateStatus(
                UpdateStatus(
                    state = "downloading",
                    currentVersionCode = curCode,
                    currentVersionName = curName,
                    latestVersionCode = cand.versionCode,
                    latestVersionName = cand.versionName,
                    source = cand.source,
                    message = "Đang tải v${cand.versionName} từ ${cand.source}...",
                    lastCheckedMs = System.currentTimeMillis()
                )
            )

            val tmpFile = File(updatesDir, "tunlink-agent-update.tmp")
            try {
                downloadFile(cand.downloadUrl, tmpFile)

                if (cand.sha256.isNotBlank()) {
                    val actualSha = sha256File(tmpFile)
                    if (!actualSha.equals(cand.sha256, ignoreCase = true)) {
                        tmpFile.delete()
                        throw IllegalStateException("Kiểm tra SHA-256 APK không khớp (tải bị lỗi mạng).")
                    }
                }
                if (!verifyApkValid(ctx, tmpFile)) {
                    tmpFile.delete()
                    throw IllegalStateException("File APK tải về không hợp lệ hoặc sai package.")
                }
                if (!hasMatchingSignature(ctx, tmpFile)) {
                    tmpFile.delete()
                    mismatchSource = cand.source
                    continue
                }
                if (targetApk.exists()) targetApk.delete()
                if (!tmpFile.renameTo(targetApk)) {
                    tmpFile.copyTo(targetApk, overwrite = true)
                    tmpFile.delete()
                }
                chosen = cand
                break
            } catch (t: Throwable) {
                tmpFile.delete()
                lastError = t
            }
        }

        if (chosen == null) {
            if (mismatchSource != null) {
                if (targetApk.exists()) targetApk.delete()
                val st = UpdateStatus(
                    state = "error",
                    currentVersionCode = curCode,
                    currentVersionName = curName,
                    latestVersionCode = topCand.versionCode,
                    latestVersionName = topCand.versionName,
                    source = mismatchSource,
                    message = "⚠️ Bản mới từ $mismatchSource ký bằng chứng chỉ khác bản đang cài (Android không cho cài đè). Gỡ bản cũ rồi cài file APK mới từ /download 1 lần để đồng bộ.",
                    lastCheckedMs = System.currentTimeMillis()
                )
                updateStatus(st)
                return st
            }
            throw (lastError ?: IllegalStateException("Không tải được bản cập nhật."))
        }

        val readySt = UpdateStatus(
            state = "ready",
            currentVersionCode = curCode,
            currentVersionName = curName,
            latestVersionCode = chosen.versionCode,
            latestVersionName = chosen.versionName,
            source = chosen.source,
            message = "🚀 Đã tải sẵn v${chosen.versionName} (build #${chosen.versionCode}) từ ${chosen.source}!",
            downloadedApkPath = targetApk.absolutePath,
            lastCheckedMs = System.currentTimeMillis()
        )
        updateStatus(readySt)

        var autoTriggered = false
        if (autoInstall && AgentKeepAlive.isAutoInstallUpdates(ctx)) {
            autoTriggered = tryAutoInstallIfReady(ctx, interactive = !notifyIfReady)
        }

        if (notifyIfReady && !autoTriggered) {
            postUpdateReadyNotification(ctx, readySt)
        }
        return currentStatus
    }

    fun tryAutoInstallIfReady(ctx: Context, interactive: Boolean = false): Boolean {
        val appCtx = ctx.applicationContext
        val st = currentStatus
        if (st.state != "ready" || st.downloadedApkPath.isBlank()) return false
        val apkFile = File(st.downloadedApkPath)
        if (!apkFile.exists() || !verifyApkValid(appCtx, apkFile)) return false
        if (!hasMatchingSignature(appCtx, apkFile)) {
            apkFile.delete()
            return false
        }
        if (!interactive && !canAttemptAutoInstall(appCtx, st.latestVersionCode)) {
            return false
        }

        // Path A: Root fast-path works completely silently even when screen is locked
        if (RustBridge.tryRootCommand("pm install -r '${apkFile.absolutePath}'")) {
            markAutoInstallAttempted(appCtx, st.latestVersionCode)
            updateStatus(
                st.copy(
                    message = "✅ Đã tự động cập nhật ngầm v${st.latestVersionName} (build #${st.latestVersionCode})!",
                    lastCheckedMs = System.currentTimeMillis()
                )
            )
            return true
        }

        if (!canInstallPackages(appCtx)) {
            return false
        }

        val km = appCtx.getSystemService(Context.KEYGUARD_SERVICE) as? KeyguardManager
        val locked = try { km?.isKeyguardLocked == true } catch (_: Throwable) { false }
        // On Android < 12 when screen is locked, keep update ready until USER_PRESENT unlock
        if (locked && Build.VERSION.SDK_INT < Build.VERSION_CODES.S) {
            return false
        }

        markAutoInstallAttempted(appCtx, st.latestVersionCode)
        updateStatus(
            st.copy(
                message = "⚙️ Đang tự động cài đặt v${st.latestVersionName}...",
                lastCheckedMs = System.currentTimeMillis()
            )
        )
        return installDownloadedApk(appCtx, autoConfirm = true).isSuccess
    }

    private fun fetchGitHubCandidate(): UpdateCandidate? {
        val urls = listOf(
            "https://api.github.com/repos/$GITHUB_REPO/releases/tags/mobile-latest",
            "https://api.github.com/repos/$GITHUB_REPO/releases/latest"
        )
        for (apiUrl in urls) {
            val raw = httpGetString(apiUrl, 9000) ?: continue
            val rel = try { JSONObject(raw) } catch (_: Throwable) { continue }
            val assets = rel.optJSONArray("assets") ?: continue

            var apkUrl = ""
            var versionJsonUrl = ""
            for (i in 0 until assets.length()) {
                val a = assets.optJSONObject(i) ?: continue
                val name = a.optString("name", "").lowercase()
                val dl = a.optString("browser_download_url", "")
                if (name.endsWith(".apk") && apkUrl.isEmpty()) apkUrl = dl
                if ((name == "mobile-version.json" || name == "version.json") && versionJsonUrl.isEmpty()) {
                    versionJsonUrl = dl
                }
            }
            if (apkUrl.isEmpty()) continue

            var vCode = 0
            var vName = rel.optString("tag_name", "").removePrefix("mobile-").removePrefix("v")
            var sha = ""
            var notes = rel.optString("name", rel.optString("body", "")).take(160)

            if (versionJsonUrl.isNotEmpty()) {
                val metaRaw = httpGetString(versionJsonUrl, 7000)
                if (metaRaw != null) {
                    try {
                        val meta = JSONObject(metaRaw)
                        vCode = meta.optInt("versionCode", vCode)
                        val mn = meta.optString("versionName", "")
                        if (mn.isNotBlank()) vName = mn
                        sha = meta.optString("sha256", "")
                        val rn = meta.optString("releaseNotes", "")
                        if (rn.isNotBlank()) notes = rn
                    } catch (_: Throwable) {}
                }
            }
            if (vCode <= 0) {
                // Fallback parse versionCode from release body marker `versionCode: 123`
                val body = rel.optString("body", "")
                val m = Regex("versionCode\\s*[:=]\\s*(\\d+)", RegexOption.IGNORE_CASE).find(body)
                if (m != null) vCode = m.groupValues[1].toIntOrNull() ?: 0
            }
            if (vCode <= 0) vCode = 1
            if (vName.isBlank()) vName = "build-$vCode"

            return UpdateCandidate(
                versionCode = vCode,
                versionName = vName,
                downloadUrl = apkUrl,
                sha256 = sha,
                source = "GitHub Release",
                releaseNotes = notes
            )
        }
        return null
    }

    private fun getPairedHubBaseUrls(): List<String> {
        val out = LinkedHashSet<String>()
        try {
            val raw = RustBridge.nativeGetStatusJson()
            val st = JSONObject(raw)
            val hubs: JSONArray? = st.optJSONArray("hubs")
            if (hubs != null) {
                for (i in 0 until hubs.length()) {
                    val h = hubs.optJSONObject(i) ?: continue
                    val lan = h.optString("lanUrl", "").trim().trimEnd('/')
                    val pub = h.optString("pubUrl", "").trim().trimEnd('/')
                    if (lan.startsWith("http://") || lan.startsWith("https://")) out.add(lan)
                    if (pub.startsWith("http://") || pub.startsWith("https://")) out.add(pub)
                }
            }
        } catch (_: Throwable) {}
        return out.toList()
    }

    private fun fetchHubCandidate(hubBase: String): UpdateCandidate? {
        val raw = httpGetString("$hubBase/api/mobile/version", 5000) ?: return null
        val obj = try { JSONObject(raw) } catch (_: Throwable) { return null }
        if (!obj.optBoolean("apkAvailable", false)) return null
        val vCode = obj.optInt("versionCode", 0)
        val vName = obj.optString("versionName", "")
        val sha = obj.optString("sha256", "")
        val apkRel = obj.optString("apkUrl", "/tunlink-agent.apk")
        val fullUrl = if (apkRel.startsWith("http://") || apkRel.startsWith("https://")) {
            apkRel
        } else {
            "$hubBase${if (apkRel.startsWith("/")) apkRel else "/$apkRel"}"
        }
        if (vCode <= 0 && sha.isBlank()) return null
        return UpdateCandidate(
            versionCode = if (vCode > 0) vCode else 1,
            versionName = vName.ifBlank { "hub-latest" },
            downloadUrl = fullUrl,
            sha256 = sha,
            source = "Hub ($hubBase)"
        )
    }

    private fun httpGetString(urlStr: String, timeoutMs: Int): String? {
        var conn: HttpURLConnection? = null
        return try {
            conn = (URL(urlStr).openConnection() as HttpURLConnection).apply {
                requestMethod = "GET"
                connectTimeout = timeoutMs
                readTimeout = timeoutMs
                instanceFollowRedirects = true
                setRequestProperty("User-Agent", "TunLink-Android-Updater/1.0")
                setRequestProperty("Accept", "application/json")
            }
            if (conn.responseCode in 200..299) {
                conn.inputStream.bufferedReader(Charsets.UTF_8).use { it.readText() }
            } else {
                null
            }
        } catch (_: Throwable) {
            null
        } finally {
            conn?.disconnect()
        }
    }

    private fun downloadFile(urlStr: String, dest: File) {
        var currentUrl = urlStr
        var redirects = 0
        while (redirects < 6) {
            val conn = (URL(currentUrl).openConnection() as HttpURLConnection).apply {
                requestMethod = "GET"
                connectTimeout = 15000
                readTimeout = 60000
                instanceFollowRedirects = false
                setRequestProperty("User-Agent", "TunLink-Android-Updater/1.0")
            }
            try {
                val code = conn.responseCode
                if (code in 300..399) {
                    val loc = conn.getHeaderField("Location") ?: throw IllegalStateException("Redirect thiếu Location")
                    currentUrl = URL(URL(currentUrl), loc).toString()
                    redirects++
                    continue
                }
                if (code !in 200..299) {
                    throw IllegalStateException("HTTP $code khi tải APK")
                }
                BufferedInputStream(conn.inputStream).use { input ->
                    FileOutputStream(dest).use { output ->
                        val buf = ByteArray(32768)
                        while (true) {
                            val n = input.read(buf)
                            if (n < 0) break
                            output.write(buf, 0, n)
                        }
                        output.flush()
                    }
                }
                return
            } finally {
                conn.disconnect()
            }
        }
        throw IllegalStateException("Quá nhiều chuyển hướng khi tải APK")
    }

    private fun verifyApkValid(ctx: Context, file: File): Boolean {
        if (!file.exists() || file.length() < 64_000L) return false
        try {
            FileInputStream(file).use { fis ->
                val hdr = ByteArray(4)
                if (fis.read(hdr) != 4) return false
                if (hdr[0] != 0x50.toByte() || hdr[1] != 0x4B.toByte()) return false // PK zip header
            }
            @Suppress("DEPRECATION")
            val info = ctx.packageManager.getPackageArchiveInfo(file.absolutePath, PackageManager.GET_META_DATA)
            return info != null && info.packageName == ctx.packageName
        } catch (_: Throwable) {
            return false
        }
    }

    @Suppress("DEPRECATION")
    private fun extractCertSha256(pi: android.content.pm.PackageInfo?): String {
        if (pi == null) return ""
        val sigBytes = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) {
            val si = pi.signingInfo
            val signers = si?.apkContentsSigners ?: si?.signingCertificateHistory
            signers?.firstOrNull()?.toByteArray()
        } else {
            pi.signatures?.firstOrNull()?.toByteArray()
        } ?: return ""
        val digest = MessageDigest.getInstance("SHA-256").digest(sigBytes)
        return digest.joinToString("") { "%02x".format(it) }
    }

    @Suppress("DEPRECATION")
    private fun getInstalledSignatureSha256(ctx: Context): String {
        return try {
            val flags = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) {
                PackageManager.GET_SIGNING_CERTIFICATES
            } else {
                PackageManager.GET_SIGNATURES
            }
            val pi = ctx.packageManager.getPackageInfo(ctx.packageName, flags)
            extractCertSha256(pi)
        } catch (_: Throwable) {
            ""
        }
    }

    @Suppress("DEPRECATION")
    private fun getApkSignatureSha256(ctx: Context, apkFile: File): String {
        return try {
            val flags = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) {
                PackageManager.GET_SIGNING_CERTIFICATES
            } else {
                PackageManager.GET_SIGNATURES
            }
            val pi = ctx.packageManager.getPackageArchiveInfo(apkFile.absolutePath, flags)
            extractCertSha256(pi)
        } catch (_: Throwable) {
            ""
        }
    }

    private fun hasMatchingSignature(ctx: Context, apkFile: File): Boolean {
        val installed = getInstalledSignatureSha256(ctx)
        if (installed.isBlank()) return true
        val candidate = getApkSignatureSha256(ctx, apkFile)
        if (candidate.isBlank()) return false
        return installed.equals(candidate, ignoreCase = true)
    }

    private fun sha256File(file: File): String {
        val md = MessageDigest.getInstance("SHA-256")
        FileInputStream(file).use { fis ->
            val buf = ByteArray(32768)
            while (true) {
                val n = fis.read(buf)
                if (n < 0) break
                md.update(buf, 0, n)
            }
        }
        return md.digest().joinToString("") { "%02x".format(it) }
    }

    private fun postUpdateReadyNotification(ctx: Context, st: UpdateStatus) {
        try {
            val nm = ctx.getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                val ch = NotificationChannel(
                    UPDATE_CHANNEL_ID,
                    "Cập nhật TunLink Mobile Agent",
                    NotificationManager.IMPORTANCE_HIGH
                ).apply {
                    description = "Thông báo khi có bản TunLink Android mới từ GitHub"
                }
                nm.createNotificationChannel(ch)
            }
            val openIntent = Intent(ctx, MainActivity::class.java).apply {
                flags = Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_SINGLE_TOP
                putExtra(EXTRA_TRIGGER_INSTALL, true)
            }
            val pi = PendingIntent.getActivity(
                ctx,
                48789,
                openIntent,
                PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
            )
            val notif = NotificationCompat.Builder(ctx, UPDATE_CHANNEL_ID)
                .setSmallIcon(R.drawable.ic_launcher)
                .setContentTitle("🚀 Có bản TunLink mới v${st.latestVersionName}")
                .setContentText("Đã tải sẵn từ ${st.source} — Chạm để cài đặt cập nhật ngay!")
                .setPriority(NotificationCompat.PRIORITY_HIGH)
                .setAutoCancel(true)
                .setContentIntent(pi)
                .build()
            nm.notify(UPDATE_NOTIF_ID, notif)
        } catch (_: Throwable) {}
    }

    /**
     * Launch official Android Package Installer for the downloaded APK.
     * - On Android 12+ (API 31+), uses PackageInstaller.Session with USER_ACTION_NOT_REQUIRED
     *   (supports streamlined/unattended self-update when this app is the installer of record).
     * - On Android 7–11 (API 24–30), opens Android's official Package Installer via FileProvider.
     */
    fun installDownloadedApk(ctx: Context, autoConfirm: Boolean = true): Result<String> {
        val path = currentStatus.downloadedApkPath
        val apkFile = if (path.isNotBlank()) File(path) else File(File(ctx.cacheDir, "updates"), "tunlink-agent-update.apk")
        if (!apkFile.exists() || !verifyApkValid(ctx, apkFile)) {
            return Result.failure(IllegalStateException("Chưa có file APK cập nhật hợp lệ. Hãy bấm Kiểm tra cập nhật trước."))
        }
        if (!hasMatchingSignature(ctx, apkFile)) {
            apkFile.delete()
            return Result.failure(IllegalStateException("Chứng chỉ ký của bản cập nhật khác bản đang cài — cần gỡ bản cũ trước khi cài bản mới."))
        }

        // Root fast-path: silent install without any popup
        if (RustBridge.tryRootCommand("pm install -r '${apkFile.absolutePath}'")) {
            return Result.success("✅ Đã tự động cài đặt bản cập nhật ngầm (root)!")
        }

        if (!canInstallPackages(ctx)) {
            openInstallPermissionSettings(ctx)
            if (autoConfirm) {
                RustBridge.autoConfirmPackageInstaller(6000L)
            }
            return Result.failure(IllegalStateException("Hãy bật 'Cho phép từ nguồn này' rồi quay lại bấm Cài ngay!"))
        }

        // On Android 12+ (API 31+), use official PackageInstaller Session API with USER_ACTION_NOT_REQUIRED
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
            try {
                val installer = ctx.packageManager.packageInstaller
                val params = PackageInstaller.SessionParams(PackageInstaller.SessionParams.MODE_FULL_INSTALL).apply {
                    setAppPackageName(ctx.packageName)
                    setRequireUserAction(PackageInstaller.SessionParams.USER_ACTION_NOT_REQUIRED)
                }
                val sessionId = installer.createSession(params)
                installer.openSession(sessionId).use { session ->
                    session.openWrite("tunlink_update.apk", 0, apkFile.length()).use { out ->
                        FileInputStream(apkFile).use { input ->
                            input.copyTo(out)
                        }
                        session.fsync(out)
                    }
                    val cbIntent = Intent(ctx, UpdateInstallReceiver::class.java).apply {
                        action = ACTION_INSTALL_COMMIT
                        putExtra(EXTRA_AUTO_CONFIRM, autoConfirm)
                    }
                    val flags = PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_MUTABLE
                    val pi = PendingIntent.getBroadcast(ctx, sessionId, cbIntent, flags)
                    session.commit(pi.intentSender)
                }
                return Result.success("Đang tiến hành tự động cập nhật TunLink...")
            } catch (_: Throwable) {
                // Fall back to standard FileProvider ACTION_VIEW below
            }
        }

        // Standard official FileProvider installer (Android 7..11 + fallback)
        RustBridge.wakeDeviceScreen(ctx)
        val uri = FileProvider.getUriForFile(ctx, "${ctx.packageName}.fileprovider", apkFile)
        val intent = Intent(Intent.ACTION_VIEW).apply {
            setDataAndType(uri, "application/vnd.android.package-archive")
            addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
            addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
        }
        ctx.startActivity(intent)
        if (autoConfirm) {
            RustBridge.autoConfirmPackageInstaller(20000L)
        }
        return Result.success("Đang mở trình cài đặt & tự động xác nhận cập nhật!")
    }

    fun toJson(ctx: Context): JSONObject {
        val (curCode, curName) = getInstalledVersion(ctx)
        val st = currentStatus
        return JSONObject().apply {
            put("ok", true)
            put("state", st.state)
            put("currentVersionCode", curCode)
            put("currentVersionName", curName)
            put("latestVersionCode", st.latestVersionCode)
            put("latestVersionName", st.latestVersionName)
            put("source", st.source)
            put("message", st.message)
            put("canInstallPackages", canInstallPackages(ctx))
            put("autoInstallEnabled", AgentKeepAlive.isAutoInstallUpdates(ctx))
            put("updateReady", st.state == "ready" && st.downloadedApkPath.isNotBlank())
        }
    }
}

class UpdateInstallReceiver : BroadcastReceiver() {
    override fun onReceive(context: Context, intent: Intent) {
        val status = intent.getIntExtra(PackageInstaller.EXTRA_STATUS, PackageInstaller.STATUS_FAILURE)
        val autoConfirm = intent.getBooleanExtra(AppUpdater.EXTRA_AUTO_CONFIRM, true)
        if (status == PackageInstaller.STATUS_PENDING_USER_ACTION) {
            @Suppress("DEPRECATION")
            val confirmIntent = intent.getParcelableExtra<Intent>(Intent.EXTRA_INTENT)
            if (confirmIntent != null) {
                confirmIntent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
                try {
                    context.startActivity(confirmIntent)
                    if (autoConfirm) {
                        RustBridge.autoConfirmPackageInstaller(15000L)
                    }
                } catch (_: Throwable) {}
            }
        } else if (status == PackageInstaller.STATUS_SUCCESS) {
            AgentForegroundService.startSafe(context)
        }
    }
}
