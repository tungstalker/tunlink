package com.tunlink.agent

import android.Manifest
import android.app.Activity
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.graphics.Color
import android.graphics.Typeface
import android.graphics.drawable.GradientDrawable
import android.media.projection.MediaProjectionManager
import android.net.Uri
import android.os.Build
import android.os.Bundle
import android.os.Environment
import android.os.Handler
import android.os.Looper
import android.os.PowerManager
import android.provider.Settings
import android.text.InputType
import android.view.Gravity
import android.view.ViewGroup
import android.widget.Button
import android.widget.EditText
import android.widget.LinearLayout
import android.widget.ScrollView
import android.widget.TextView
import android.widget.Toast
import androidx.activity.result.contract.ActivityResultContracts
import androidx.appcompat.app.AlertDialog
import androidx.appcompat.app.AppCompatActivity
import androidx.appcompat.widget.SwitchCompat
import androidx.core.app.ActivityCompat
import androidx.core.content.ContextCompat
import com.journeyapps.barcodescanner.ScanContract
import com.journeyapps.barcodescanner.ScanOptions
import org.json.JSONObject
import java.util.concurrent.Executors

class MainActivity : AppCompatActivity() {

    private val bgExecutor = Executors.newSingleThreadExecutor()
    private val uiHandler = Handler(Looper.getMainLooper())

    private lateinit var tvStatusHeader: TextView
    private lateinit var tvNodeMeta: TextView
    private lateinit var tvUpdateStatus: TextView
    private lateinit var btnCheckUpdate: Button
    private lateinit var btnInstallUpdate: Button
    private lateinit var hubsContainer: LinearLayout
    private lateinit var tvKeepAliveStatus: TextView
    private lateinit var swAutoStart: SwitchCompat
    private lateinit var swAlwaysOn: SwitchCompat
    private lateinit var swCrashRestart: SwitchCompat
    private lateinit var swWatchdog: SwitchCompat
    private lateinit var swAutoInstall: SwitchCompat
    private var updatingKeepAliveUi = false
    private lateinit var permsContainer: LinearLayout
    private lateinit var tvLogConsole: TextView

    private val qrLauncher = registerForActivityResult(ScanContract()) { result ->
        val contents = result.contents
        if (!contents.isNullOrBlank()) {
            joinWithUri(contents)
        }
    }

    private val projectionLauncher = registerForActivityResult(
        ActivityResultContracts.StartActivityForResult()
    ) { result ->
        if (result.resultCode == Activity.RESULT_OK && result.data != null) {
            val svcIntent = Intent(this, AgentForegroundService::class.java).apply {
                action = AgentForegroundService.ACTION_START_PROJECTION
                putExtra(AgentForegroundService.EXTRA_RESULT_CODE, result.resultCode)
                putExtra(AgentForegroundService.EXTRA_RESULT_DATA, result.data)
            }
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                startForegroundService(svcIntent)
            } else {
                startService(svcIntent)
            }
            toast("✅ Đã bật truyền hình & điều khiển màn hình!")
            uiHandler.postDelayed({ refreshDashboard() }, 500)
        } else {
            toast("⚠️ Chưa cấp quyền quay màn hình.")
        }
    }

    private val refreshTick = object : Runnable {
        override fun run() {
            refreshDashboard()
            uiHandler.postDelayed(this, 2500)
        }
    }

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        AgentKeepAlive.installCrashHandler(this)
        RustBridge.ensureStarted(this)
        if (AgentKeepAlive.isAlwaysOn(this)) {
            AgentForegroundService.startSafe(this)
        }
        AgentKeepAlive.ensureWatchdogScheduled(this)
        buildUi()
        AppUpdater.onStatusChanged = { st ->
            uiHandler.post { renderUpdateCard(st) }
        }
        handleDeepLinkIntent(intent)
        if (intent?.getBooleanExtra(AppUpdater.EXTRA_TRIGGER_INSTALL, false) == true) {
            uiHandler.postDelayed({ triggerInstallApk() }, 400)
        }
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
            if (ContextCompat.checkSelfPermission(this, Manifest.permission.POST_NOTIFICATIONS) != PackageManager.PERMISSION_GRANTED) {
                ActivityCompat.requestPermissions(this, arrayOf(Manifest.permission.POST_NOTIFICATIONS), 101)
            }
        }
    }

    override fun onDestroy() {
        AppUpdater.onStatusChanged = null
        super.onDestroy()
    }

    override fun onNewIntent(intent: Intent) {
        super.onNewIntent(intent)
        handleDeepLinkIntent(intent)
        if (intent.getBooleanExtra(AppUpdater.EXTRA_TRIGGER_INSTALL, false)) {
            triggerInstallApk()
        }
    }

    override fun onRequestPermissionsResult(requestCode: Int, permissions: Array<out String>, grantResults: IntArray) {
        super.onRequestPermissionsResult(requestCode, permissions, grantResults)
        if (requestCode == 102 && grantResults.isNotEmpty() && grantResults[0] == PackageManager.PERMISSION_GRANTED) {
            startQrScan()
        }
    }

    override fun onResume() {
        super.onResume()
        uiHandler.removeCallbacks(refreshTick)
        refreshTick.run()
    }

    override fun onPause() {
        super.onPause()
        uiHandler.removeCallbacks(refreshTick)
    }

    private fun handleDeepLinkIntent(intent: Intent?) {
        val data = intent?.data ?: return
        if (data.scheme == "tunlink" && data.host == "join") {
            joinWithUri(data.toString())
        }
    }

    private fun dp(v: Int): Int = (v * resources.displayMetrics.density).toInt()

    private fun cardBg(colorHex: String = "#111C33", strokeHex: String = "#1E293B"): GradientDrawable {
        return GradientDrawable().apply {
            setColor(Color.parseColor(colorHex))
            cornerRadius = dp(14).toFloat()
            setStroke(dp(1), Color.parseColor(strokeHex))
        }
    }

    private fun btnStyle(bgHex: String, textColor: Int = Color.WHITE): Button {
        return Button(this).apply {
            isAllCaps = false
            setTextColor(textColor)
            textSize = 14f
            typeface = Typeface.DEFAULT_BOLD
            background = GradientDrawable().apply {
                setColor(Color.parseColor(bgHex))
                cornerRadius = dp(10).toFloat()
            }
            setPadding(dp(14), dp(10), dp(14), dp(10))
        }
    }

    private fun buildUi() {
        val scroll = ScrollView(this).apply {
            setBackgroundColor(Color.parseColor("#0B1120"))
            isFillViewport = true
        }
        val root = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            setPadding(dp(16), dp(20), dp(16), dp(24))
        }

        // Header Card
        val headerCard = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            background = cardBg("#111C33", "#38BDF8")
            setPadding(dp(16), dp(14), dp(16), dp(14))
        }
        val tvTitle = TextView(this).apply {
            text = "🦀 TunLink Mobile Agent (Rust)"
            textSize = 20f
            typeface = Typeface.DEFAULT_BOLD
            setTextColor(Color.parseColor("#F8FAFC"))
        }
        tvStatusHeader = TextView(this).apply {
            text = "Đang khởi động lõi Rust..."
            textSize = 13f
            setTextColor(Color.parseColor("#38BDF8"))
            setPadding(0, dp(4), 0, 0)
        }
        tvNodeMeta = TextView(this).apply {
            text = ""
            textSize = 12f
            setTextColor(Color.parseColor("#94A3B8"))
            setPadding(0, dp(4), 0, 0)
        }
        headerCard.addView(tvTitle)
        headerCard.addView(tvStatusHeader)
        headerCard.addView(tvNodeMeta)
        root.addView(headerCard, lpMarginBottom(14))

        // Quick Join Card (QR & Link)
        val joinCard = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            background = cardBg()
            setPadding(dp(16), dp(14), dp(16), dp(14))
        }
        joinCard.addView(sectionTitle("🔗 Kết nối vào nền tảng TunLink"))
        val btnRow = LinearLayout(this).apply {
            orientation = LinearLayout.HORIZONTAL
            setPadding(0, dp(10), 0, 0)
        }
        val btnScanQr = btnStyle("#0284C7").apply {
            text = "📷 Quét mã QR"
            setOnClickListener { startQrScan() }
        }
        val btnPasteLink = btnStyle("#334155").apply {
            text = "🔗 Dán Link kết nối"
            setOnClickListener { showPasteLinkDialog() }
        }
        btnRow.addView(btnScanQr, LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f).apply { marginEnd = dp(8) })
        btnRow.addView(btnPasteLink, LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f))
        joinCard.addView(btnRow)

        val btnWakeMac = btnStyle("#B45309").apply {
            text = "⚡ Bật PC từ xa theo địa chỉ MAC (LAN & 4G Relay)"
            textSize = 13f
            setOnClickListener { showWakeMacDialog() }
        }
        joinCard.addView(btnWakeMac, LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT).apply {
            topMargin = dp(8)
        })

        hubsContainer = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            setPadding(0, dp(10), 0, 0)
        }
        joinCard.addView(hubsContainer)
        root.addView(joinCard, lpMarginBottom(14))

        // Auto-Update Card (GitHub Releases + TunLink Hub)
        val updateCard = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            background = cardBg("#0F1B2E", "#0EA5E9")
            setPadding(dp(16), dp(14), dp(16), dp(14))
        }
        val (curCode, curName) = AppUpdater.getInstalledVersion(this)
        updateCard.addView(sectionTitle("🔄 Cập nhật tự động (GitHub & Hub) • v$curName"))
        tvUpdateStatus = TextView(this).apply {
            text = "Phiên bản hiện tại: v$curName (build #$curCode) • Tự kiểm tra mỗi 30 phút"
            textSize = 12f
            setTextColor(Color.parseColor("#CBD5E1"))
            setPadding(0, dp(4), 0, dp(10))
        }
        updateCard.addView(tvUpdateStatus)
        val updBtnRow = LinearLayout(this).apply { orientation = LinearLayout.HORIZONTAL }
        btnCheckUpdate = btnStyle("#0369A1").apply {
            text = "🔄 Kiểm tra bản mới"
            setOnClickListener {
                toast("⏳ Đang kiểm tra bản cập nhật mới từ GitHub & Hub...")
                val autoInst = AgentKeepAlive.isAutoInstallUpdates(this@MainActivity)
                AppUpdater.checkAndDownloadAsync(
                    this@MainActivity,
                    autoDownload = true,
                    notifyIfReady = false,
                    autoInstall = autoInst
                ) { st ->
                    uiHandler.post {
                        renderUpdateCard(st)
                        toast(st.message)
                    }
                }
            }
        }
        btnInstallUpdate = btnStyle("#16A34A").apply {
            text = "⬇️ Cài bản mới ngay"
            visibility = android.view.View.GONE
            setOnClickListener { triggerInstallApk() }
        }
        updBtnRow.addView(btnCheckUpdate, LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f).apply { marginEnd = dp(8) })
        updBtnRow.addView(btnInstallUpdate, LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f))
        updateCard.addView(updBtnRow)
        root.addView(updateCard, lpMarginBottom(14))

        // Auto-Start, Always-On 24/7 & Crash Watchdog Settings Card
        val keepAliveCard = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            background = cardBg("#0F1A2B", "#22C55E")
            setPadding(dp(16), dp(14), dp(16), dp(14))
        }
        keepAliveCard.addView(sectionTitle("⚙️ Chạy nền 24/7, Tự khởi động & Watchdog"))
        tvKeepAliveStatus = TextView(this).apply {
            text = "Đang kiểm tra trạng thái dịch vụ..."
            textSize = 12f
            setTextColor(Color.parseColor("#CBD5E1"))
            setPadding(0, dp(4), 0, dp(8))
        }
        keepAliveCard.addView(tvKeepAliveStatus)

        fun buildToggleRow(label: String, onToggle: (Boolean) -> Unit): SwitchCompat {
            val row = LinearLayout(this).apply {
                orientation = LinearLayout.HORIZONTAL
                gravity = Gravity.CENTER_VERTICAL
                background = cardBg("#0B1324", "#1E293B")
                setPadding(dp(12), dp(8), dp(12), dp(8))
            }
            val tv = TextView(this).apply {
                text = label
                textSize = 12.5f
                setTextColor(Color.parseColor("#E2E8F0"))
            }
            val sw = SwitchCompat(this).apply {
                setOnCheckedChangeListener { _, isChecked ->
                    if (!updatingKeepAliveUi) onToggle(isChecked)
                }
            }
            row.addView(tv, LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f).apply { marginEnd = dp(8) })
            row.addView(sw)
            keepAliveCard.addView(row, lpMarginBottom(6))
            return sw
        }

        swAutoStart = buildToggleRow("🚀 Tự chạy khi khởi động máy") { checked ->
            AgentKeepAlive.setAutoStartOnBoot(this, checked)
            refreshKeepAliveCard()
            toast(if (checked) "✅ Đã bật Tự chạy khi khởi động máy" else "Đã tắt Tự chạy khi khởi động")
        }
        swAlwaysOn = buildToggleRow("♾️ Luôn chạy nền 24/7 (tự bật lại nếu bị vuốt tắt)") { checked ->
            AgentKeepAlive.setAlwaysOn(this, checked)
            if (checked) AgentForegroundService.startSafe(this) else AgentForegroundService.stopExplicitly(this)
            AgentKeepAlive.ensureWatchdogScheduled(this)
            refreshKeepAliveCard()
            toast(if (checked) "✅ Đã bật Luôn chạy nền 24/7" else "Đã tắt Luôn chạy nền")
        }
        swCrashRestart = buildToggleRow("🛡️ Tự khởi động lại nếu Crash") { checked ->
            AgentKeepAlive.setAutoRestartOnCrash(this, checked)
            refreshKeepAliveCard()
            toast(if (checked) "✅ Đã bật Tự khởi động lại khi Crash" else "Đã tắt Tự khởi động lại khi Crash")
        }
        swWatchdog = buildToggleRow("🐕 Watchdog tự hồi sinh (kiểm tra mỗi 10 phút)") { checked ->
            AgentKeepAlive.setWatchdogEnabled(this, checked)
            AgentKeepAlive.ensureWatchdogScheduled(this)
            refreshKeepAliveCard()
            toast(if (checked) "✅ Đã bật Watchdog định kỳ" else "Đã tắt Watchdog định kỳ")
        }
        swAutoInstall = buildToggleRow("⬆️ Tự động tải & cài bản cập nhật mới") { checked ->
            AgentKeepAlive.setAutoInstallUpdates(this, checked)
            refreshKeepAliveCard()
            toast(if (checked) "✅ Đã bật Tự động cài bản cập nhật mới" else "Đã tắt Tự động cài bản cập nhật")
        }

        val kaBtnRow = LinearLayout(this).apply {
            orientation = LinearLayout.HORIZONTAL
            setPadding(0, dp(4), 0, 0)
        }
        val btnOemBattery = btnStyle("#0369A1").apply {
            text = "🔋 Pin / Không ngủ sâu"
            textSize = 12f
            setOnClickListener {
                AgentKeepAlive.openOemAutoStartSettings(this@MainActivity)
                toast("Chọn Pin → Không hạn chế (Unrestricted) để Samsung không tắt app!")
            }
        }
        val btnRestartSvc = btnStyle("#475569").apply {
            text = "🔄 Khởi động lại dịch vụ"
            textSize = 12f
            setOnClickListener {
                AgentKeepAlive.recordRestart(this@MainActivity, "manual_ui")
                AgentKeepAlive.scheduleImmediateRestart(this@MainActivity, 900L, "manual_ui")
                AgentForegroundService.stopExplicitly(this@MainActivity)
                toast("⏳ Đang khởi động lại TunLink Agent...")
                uiHandler.postDelayed({
                    AgentForegroundService.startSafe(this@MainActivity)
                    refreshDashboard()
                }, 1300L)
            }
        }
        kaBtnRow.addView(btnOemBattery, LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f).apply { marginEnd = dp(8) })
        kaBtnRow.addView(btnRestartSvc, LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f))
        keepAliveCard.addView(kaBtnRow)
        root.addView(keepAliveCard, lpMarginBottom(14))

        // Full-Control Permissions Checklist Card
        val permCard = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            background = cardBg()
            setPadding(dp(16), dp(14), dp(16), dp(14))
        }
        permCard.addView(sectionTitle("🛡️ Cấp Full Quyền Điều Khiển & Xem Màn Hình"))
        val permHint = TextView(this).apply {
            text = "Bật các mục bên dưới để AI & PC TunLink có toàn quyền xem màn hình, chạm/vuốt, đọc thông báo và chạy ngầm 24/7:"
            textSize = 12f
            setTextColor(Color.parseColor("#94A3B8"))
            setPadding(0, dp(4), 0, dp(8))
        }
        permCard.addView(permHint)
        permsContainer = LinearLayout(this).apply { orientation = LinearLayout.VERTICAL }
        permCard.addView(permsContainer)
        root.addView(permCard, lpMarginBottom(14))

        // Live Rust Activity Logs Card
        val logCard = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            background = cardBg("#0A0F1D", "#1E293B")
            setPadding(dp(14), dp(12), dp(14), dp(12))
        }
        logCard.addView(sectionTitle("📜 Nhật ký Rust Agent trực tiếp"))
        tvLogConsole = TextView(this).apply {
            text = "Chờ kết nối..."
            textSize = 11f
            typeface = Typeface.MONOSPACE
            setTextColor(Color.parseColor("#CBD5E1"))
            setPadding(0, dp(8), 0, 0)
        }
        logCard.addView(tvLogConsole)
        root.addView(logCard)

        scroll.addView(root)
        setContentView(scroll)
    }

    private fun sectionTitle(text: String): TextView = TextView(this).apply {
        this.text = text
        textSize = 15f
        typeface = Typeface.DEFAULT_BOLD
        setTextColor(Color.parseColor("#F1F5F9"))
    }

    private fun lpMarginBottom(dpBottom: Int): LinearLayout.LayoutParams {
        return LinearLayout.LayoutParams(
            ViewGroup.LayoutParams.MATCH_PARENT,
            ViewGroup.LayoutParams.WRAP_CONTENT
        ).apply { bottomMargin = dp(dpBottom) }
    }

    private fun startQrScan() {
        if (ContextCompat.checkSelfPermission(this, Manifest.permission.CAMERA) != PackageManager.PERMISSION_GRANTED) {
            ActivityCompat.requestPermissions(this, arrayOf(Manifest.permission.CAMERA), 102)
            toast("Hãy cấp quyền Camera rồi bấm Quét mã QR lại nhé!")
            return
        }
        val opts = ScanOptions().apply {
            setDesiredBarcodeFormats(ScanOptions.QR_CODE)
            setPrompt("Đưa camera vào mã QR trên Dashboard TunLink")
            setBeepEnabled(true)
            setOrientationLocked(false)
        }
        qrLauncher.launch(opts)
    }

    private fun showPasteLinkDialog() {
        val input = EditText(this).apply {
            hint = "tunlink://join?v=1&hub=..."
            inputType = InputType.TYPE_CLASS_TEXT or InputType.TYPE_TEXT_FLAG_MULTI_LINE
            minLines = 3
            setTextColor(Color.WHITE)
            setHintTextColor(Color.GRAY)
            setPadding(dp(14), dp(10), dp(14), dp(10))
        }
        AlertDialog.Builder(this)
            .setTitle("Dán Link kết nối TunLink")
            .setView(input)
            .setPositiveButton("Kết nối ngay") { _, _ ->
                val uri = input.text.toString().trim()
                if (uri.isNotEmpty()) joinWithUri(uri)
            }
            .setNegativeButton("Hủy", null)
            .show()
    }

    private fun joinWithUri(uri: String) {
        android.util.Log.i("TunLinkUI", "joinWithUri called: ${uri.take(80)}...")
        toast("⏳ Đang ghép đôi với TunLink Hub...")
        bgExecutor.execute {
            RustBridge.ensureStarted(this)
            val raw = RustBridge.nativeJoinInvite(uri)
            android.util.Log.i("TunLinkUI", "joinWithUri result: $raw")
            val res = try { JSONObject(raw) } catch (_: Throwable) { JSONObject().put("ok", false).put("error", raw) }
            uiHandler.post {
                if (res.optBoolean("ok", false)) {
                    toast(res.optString("message", "✅ Kết nối thành công!"))
                } else {
                    val err = res.optString("error", "Kết nối thất bại")
                    toast("❌ $err")
                }
                refreshDashboard()
            }
        }
    }

    private fun refreshDashboard() {
        val statusRaw = try { RustBridge.nativeGetStatusJson() } catch (_: Throwable) { "{}" }
        val st = try { JSONObject(statusRaw) } catch (_: Throwable) { JSONObject() }
        val nodeId = st.optString("nodeId", "...")
        val nodeName = st.optString("nodeName", Build.MODEL)
        val lanIp = RustBridge.getPrimaryLanIp()
        val hubs = st.optJSONArray("hubs")
        var connectedCount = 0
        if (hubs != null) {
            for (i in 0 until hubs.length()) {
                if (hubs.optJSONObject(i)?.optBoolean("connected", false) == true) connectedCount++
            }
        }

        tvStatusHeader.text = if (connectedCount > 0) {
            "🟢 ĐANG ONLINE — Đã nối $connectedCount Hub TunLink"
        } else if ((hubs?.length() ?: 0) > 0) {
            "🟡 Đang thử kết nối lại Hub..."
        } else {
            "⚪ Chưa ghép Hub — Quét mã QR hoặc dán Link bên dưới"
        }
        tvStatusHeader.setTextColor(
            Color.parseColor(if (connectedCount > 0) "#22C55E" else if ((hubs?.length() ?: 0) > 0) "#FACC15" else "#94A3B8")
        )
        tvNodeMeta.text = "Tên: $nodeName • ID: $nodeId\nLAN IP: http://$lanIp:48788 • Android ${Build.VERSION.RELEASE} (${Build.SUPPORTED_ABIS.firstOrNull() ?: ""})"

        // Render paired Hubs (with 1-tap Wake-on-LAN using auto-saved MAC!)
        hubsContainer.removeAllViews()
        if (hubs != null && hubs.length() > 0) {
            for (i in 0 until hubs.length()) {
                val h = hubs.optJSONObject(i) ?: continue
                val hid = h.optString("hubNodeId")
                val hname = h.optString("hubNodeName", hid)
                val conn = h.optBoolean("connected", false)
                val activeUrl = h.optString("activeUrl", "")
                val err = h.optString("lastError", "")
                val mac = h.optString("macAddress", "")
                val pubUrl = h.optString("pubUrl", "")
                val lanUrl = h.optString("lanUrl", "")
                val controlAllowed = h.optBoolean("controlAllowed", false)

                val card = LinearLayout(this).apply {
                    orientation = LinearLayout.VERTICAL
                    background = cardBg(
                        "#0F172A",
                        if (conn && controlAllowed) "#22C55E" else if (conn) "#F59E0B" else "#334155"
                    )
                    setPadding(dp(12), dp(10), dp(12), dp(10))
                }
                val tv = TextView(this).apply {
                    val badge = if (conn) "🟢" else "🟡"
                    val detail = if (conn) activeUrl else err.ifBlank { lanUrl }
                    val macLine = if (mac.isNotBlank()) "\nMAC đã lưu: $mac" else ""
                    val aclLine = if (controlAllowed) {
                        "\n✅ PC đã cấp quyền điều khiển"
                    } else {
                        "\n🔒 Chưa được PC cấp quyền điều khiển (bấm \"✅ Cấp quyền\" trên PC hoặc nhập Mã PIN)"
                    }
                    text = "$badge $hname\n$detail$macLine$aclLine"
                    textSize = 12f
                    setTextColor(Color.parseColor("#E2E8F0"))
                }
                val btnGroup = LinearLayout(this).apply {
                    orientation = LinearLayout.HORIZONTAL
                    gravity = Gravity.CENTER_VERTICAL
                    setPadding(0, dp(8), 0, 0)
                }
                fun addActionBtn(btn: Button) {
                    btnGroup.addView(
                        btn,
                        LinearLayout.LayoutParams(
                            ViewGroup.LayoutParams.WRAP_CONTENT,
                            ViewGroup.LayoutParams.WRAP_CONTENT
                        ).apply { marginEnd = dp(6) }
                    )
                }
                if (controlAllowed) {
                    addActionBtn(btnStyle("#1D4ED8").apply {
                        text = "🔒 Khóa PC"
                        textSize = 11.5f
                        setPadding(dp(9), dp(6), dp(9), dp(6))
                        setOnClickListener { controlHubPc(hid, hname, "lock") }
                    })
                    if (mac.isNotBlank()) {
                        addActionBtn(btnStyle("#D97706").apply {
                            text = "⚡ Bật"
                            textSize = 11.5f
                            setPadding(dp(9), dp(6), dp(9), dp(6))
                            setOnClickListener { wakeTargetById(hid, hname) }
                        })
                    }
                    val webUrl = pubUrl.ifBlank { lanUrl }
                    if (webUrl.startsWith("http://") || webUrl.startsWith("https://")) {
                        addActionBtn(btnStyle("#0F766E").apply {
                            text = "🌐 Web"
                            textSize = 11.5f
                            setPadding(dp(9), dp(6), dp(9), dp(6))
                            setOnClickListener {
                                try {
                                    startActivity(Intent(Intent.ACTION_VIEW, Uri.parse(webUrl)))
                                } catch (_: Throwable) {
                                    toast("⚠️ Không mở được trình duyệt.")
                                }
                            }
                        })
                    }
                    addActionBtn(btnStyle("#475569").apply {
                        text = "🔓 Bỏ quyền"
                        textSize = 11.5f
                        setPadding(dp(9), dp(6), dp(9), dp(6))
                        setOnClickListener { relinquishHubControl(hid, hname) }
                    })
                } else {
                    addActionBtn(btnStyle("#2563EB").apply {
                        text = "🔑 Nhập PIN xin quyền"
                        textSize = 11.5f
                        setPadding(dp(9), dp(6), dp(9), dp(6))
                        setOnClickListener { showPinUnlockDialog(hid, hname) }
                    })
                    addActionBtn(btnStyle("#334155").apply {
                        text = "🔄 Kiểm tra quyền"
                        textSize = 11.5f
                        setPadding(dp(9), dp(6), dp(9), dp(6))
                        setOnClickListener { refreshHubControl(hid, hname) }
                    })
                }
                btnGroup.addView(btnStyle("#991B1B").apply {
                    text = "Gỡ"
                    textSize = 11.5f
                    setPadding(dp(9), dp(6), dp(9), dp(6))
                    setOnClickListener {
                        RustBridge.nativeUnpairHub(hid)
                        refreshDashboard()
                    }
                })
                card.addView(tv)
                card.addView(btnGroup)
                hubsContainer.addView(card, lpMarginBottom(8))
            }
        }

        // Also show other LAN PCs whose MACs were auto-synced from Hub for 1-tap Wake-on-LAN!
        val knownPeers = st.optJSONArray("knownPeers")
        if (knownPeers != null && knownPeers.length() > 0) {
            for (i in 0 until knownPeers.length()) {
                val p = knownPeers.optJSONObject(i) ?: continue
                val pid = p.optString("nodeId")
                val pname = p.optString("nodeName", pid)
                val pmac = p.optString("macAddress", "")
                val peerAllowed = p.optBoolean("controlAllowed", false)
                if (pmac.isBlank()) continue

                val row = LinearLayout(this).apply {
                    orientation = LinearLayout.HORIZONTAL
                    gravity = Gravity.CENTER_VERTICAL
                    background = cardBg("#0F172A", "#475569")
                    setPadding(dp(12), dp(9), dp(12), dp(9))
                }
                val tv = TextView(this).apply {
                    val lockTxt = if (peerAllowed) "" else "\n🔒 Cần PC này cấp quyền"
                    text = "🖥️ $pname\nMAC đã lưu: $pmac$lockTxt"
                    textSize = 12f
                    setTextColor(Color.parseColor("#CBD5E1"))
                }
                row.addView(tv, LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f).apply { marginEnd = dp(8) })
                if (peerAllowed) {
                    val btnWake = btnStyle("#D97706").apply {
                        text = "⚡ Bật máy"
                        textSize = 12f
                        setPadding(dp(10), dp(6), dp(10), dp(6))
                        setOnClickListener { wakeTargetById(pid, pname) }
                    }
                    row.addView(btnWake)
                } else {
                    val tvLocked = TextView(this).apply {
                        text = "🔒 Đang khóa"
                        textSize = 11.5f
                        setTextColor(Color.parseColor("#FBBF24"))
                    }
                    row.addView(tvLocked)
                }
                hubsContainer.addView(row, lpMarginBottom(8))
            }
        }

        // Render Keep-Alive Settings, Permissions Checklist & Update Card
        refreshKeepAliveCard()
        renderPermissions()
        renderUpdateCard(AppUpdater.currentStatus)

        // Render Logs
        val logsArr = st.optJSONArray("logs")
        if (logsArr != null && logsArr.length() > 0) {
            val sb = StringBuilder()
            val start = (logsArr.length() - 12).coerceAtLeast(0)
            for (i in start until logsArr.length()) {
                sb.append(logsArr.optString(i)).append('\n')
            }
            tvLogConsole.text = sb.toString().trim()
        }
    }

    private fun renderPermissions() {
        permsContainer.removeAllViews()

        val accOn = TunLinkAccessibilityService.isRunning()
        val scrOn = ScreenCaptureManager.isMediaProjectionActive
        val pm = getSystemService(Context.POWER_SERVICE) as PowerManager
        val battOn = pm.isIgnoringBatteryOptimizations(packageName)
        val overlayOn = Settings.canDrawOverlays(this)
        val notifOn = NotificationBridgeService.isConnected
        val filesOn = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
            Environment.isExternalStorageManager()
        } else {
            ContextCompat.checkSelfPermission(this, Manifest.permission.WRITE_EXTERNAL_STORAGE) == PackageManager.PERMISSION_GRANTED
        }

        addPermRow("♿ Quyền Trợ năng (Điều khiển & Đọc UI)", accOn) {
            startActivity(Intent(Settings.ACTION_ACCESSIBILITY_SETTINGS))
            toast("Bật 'TunLink AI Remote Control' trong Dịch vụ đã cài đặt!")
        }
        addPermRow("📺 Quyền Xem & Quay màn hình Realtime", scrOn) {
            val mgr = getSystemService(Context.MEDIA_PROJECTION_SERVICE) as MediaProjectionManager
            projectionLauncher.launch(mgr.createScreenCaptureIntent())
        }
        addPermRow("🔋 Chạy nền 24/7 (Bỏ tối ưu pin)", battOn) {
            try {
                val i = Intent(Settings.ACTION_REQUEST_IGNORE_BATTERY_OPTIMIZATIONS, Uri.parse("package:$packageName"))
                startActivity(i)
            } catch (_: Throwable) {
                startActivity(Intent(Settings.ACTION_IGNORE_BATTERY_OPTIMIZATION_SETTINGS))
            }
        }
        addPermRow("🪟 Vẽ đè ứng dụng (Mở app từ nền)", overlayOn) {
            startActivity(Intent(Settings.ACTION_MANAGE_OVERLAY_PERMISSION, Uri.parse("package:$packageName")))
        }
        addPermRow("🔔 Đọc thông báo & OTP (Notification)", notifOn) {
            startActivity(Intent(Settings.ACTION_NOTIFICATION_LISTENER_SETTINGS))
        }
        addPermRow("📁 Toàn quyền quản lý tệp (Storage)", filesOn) {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
                try {
                    startActivity(Intent(Settings.ACTION_MANAGE_APP_ALL_FILES_ACCESS_PERMISSION, Uri.parse("package:$packageName")))
                } catch (_: Throwable) {
                    startActivity(Intent(Settings.ACTION_MANAGE_ALL_FILES_ACCESS_PERMISSION))
                }
            } else {
                ActivityCompat.requestPermissions(
                    this,
                    arrayOf(Manifest.permission.READ_EXTERNAL_STORAGE, Manifest.permission.WRITE_EXTERNAL_STORAGE),
                    103
                )
            }
        }
        val installOn = AppUpdater.canInstallPackages(this)
        addPermRow("📦 Tự cài đặt bản cập nhật App (GitHub)", installOn) {
            AppUpdater.openInstallPermissionSettings(this)
            toast("Bật 'Cho phép từ nguồn này' để TunLink tự cập nhật bản mới!")
        }
    }

    private fun renderUpdateCard(st: UpdateStatus) {
        val (curCode, curName) = AppUpdater.getInstalledVersion(this)
        tvUpdateStatus.text = when (st.state) {
            "checking" -> "⏳ ${st.message}"
            "downloading" -> "⬇️ ${st.message}"
            "ready" -> st.message
            "error" -> "⚠️ ${st.message}"
            "up-to-date" -> "✅ ${st.message}"
            else -> "Phiên bản hiện tại: v$curName (build #$curCode) • Tự kiểm tra GitHub & Hub mỗi 30 phút"
        }
        tvUpdateStatus.setTextColor(
            Color.parseColor(
                when (st.state) {
                    "ready" -> "#86EFAC"
                    "error" -> "#FCA5A5"
                    "checking", "downloading" -> "#7DD3FC"
                    else -> "#CBD5E1"
                }
            )
        )
        btnInstallUpdate.visibility = if (st.state == "ready" && st.downloadedApkPath.isNotBlank()) {
            android.view.View.VISIBLE
        } else {
            android.view.View.GONE
        }
    }

    private fun triggerInstallApk() {
        val res = AppUpdater.installDownloadedApk(this)
        res.onSuccess { msg -> toast("✅ $msg") }
            .onFailure { err -> toast("⚠️ ${err.message}") }
    }

    private fun addPermRow(label: String, granted: Boolean, onGrantClick: () -> Unit) {
        val row = LinearLayout(this).apply {
            orientation = LinearLayout.HORIZONTAL
            gravity = Gravity.CENTER_VERTICAL
            background = cardBg("#0F172A", if (granted) "#166534" else "#334155")
            setPadding(dp(12), dp(9), dp(12), dp(9))
        }
        val tv = TextView(this).apply {
            text = (if (granted) "✅ " else "⚠️ ") + label
            textSize = 13f
            setTextColor(Color.parseColor(if (granted) "#86EFAC" else "#FDE68A"))
        }
        val btn = btnStyle(if (granted) "#166534" else "#2563EB").apply {
            text = if (granted) "Đã bật" else "Cấp quyền"
            textSize = 12f
            setPadding(dp(10), dp(6), dp(10), dp(6))
            setOnClickListener { onGrantClick() }
        }
        row.addView(tv, LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f).apply { marginEnd = dp(8) })
        row.addView(btn)
        permsContainer.addView(row, lpMarginBottom(8))
    }

    private fun showPinUnlockDialog(hubId: String, hubName: String) {
        val input = EditText(this).apply {
            hint = "Nhập Mã PIN của $hubName (vd: 123-456)"
            inputType = InputType.TYPE_CLASS_NUMBER or InputType.TYPE_NUMBER_VARIATION_NORMAL
            setTextColor(Color.WHITE)
            setHintTextColor(Color.GRAY)
            setPadding(dp(14), dp(10), dp(14), dp(10))
        }
        AlertDialog.Builder(this)
            .setTitle("🔑 Nhập Mã PIN điều khiển")
            .setMessage("Nhập Mã PIN đang hiển thị trên máy \"$hubName\" để mở khóa quyền điều khiển từ điện thoại này:")
            .setView(input)
            .setPositiveButton("Mở khóa") { _, _ ->
                val pin = input.text.toString().trim()
                if (pin.isEmpty()) return@setPositiveButton
                toast("⏳ Đang xác thực Mã PIN với $hubName...")
                bgExecutor.execute {
                    val raw = RustBridge.nativeUnlockHubControl(hubId, pin)
                    val res = try { JSONObject(raw) } catch (_: Throwable) { JSONObject().put("ok", false).put("error", raw) }
                    uiHandler.post {
                        if (res.optBoolean("ok", false)) {
                            toast(res.optString("message", "✅ Đã mở khóa quyền điều khiển $hubName!"))
                        } else {
                            toast("❌ " + res.optString("error", "Mã PIN không đúng"))
                        }
                        refreshDashboard()
                    }
                }
            }
            .setNegativeButton("Hủy", null)
            .show()
    }

    private fun refreshHubControl(hubId: String, hubName: String) {
        toast("🔄 Đang kiểm tra quyền điều khiển từ $hubName...")
        bgExecutor.execute {
            val raw = RustBridge.nativeRefreshHubControl(hubId)
            val res = try { JSONObject(raw) } catch (_: Throwable) { JSONObject().put("ok", false).put("error", raw) }
            uiHandler.post {
                if (res.optBoolean("ok", false)) {
                    val allowed = res.optBoolean("allowed", false)
                    toast(if (allowed) "✅ $hubName đã cấp quyền điều khiển!" else "🔒 $hubName chưa cấp quyền cho điện thoại này.")
                } else {
                    toast("⚠️ " + res.optString("error", "Không kiểm tra được quyền"))
                }
                refreshDashboard()
            }
        }
    }

    private fun relinquishHubControl(hubId: String, hubName: String) {
        bgExecutor.execute {
            val raw = RustBridge.nativeRelinquishHubControl(hubId)
            val res = try { JSONObject(raw) } catch (_: Throwable) { JSONObject().put("ok", false).put("error", raw) }
            uiHandler.post {
                if (res.optBoolean("ok", false)) {
                    toast("🔒 Đã bỏ quyền điều khiển $hubName.")
                } else {
                    toast("⚠️ " + res.optString("error", "Không bỏ được quyền"))
                }
                refreshDashboard()
            }
        }
    }

    private fun controlHubPc(hubId: String, hubName: String, action: String) {
        toast("⏳ Đang gửi lệnh $action tới $hubName...")
        bgExecutor.execute {
            val raw = RustBridge.nativeControlHubPc(hubId, action)
            val res = try { JSONObject(raw) } catch (_: Throwable) { JSONObject().put("ok", false).put("error", raw) }
            uiHandler.post {
                if (res.optBoolean("ok", false)) {
                    toast("✅ Đã thực thi '$action' trên $hubName!")
                } else {
                    toast("🔒 " + res.optString("error", "Không thực thi được lệnh"))
                }
                refreshDashboard()
            }
        }
    }

    private fun refreshKeepAliveCard() {
        val info = AgentKeepAlive.toJson(this)
        updatingKeepAliveUi = true
        try {
            swAutoStart.isChecked = info.optBoolean("autoStartOnBoot", true)
            swAlwaysOn.isChecked = info.optBoolean("alwaysOnBackground", true)
            swCrashRestart.isChecked = info.optBoolean("autoRestartOnCrash", true)
            swWatchdog.isChecked = info.optBoolean("watchdogEnabled", true)
            swAutoInstall.isChecked = info.optBoolean("autoInstallUpdates", true)
        } finally {
            updatingKeepAliveUi = false
        }
        val svcOn = info.optBoolean("serviceRunning", false)
        val battFree = info.optBoolean("batteryUnrestricted", false)
        val restarts = info.optInt("restartCount", 0)
        val lastCrash = info.optString("lastCrashSummary", "")
        val battTxt = if (battFree) "Pin: Không giới hạn ✅" else "Pin: Nên bỏ tối ưu ⚠️"
        val crashTxt = if (lastCrash.isNotBlank()) "\nCrash gần nhất: $lastCrash" else ""
        tvKeepAliveStatus.text = "${if (svcOn) "🟢 Dịch vụ nền đang chạy" else "🟡 Dịch vụ nền đang dừng"} • $battTxt • Tự hồi sinh: $restarts lần$crashTxt"
    }

    private fun showWakeMacDialog() {
        val layout = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            setPadding(dp(18), dp(10), dp(18), dp(4))
        }
        val macInput = EditText(this).apply {
            hint = "Địa chỉ MAC PC (vd: AA:BB:CC:DD:EE:FF)"
            setTextColor(Color.WHITE)
            setHintTextColor(Color.GRAY)
        }
        val bcastInput = EditText(this).apply {
            hint = "Broadcast IP (tuỳ chọn, mặc định 255.255.255.255)"
            setTextColor(Color.WHITE)
            setHintTextColor(Color.GRAY)
        }
        layout.addView(macInput)
        layout.addView(bcastInput)
        AlertDialog.Builder(this)
            .setTitle("⚡ Bật PC từ xa (Wake-on-LAN)")
            .setMessage("Sẽ gửi Magic Packet đồng thời qua Wi‑Fi LAN và qua PC Hub đang online (kể cả khi bạn đang dùng 4G):")
            .setView(layout)
            .setPositiveButton("Bật máy ngay") { _, _ ->
                val mac = macInput.text.toString().trim()
                val bcast = bcastInput.text.toString().trim()
                if (mac.isNotEmpty()) wakeByMacAddress(mac, bcast)
            }
            .setNegativeButton("Hủy", null)
            .show()
    }

    private fun wakeByMacAddress(mac: String, broadcastIp: String) {
        toast("⚡ Đang gửi lệnh bật máy MAC $mac...")
        bgExecutor.execute {
            val raw = RustBridge.nativeWakeMac(mac, broadcastIp)
            val res = try { JSONObject(raw) } catch (_: Throwable) { JSONObject().put("ok", false).put("error", raw) }
            uiHandler.post {
                if (res.optBoolean("ok", false)) {
                    val norm = res.optString("mac", mac)
                    val relayedArr = res.optJSONArray("relayedBy")
                    val viaList = ArrayList<String>()
                    if (relayedArr != null) {
                        for (i in 0 until relayedArr.length()) {
                            val name = relayedArr.optString(i)
                            if (name.isNotBlank()) viaList.add(name)
                        }
                    }
                    val viaSuffix = if (viaList.isNotEmpty()) " (qua ${viaList.joinToString(", ")})" else ""
                    toast("⚡ Đã gửi Wake-on-LAN tới $norm$viaSuffix!")
                } else {
                    toast("❌ " + res.optString("error", "Không gửi được WoL"))
                }
                refreshDashboard()
            }
        }
    }

    private fun wakeTargetById(targetNodeId: String, targetName: String) {
        toast("⚡ Đang gửi Wake-on-LAN tới $targetName...")
        bgExecutor.execute {
            val raw = RustBridge.nativeWakeTarget(targetNodeId)
            val res = try { JSONObject(raw) } catch (_: Throwable) { JSONObject().put("ok", false).put("error", raw) }
            uiHandler.post {
                if (res.optBoolean("ok", false)) {
                    val mac = res.optString("mac", "")
                    val relayedArr = res.optJSONArray("relayedBy")
                    val viaList = ArrayList<String>()
                    if (relayedArr != null) {
                        for (i in 0 until relayedArr.length()) {
                            val name = relayedArr.optString(i)
                            if (name.isNotBlank()) viaList.add(name)
                        }
                    }
                    val viaSuffix = if (viaList.isNotEmpty()) " qua ${viaList.joinToString(", ")}" else ""
                    toast("⚡ Đã gửi Magic Packet bật $targetName [$mac]$viaSuffix!")
                } else {
                    toast("❌ " + res.optString("error", "Không gửi được WoL"))
                }
                refreshDashboard()
            }
        }
    }

    private fun toast(msg: String) {
        Toast.makeText(this, msg, Toast.LENGTH_SHORT).show()
    }
}
